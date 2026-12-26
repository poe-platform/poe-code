import { SsconvertError } from "../contracts.js";
import { DEFAULT_SHEET_SIZE } from "@poe-code/spreadsheet-ast";
import { gnumericGrammar, internalOdfGrammar } from "./conventions.js";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { isUnicodeAlphanumeric } from "../cli/unicode-alphanumeric.js";
import { isUnicodeAlpha } from "../workbook/unicode-sheet-name.js";
import { bindQuotedLabel } from "./quoted-labels.js";
import type { Axis, FormulaNode, FormulaParseOptions, FormulaParseResult, LabelReference, ReferenceEndpoint } from "./ast.js";

const digit = (c: string | undefined): boolean => c !== undefined && c >= "0" && c <= "9";
const letter = (c: string | undefined): boolean => c !== undefined && (c >= "A" && c <= "Z" || c >= "a" && c <= "z");
const word = (c: string | undefined): boolean => c !== undefined && (letter(c) || digit(c) || c === "_" || c === "." || c === "$" || c.charCodeAt(0) > 127 && !"¬∧∨".includes(c));
const whitespace = (c: string | undefined): boolean => c !== undefined && " \t\r\n".includes(c);

/** Relative axes are offsets from the explicit parse position, never the active cell. */
export function parseExpression(source: string, options: FormulaParseOptions): FormulaParseResult {
  const grammar = options.grammar ?? (source.startsWith("of:=") ? internalOdfGrammar : gnumericGrammar);
  const internalLabels = grammar.id === "gnumeric" || grammar.internalLabels === true;
  for (const value of [options.maximumDepth, options.maximumLength, options.maximumNodes]) {
    if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 0)) throw new SsconvertError("invalid-request", "Invalid formula limit");
  }
  options.signal?.throwIfAborted();
  if (source.length > (options.maximumLength ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula length limit exceeded");
  const origin = options.workbook?.sheets.find(sheet => sheet.id === options.position.sheet) ??
    options.workbook?.sheets.find(sheet => foldSheetName(sheet.name) === foldSheetName(options.position.sheet));
  const position = origin ? { ...options.position, sheet: origin.id } : options.position;
  const rangeSeparator = grammar.rangeSeparator ?? ":";
  for (const value of [position.row, position.column])
    if (!Number.isSafeInteger(value) || value < 0) throw new SsconvertError("invalid-request", "Invalid formula parse position");
  let offset = 0, depth = 0, nodes = 0, labelWork = 0, hasLabels = false;
  for (const prefix of grammar.prefixes) if (source.startsWith(prefix)) { offset = prefix.length; break; }
  const heights = new WeakMap<FormulaNode, number>();
  const syntax = {};
  let diagnostic = { code: "syntax" as const, message: "Invalid formula", start: offset, end: offset };
  function fail(message = "Invalid formula", start = offset, end = Math.min(source.length, offset + 1)): never {
    start = Math.min(source.length, Math.max(0, start));
    end = Math.min(source.length, Math.max(start, end));
    diagnostic = { code: "syntax", message, start, end }; throw syntax;
  }
  function node<T extends FormulaNode>(value: T): T {
    options.signal?.throwIfAborted();
    options.onWork?.();
    if (++nodes > (options.maximumNodes ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula node limit exceeded");
    const children = value.kind === "binary" ? [value.left, value.right] : value.kind === "unary" || value.kind === "parentheses" ? [value.child] :
      value.kind === "invoke" ? [value.callee, ...value.args] : value.kind === "call" ? value.args : value.kind === "array" ? value.rows.flat() : [];
    let height = 1;
    for (const child of children) height = Math.max(height, 1 + (heights.get(child) ?? 1));
    if (height > (options.maximumDepth ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula depth limit exceeded");
    heights.set(value, height); return value;
  }
  function space(): boolean {
    const start = offset;
    while (whitespace(source[offset])) offset++;
    return offset > start;
  }
  function quoted(quote: string, escaping: "backslash" | "double" | "raw"): string {
    offset++; let value = "";
    while (offset < source.length) {
      const c = source[offset++]!;
      if (c === quote) {
        if (escaping === "double" && source[offset] === quote) { value += quote; offset++; continue; }
        return value;
      }
      if (c === "\\" && escaping === "backslash") {
        if (offset === source.length) fail();
        const escaped = source[offset++]!;
        value += escaped;
      } else value += c;
    }
    fail("Unterminated string");
  }
  function qualifier(bracket: boolean): { sheet?: string; endSheet?: string; workbook?: string; sheetRelative?: boolean } {
    // OpenFormula sheet-local names use a quoted qualifier without brackets.
    // Unquoted dots still belong to identifiers, including Excel parameters.
    if (grammar.bracketReferences && grammar.sheetSeparator === "." && !bracket && source[offset] !== "'") return {};
    const start = offset;
    let workbook: string | undefined;
    let bookEnd: number | undefined;
    if (source[offset] === "[" && !grammar.bracketReferences) {
      offset++;
      space();
      if (source[offset] === "'" || source[offset] === '"') workbook = quoted(source[offset]!, grammar.stringEscape);
      else {
        const begin = offset;
        while (offset < source.length && source[offset] !== "]" && !whitespace(source[offset])) offset++;
        workbook = source.slice(begin, offset);
      }
      space();
      if (source[offset++] !== "]") { offset = start; return {}; }
      bookEnd = offset;
    }
    let sheetRelative: boolean | undefined;
    const readSheet = (): string => {
      if (grammar.bracketReferences && grammar.absoluteSheetReferences) sheetRelative = source[offset] !== "$";
      if (grammar.absoluteSheetReferences && source[offset] === "$") offset++;
      if (grammar.bracketReferences) {
        if (source[offset] === "'") return quoted("'", grammar.stringEscape);
        const begin = offset;
        while (offset < source.length && source[offset] !== grammar.sheetSeparator &&
          !" []:'\t\r\n".includes(source[offset]!)) offset++;
        return source.slice(begin, offset);
      }
      if (grammar.unquotedSheets) {
        const begin = offset;
        while (letter(source[offset]) || digit(source[offset])) offset++;
        return source.slice(begin, offset);
      }
      if (source[offset] === "'") return quoted("'", grammar.stringEscape);
      const begin = offset;
      while (word(source[offset]) && source[offset] !== grammar.sheetSeparator) offset++;
      return source.slice(begin, offset);
    };
    let sheet = readSheet(), endSheet: string | undefined;
    if (grammar.sheetSpans !== false && source[offset] === ":") { offset++; endSheet = readSheet(); }
    if (source[offset] !== grammar.sheetSeparator || grammar.sheetSeparator === "!" && source.startsWith("!!", offset) || !sheet && !grammar.bracketReferences) {
      if (workbook !== undefined) {
        offset = bookEnd!;
        if (source[offset] === grammar.sheetSeparator) offset++;
        return { workbook };
      }
      offset = start; return {};
    }
    offset++;
    if (sheet.startsWith("[")) {
      const close = sheet.indexOf("]");
      if (close >= 0) { workbook = sheet.slice(1, close); sheet = sheet.slice(close + 1); }
    }
    if (sheet.includes(":") && !endSheet) { const colon = sheet.indexOf(":"); endSheet = sheet.slice(colon + 1); sheet = sheet.slice(0, colon); }
    return { ...(sheet ? { sheet, ...(sheetRelative === undefined ? {} : { sheetRelative }) } : {}), ...(endSheet ? { endSheet } : {}), ...(workbook === undefined ? {} : { workbook }) };
  }
  function axisA1(kind: "row" | "column"): Axis | undefined {
    const start = offset, relative = source[offset] !== "$";
    if (!relative) offset++;
    let value = 0, count = 0;
    while (kind === "row" ? digit(source[offset]) : letter(source[offset])) {
      value = kind === "row" ? value * 10 + Number(source[offset]) : value * 26 + source[offset]!.toUpperCase().charCodeAt(0) - 64;
      offset++; count++;
      if (!Number.isSafeInteger(value)) { offset = start; return undefined; }
    }
    const base = kind === "row" ? grammar.rowBase ?? 1 : 1;
    if (!count || value < base || kind === "column" && value > 16384) { offset = start; return undefined; }
    return { value: value - base - (relative ? position[kind] : 0), relative };
  }
  function axisR1C1(marker: string, origin: number): Axis | undefined {
    if (source[offset]?.toUpperCase() !== marker) return undefined;
    offset++;
    if (source[offset] !== "[") {
      const start = offset;
      while (digit(source[offset])) offset++;
      if (start === offset) return { value: 0, relative: true };
      const value = Number(source.slice(start, offset));
      if (!Number.isSafeInteger(value) || value < 1) return undefined;
      return { value: value - 1, relative: false };
    }
    offset++; const start = offset;
    if (source[offset] === "+" || source[offset] === "-") offset++;
    const digits = offset;
    while (digit(source[offset])) offset++;
    const value = Number(source.slice(start, offset));
    if (offset === digits || source[offset++] !== "]" || !Number.isSafeInteger(value) || !Number.isSafeInteger(value + origin)) return undefined;
    return { value, relative: true };
  }
  function endpoint(scope: { sheet?: string; workbook?: string; sheetRelative?: boolean }): ReferenceEndpoint | undefined {
    const start = offset;
    if (!grammar.bracketReferences && scope.sheet !== undefined && source.slice(offset, offset + 5).toUpperCase() === "#REF!") {
      offset += 5;
      // Keep the qualifier on the existing invalid-coordinate representation.
      return { ...scope, row: { value: -1, relative: false }, column: { value: 0, relative: false } };
    }
    let row: Axis | undefined, column: Axis | undefined;
    if (grammar.address === "r1c1") {
      const hasRow = source[offset]?.toUpperCase() === "R";
      row = axisR1C1("R", position.row);
      const hasColumn = source[offset]?.toUpperCase() === "C";
      column = axisR1C1("C", position.column);
      if (grammar.id === "indirect-r1c1" && (hasRow && !row || hasColumn && !column)) {
        offset = start; return undefined;
      }
    } else { column = axisA1("column"); row = axisA1("row"); }
    let following = offset;
    while (whitespace(source[following])) following++;
    if (source[following] === "(") { offset = start; return undefined; }
    if ((!row && !column) || grammar.wholeAxisReferences === false && (!row || !column) || word(source[offset]) && !source.startsWith(rangeSeparator, offset)) { offset = start; return undefined; }
    const sheetRelative = scope.workbook !== undefined ? false : scope.sheetRelative ??
      (grammar.bracketReferences && grammar.absoluteSheetReferences && scope.sheet === undefined ? true : undefined);
    let sheetOffset: number | undefined = sheetRelative && scope.sheet === undefined ? 0 : undefined;
    if (sheetRelative && scope.sheet && options.workbook) {
      const target = options.workbook.sheets.findIndex(sheet => foldSheetName(sheet.name) === foldSheetName(scope.sheet!));
      const origin = options.workbook.sheets.findIndex(sheet => sheet.id === position.sheet);
      if (target >= 0 && origin >= 0) sheetOffset = target - origin;
    }
    return { ...scope, ...(sheetRelative === undefined ? {} : { sheetRelative }), ...(sheetOffset === undefined ? {} : { sheetOffset }), ...(row ? { row } : {}), ...(column ? { column } : {}) };
  }
  function referenceOrName(labelAnchor = false): FormulaNode | undefined {
    const start = offset;
    const bracket = grammar.bracketReferences && source[offset] === "[";
    if (bracket) offset++;
    let external: string | undefined;
    if (bracket && source[offset] === "'") {
      const save = offset, candidate = quoted("'", "double");
      if (source[offset] === "#") { external = candidate; offset++; }
      else offset = save;
    }
    const scopeStart = offset;
    const scope = qualifier(bracket);
    if (external !== undefined) { scope.workbook = external; scope.sheetRelative = false; }
    let first = scope.workbook !== undefined && !scope.sheet ? undefined : endpoint(scope);
    if (first) {
      if (labelAnchor && first.sheet === undefined && first.workbook === undefined) {
        // A local label follows the formula's sheet on copy. It is not an
        // ordinary OpenFormula reference with a relative named-sheet offset.
        const { sheetRelative: ignoredRelative, sheetOffset: ignoredOffset, ...anchor } = first;
        first = anchor;
      }
      let last: ReferenceEndpoint | undefined;
      if ((!labelAnchor || bracket) && source.startsWith(rangeSeparator, offset)) {
        const colon = offset; offset += rangeSeparator.length;
        const secondScope = qualifier(bracket);
        last = endpoint({ ...scope, ...(scope.endSheet ? { sheet: scope.endSheet } : {}), ...secondScope });
        if (!last) offset = colon;
      }
      if (grammar.id === "indirect-r1c1" && last &&
          (!!first.row !== !!last.row || !!first.column !== !!last.column)) {
        offset = start; return undefined;
      }
      if (scope.endSheet && !last) last = { ...first, sheet: scope.endSheet };
      if (first.row && first.column || grammar.address === "r1c1" || last && !!first.row === !!last.row && !!first.column === !!last.column) {
        if (bracket && source[offset++] !== "]") { offset = start; return undefined; }
        return node({ kind: "reference", start, end: offset, first, ...(last ? { last } : {}) });
      }
    }
    offset = scopeStart;
    const nameScope = qualifier(bracket);
    if (external !== undefined) nameScope.workbook = external;
    if (nameScope.sheet !== undefined || nameScope.workbook !== undefined) {
      if (grammar.qualifiedNames === false) { offset = start; return undefined; }
      const begin = offset;
      while (word(source[offset])) offset++;
      if (begin !== offset && !digit(source[begin]) && source[offset] !== "(" && (!bracket || source[offset++] === "]")) {
        const name = source.slice(begin, bracket ? offset - 1 : offset);
        if (nameScope.workbook === undefined || nameScope.workbook === "" && nameScope.sheet !== undefined) options.onName?.(name, nameScope.sheet);
        return node({ kind: "name", start, end: offset, name, ...nameScope });
      }
    }
    offset = start; return undefined;
  }
  function labelIntersection(left: FormulaNode, allowed: boolean): FormulaNode {
    if (!allowed || grammar.quotedLabels !== "openformula" && !internalLabels) return left;
    const before = offset; space();
    if (!source.startsWith("!!", offset)) { offset = before; return left; }
    offset += 2;
    const right = primary(false, false);
    const deleted = internalLabels && right.kind === "literal" && right.value.kind === "error";
    if (!deleted && (right.kind !== "reference" || !right.label || right.label.kind === "radical"))
      fail("Automatic intersection requires two labels", right.start, right.end);
    return node({ kind: "binary", op: "label-intersection", start: left.start, end: right.end, left, right });
  }
  function argumentsList(): FormulaNode[] {
    offset++; space(); const args: FormulaNode[] = [];
    if (source[offset] !== ")") {
      while (true) {
        space();
        args.push(source[offset] === grammar.arguments || source[offset] === ")" ? node({ kind: "omitted", start: offset, end: offset }) : expression(0, true));
        space(); if (source[offset] !== grammar.arguments) break; offset++;
      }
    }
    if (source[offset++] !== ")") fail();
    return args;
  }
  function primary(stopSeparator: boolean, allowLabelIntersection = true): FormulaNode {
    space(); const start = offset;
    if (++depth > (options.maximumDepth ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula depth limit exceeded");
    if (depth > (options.maximumNodes ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula node limit exceeded");
    try {
      const c = source[offset];
      if (source.startsWith("@name:", offset)) {
        if (grammar.id !== "gnumeric" && !grammar.internalNames) fail("Internal live name in native formula");
        offset += 6;
        if (source[offset] !== '"') fail("Invalid live name");
        const name = quoted('"', grammar.stringEscape);
        if (!name) fail("Empty live name");
        options.onName?.(name);
        return node({ kind: "name", name, start, end: offset });
      }
      if (source.startsWith("@name.", offset)) {
        if (grammar.id !== "gnumeric" && !grammar.internalNames) fail("Internal live name in native formula");
        offset += 6;
        const relative = source.startsWith("relative", offset);
        if (!relative && !source.startsWith("absolute", offset)) fail("Invalid live name mode");
        offset += 8;
        const fixedSheet = source.startsWith(".fixed-sheet", offset);
        if (fixedSheet) offset += 12;
        if (source[offset++] !== "[") fail("Invalid live name mode");
        const displacement = (separator: string): number => {
          const start = offset;
          if (source[offset] === "-") offset++;
          const begin = offset;
          while (digit(source[offset])) offset++;
          const value = Number(source.slice(start, offset));
          if (offset === begin || !Number.isSafeInteger(value) || source[offset++] !== separator) fail("Invalid live name displacement");
          return value;
        };
        const row = displacement(","), column = displacement(","), sheet = displacement("]");
        const entries: [string, string | null][] = [];
        if (source.startsWith(".sheets[", offset)) {
          offset += 8;
          const keys = new Set<string>();
          do {
            if (source[offset] !== '"') fail("Invalid live name sheet mapping");
            const key = quoted('"', grammar.stringEscape);
            if (!key || keys.has(foldSheetName(key)) || source[offset++] !== ",") fail("Invalid live name sheet mapping");
            keys.add(foldSheetName(key));
            let target: string | null;
            if (source.startsWith("null", offset)) { target = null; offset += 4; }
            else {
              if (source[offset] !== '"') fail("Invalid live name sheet mapping");
              target = quoted('"', grammar.stringEscape);
              if (!target) fail("Invalid live name sheet mapping");
            }
            options.signal?.throwIfAborted(); options.onWork?.();
            if (++nodes > (options.maximumNodes ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula node limit exceeded");
            entries.push([key, target]);
            if (source[offset] !== ",") break;
            offset++;
          } while (offset < source.length);
          if (source[offset++] !== "]") fail("Invalid live name sheet mapping");
        }
        if (!relative && (row !== 0 || column !== 0) || source[offset++] !== ":" || source[offset] !== '"') fail("Invalid live name");
        const name = quoted('"', grammar.stringEscape);
        if (!name) fail("Empty live name");
        options.onName?.(name);
        return node({ kind: "name", name, workbook: "", relocation: { relative, row, column, sheet, ...(fixedSheet ? { sheetRelative: false } : {}), ...(entries.length ? { sheetMapping: Object.fromEntries(entries) } : {}) }, start, end: offset });
      }
      if (c === "@" && !internalLabels) fail("Internal label reference in native formula");
      if (c === "@" && internalLabels) {
        // Explicit ssconvert label references avoid the ambiguity of Gnumeric's
        // ordinary single-quoted strings. The address remains the live anchor.
        offset++;
        const axis = source.startsWith("row", offset) ? "row" : source.startsWith("column", offset) ? "column" : source.startsWith("range", offset) ? "range" : undefined;
        if (!axis) fail("Invalid label reference axis");
        offset += axis.length;
        const referenceClass = source.startsWith(".value", offset) ? "value" : axis === "range" && source.startsWith(".array", offset) ? "array" : "reference";
        if (referenceClass !== "reference") offset += 6;
        const multiple = axis === "range" && source.startsWith(".multi", offset);
        if (multiple) offset += 6;
        const openFormula = axis !== "range" && source.startsWith(".odf", offset);
        if (openFormula) offset += 4;
        const quoted = source.startsWith(".quoted", offset);
        if (quoted) offset += 7;
        if (source[offset++] !== ":") fail("Invalid label reference");
        const preceding: (Extract<FormulaNode, { kind: "reference" }> & { last?: never })[] = [];
        if (multiple && (quoted || source[offset++] !== "{")) fail("Invalid multiple label reference");
        let target = referenceOrName(true);
        while (multiple && source[offset] === ";") {
          if (target?.kind !== "reference" || target.last || !target.first.row || !target.first.column || target.first.workbook !== undefined)
            fail("Invalid multiple label member");
          preceding.push({ kind: "reference", start: target.start, end: target.end, first: target.first });
          offset++; target = referenceOrName(true);
        }
        if (multiple && source[offset++] !== "}") fail("Invalid multiple label reference");
        if (target?.kind !== "reference" || target.last || !target.first.row || !target.first.column || target.first.workbook !== undefined)
          fail("Invalid label reference target");
        hasLabels = true;
        if (axis === "range") {
          if (!source.startsWith("->", offset)) fail("Radical label requires an explicit data area");
          offset += 2;
          let data: Extract<LabelReference, { kind: "radical" }>["data"] = null;
          if (source.startsWith("#REF!", offset)) offset += 5;
          else {
            const area = referenceOrName();
            if (area?.kind !== "reference" || !area.first.row || !area.first.column || area.first.workbook !== undefined ||
              area.last && (!area.last.row || !area.last.column || area.last.workbook !== undefined)) fail("Invalid radical label data area");
            data = { ...area, last: area.last ?? area.first };
          }
          return { ...target, start, end: offset, label: { kind: "radical", dataClass: referenceClass, data,
            ...(multiple ? { preceding } : {}),
            ...(quoted ? { quoted } : {}), scalar: false } };
        }
        if (referenceClass === "array") fail("Invalid label reference class");
        return labelIntersection({ ...target, start, label: { axis, referenceClass, ...(openFormula ? { semantics: "openformula" } : {}), ...(quoted ? { quoted } : {}), scalar: false } }, allowLabelIntersection);
      }
      if (grammar.bracketReferences) for (const spelling of ["[#REF!]", "[.#REF!]", "[.$#REF!]"]) {
        if (source.startsWith(spelling, offset)) {
          offset += spelling.length;
          return node({ kind: "literal", start, end: offset, value: { kind: "error", value: "#REF!" } });
        }
      }
      if (c === "¬" || grammar.hashLogicals && source.startsWith("#NOT#", offset)) {
        offset += c === "¬" ? 1 : 5; const child = expression(8, stopSeparator); return node({ kind: "call", start, end: child.end, name: "NOT", spelling: "NOT", args: [child] });
      }
      if (c === "+" || c === "-") { offset++; const child = expression(8, stopSeparator); return node({ kind: "unary", start, end: child.end, op: c, child }); }
      if (c === "(") {
        offset++; const child = expression(0); space();
        if (source[offset++] !== ")") fail();
        return node({ kind: "parentheses", start, end: offset, child });
      }
      if (c === '"') { const value = quoted('"', grammar.stringEscape); return node({ kind: "literal", start, end: offset, value: { kind: "string", value } }); }
      if (c === "#" && (source[offset + 1] === '"' || source[offset + 1] === "'") && grammar.quotedErrors) {
        offset++; const value = quoted(source[offset]!, grammar.stringEscape);
        return node({ kind: "literal", start, end: offset, value: { kind: "error", value } });
      }
      if (c === "{") {
        offset++; const rows: FormulaNode[][] = []; let row: FormulaNode[] = [];
        while (true) {
          space();
          let value = [grammar.arrayColumn, grammar.arrayRow, "}"].includes(source[offset] ?? "")
            ? node({ kind: "literal", start: offset, end: offset, value: { kind: "blank" } }) : expression(0, true);
          if (!options.arrayStringLiterals && value.kind === "literal" && value.value.kind === "string") {
            const text = value.value.value, upper = text.toUpperCase();
            if (upper === "TRUE" || upper === "FALSE") value = node({ ...value, value: { kind: "boolean", value: upper === "TRUE" } });
            else if (["#NAME?", "#REF!", "#VALUE!", "#NUM!", "#DIV/0!", "#N/A", "#NULL!"].includes(text)) value = node({ ...value, value: { kind: "error", value: text } });
            else {
              let begin = 0, end = text.length;
              while (begin < end && " \t\r\n\v\f".includes(text[begin]!)) begin++;
              while (end > begin && " \t\r\n\v\f".includes(text[end - 1]!)) end--;
              let cursor = begin, digits = 0;
              if (text[cursor] === "+" || text[cursor] === "-") cursor++;
              while (cursor < end && digit(text[cursor])) { cursor++; digits++; }
              if (text[cursor] === ".") { cursor++; while (cursor < end && digit(text[cursor])) { cursor++; digits++; } }
              if (digits && cursor < end && text[cursor]?.toUpperCase() === "E") {
                cursor++; if (text[cursor] === "+" || text[cursor] === "-") cursor++;
                const exponentStart = cursor;
                while (cursor < end && digit(text[cursor])) cursor++;
                if (cursor === exponentStart) digits = 0;
              }
              const number = Number(text.slice(begin, end));
              if (digits && cursor === end && Number.isFinite(number)) value = node({ ...value, value: { kind: "number", value: number } });
            }
          }
          if (value.kind !== "literal" && !(value.kind === "unary" && (value.op === "+" || value.op === "-") && value.child.kind === "literal" && value.child.value.kind === "number")) fail("Array elements must be constants", value.start, value.end);
          row.push(value); space();
          if (source[offset] === grammar.arrayColumn) { offset++; continue; }
          rows.push(row); row = [];
          if (source[offset] === grammar.arrayRow) { offset++; continue; }
          if (source[offset++] !== "}") fail();
          if (rows.some(r => r.length !== rows[0]!.length)) fail("Array rows must have equal length", start, offset);
          return node({ kind: "array", start, end: offset, rows });
        }
      }
      for (const value of ["#NAME?", "#REF!", "#VALUE!", "#NUM!", "#DIV/0!", "#N/A", "#NULL!"])
        if (source.slice(offset, offset + value.length).toUpperCase() === value) {
          offset += value.length;
          const result = node({ kind: "literal", start, end: offset, value: { kind: "error", value } });
          // Internal syntax keeps deleted-anchor errors beside the surviving
          // label. Native OpenFormula still requires two QuotedLabel tokens.
          return internalLabels ? labelIntersection(result, allowLabelIntersection) : result;
        }
      // Function spellings such as LOG2 and EXPM1 are also valid A1 addresses.
      // A following argument list takes precedence over address recognition.
      let lookahead = offset;
      while (word(source[lookahead])) lookahead++;
      if ((grammar.id === "excel" || grammar.id === "gnumeric") && source[lookahead] === "[" && !digit(c)) {
        const table = source.slice(offset, lookahead);
        if (!table) {
          // External workbook references also start with a bracketed name.
          try { const reference = referenceOrName(); if (reference) return reference; }
          catch (error) { if (error !== syntax) throw error; }
          offset = start;
        }
        offset = lookahead + 1;
        const nested = source[offset] === "[";
        if (nested) offset++;
        const sections: string[] = [];
        while (source[offset] === "#") {
          const begin = offset;
          while (offset < source.length && source[offset] !== "]") offset++;
          const section = source.slice(begin, offset).toUpperCase();
          if (!["#HEADERS", "#DATA", "#TOTALS", "#ALL", "#THIS ROW"].includes(section) || source[offset++] !== "]" || sections.includes(section)) fail("Invalid table section selector");
          sections.push(section);
          if (!nested || source[offset] !== ",") break;
          offset++;
          if (source[offset++] !== "[" || source[offset] === "]") fail("Invalid table section selector");
        }
        const currentRow = sections.includes("#THIS ROW");
        if ((currentRow || sections.includes("#ALL")) && sections.length > 1 ||
          sections.includes("#HEADERS") && sections.includes("#TOTALS") && !sections.includes("#DATA")) fail("Invalid table section union");
        const readColumn = () => {
          let column = "";
          while (offset < source.length && source[offset] !== "]") {
            const character = source[offset++]!;
            if (character === "'") {
              const escaped = source[offset++];
              if (escaped === undefined || !"[]#'@".includes(escaped)) fail("Invalid table column escape");
              column += escaped;
            } else {
              if ("[#@".includes(character)) fail("Unsupported table column selector");
              column += character;
            }
          }
          if (!column || source[offset++] !== "]") fail("Invalid table column reference");
          return column;
        };
        const column = sections.length && (!nested || source[offset] === "]") ? undefined : readColumn();
        let lastColumn: string | undefined;
        if (nested && source[offset] === ":" && column !== undefined) {
          offset++;
          if (source[offset++] !== "[") fail("Invalid table column span");
          lastColumn = readColumn();
        }
        if (nested && source[offset++] !== "]") fail("Invalid table column reference");
        return node({ kind: "table-column", table, ...(column !== undefined ? { column } : {}),
          ...(lastColumn !== undefined ? { lastColumn } : {}), ...(currentRow ? { currentRow: true } : {}),
          ...(sections.length && !currentRow ? { sections } : {}), start, end: offset });
      }
      while (whitespace(source[lookahead])) lookahead++;
      const reference = source[lookahead] === "(" && lookahead > offset ? undefined : referenceOrName();
      if (reference) return reference;
      if (c === "'" && grammar.quotedLabels) {
        const text = quoted("'", grammar.stringEscape);
        const bound = options.workbook && bindQuotedLabel(options.workbook, text, position, grammar.quotedLabels, () => {
          options.signal?.throwIfAborted();
          options.onWork?.();
          if (++labelWork > (options.maximumNodes ?? Infinity)) throw new SsconvertError("resource-limit", "ssconvert formula label lookup limit exceeded");
        });
        if (!bound) fail("Unresolved quoted label", start, offset);
        hasLabels = true;
        return labelIntersection(node({ kind: "reference", start, end: offset, ...bound }), allowLabelIntersection);
      }
      if (c === "'" && grammar.singleQuotedStrings) { const value = quoted("'", grammar.stringEscape); return node({ kind: "literal", start, end: offset, value: { kind: "string", value } }); }
      if (digit(c) || c === ".") {
        while (digit(source[offset])) offset++;
        if (source[offset] === ".") { offset++; while (digit(source[offset])) offset++; }
        if (source[offset]?.toUpperCase() === "E") { offset++; if (source[offset] === "+" || source[offset] === "-") offset++; const begin = offset; while (digit(source[offset])) offset++; if (offset === begin) fail(); }
        const value = Number(source.slice(start, offset));
        if (!Number.isFinite(value) || source.slice(start, offset) === ".") fail();
        return node({ kind: "literal", start, end: offset, value: { kind: "number", value } });
      }
      while (word(source[offset])) offset++;
      if (offset === start) fail();
      const spelling = source.slice(start, offset), nameEnd = offset; space();
      if (source[offset] === "(") {
        const args = argumentsList();
        let name = spelling.toUpperCase();
        const insertion = grammar.functionArgumentInsertions?.[name];
        if (insertion && args.length === insertion.arity) args.splice(insertion.index, 0, node({ kind: "literal", start: offset, end: offset, value: insertion.value }));
        let prefixed = false;
        for (const prefix of grammar.functionPrefixes) if (name.startsWith(prefix)) {
          name = name.slice(prefix.length);
          name = grammar.functionPrefixAliases?.[prefix]?.[name] ?? name;
          prefixed = true; break;
        }
        if (!prefixed) name = grammar.functionAliases?.[name] ?? name;
        if (name === "EXCEL.POW" && args.length === 2)
          return node({ kind: "binary", start, end: offset, op: "EXCEL.^", left: args[0]!, right: args[1]! });
        if (grammar.odfRoundingArguments) {
          const imported = spelling.toUpperCase();
          const call = (name: string, args: readonly FormulaNode[]): FormulaNode => node({ kind: "call", start, end: offset, name, spelling: name, args });
          const literal = (value: number): FormulaNode => node({ kind: "literal", start, end: offset, value: { kind: "number", value } });
          if (imported === "CHISQDIST" && args.length === 2) return call("R.PCHISQ", args);
          if ((imported === "COM.MICROSOFT.T.DIST.RT" || imported === "COM.MICROSOFT.T.DIST.2T") && args.length === 2)
            return call("TDIST", [...args, literal(imported.endsWith(".RT") ? 1 : 2)]);
          const distributions: Readonly<Record<string, readonly [number, string, string]>> = {
            "CHISQDIST": [3, "R.PCHISQ", "R.DCHISQ"],
            "COM.MICROSOFT.T.DIST": [3, "R.PT", "R.DT"],
            "COM.MICROSOFT.NEGBINOM.DIST": [4, "R.PNBINOM", "NEGBINOMDIST"],
            "COM.MICROSOFT.NORM.S.DIST": [2, "R.DNORM", "NORMSDIST"]
          };
          const distribution = distributions[imported];
          if (distribution && args.length === distribution[0]) {
            const cumulative = args[args.length - 1]!, parameters = args.slice(0, -1);
            const p = imported === "COM.MICROSOFT.NORM.S.DIST" ? [...parameters, literal(0), literal(1)] : parameters;
            if (cumulative.kind === "literal" && (cumulative.value.kind === "number" || cumulative.value.kind === "boolean"))
              return call(cumulative.value.value ? distribution[1] : distribution[2], cumulative.value.value ? p : parameters);
            return call("IF", [cumulative, call(distribution[1], p), call(distribution[2], parameters)]);
          }
        }
        // Released OpenFormula import rewrites rounding modes into native calls.
        if (!prefixed && grammar.odfRoundingArguments && (name === "FLOOR" || name === "CEILING") && args.length > 0 && args.length <= 3) {
          const call = (name: string, args: readonly FormulaNode[]): FormulaNode => node({ kind: "call", start, end: offset, name, spelling: name, args });
          const literal = (value: number): FormulaNode => node({ kind: "literal", start, end: offset, value: { kind: "number", value } });
          if (name === "CEILING" && args.length === 1) return call("CEIL", args);
          const x = args[0]!, significance = args[1] ?? call("SIGN", [x]);
          const modeOne = call(name, [x, significance]);
          const mode = args[2];
          if (mode?.kind === "literal" && mode.value.kind === "number" && mode.value.value !== 0) return modeOne;
          const modeZero = call("IF", [node({ kind: "binary", start, end: offset, op: "<", left: x, right: literal(0) }), call(name === "FLOOR" ? "CEILING" : "FLOOR", [x, significance]), modeOne]);
          if (!mode || mode.kind === "literal" && mode.value.kind === "number") return modeZero;
          return call("IF", [node({ kind: "binary", start, end: offset, op: "=", left: literal(0), right: mode }), modeZero, modeOne]);
        }
        if (!prefixed && grammar.odfRoundingArguments && (name === "FLOOR" || name === "CEILING")) name = "ODF." + name;
        if (grammar.booleanFunctions && args.length === 0 && (name === "TRUE" || name === "FALSE"))
          return node({ kind: "literal", start, end: offset, value: { kind: "boolean", value: name === "TRUE" } });
        return node({ kind: "call", start, end: offset, name, spelling, args });
      }
      offset = nameEnd;
      const upper = spelling.toUpperCase();
      if (upper === "TRUE" || upper === "FALSE") return node({ kind: "literal", start, end: offset, value: { kind: "boolean", value: upper === "TRUE" } });
      if (grammar.nativeNames) {
        const nativeName = upper.startsWith("_XLPM.") ? spelling.slice(6) : spelling;
        if (nativeName[0] !== "_" && !isUnicodeAlpha(nativeName.codePointAt(0)!) || Array.from(nativeName).some(c => c !== "_" && !(c === "." && grammar.id === "excel") && !isUnicodeAlphanumeric(c.codePointAt(0)!)))
          fail(`'${nativeName}' cannot be used as a name`, start, offset);
        let letters = 0, column = 0;
        while (letter(nativeName[letters])) { column = column * 26 + nativeName[letters]!.toUpperCase().charCodeAt(0) - 64; letters++; }
        let digits = letters; while (digit(nativeName[digits])) digits++;
        let reservedR1C1 = false;
        if (nativeName[0]?.toUpperCase() === "R") {
          let cursor = 1;
          while (digit(nativeName[cursor])) cursor++;
          if (cursor > 1 && nativeName[cursor]?.toUpperCase() === "C") {
            const columnStart = ++cursor;
            while (digit(nativeName[cursor])) cursor++;
            reservedR1C1 = cursor > columnStart && cursor === nativeName.length;
          }
        }
        if (reservedR1C1 || column > 0 && column <= 16384 && digits > letters && digits === nativeName.length) fail(`'${nativeName}' cannot be used as a name`, start, offset);
      }
      options.onName?.(spelling);
      return node({ kind: "name", start, end: offset, name: spelling });
    } finally { depth--; }
  }
  function referenceLike(value: FormulaNode): boolean {
    return value.kind === "reference" || value.kind === "name" || value.kind === "call" || value.kind === "invoke" || value.kind === "parentheses" || value.kind === "binary" && [":", "intersection", "label-intersection", "union"].includes(value.op);
  }
  function expression(minimum: number, stopSeparator = false): FormulaNode {
    let left = primary(stopSeparator);
    while (true) {
      const before = offset, spaced = space();
      if (!spaced && source[offset] === "(" && (left.kind === "call" || left.kind === "parentheses" || left.kind === "invoke")) {
        depth++;
        try {
          const args = argumentsList();
          left = node({ kind: "invoke", start: left.start, end: offset, callee: left, args });
        } finally { depth--; }
        continue;
      }
      if (stopSeparator && [grammar.arguments, grammar.arrayColumn, grammar.arrayRow].includes(source[offset] ?? "\0")) break;
      if (source[offset] === "%" && minimum <= 7) { offset++; left = node({ kind: "unary", start: left.start, end: offset, op: "%", child: left }); continue; }
      const pair = source.slice(offset, offset + 2);
      let op = ["<=", ">=", "<>", "!=", "=="].includes(pair) ? pair : source[offset] ?? "";
      let width = op.length;
      if (source.startsWith(rangeSeparator, offset)) { op = ":"; width = rangeSeparator.length; }
      else if (op === ":" && rangeSeparator !== ":") { op = ""; width = 0; }
      if (grammar.hashLogicals && source.startsWith("#AND#", offset)) { op = "∧"; width = 5; }
      if (grammar.hashLogicals && source.startsWith("#OR#", offset)) { op = "∨"; width = 4; }
      if (grammar.intersection === " " && spaced && referenceLike(left) && (letter(source[offset]) || digit(source[offset]) || source[offset] === "$" || source[offset] === "'" || source[offset] === "[" || source[offset] === "(" || source[offset] === "@")) { op = "intersection"; width = 0; }
      else if (grammar.intersection && op === grammar.intersection && grammar.intersection !== " ") op = "intersection";
      else if (op === grammar.union) op = "union";
      const precedence = ["=", "==", "<", ">", "<=", ">=", "<>", "!="].includes(op) ? 1 : op === "&" ? 2 : op === "+" || op === "-" ? 3 :
        op === "*" || op === "/" ? 4 : op === "^" ? 6 : op === "∧" || op === "∨" ? 9 : op === "union" ? 10 : op === "intersection" ? 11 : op === ":" ? 12 : -1;
      if (precedence < minimum) { offset = before; break; }
      if (["union", "intersection", ":"].includes(op) && !referenceLike(left)) fail("Reference operator requires references", left.start, left.end);
      offset += width;
      const right = expression(precedence + (op === "^" && !grammar.leftAssociativePower ? 0 : 1), stopSeparator);
      if (["union", "intersection", ":"].includes(op) && !referenceLike(right)) fail("Reference operator requires references", right.start, right.end);
      left = op === "∧" || op === "∨" ? node({ kind: "call", start: left.start, end: right.end, name: op === "∧" ? "AND" : "OR", spelling: op === "∧" ? "AND" : "OR", args: [left, right] }) :
        node({ kind: "binary", start: left.start, end: right.end, op: op === "^" && grammar.excelNumericHandlers ? "EXCEL.^" : op === "==" ? "=" : op === "!=" ? "<>" : op, left, right });
    }
    return left;
  }
  try {
    let root = expression(0); space(); if (offset !== source.length) fail();
    if (hasLabels) {
      // Calc GetRefColRowNames inspects immediate token neighbors, including
      // explicit parentheses and argument separators, before selecting a scalar.
      type Neighbor = "binary" | "intersection" | "other";
      const select = (value: FormulaNode, before: Neighbor, after: Neighbor): FormulaNode => {
        options.signal?.throwIfAborted();
        if (value.kind === "reference" && value.label) return { ...value, label: { ...value.label,
          scalar: before !== "intersection" && after !== "intersection" && (before === "binary" || after === "binary") } };
        if (value.kind === "parentheses") return { ...value, child: select(value.child, "other", "other") };
        if (value.kind === "unary") return { ...value, child: select(value.child, value.op === "%" ? before : "binary", value.op === "%" ? "binary" : after) };
        if (value.kind === "binary") {
          const neighbor = value.op === "intersection" || value.op === "label-intersection" ? "intersection" : "binary";
          return { ...value, left: select(value.left, before, neighbor), right: select(value.right, neighbor, after) };
        }
        if (value.kind === "invoke") return { ...value, callee: select(value.callee, "other", "other"), args: value.args.map(child => select(child, "other", "other")) };
        if (value.kind === "call") return { ...value, args: value.args.map(child => select(child, "other", "other")) };
        if (value.kind === "array") return { ...value, rows: value.rows.map(row => row.map(child => select(child, "other", "other"))) };
        return value;
      };
      root = select(root, "binary", "binary");
    }
    const sheetNames = options.workbook ? Object.freeze(Object.fromEntries(options.workbook.sheets.map(sheet => {
      options.signal?.throwIfAborted();
      return [sheet.id, sheet.name];
    }))) : undefined;
    return { ok: true, document: { source, grammar, position: { ...position }, root,
      ...(options.arrayStringLiterals ? { arrayStringLiterals: true } : {}), ...(sheetNames ? { sheetNames,
        sheetOrder: Object.freeze(options.workbook!.sheets.map(sheet => sheet.id)),
        sheetSizes: Object.freeze(Object.fromEntries(options.workbook!.sheets.map(sheet =>
          [sheet.id, Object.freeze({ ...sheet.size ?? DEFAULT_SHEET_SIZE })]))) } : {}) } };
  } catch (error) {
    if (error !== syntax) throw error;
    return { ok: false, source, diagnostic };
  }
}
