const REDACTED_KEYS = new Set([
  'token',
  'authorization',
  'apikey',
  'api_key',
  'secret',
  'password',
  'newsroomtoken',
  'reviewertoken',
  'v3_newsroom_token',
  'v3_reviewer_token',
  'openrouter_api_key',
  'leasetoken',
])

const SECRET_PATTERNS = [
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /sk-or-v1-[A-Za-z0-9]+/gi,
  /sk-[A-Za-z0-9_-]{16,}/g,
]

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

export interface Logger {
  debug: (event: string, data?: Record<string, unknown>) => void
  info: (event: string, data?: Record<string, unknown>) => void
  warn: (event: string, data?: Record<string, unknown>) => void
  error: (event: string, data?: Record<string, unknown>) => void
}

export function redactString(input: string): string {
  let out = input
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, '[REDACTED]')
  }
  return out
}

export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    return '[TRUNCATED]'
  }
  if (typeof value === 'string') {
    return redactString(value)
  }
  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    }
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeLogValue(item, depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = key.toLowerCase()
      if (
        REDACTED_KEYS.has(normalizedKey) ||
        normalizedKey.includes('token') ||
        normalizedKey.includes('secret') ||
        normalizedKey.includes('apikey') ||
        normalizedKey.includes('api_key') ||
        normalizedKey.includes('password') ||
        normalizedKey.includes('authorization')
      ) {
        out[key] = '[REDACTED]'
      } else {
        out[key] = sanitizeLogValue(val, depth + 1)
      }
    }
    return out
  }
  return String(value)
}

export function createJsonLogger(
  sink: (line: string) => void = (line) => {
    process.stdout.write(`${line}\n`)
  },
  minLevel: LogLevel = 'info',
): Logger {
  const rank: Record<LogLevel, number> = {
    debug: 10,
    info: 20,
    warn: 30,
    error: 40,
  }

  const emit = (
    level: LogLevel,
    event: string,
    data?: Record<string, unknown>,
  ): void => {
    if (rank[level] < rank[minLevel]) {
      return
    }
    const payload = {
      ts: new Date().toISOString(),
      level,
      event: redactString(event),
      ...(data ? (sanitizeLogValue(data) as Record<string, unknown>) : {}),
    }
    sink(JSON.stringify(payload))
  }

  return {
    debug: (event, data) => emit('debug', event, data),
    info: (event, data) => emit('info', event, data),
    warn: (event, data) => emit('warn', event, data),
    error: (event, data) => emit('error', event, data),
  }
}
