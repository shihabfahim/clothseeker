import type { JsonSchema } from "./gemini";

// The planner's answer shapes are written once, in Gemini's OpenAPI subset (gemini.ts). Local models are
// held to the same shapes by llama.cpp's grammar, which takes standard JSON Schema: this turns one into
// the other.

const TYPES: Record<string, string> = { OBJECT: "object", ARRAY: "array", STRING: "string", NUMBER: "number", INTEGER: "integer", BOOLEAN: "boolean" };

/** Free text is cut at this length: a small model that starts rambling is stopped by the grammar. */
const MAX_STRING = 240;

function isSchema(value: unknown): value is JsonSchema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const nullable = (schema: JsonSchema): JsonSchema => ({ anyOf: [schema, { type: "null" }] });

/**
 * Standard JSON Schema for a Gemini-subset schema, written for a grammar:
 * - properties come in `propertyOrdering` (the grammar writes them in that order, so a summary that comes
 *   last describes what was actually written). llama.cpp's grammar writes required properties before
 *   optional ones, so a property stays required only while every one before it is too; the rest may be
 *   left out. (Forcing every property made models fill in a decoration or fabric nobody asked for
 *   rather than write null.) Nullable ones may also be null;
 * - nothing but the listed properties is allowed;
 * - free text has a length limit, and whole-number ranges (0–1000 coordinates) are integers.
 * Pass the answer through `stripNulls`, so "null" means "left out" as it does for Gemini.
 */
export function toJsonSchema(schema: JsonSchema): JsonSchema {
  const type = typeof schema.type === "string" ? (TYPES[schema.type] ?? schema.type.toLowerCase()) : "string";
  let out: JsonSchema;
  if (type === "object") {
    const properties = isSchema(schema.properties) ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === "string") : []);
    const order = Array.isArray(schema.propertyOrdering) ? schema.propertyOrdering.filter((k): k is string => typeof k === "string") : [];
    const keys = [...order.filter((k) => k in properties), ...Object.keys(properties).filter((k) => !order.includes(k))];
    const converted: Record<string, JsonSchema> = {};
    const stillRequired: string[] = [];
    let prefix = true;
    for (const key of keys) {
      const property = properties[key];
      if (!isSchema(property)) continue;
      converted[key] = toJsonSchema(property);
      prefix &&= required.has(key);
      if (prefix) stillRequired.push(key);
    }
    out = { type: "object", properties: converted, required: stillRequired, additionalProperties: false };
  } else if (type === "array") {
    out = { type: "array", items: isSchema(schema.items) ? toJsonSchema(schema.items) : {} };
    for (const key of ["minItems", "maxItems"] as const) if (typeof schema[key] === "number") out[key] = schema[key];
  } else if (type === "string") {
    out = Array.isArray(schema.enum) ? { type: "string", enum: schema.enum } : { type: "string", maxLength: MAX_STRING };
  } else if (type === "number" || type === "integer") {
    const { minimum, maximum } = schema;
    const whole = typeof minimum === "number" && typeof maximum === "number" && Number.isInteger(minimum) && Number.isInteger(maximum);
    out = whole ? { type: "integer", minimum, maximum } : { type };
  } else {
    out = { type };
  }
  return schema.nullable === true ? nullable(out) : out;
}

/** The value without its null properties, at any depth (null items of arrays are dropped too). */
export function stripNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter((item) => item !== null).map(stripNulls);
  if (!isSchema(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) if (inner !== null) out[key] = stripNulls(inner);
  return out;
}

/**
 * The answer's shape for the model to read: property names, types, which ones it may leave out, and their
 * descriptions, without the value lists (the grammar holds it to those; `allowed` in the request names
 * them). A local model is held to the shape by the grammar but never sees it otherwise, so without this it
 * doesn't know an optional property (a part's pattern, say) exists. Compact, to keep the prompt short.
 */
export function describeShape(schema: JsonSchema): string {
  const outline = (node: JsonSchema): unknown => {
    const type = typeof node.type === "string" ? (TYPES[node.type] ?? node.type.toLowerCase()) : "string";
    const note = typeof node.description === "string" ? ` (${node.description})` : "";
    if (type === "object") {
      const properties = isSchema(node.properties) ? node.properties : {};
      const required = new Set(Array.isArray(node.required) ? node.required : []);
      const order = Array.isArray(node.propertyOrdering) ? node.propertyOrdering.filter((k): k is string => typeof k === "string") : [];
      const keys = [...order.filter((k) => k in properties), ...Object.keys(properties).filter((k) => !order.includes(k))];
      return Object.fromEntries(
        keys.flatMap((key) => {
          const property = properties[key];
          return isSchema(property) ? [[required.has(key) ? key : `${key}?`, outline(property)]] : [];
        }),
      );
    }
    if (type === "array") return [isSchema(node.items) ? outline(node.items) : "any"];
    if (Array.isArray(node.enum) && node.enum.length <= 4) return `${node.enum.join(" | ")}${note}`;
    return `${type}${Array.isArray(node.enum) ? " (an allowed id or value)" : ""}${note}`;
  };
  return JSON.stringify(outline(schema));
}
