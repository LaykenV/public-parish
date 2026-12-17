import { describe, expect, test } from 'vitest'

import { readAskViewport } from './viewport'

describe('readAskViewport', () => {
  test('reads a full-height mobile viewport with keyboard closed', () => {
    expect(
      readAskViewport({ height: 820.4, offsetTop: 0, scale: 1 }, 820),
    ).toEqual({
      height: 820,
      top: 0,
      short: false,
      keyboard: false,
    })
  })

  test('detects an iOS Safari software keyboard shrink and pan', () => {
    expect(
      readAskViewport({ height: 477.2, offsetTop: 342.6, scale: 1 }, 820),
    ).toEqual({
      height: 477,
      top: 343,
      short: true,
      keyboard: true,
    })
  })

  test('detects a tall Android phone keyboard shrink against baseline height', () => {
    expect(
      readAskViewport({ height: 575, offsetTop: 0, scale: 1 }, 850),
    ).toEqual({
      height: 575,
      top: 0,
      short: true,
      keyboard: true,
    })
  })

  test('marks a short landscape screen compact without flagging a keyboard', () => {
    expect(
      readAskViewport({ height: 390, offsetTop: 0, scale: 1 }, 390),
    ).toEqual({
      height: 390,
      top: 0,
      short: true,
      keyboard: false,
    })
  })

  test('tolerates tiny floating-point scale drift and clamps negative offsetTop', () => {
    expect(
      readAskViewport({ height: 480, offsetTop: -4.2, scale: 1.005 }, 820),
    ).toEqual({
      height: 480,
      top: 0,
      short: true,
      keyboard: true,
    })
  })

  test('ignores missing, zero-height, or pinch-zoomed viewports', () => {
    expect(readAskViewport(null, 820)).toBeNull()
    expect(readAskViewport(undefined, 820)).toBeNull()
    expect(
      readAskViewport({ height: 0, offsetTop: 0, scale: 1 }, 820),
    ).toBeNull()
    expect(
      readAskViewport({ height: 420, offsetTop: 100, scale: 1.5 }, 820),
    ).toBeNull()
  })
})
