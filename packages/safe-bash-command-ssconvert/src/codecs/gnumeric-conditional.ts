import type { XmlElement } from "@poe-code/safe-fs/xml";
import { SsconvertError, type CapabilityContext } from "../contracts.js";
import type { Sheet } from "../workbook.js";
import { parseExpression } from "../formulas/parser.js";
import { gnumericGrammar } from "../formulas/conventions.js";
import { rewriteReferences } from "../formulas/rewriting.js";
import { applyGnumericStyle } from "./gnumeric-style-regions.js";

export { xlsxConditionalRegions } from "@poe-code/xlsx-ast/xlsx-conditional";

const annotation = "urn:poe-code:ssconvert:conditional:1";

/** Conditional rules accumulate on intersections; ordinary formatting remains a sparse patch. */
export function mergeConditionalStyles(previous: XmlElement, patch: XmlElement, charge: () => void): XmlElement {
  const isCondition = (n: XmlElement) => n.localName === "Condition" && n.namespace === patch.namespace;
  const conditions = [...previous.children.filter(isCondition), ...patch.children.filter(isCondition)];
  const style = applyGnumericStyle({ ...previous, children: previous.children.filter(n => !isCondition(n)) },
    { ...patch, children: patch.children.filter(n => !isCondition(n)) }, charge);
  conditions.sort((a, b) => { charge(); return Number(a.attributes.find(a => a.localName === "Priority")?.value ?? 0) - Number(b.attributes.find(a => a.localName === "Priority")?.value ?? 0); });
  const children = [...style.children, ...conditions];
  return { ...style, children, content: children };
}

/** Splitting style regions must move relative formulas with their new top-left cell. */
export function rebaseConditionalRegion(region: XmlElement, sheet: Sheet, context: CapabilityContext, charge: () => void): XmlElement {
  const position = { sheet: sheet.id, row: Number(region.attributes.find(a => a.localName === "startRow")?.value),
    column: Number(region.attributes.find(a => a.localName === "startCol")?.value) };
  const children = region.children.map(style => {
    const children = style.children.map(condition => {
      charge();
      const anchor = (name: string) => condition.attributes.find(a => a.namespace === annotation && a.localName === name)?.value;
      if (condition.localName !== "Condition" || anchor("AnchorRow") === undefined) return condition;
      const children = condition.children.map(expr => {
        if (expr.localName !== "Expression0" && expr.localName !== "Expression1") return expr;
        const parsed = parseExpression("=" + expr.text, { grammar: gnumericGrammar,
          position: { sheet: sheet.id, row: Number(anchor("AnchorRow")), column: Number(anchor("AnchorColumn")) }, signal: context.signal,
          maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
        if (!parsed.ok) throw new SsconvertError("unsupported-feature", "Unsupported conditional formula relocation");
        const text = rewriteReferences(parsed.document, { position, translation: "copy", signal: context.signal }).slice(1);
        return { ...expr, text, content: [{ kind: "text" as const, text }] };
      });
      return { ...condition, children, content: children, attributes: condition.attributes.filter(a => a.namespace !== annotation || !["AnchorRow", "AnchorColumn"].includes(a.localName)) };
    });
    return { ...style, children, content: children };
  });
  return { ...region, children, content: children };
}
