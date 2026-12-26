import { isUnicodeAlpha } from "../workbook/unicode-sheet-name.js";
import { gnumericGrammar } from "./conventions.js";
import { statisticsFunctionDescriptors } from "./statistics-function-descriptors.js";
import { statisticsQuantileExports } from "./statistics-export-names.js";
import type { FormulaDocument, FormulaGrammar, FormulaNode, ParsePosition, ReferenceEndpoint } from "./ast.js";
import { SsconvertError } from "../contracts.js";
import { dateFinanceFunctionDescriptors } from "./date-finance-function-descriptors.js";
import { numericFunctionDescriptors } from "./numeric-function-descriptors.js";

export function quoteFormulaString(value: string, quote: string, grammar: FormulaGrammar): string {
  if (grammar.stringEscape === "raw") return quote + value + quote;
  if (grammar.stringEscape === "double") return quote + value.split(quote).join(quote + quote) + quote;
  let text = quote;
  for (const c of value) text += c === quote || c === "\\" ? "\\" + c : c;
  return text + quote;
}

function workbookReference(name: string, grammar: FormulaGrammar): string {
  if (name.startsWith("'") || name.startsWith('"') || Array.from(name).some(c => "] \t\r\n".includes(c))) {
    const quote = grammar.stringEscape === "raw" && name.includes("'") ? '"' : "'";
    if (grammar.stringEscape === "raw" && name.includes(quote))
      throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: workbook reference quotes in target grammar");
    return "[" + quoteFormulaString(name, quote, grammar) + "]";
  }
  return "[" + name + "]";
}

// parse-util.c:std_sheet_name_quote, including Excel's leading-zero row quirk.
export function quoteNativeSheet(name: string): string {
  const chars = [...name];
  const asciiLetter = (c: string) => c >= "A" && c <= "Z" || c >= "a" && c <= "z";
  if (!chars[0] || !(isUnicodeAlpha(chars[0].codePointAt(0)!) || chars[0] === "_") ||
    chars.some(c => !(isUnicodeAlpha(c.codePointAt(0)!) || c >= "0" && c <= "9" || c === "." || c === "_")))
    return quoteFormulaString(name, "'", gnumericGrammar);
  let i = 0, column = 0;
  while (chars[i] && asciiLetter(chars[i]!)) {
    column = column * 26 + chars[i]!.toUpperCase().charCodeAt(0) - 64;
    i++;
  }
  const rowText = chars.slice(i).join("");
  if (column > 0 && column <= 16384 && rowText.length > 0 &&
    [...rowText].every(c => c >= "0" && c <= "9") && Number(rowText) > 0 && Number(rowText) <= 16777216)
    return quoteFormulaString(name, "'", gnumericGrammar);
  return name;
}

export function serializeReference(first: ReferenceEndpoint, last: ReferenceEndpoint | undefined, grammar: FormulaGrammar, position: ParsePosition): string {
  if (!(grammar.bracketReferences && grammar.absoluteSheetReferences) && (first.sheetRelative && (first.sheet || last?.sheet) || last?.sheet && last.sheetRelative))
    throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: relative sheet reference in target grammar");
  if (grammar.wholeAxisReferences === false && (!first.row || !first.column || last && (!last.row || !last.column)))
    throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: whole-axis formula reference in target grammar");
  if (!last && grammar.address === "a1" && (!first.row || !first.column)) last = first;
  const address = (ref: ReferenceEndpoint): string => {
    const axis = (kind: "row" | "column"): string => {
      const value = ref[kind]; if (!value) return "";
      if (grammar.address === "r1c1" && value.relative) return (kind === "row" ? "R" : "C") + (value.value === 0 ? "" : `[${value.value}]`);
      const coordinate = value.value + (value.relative ? position[kind] : 0);
      if (!Number.isSafeInteger(coordinate) || coordinate < 0) return "#REF!";
      if (grammar.address === "r1c1") return (kind === "row" ? "R" : "C") + (value.relative ? value.value === 0 ? "" : `[${value.value}]` : String(value.value + 1));
      let text = "";
      if (kind === "row") text = String(coordinate + (grammar.rowBase ?? 1));
      else { let n = coordinate + 1; while (n) { const digit = (n - 1) % 26; text = String.fromCharCode(65 + digit) + text; n = Math.floor((n - 1) / 26); } }
      return (value.relative ? "" : "$") + text;
    };
    const row = axis("row"), column = axis("column");
    if (row === "#REF!" || column === "#REF!") return "#REF!";
    return grammar.address === "r1c1" ? row + column : column + row;
  };
  const sheet = (name: string): string => {
    if (grammar.quoteSheetName) return grammar.quoteSheetName(name);
    // Calc rejects separately quoted simple Excel span endpoints on recalculation.
    if (grammar.id === "excel" && last?.sheet && last.sheet !== first.sheet && quoteNativeSheet(name) === name) return name;
    if (!grammar.unquotedSheets) return quoteFormulaString(name, "'", grammar);
    if (!name || Array.from(name).some(c => !(c >= "A" && c <= "Z" || c >= "a" && c <= "z" || c >= "0" && c <= "9")))
      throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: unquoted formula sheet name");
    return name;
  };
  const external = first.workbook === undefined ? "" : grammar.bracketReferences ? sheet(first.workbook) + "#" : workbookReference(first.workbook, grammar);
  if (grammar.bracketReferences) {
    if (address(first) === "#REF!" || last && address(last) === "#REF!") return "[#REF!]";
    const endpoint = (ref: ReferenceEndpoint) => (ref.sheet ? (ref.sheetRelative ? "" : "$") + sheet(ref.sheet) : "") + "." + address(ref);
    return "[" + external + endpoint(first) + (last ? ":" + endpoint(last) : "") + "]";
  }
  if (grammar.qualifiedRangeEndpoints) {
    const endpoint = (ref: ReferenceEndpoint) => (ref.sheet ? sheet(ref.sheet) + grammar.sheetSeparator : "") + address(ref);
    return external + endpoint(first) + (last ? (grammar.rangeSeparator ?? ":") + endpoint(last) : "");
  }
  const span = last?.sheet && last.sheet !== first.sheet ? sheet(first.sheet ?? position.sheet) + ":" + sheet(last.sheet) + grammar.sheetSeparator :
    first.sheet ? sheet(first.sheet) + grammar.sheetSeparator : "";
  const a = address(first), b = last ? address(last) : undefined;
  if (a === "#REF!" || b === "#REF!") return external + span + "#REF!";
  // Native A1 keeps both whole-axis endpoints, but collapses a single cell.
  const repeatSingle = grammar.address !== "r1c1" &&
    (grammar.id !== "gnumeric" || first.row === undefined || first.column === undefined);
  return external + span + a + (last && (a !== b || repeatSingle && last.sheet === first.sheet) ? ":" + b : "");
}

export function serializeLabelReference(node: Extract<FormulaNode, { kind: "reference" }>, grammar: FormulaGrammar, position: ParsePosition): string {
  if (!node.label || grammar.id !== "gnumeric" && !grammar.internalLabels)
    throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: live label reference in target grammar");
  const address = serializeReference(node.first, node.last, grammar, position);
  if (address.endsWith("#REF!") || address === "[#REF!]") return "#REF!";
  if (node.label.kind === "radical") {
    const data = node.label.data ? serializeReference(node.label.data.first, node.label.data.last, grammar, position) : "#REF!";
    const labels = node.label.preceding?.map(ref => serializeReference(ref.first, undefined, grammar, position));
    if (labels?.some(value => value.endsWith("#REF!") || value === "[#REF!]")) return "#REF!";
    return "@range" + (node.label.dataClass === "reference" ? "" : "." + node.label.dataClass) +
      (labels ? ".multi" : node.label.quoted ? ".quoted" : "") + ":" +
      (labels ? "{" + [...labels, address].join(";") + "}" : address) + "->" + (data.endsWith("#REF!") || data === "[#REF!]" ? "#REF!" : data);
  }
  return "@" + node.label.axis + (node.label.referenceClass === "value" ? ".value" : "") + (node.label.semantics === "openformula" ? ".odf" : "") + (node.label.quoted ? ".quoted" : "") + ":" + address;
}

/** Serialize the tree, retaining explicit grouping even across different precedences. */
export function serializeExpression(document: FormulaDocument, grammar = document.grammar, preserveSource = true, canonical = false,
  options: { readonly relativeSheets?: "preserve" | "fixed";
    /** Target-specific numeric constant and function spellings. */
    readonly numberLiteral?: (value: number) => string;
    readonly functionName?: (name: string, spelling: string) => string;
    /** Optional plain-reference spelling for workbook-aware display output. */
    readonly reference?: (node: Extract<FormulaNode, { kind: "reference" }>) => string;
    /** Package-specific external-link spellings, after link identity registration. */
    readonly externalReference?: (node: Extract<FormulaNode, { kind: "reference" }>) => string;
    readonly externalName?: (node: Extract<FormulaNode, { kind: "name" }>) => string;
    /** Native label spelling, resolved and identity-checked by the workbook exporter. */
    readonly quotedLabel?: (node: Extract<FormulaNode, { kind: "reference" }>) => string } = {}): string {
  if (preserveSource && grammar === document.grammar && options.relativeSheets !== "fixed") return document.source;
  const pending = [document.root];
  let labels = false;
  while (pending.length) {
    const node = pending.pop()!;
    if (node.kind === "reference" && node.label) { labels = true; break; }
    if (node.kind === "unary" || node.kind === "parentheses") pending.push(node.child);
    else if (node.kind === "binary") pending.push(node.left, node.right);
    else if (node.kind === "invoke") pending.push(node.callee, ...node.args);
    else if (node.kind === "call") for (const child of node.args) pending.push(child);
    else if (node.kind === "array") for (const row of node.rows) for (const child of row) pending.push(child);
  }
  // Extra grouping changes Calc label scalar selection. Preserve the parsed
  // grouping and associativity when emitting this canonical reference syntax.
  const position = { ...document.position, sheet: document.sheetNames?.[document.position.sheet] ?? document.position.sheet };
  function emit(value: FormulaNode, parentPrecedence = -1): string {
    if (value.kind === "literal" && value.value.kind === "error" && !grammar.quotedErrors && !["#NAME?", "#REF!", "#VALUE!", "#NUM!", "#DIV/0!", "#N/A", "#NULL!"].includes(value.value.value))
      throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: custom formula error in target grammar");
    switch (value.kind) {
      case "literal": return value.value.kind === "blank" ? "" : value.value.kind === "string" ? quoteFormulaString(value.value.value, '"', grammar) :
        value.value.kind === "error" && grammar.quotedErrors && !["#NAME?", "#REF!", "#VALUE!", "#NUM!", "#DIV/0!", "#N/A", "#NULL!"].includes(value.value.value) ? "#" + quoteFormulaString(value.value.value, '"', grammar) :
        value.value.kind === "boolean" ? (value.value.value ? "TRUE" : "FALSE") + (grammar.booleanFunctions ? "()" : "") : value.value.kind === "number" && options.numberLiteral ? options.numberLiteral(value.value.value) : String(value.value.value);
      case "omitted": return "";
      case "table-column": {
        if (grammar.id !== "excel" && grammar.id !== "gnumeric")
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: table column reference in target grammar");
        const [column, lastColumn] = [value.column, value.lastColumn].map(name => name === undefined ? undefined :
          [...name].map(character => "[]#'@".includes(character) ? "'" + character : character).join(""));
        const selectors = (value.currentRow ? ["#This Row"] : value.sections ?? []).map(section =>
          "[" + ({ "#HEADERS": "#Headers", "#DATA": "#Data", "#TOTALS": "#Totals", "#ALL": "#All" }[section] ?? section) + "]");
        if (column !== undefined) selectors.push("[" + column + "]" + (lastColumn === undefined ? "" : ":[" + lastColumn + "]"));
        return value.table + (selectors.length === 1 && lastColumn === undefined ? selectors[0] : "[" + selectors.join(",") + "]");
      }
      case "reference": return value.first.workbook !== undefined && value.first.workbook !== "" && !value.label && options.externalReference ? options.externalReference(value) : value.label ? grammar.quotedLabels === "openformula" && options.quotedLabel
        ? quoteFormulaString(options.quotedLabel(value), "'", grammar) : serializeLabelReference(value, grammar, position) : options.reference ? options.reference(value) : serializeReference(
        options.relativeSheets === "fixed" ? { ...value.first, sheetRelative: false } : value.first,
        options.relativeSheets === "fixed" && value.last ? { ...value.last, sheetRelative: false } : value.last, grammar, position);
      case "name": {
        if (value.relocation) {
          if (grammar.id !== "gnumeric" && !grammar.internalNames)
            throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: live name relocation in target grammar");
          const { relative, row, column, sheet } = value.relocation;
          const mapping = value.relocation.sheetMapping ? ".sheets[" + Object.entries(value.relocation.sheetMapping).map(([from, to]) =>
            quoteFormulaString(from, '"', grammar) + "," + (to === null ? "null" : quoteFormulaString(to, '"', grammar))).join(",") + "]" : "";
          return `@name.${relative ? "relative" : "absolute"}${value.relocation.sheetRelative === false ? ".fixed-sheet" : ""}[${row},${column},${sheet}]${mapping}:` + quoteFormulaString(value.name, '"', grammar);
        }
        if (grammar.qualifiedNames === false && (value.sheet !== undefined || value.workbook !== undefined))
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: qualified formula name in target grammar");
        if (value.workbook === "" && grammar.bracketReferences && value.sheet === undefined)
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: global formula name in target grammar");
        if (value.workbook !== undefined && value.workbook !== "" && options.externalName) return options.externalName(value);
        // Imported Excel names need a lossless internal spelling without
        // relaxing native names or binding an unqualified name to a scope.
        const nativeName = value.name.toUpperCase().startsWith("_XLPM.") ? value.name.slice(6) : value.name;
        if (grammar.id === "gnumeric" && value.sheet === undefined && value.workbook === undefined && nativeName.includes("."))
          return "@name:" + quoteFormulaString(value.name, '"', grammar);
        const external = value.workbook === undefined || value.workbook === "" && value.sheet !== undefined ? "" : value.workbook === "" ? "[]" : grammar.bracketReferences ? quoteFormulaString(value.workbook, "'", grammar) + "#" : grammar.stringEscape === "raw" ? workbookReference(value.workbook, grammar) : "[" + quoteFormulaString(value.workbook, "'", grammar) + "]";
        const text = external + (value.sheet ? (grammar.quoteSheetName?.(value.sheet) ?? quoteFormulaString(value.sheet, "'", grammar)) + grammar.sheetSeparator : "") + value.name;
        return grammar.bracketReferences && value.workbook !== undefined && value.workbook !== "" ? "[" + text + "]" : text;
      }
      case "parentheses": return "(" + emit(value.child) + ")";
      case "unary": {
        if (!canonical && !labels) return value.op === "%" ? "(" + emit(value.child) + ")%" : value.op + "(" + emit(value.child) + ")";
        const precedence = value.op === "%" ? 6 : 7;
        const text = value.op === "%" ? emit(value.child, precedence) + "%" : value.op + emit(value.child, precedence);
        return (labels ? precedence < parentPrecedence : precedence <= parentPrecedence) ? "(" + text + ")" : text;
      }
      case "binary": {
        if (value.op === "EXCEL.^") {
          if (grammar.excelNumericHandlers) return emit({ ...value, op: "^" }, parentPrecedence);
          return "EXCEL.POW(" + emit(value.left) + grammar.arguments + emit(value.right) + ")";
        }
        if (value.op === "label-intersection" && grammar.id !== "gnumeric" && !grammar.internalLabels && !(grammar.quotedLabels === "openformula" && options.quotedLabel &&
          value.left.kind === "reference" && value.left.label && value.right.kind === "reference" && value.right.label))
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: automatic label intersection in target grammar");
        if (value.op === "intersection" && !grammar.intersection)
          throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: formula intersection in target grammar");
        const operator = value.op === "union" ? grammar.union : value.op === "intersection" ? grammar.intersection : value.op === "label-intersection" ? "!!" : value.op === ":" ? grammar.rangeSeparator ?? ":" : value.op;
        if (!canonical && !labels) return "(" + emit(value.left) + operator + emit(value.right) + ")";
        const precedence = ["=", "<>", "<", ">", "<=", ">="].includes(value.op) ? 1 : value.op === "&" ? 2 : ["+", "-"].includes(value.op) ? 3 : ["*", "/"].includes(value.op) ? 4 : value.op === "^" ? 5 : value.op === "union" ? 8 : value.op === "intersection" ? 9 : value.op === "label-intersection" ? 11 : 10;
        let left = emit(value.left, value.op === "^" ? precedence : precedence - 1);
        if (!labels && value.op === "^" && (left.startsWith("-") || left.startsWith("+"))) left = "(" + left + ")";
        const text = left + operator + emit(value.right, labels && value.op === "^" && !grammar.leftAssociativePower ? precedence - 1 : precedence);
        return precedence <= parentPrecedence ? "(" + text + ")" : text;
      }
      case "array": return "{" + value.rows.map(row => row.map(child => child.kind === "unary" && child.child.kind === "literal" && child.child.value.kind === "number" ? child.op + (options.numberLiteral?.(child.child.value.value) ?? String(child.child.value.value)) : emit(child)).join(grammar.arrayColumn)).join(grammar.arrayRow) + "}";
      case "invoke": return emit(value.callee) + "(" + value.args.map(child => emit(child)).join(grammar.arguments) + ")";
      // Unknown function spelling is data and survives conversion without execution.
      case "call": {
        if (grammar.id === "odf" && value.args.length === 2 && ["R.DCHISQ","R.PCHISQ","R.QCHISQ"].includes(value.name))
          return (value.name === "R.QCHISQ" ? "CHISQINV" : "CHISQDIST") + "(" + value.args.map(child=>emit(child)).join(grammar.arguments) + (value.name === "R.DCHISQ" ? ";FALSE()" : "") + ")";
        if (grammar.id === "odf" && value.name === "EASTERSUNDAY" && value.args.length === 1) return "EASTERSUNDAY(" + emit(value.args[0]!) + ")";
        if (grammar.excelNumericHandlers) {
          // Native omitted style means A1; Excel needs an explicit TRUE to retain it.
          if (value.name === "INDIRECT" && value.args.length === 2 && value.args[1]!.kind === "omitted")
            return "INDIRECT(" + emit(value.args[0]!) + grammar.arguments + "TRUE)";
          const quantile = statisticsQuantileExports[value.name];
          if (quantile && value.args.length > quantile.parameters && value.args.length <= quantile.parameters + 3) {
            const n = quantile.parameters;
            const constant = (node: FormulaNode | undefined, fallback: boolean): boolean | undefined => node === undefined ? fallback : node.kind === "literal" && (node.value.kind === "number" || node.value.kind === "boolean") ? Boolean(node.value.value) : undefined;
            const lower = constant(value.args[n + 1],true), log = constant(value.args[n + 2],false);
            const call = (lower: boolean, log: boolean): string => {
              const right = !lower && quantile.rightName !== undefined;
              const probability = (!lower && !right ? "1-" : "") + (log ? "exp(" + emit(value.args[0]!) + ")" : emit(value.args[0]!));
              const args = value.args.slice(1,n + 1).map(child => emit(child));
              args.splice(quantile.probabilityIndex,0,probability);
              return (right ? quantile.rightName : quantile.name) + "(" + args.join(grammar.arguments) + ")";
            };
            const logarithmic = (tail: boolean) => log === undefined ? "if(" + emit(value.args[n + 2]!) + "," + call(tail,true) + "," + call(tail,false) + ")" : call(tail,log);
            return lower === undefined ? "if(" + emit(value.args[n + 1]!) + "," + logarithmic(true) + "," + logarithmic(false) + ")" : logarithmic(lower);
          }
          if (value.name === "HYPGEOMDIST" && value.args.length !== 5) return "_xlfn.HYPGEOM.DIST(" + value.args.map(child => emit(child)).concat("FALSE").join(grammar.arguments) + ")";

          if (value.name === "FLOOR" && value.args.length === 1) return "ROUNDDOWN(" + emit(value.args[0]!) + grammar.arguments + "0)";
          if (value.name === "ERF" && value.args.length !== 1) return "ERF(" + value.args.map(child => emit(child)).join(grammar.arguments) + ")";
        }
        if (grammar.odfRoundingArguments && (value.name === "FLOOR" || value.name === "CEILING")) {
          // Released writer's zero-argument handler emits this malformed spelling.
          if (!value.args.length) return value.name.toLowerCase() + "(" + value.name.toLowerCase() + "()";
          const x = emit(value.args[0]!);
          return value.name.toLowerCase() + "(" + x + grammar.arguments + (value.args[1] ? emit(value.args[1]) : "SIGN(" + x + ")") + grammar.arguments + "1)";
        }
        const nativeName = canonical && grammar.id === "gnumeric" && (Object.hasOwn(numericFunctionDescriptors, value.name) || Object.hasOwn(dateFinanceFunctionDescriptors, value.name) || Object.hasOwn(statisticsFunctionDescriptors,value.name))
          ? value.name.toLowerCase() : value.name;
        return (options.functionName?.(value.name, value.spelling) ?? grammar.functionExportAliases?.[value.name] ?? (grammar === document.grammar && !canonical ? value.spelling : nativeName)) + "(" + value.args.map(child => emit(child)).join(grammar.arguments) + ")";
      }
    }
  }
  return (grammar.prefixes[0] ?? "=") + emit(document.root);
}
