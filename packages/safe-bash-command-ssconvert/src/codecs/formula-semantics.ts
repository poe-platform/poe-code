export * from "@poe-code/spreadsheet-format-xlsx/formula-semantics";
import { nativeOpenFormula as convertOpenFormula } from "@poe-code/spreadsheet-format-xlsx/formula-semantics";
import type { CapabilityContext } from "../contracts.js";
import type { ParsePosition } from "../formulas/ast.js";
import { parseExpression } from "../formulas/parser.js";
import { visitFormula } from "../formulas/rewriting.js";

// These internal Excel implementations have ordinary Gnumeric/SYLK names.
// Keep the mapping at export: internal formulas must retain Excel semantics.
export const gnumericFunctionNames: Readonly<Record<string, string>> = Object.freeze({
  "EXCEL.IF": "IF", "EXCEL.DATE": "DATE", "EXCEL.COUNT": "COUNT", "EXCEL.IFERROR": "IFERROR"
});

export function nativeOpenFormula(source: string, position: ParsePosition, context: CapabilityContext, arrayStringLiterals = false): string {
  const text = convertOpenFormula(source, position, context, arrayStringLiterals);
  if (!text.toUpperCase().includes("EXCEL.")) return text;
  const parsed = parseExpression(text, { position, arrayStringLiterals, signal: context.signal,
    maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.workbookTextBytes ?? context.limits.outputBytes,
    maximumNodes: context.limits.workbookNodes ?? Infinity });
  if (!parsed.ok) return text;
  let offset = 0;
  const parts: string[] = [];
  // Preorder visits call names in source order. Copy every other byte unchanged,
  // including whitespace, quoted text, custom functions and reference spelling.
  visitFormula(parsed.document.root, node => {
    context.signal.throwIfAborted();
    if (node.kind !== "call") return;
    const name = gnumericFunctionNames[node.name];
    if (name === undefined) return;
    parts.push(text.slice(offset, node.start), name);
    offset = node.start + node.spelling.length;
  });
  parts.push(text.slice(offset));
  return parts.join("");
}
