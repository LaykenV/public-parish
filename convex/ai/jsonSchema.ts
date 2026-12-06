import type { GenericValidator } from 'convex/values'

export type SchemaProvider = 'google' | 'openai'

export type JsonSchemaOptions = {
  provider: SchemaProvider
  // Keyed by path, such as "receipts[].videoBrief.beats".
  arrays?: Record<string, { minItems?: number; maxItems?: number }>
  integers?: Record<string, { minimum: number; maximum: number }>
  descriptions?: Record<string, string>
}

type JsonSchema = Record<string, unknown>

// Builds a strict response_format schema from the same Convex validator that
// parses the response, so the two cannot drift. Rules from live calls through
// the gateway on dev, December 2026:
// - google/gemini-4-neon ignores `const`, so single values use `enum`.
// - openai/gpt-6.1-terra corrupts the last item of an array whose minItems
//   equals maxItems, and hard-cuts strings at maxLength mid-word. So OpenAI
//   schemas never get minItems, and no schema gets string length keywords.
//   Code checks lengths and counts after parsing instead.
export function toStrictJsonSchema(
  validator: GenericValidator,
  options: JsonSchemaOptions,
): JsonSchema {
  return convert(validator, '', options)
}

function convert(
  validator: GenericValidator,
  path: string,
  options: JsonSchemaOptions,
): JsonSchema {
  const schema = convertKind(validator, path, options)
  const description = options.descriptions?.[path]
  return description === undefined ? schema : { ...schema, description }
}

function convertKind(
  validator: GenericValidator,
  path: string,
  options: JsonSchemaOptions,
): JsonSchema {
  switch (validator.kind) {
    case 'string':
      return { type: 'string' }
    case 'boolean':
      return { type: 'boolean' }
    case 'null':
      return { type: 'null' }
    case 'float64': {
      const integer = options.integers?.[path]
      return integer === undefined
        ? { type: 'number' }
        : { type: 'integer', ...integer }
    }
    case 'literal':
      return { type: typeof validator.value, enum: [validator.value] }
    case 'array': {
      const bounds = options.arrays?.[path] ?? {}
      return {
        type: 'array',
        items: convert(validator.element, `${path}[]`, options),
        ...(bounds.minItems !== undefined && options.provider !== 'openai'
          ? { minItems: bounds.minItems }
          : {}),
        ...(bounds.maxItems !== undefined ? { maxItems: bounds.maxItems } : {}),
      }
    }
    case 'object': {
      const properties: Record<string, JsonSchema> = {}
      for (const [key, field] of Object.entries(validator.fields)) {
        if (field.isOptional === 'optional') {
          throw new Error(
            `Strict schemas need every key. Make ${path}.${key} nullable instead of optional.`,
          )
        }
        properties[key] = convert(field, path ? `${path}.${key}` : key, options)
      }
      return {
        type: 'object',
        additionalProperties: false,
        required: Object.keys(properties),
        properties,
      }
    }
    case 'union': {
      const members = validator.members as GenericValidator[]
      if (members.every((member) => member.kind === 'literal')) {
        const values = members.map((member) => member.value as unknown)
        return { type: typeof values[0], enum: values }
      }
      return {
        anyOf: members.map((member) => convert(member, path, options)),
      }
    }
    default:
      throw new Error(
        `No strict JSON Schema mapping for a ${validator.kind} validator at ${path || 'the root'}.`,
      )
  }
}
