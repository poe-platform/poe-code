export const mikeLimits = Object.freeze({
  maxInputBytes: Infinity, maxDocumentBytes: Infinity,
  maxScalarBytes: Infinity, maxNodes: Infinity, maxParserNodes: Infinity,
  maxDepth: Infinity, maxExpressionDepth: Infinity, maxExpressionBytes: Infinity, maxAliases: Infinity, maxDocuments: Infinity,
  maxOutputBytes: Infinity, maxSteps: Infinity,
});
export type MikeLimits = { readonly [Key in keyof typeof mikeLimits]: number };

export function limitsFor(options: Partial<MikeLimits> = {}): MikeLimits {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new TypeError("invalid yq limits");
  const limits: { -readonly [Key in keyof MikeLimits]: number } = { ...mikeLimits };
  for (const [name, value] of Object.entries(options)) {
    if (Object.hasOwn(limits, name) && value === undefined) continue;
    if (!Object.hasOwn(limits, name) || value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new TypeError(`invalid yq limit: ${name}`);
    }
    limits[name as keyof MikeLimits] = value;
  }
  return Object.freeze(limits);
}
