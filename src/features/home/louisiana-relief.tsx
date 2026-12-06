import { useEffect, useRef, useState } from 'react'
import type * as Vgpu from 'vgpu'
import type { Effect, Gpu, Surface } from 'vgpu'

import type { JurisdictionSlug } from '../../../convex/validators'
import { PLACE_SHORT } from '../../lib/labels'
import { BOTTOM_PATH, PINS, TOP_PATH, VIEW, WALLS } from './relief-projection'

type RenderState = 'loading' | 'ready' | 'fallback'
type Parish = keyof typeof PINS

const PARISHES = Object.keys(PINS) as Array<Parish>

// Shader order: Lafayette, Rapides, East Baton Rouge. -1 lights none.
const PIN_INDEX: Record<Parish, number> = {
  'lafayette-parish': 0,
  'rapides-parish': 1,
  'east-baton-rouge-parish': 2,
}

const percent = (value: number, size: number) =>
  `${Math.round((0.5 + value / size) * 10_000) / 100}%`

// The Louisiana relief: a WebGPU render where the browser has it, the same
// shape as flat SVG where it does not. The parish labels are buttons that
// filter the page, and each shows how many verified receipts it has.
export function LouisianaRelief({
  counts,
  selected,
  onSelect,
}: {
  counts: Partial<Record<JurisdictionSlug, number>> | undefined
  selected: JurisdictionSlug | undefined
  onSelect: (place: JurisdictionSlug | undefined) => void
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [renderState, setRenderState] = useState<RenderState>('loading')
  const selectedPin =
    selected && selected in PIN_INDEX ? PIN_INDEX[selected as Parish] : -1
  const selectedRef = useRef(selectedPin)
  const redrawRef = useRef<() => void>(() => {})

  useEffect(() => {
    selectedRef.current = selectedPin
    redrawRef.current()
  }, [selectedPin])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !('gpu' in navigator)) {
      setRenderState('fallback')
      return
    }
    const interactionSurface =
      canvas.closest<HTMLElement>('[data-relief-interaction]') ?? canvas

    const lifecycle = { disposed: false }
    // The renderer and the shader load only where WebGPU exists.
    let vgpu: Pick<typeof Vgpu, 'frame'> | undefined
    let gpu: Gpu | undefined
    let canvasSurface: Surface | undefined
    let relief: Effect | undefined
    let animationFrame = 0
    let animationTimer = 0
    let visible = true
    let renderingFailed = false
    let lastFrameAt = performance.now()
    const startedAt = performance.now()
    const reducedMotion = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches
    const hasFinePointer = window.matchMedia(
      '(hover: hover) and (pointer: fine)',
    ).matches
    const motionEnabled = !reducedMotion && hasFinePointer
    const motion = {
      yaw: 0,
      pitch: -0.03,
      energy: 0,
      targetYaw: 0,
      targetPitch: -0.03,
      targetEnergy: 0,
    }

    const render = (timestamp: number) => {
      if (
        !vgpu ||
        !gpu ||
        !canvasSurface ||
        !relief ||
        lifecycle.disposed ||
        renderingFailed
      )
        return false
      try {
        vgpu.frame(gpu, (currentFrame) => {
          relief?.set({
            params: {
              resolution: canvasSurface?.size ?? [1, 1],
              yaw: motion.yaw,
              pitch: motion.pitch,
              time: motionEnabled ? (timestamp - startedAt) / 1000 : 0,
              energy: motion.energy,
              selected: selectedRef.current,
            },
          })
          if (canvasSurface && relief) currentFrame.pass(canvasSurface, relief)
        })
        return true
      } catch {
        renderingFailed = true
        setRenderState('fallback')
        return false
      }
    }

    const animate = (timestamp: number) => {
      animationFrame = 0
      if (lifecycle.disposed || !visible || renderingFailed) return

      const elapsed = Math.min((timestamp - lastFrameAt) / 1000, 0.1)
      lastFrameAt = timestamp
      const easing = 1 - Math.exp(-elapsed * 10)
      motion.yaw += (motion.targetYaw - motion.yaw) * easing
      motion.pitch += (motion.targetPitch - motion.pitch) * easing
      motion.energy += (motion.targetEnergy - motion.energy) * easing

      const settling =
        Math.abs(motion.targetYaw - motion.yaw) > 0.0005 ||
        Math.abs(motion.targetPitch - motion.pitch) > 0.0005 ||
        Math.abs(motion.targetEnergy - motion.energy) > 0.001

      render(timestamp)

      if (motionEnabled) {
        scheduleAnimation(false, settling ? 16 : 66)
      }
    }

    const scheduleAnimation = (immediate = true, delay = 0) => {
      if (lifecycle.disposed || !visible || renderingFailed) return
      if (immediate && animationTimer) {
        window.clearTimeout(animationTimer)
        animationTimer = 0
      }
      if (animationFrame || animationTimer) return
      if (immediate) {
        animationFrame = requestAnimationFrame(animate)
        return
      }
      animationTimer = window.setTimeout(() => {
        animationTimer = 0
        if (!lifecycle.disposed && visible) {
          animationFrame = requestAnimationFrame(animate)
        }
      }, delay)
    }

    const handlePointerMove = (event: PointerEvent) => {
      if (!motionEnabled || event.pointerType === 'touch') return
      const bounds = interactionSurface.getBoundingClientRect()
      const pointerX = (event.clientX - bounds.left) / bounds.width - 0.5
      const pointerY = (event.clientY - bounds.top) / bounds.height - 0.5
      motion.targetYaw = pointerX * 0.16
      motion.targetPitch = -0.03 + pointerY * 0.09
      motion.targetEnergy = 1
      scheduleAnimation()
    }

    const handlePointerLeave = () => {
      motion.targetYaw = 0
      motion.targetPitch = -0.03
      motion.targetEnergy = 0
      scheduleAnimation()
    }

    redrawRef.current = () => scheduleAnimation()
    const resizeObserver = new ResizeObserver(() => scheduleAnimation())
    resizeObserver.observe(canvas)
    if (motionEnabled) {
      interactionSurface.addEventListener('pointermove', handlePointerMove, {
        passive: true,
      })
      interactionSurface.addEventListener('pointerleave', handlePointerLeave, {
        passive: true,
      })
    }

    const visibilityObserver = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting
        if (visible) {
          scheduleAnimation()
        } else if (animationFrame) {
          cancelAnimationFrame(animationFrame)
          animationFrame = 0
        }
        if (!visible && animationTimer) {
          window.clearTimeout(animationTimer)
          animationTimer = 0
        }
      },
      { threshold: 0.05 },
    )
    visibilityObserver.observe(canvas)

    void (async () => {
      try {
        const [library, shader] = await Promise.all([
          import('vgpu'),
          import('./louisiana-relief.wgsl'),
        ])
        const nextGpu = await library.init()
        if (lifecycle.disposed) {
          nextGpu.dispose()
          return
        }
        vgpu = library
        gpu = nextGpu
        nextGpu.onError(() => {
          if (!lifecycle.disposed) {
            renderingFailed = true
            setRenderState('fallback')
          }
        })
        void nextGpu.gpu.lost.then(() => {
          if (!lifecycle.disposed) {
            renderingFailed = true
            setRenderState('fallback')
          }
        })
        canvasSurface = library.surface(nextGpu, canvas, {
          dpr: [1, 1.25],
          label: 'Louisiana relief',
          alphaMode: 'premultiplied',
          clearColor: [0, 0, 0, 0],
        })
        relief = library.effect(nextGpu, shader.default, {
          label: 'Louisiana relief shader',
          set: {
            params: {
              resolution: canvasSurface.size,
              yaw: motion.yaw,
              pitch: motion.pitch,
              time: 0,
              energy: 0,
              selected: selectedRef.current,
            },
          },
        })
        if (render(performance.now())) setRenderState('ready')
        if (motionEnabled) scheduleAnimation(false, 66)
      } catch {
        if (!lifecycle.disposed) setRenderState('fallback')
      }
    })()

    return () => {
      lifecycle.disposed = true
      redrawRef.current = () => {}
      resizeObserver.disconnect()
      visibilityObserver.disconnect()
      if (motionEnabled) {
        interactionSurface.removeEventListener('pointermove', handlePointerMove)
        interactionSurface.removeEventListener(
          'pointerleave',
          handlePointerLeave,
        )
      }
      if (animationFrame) cancelAnimationFrame(animationFrame)
      if (animationTimer) window.clearTimeout(animationTimer)
      canvasSurface?.dispose()
      gpu?.dispose()
    }
  }, [])

  return (
    <div
      className="relief-viewport"
      data-relief-interaction
      data-render-state={renderState}
    >
      <svg
        aria-hidden="true"
        className="relief-layer"
        viewBox={`${-VIEW.width / 2} ${-VIEW.height / 2} ${VIEW.width} ${VIEW.height}`}
      >
        <defs>
          <filter
            height="160%"
            id="relief-shadow"
            width="140%"
            x="-20%"
            y="-30%"
          >
            <feGaussianBlur stdDeviation="5" />
          </filter>
          <linearGradient id="relief-top" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor="#c4bbac" />
            <stop offset="1" stopColor="#aea493" />
          </linearGradient>
        </defs>
        <path
          className="relief-shadow"
          d={BOTTOM_PATH}
          filter="url(#relief-shadow)"
          transform="translate(0 9)"
        />
        <g className="relief-fallback">
          {WALLS.map((wall, index) => {
            const tone = `hsl(268 9% ${Math.round(31 + wall.lit * 17)}%)`
            return (
              <path
                d={wall.d}
                fill={tone}
                key={index}
                stroke={tone}
                strokeWidth="0.4"
              />
            )
          })}
          <path d={TOP_PATH} fill="url(#relief-top)" />
          <path className="relief-fallback-rim" d={TOP_PATH} />
          {PARISHES.map((parish) => (
            <g
              className="relief-fallback-pin"
              data-selected={parish === selected}
              key={parish}
              transform={`translate(${PINS[parish].x} ${PINS[parish].y})`}
            >
              <circle className="relief-fallback-pin-halo" r="5.2" />
              <circle className="relief-fallback-pin-head" r="2.6" />
              <circle className="relief-fallback-pin-core" r="1" />
            </g>
          ))}
        </g>
      </svg>
      <canvas
        aria-label="Louisiana, with pins on Lafayette, Rapides, and East Baton Rouge parishes"
        className="relief-layer relief-canvas"
        ref={canvasRef}
        role="img"
      />
      <div
        aria-label="Filter by parish on the map"
        className="relief-labels"
        role="group"
      >
        {PARISHES.map((parish) => {
          const count = counts?.[parish]
          return (
            <button
              aria-label={`${PLACE_SHORT[parish]}${count === undefined ? '' : `, ${count} ${count === 1 ? 'receipt' : 'receipts'}`}`}
              aria-pressed={parish === selected}
              className="relief-label"
              data-parish={parish}
              key={parish}
              onClick={() => onSelect(parish === selected ? undefined : parish)}
              style={{
                left: percent(PINS[parish].x, VIEW.width),
                top: percent(PINS[parish].y, VIEW.height),
              }}
              type="button"
            >
              {PLACE_SHORT[parish]}
              {count === undefined ? null : (
                <span className="relief-label-count">{count}</span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}
