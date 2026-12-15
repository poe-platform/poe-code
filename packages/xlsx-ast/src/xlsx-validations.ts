import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { parseA1, type ImportedValue, type Sheet } from "@poe-code/spreadsheet-ast";
import { metadataNode } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { gnode } from "./xlsx-metadata.js";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { excelGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { quoteFormulaString, serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";
import { visitFormula } from "@poe-code/spreadsheet-engine/formulas/rewriting";

/** Project constraints as sparse style patches; the exporter overlays existing formatting. */
export function xlsxValidationRegions(sheet: Sheet, context: CapabilityContext, charge: () => void): ImportedValue[] {
  const regions: ImportedValue[] = [];
  const unsupported = (detail: string): never => {
    throw new SsconvertError("unsupported-feature", `Unsupported XLSX data validation in '${sheet.name}': ${detail}`);
  };
  for (const record of sheet.unsupportedRecords ?? []) {
    charge();
    if (record.kind !== "dataValidations" && record.kind !== "extLst") continue;
    const node = metadataNode(record.data, charge);
    if (!node) continue;
    if (record.kind === "extLst") {
      if (node.children.some(ext => ext.children.some(child => child.name === "dataValidations"))) unsupported("extended validation");
      continue;
    }
    for (const key of Object.keys(node.attributes)) if (!["count", "disablePrompts"].includes(key)) unsupported(`container attribute '${key}'`);
    for (const rule of node.children) {
      charge();
      const a = rule.attributes;
      const type = a.type === "list" ? "IN_LIST" : a.type === "whole" ? "AS_INT" : unsupported(`type '${a.type ?? "none"}'`);
      const operators: Readonly<Record<string, string>> = { between: "BETWEEN", notBetween: "NOT_BETWEEN", equal: "EQUAL", notEqual: "NOT_EQUAL",
        lessThan: "LT", lessThanOrEqual: "LTE", greaterThan: "GT", greaterThanOrEqual: "GTE" };
      if (a.operator !== undefined && !Object.hasOwn(operators, a.operator)) unsupported(`operator '${a.operator}'`);
      for (const key of Object.keys(a)) if (!["type", "operator", "sqref", "allowBlank", "showDropDown", "showInputMessage", "showErrorMessage",
        "errorStyle", "errorTitle", "error", "promptTitle", "prompt", "imeMode"].includes(key)) unsupported(`attribute '${key}'`);
      if (a.imeMode !== undefined && a.imeMode !== "noControl") unsupported(`IME mode '${a.imeMode}'`);
      const flag = (value: string | undefined): boolean => {
        if (value !== undefined && !["0", "1", "false", "true"].includes(value)) unsupported(`boolean '${value}'`);
        return value === "1" || value === "true";
      };
      const errorStyle = a.errorStyle ?? "stop";
      if (!["stop", "warning", "information"].includes(errorStyle)) unsupported(`error style '${errorStyle}'`);
      const expressions: ImportedValue[] = [];
      const seen = new Set<string>();
      for (const expr of rule.children) {
        charge();
        if (!["formula1", "formula2"].includes(expr.name) || seen.has(expr.name) || expr.children.length) unsupported(`formula element '${expr.name}'`);
        seen.add(expr.name);
        const text = decodeXlsxString(expr.text);
        const parsed = parseExpression(text.startsWith("=") ? text : "=" + text, { grammar: excelGrammar,
          position: { sheet: sheet.id, row: 0, column: 0 }, signal: context.signal,
          maximumDepth: context.limits.formulaDepth, maximumLength: context.limits.inputBytes, maximumNodes: context.limits.workbookNodes ?? Infinity });
        if (!parsed.ok) return unsupported(`formula '${expr.name}'`);
        // Relative references need rebasing when styles split a validation range.
        // Diagnose them until that representation is supported rather than changing the constraint.
        visitFormula(parsed.document.root, node => {
          charge();
          if (node.kind === "reference" && [node.first, node.last].some(ref => ref && (ref.row?.relative || ref.column?.relative))) unsupported("relative formula reference");
        });
        const root = parsed.document.root;
        const serialized = serializeExpression(parsed.document, gnumericGrammar, false, true);
        const expression = type === "IN_LIST" && expr.name === "formula1" && root.kind === "literal" && root.value.kind === "string"
          ? "{" + root.value.value.split(",").map(value => quoteFormulaString(value, '"', gnumericGrammar)).join(";") + "}"
          : serialized.startsWith("=") ? serialized.slice(1) : serialized;
        expressions.push(gnode(expr.name === "formula1" ? "Expression0" : "Expression1", {}, [], expression));
      }
      if (!seen.has("formula1") || type === "AS_INT" && [undefined, "between", "notBetween"].includes(a.operator) && !seen.has("formula2")) unsupported("missing formula");
      const validation = {
        Type: "GNM_VALIDATION_TYPE_" + type, Operator: "GNM_VALIDATION_OP_" + (type === "IN_LIST" ? "NONE" : operators[a.operator ?? "between"]!),
        Style: "GNM_VALIDATION_STYLE_" + (flag(a.showErrorMessage) ? errorStyle === "information" ? "INFO" : errorStyle.toUpperCase() : "NONE"),
        AllowBlank: Number(flag(a.allowBlank)), UseDropdown: Number(!flag(a.showDropDown)),
        ...(a.errorTitle === undefined ? {} : { Title: decodeXlsxString(a.errorTitle) }), ...(a.error === undefined ? {} : { Message: decodeXlsxString(a.error) })
      };
      // XLSX can retain disabled messages and their style. Native Gnumeric has
      // no independent flags for these; keep them as ignorable annotations.
      const annotations = { ShowErrorMessage: Number(flag(a.showErrorMessage)),
        ShowInputMessage: Number(!flag(node.attributes.disablePrompts) && flag(a.showInputMessage)), ErrorStyle: errorStyle };
      const style: ImportedValue[] = [{ name: "Validation", namespace: "http://www.gnumeric.org/v10.dtd", text: "", children: expressions,
        attributes: [...Object.entries(validation).map(([name, value]) => ({ name, namespace: "", value: String(value) })),
          ...Object.entries(annotations).map(([name, value]) => ({ name, namespace: "urn:poe-code:ssconvert:validation:1", value: String(value) }))] }];
      if (a.promptTitle !== undefined || a.prompt !== undefined) style.push(gnode("InputMessage", {
        ...(a.promptTitle === undefined ? {} : { Title: decodeXlsxString(a.promptTitle) }), ...(a.prompt === undefined ? {} : { Message: decodeXlsxString(a.prompt) }) }));
      const refs = (a.sqref ?? "").split(" ").filter(Boolean);
      if (!refs.length) unsupported("missing range");
      for (const ref of refs) {
        charge();
        const parts = ref.split(":");
        let first: ReturnType<typeof parseA1>, last: ReturnType<typeof parseA1>;
        try { first = parseA1(parts[0]!); last = parseA1(parts[1] ?? parts[0]!); }
        catch { return unsupported(`range '${ref}'`); }
        if (parts.length > 2 || first.row > last.row || first.column > last.column || last.row >= 1048576 || last.column >= 16384) unsupported(`range '${ref}'`);
        regions.push(gnode("StyleRegion", { startRow: first.row, startCol: first.column, endRow: last.row, endCol: last.column }, [gnode("Style", {}, style)]));
      }
    }
  }
  return regions;
}
