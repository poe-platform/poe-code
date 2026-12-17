import { inspectSchema, textGetSchema } from "./command-schema.js";

export const equationsUsage =
  "Usage: pptx equations list|get INPUT [--slide N --shape NAME | --select TOKEN] [--json]\n" +
  "       pptx equations add|set INPUT --file PATH --slide N --shape NAME [output]\n" +
  "       pptx equations remove INPUT --slide N --shape NAME [output]\n" +
  "Output: --output PATH | --in-place | --dry-run; --force requires --output.\n" +
  "Scope: slides. Add/set accepts validated OMML; remove deletes one selected equation.\n" +
  "Insertion accepts literal runs, fractions and sub/superscripts; other structures are inventory-only.\n" +
  "Locations select containing shapes; paragraph/equation ordinals are informational.\n" +
  "Get/set/remove require exactly one equation in the selected shape.\n" +
  "Set rejects nonempty cached fallbacks; remove deletes the equation and its fallback.\n" +
  "Unselected equations are preserved. No rendering or evaluation.\n";
const record = {
  type: "object",
  additionalProperties: false,
  required: ["location", "paragraph", "equation", "coordinateSystem", "omml", "text", "supported"],
  properties: {
    location: textGetSchema.result.properties.data.oneOf[1]!.properties!.segments.items.properties.location,
    paragraph: { type: "integer", minimum: 0 },
    equation: { type: "integer", minimum: 0 },
    coordinateSystem: { const: "zero-based" },
    omml: { type: "string" },
    text: { type: "string" },
    supported: { type: "boolean" }
  }
};
export const equationSchemas = Object.fromEntries(["list", "get", "add", "set", "remove"].map(action => {
  const mutation = ["add", "set", "remove"].includes(action);
  const authored = action === "add" || action === "set";
  return [`equations.${action}`, {
    description: equationsUsage,
    input: inspectSchema.input,
    options: {
      ...textGetSchema.options,
      properties: {
        ...textGetSchema.options.properties,
        scope: { const: "slides" },
        ...(mutation ? {
          ...(authored ? { file: { type: "string", minLength: 1 } } : {}),
          output: { type: "string", minLength: 1 },
          inPlace: { type: "boolean" }, force: { type: "boolean" }, dryRun: { type: "boolean" }
        } : {})
      },
      ...(authored ? { required: ["file"] } : {}),
      allOf: [
        ...textGetSchema.options.allOf,
        { if: { required: ["shape"] }, then: { required: ["slide"] } },
        ...(mutation ? [
          { anyOf: [{ required: ["select"] }, { required: ["shape"] }] },
          { anyOf: [{ required: ["output"] }, { required: ["inPlace"], properties: { inPlace: { const: true } } }, { required: ["dryRun"], properties: { dryRun: { const: true } } }] },
          { not: { required: ["output", "inPlace"], properties: { inPlace: { const: true } } } },
          { if: { required: ["force"], properties: { force: { const: true } } }, then: { required: ["output"] } },
          { if: { required: ["output", "json"], properties: { output: { const: "-" }, json: { const: true } } }, then: { required: ["dryRun"], properties: { dryRun: { const: true } } } }
        ] : [])
      ]
    },
    result: {
      ...textGetSchema.result,
      properties: {
        ...textGetSchema.result.properties,
        operation: { const: `equations.${action}` },
        affected: mutation ? { type: "integer", minimum: 0, maximum: 1 } : { const: 0 },
        data: { oneOf: [{ type: "null" }, mutation ? {
          type: "object", additionalProperties: false, required: ["dryRun"], properties: { dryRun: { type: "boolean" } }
        } : {
          type: "object", additionalProperties: false, required: ["equations"], properties: { equations: { type: "array", items: record } }
        }] }
      }
    }
  }];
}));
