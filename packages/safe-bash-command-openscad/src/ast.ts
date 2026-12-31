import { exportAst, parseScad, type AstOptions, type Expression, type ParseOptions, type ScadValue, type Statement } from "openscad-engine";

/** Typed SDK values become declarations before CLI and saved-preset overrides. */
export async function exportSyntax(source: string, definitions: string, defines: Readonly<Record<string, ScadValue>>, options: ParseOptions & AstOptions): Promise<string> {
  const location = { file: options.filename ?? "<input>", line: 1, column: 1, offset: 0 };
  let nodes = 0;
  function value(item: ScadValue, depth = 0): Expression {
    options.signal?.throwIfAborted();
    if (++nodes > (options.maxNodes ?? 1_000_000)) throw new RangeError("syntax node limit exceeded");
    if (depth > Math.min(options.maxDepth ?? 256, 256)) throw new RangeError("syntax depth limit exceeded");
    if (item === undefined || typeof item === "number" || typeof item === "string" || typeof item === "boolean") return { kind: "literal", value: item, location };
    if (Array.isArray(item)) return { kind: "vector", elements: Array.from(item, child => value(child, depth + 1)), location };
    if (item.kind === "range") return { kind: "range", start: value(item.start, depth + 1), step: value(item.step, depth + 1), end: value(item.end, depth + 1), location };
    if (item.kind === "object") {
      const entries: Expression[] = [];
      for (const [name, child] of item.members) entries.push({ kind: "vector", elements: [value(name, depth + 1), value(child, depth + 1)], location });
      return { kind: "invoke", callee: { kind: "identifier", name: "object", location }, arguments: [{ value: { kind: "vector", elements: entries, location } }], location };
    }
    throw new TypeError("AST export cannot serialize SDK function values");
  }
  const declarations: Statement[] = [];
  for (const name in defines) if (Object.hasOwn(defines, name)) declarations.push({ kind: "assignment", name, value: value(defines[name]), location });
  const sdk = await exportAst(declarations, options);
  return exportAst(parseScad(source + (sdk ? "\n" + sdk : "") + (definitions ? "\n" + definitions : ""), options), options);
}
