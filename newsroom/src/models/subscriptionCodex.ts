import { request } from 'node:http'
import type {
  ModelRunner,
  StructuredModelRequest,
  StructuredModelResult,
} from './provider.js'

export const ASTRA = 'gpt-6.3-astra'
export const ASTRA_EFFORT = 'medium'

// The bridge returns 502 when extraction fails, including its CLI deadline.
// Never attach the response body or the source record to this error.
export class SubscriptionExtractionError extends Error {
  constructor() {
    super('Codex subscription request failed (502)')
  }
}

// The writer only sees this socket. Codex and its ChatGPT login stay on the Dell.
export class SubscriptionCodexRunner implements ModelRunner {
  readonly model = ASTRA
  readonly provider = 'openai'
  readonly providerFamily = 'openai' as const
  private readonly socketPath: string

  constructor(socketPath: string) {
    this.socketPath = socketPath
  }

  private call(input?: StructuredModelRequest): Promise<string> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: this.socketPath,
          path: input ? '/extract' : '/ready',
          method: input ? 'POST' : 'GET',
          agent: false,
          timeout: 190_000,
        },
        (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk: string) => {
            body += chunk
          })
          response.on('error', reject)
          response.on('end', () => {
            if (input && response.statusCode === 502) {
              reject(new SubscriptionExtractionError())
            } else if (response.statusCode !== 200) {
              reject(
                new Error(
                  'Codex subscription request failed (' +
                    response.statusCode +
                    ')',
                ),
              )
            } else {
              resolve(body)
            }
          })
        },
      )
      req.on('error', reject)
      req.on('timeout', () => req.destroy(new Error('Codex request timed out')))
      req.end(input ? JSON.stringify(input) : undefined)
    })
  }

  async verifyRuntimeReady() {
    const detail = await this.call()
    return { ready: detail === ASTRA + ' ' + ASTRA_EFFORT, detail }
  }

  async runStructured<T>(
    input: StructuredModelRequest,
  ): Promise<StructuredModelResult<T>> {
    const rawText = await this.call(input)
    return {
      data: JSON.parse(rawText) as T,
      model: this.model,
      provider: this.provider,
      providerFamily: this.providerFamily,
      rawText,
    }
  }
}
