import { parse } from 'convex-helpers/validators'
import { v } from 'convex/values'
import type { Infer } from 'convex/values'

import { requireApiKey } from './chatCompletions'
import type { ModelUsage } from './types'
import { PermanentModelError, TransientModelError } from './types'

const part = v.object({
  thought: v.optional(v.boolean()),
  inlineData: v.optional(v.object({ mimeType: v.string(), data: v.string() })),
})
const usageMetadata = v.object({
  promptTokenCount: v.number(),
  candidatesTokenCount: v.optional(v.number()),
  thoughtsTokenCount: v.optional(v.number()),
  totalTokenCount: v.number(),
})
const imageResponse = v.object({
  modelVersion: v.optional(v.string()),
  responseId: v.optional(v.string()),
  usageMetadata: v.optional(usageMetadata),
  candidates: v.optional(
    v.array(
      v.object({
        finishReason: v.optional(v.string()),
        content: v.optional(v.object({ parts: v.optional(v.array(part)) })),
      }),
    ),
  ),
})

function imageUsage(raw?: Infer<typeof usageMetadata>): ModelUsage | null {
  if (!raw) return null
  const {
    promptTokenCount: prompt,
    candidatesTokenCount: output,
    thoughtsTokenCount: thinking = 0,
    totalTokenCount: total,
  } = raw
  // Missing or inconsistent counts keep the full reservation charged.
  if (
    !output ||
    ![prompt, output, thinking, total].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    total !== prompt + output + thinking
  )
    return null
  return {
    promptTokens: prompt,
    completionTokens: output + thinking,
    totalTokens: total,
    reasoningTokens: thinking,
    cachedTokens: null,
    cacheWriteTokens: null,
    reportedCostUsd: null,
  }
}

function decodeImage(body: Infer<typeof imageResponse>): Blob | null {
  const candidate = body.candidates?.[0]
  if (body.candidates?.length !== 1 || candidate?.finishReason !== 'STOP')
    return null
  const images = candidate.content?.parts?.filter(
    (p) => !p.thought && p.inlineData,
  )
  const image = images?.[0]?.inlineData
  if (images?.length !== 1 || !image || image.data.length > 8_000_000)
    return null
  try {
    const data = atob(image.data)
    const jpeg =
      image.mimeType === 'image/jpeg' &&
      data.startsWith('\xff\xd8\xff') &&
      data.endsWith('\xff\xd9')
    const png =
      image.mimeType === 'image/png' &&
      data.startsWith('\x89PNG\r\n\x1a\n') &&
      data.endsWith('IEND\xaeB\x60\x82')
    if (!jpeg && !png) return null
    return new Blob([Uint8Array.from(data, (c) => c.charCodeAt(0))], {
      type: image.mimeType,
    })
  } catch {
    return null
  }
}

export async function fetchImage(model: string, prompt: string) {
  const key = requireApiKey('direct_gemini')
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ['IMAGE'],
          imageConfig: {
            aspectRatio: '16:9',
            imageSize: '1K',
          },
          thinkingConfig: { thinkingLevel: 'MINIMAL' },
        },
      }),
    },
  )
  if (!response.ok) {
    const message = `Gemini image request returned HTTP ${response.status}.`
    if (
      response.status === 429 ||
      response.status === 408 ||
      response.status >= 500
    ) {
      throw new TransientModelError(
        'model_http_transient',
        message,
        response.status,
        null,
      )
    }
    throw new PermanentModelError('model_rejected', message, response.status)
  }
  try {
    const body = parse(imageResponse, await response.json())
    return {
      modelId: body.modelVersion ?? null,
      requestId: body.responseId ?? null,
      usage: imageUsage(body.usageMetadata),
      image: decodeImage(body),
    }
  } catch {
    // Validation errors can include the entire base64 payload.
    throw new PermanentModelError(
      'invalid_response_shape',
      'Invalid Gemini image response.',
      response.status,
    )
  }
}
