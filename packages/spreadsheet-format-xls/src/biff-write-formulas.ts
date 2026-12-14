import { retainedExternalNameDefinitions, externalNameKey, type ExternalBookDefinitions, type ExternalNameDefinition } from "@poe-code/spreadsheet-engine/codecs/external-name-definitions";
import { retainedBiffExternalNames, type RetainedExternalName } from "./biff-external-definitions.js";
import { SsconvertError, type CapabilityContext, type Diagnostic } from "@poe-code/spreadsheet-engine/contracts";
import type { Workbook, CellValue, NamedExpression } from "@poe-code/spreadsheet-ast";
import type { FormulaNode, ParsePosition, ReferenceEndpoint } from "@poe-code/spreadsheet-engine/formulas/ast";
import { excelGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { parseNamedExpression } from "@poe-code/spreadsheet-engine/formulas/named-expressions";
import { biffFunctions } from "./biff-source.js";
import { isBiffRadicalArea } from "./biff-formulas.js";
import { biffString, biffError } from "./biff-write.js";
import { words } from "./biff-write-binary.js";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { expandIndexSheetAreas } from "@poe-code/spreadsheet-engine/formulas/index-sheet-areas";

const operators: Readonly<Record<string, number>> = { "+": 3, "-": 4, "*": 5, "/": 6, "^": 7, "&": 8,
  "<": 9, "<=": 10, "=": 11, ">=": 12, ">": 13, "<>": 14, intersection: 15, union: 16, ":": 17 };
const functions = new Map(Object.entries(biffFunctions).map(([id, spec]) => [spec[0], { id: Number(id), min: spec[1], max: spec[2] }]));
// Gnumeric 1.12.61 ms-excel-read.c excel97_func_desc: these must be macros, not addins.
const macroFunctions = new Set(["AVERAGEIF", "AVERAGEIFS", "CUBEKPIMEMBER", "CUBEMEMBER", "CUBEMEMBERPROPERTY",
  "CUBERANKEDMEMBER", "CUBESET", "CUBESETCOUNT", "CUBEVALUE", "COUNTIFS", "IFERROR", "SUMIFS"]);

// Only registered Excel aliases with a BIFF representation are native functions.
const functionAliases = new Map(Object.entries(excelGrammar.functionAliases ?? {})
  .filter(([name]) => functions.has(name) || macroFunctions.has(name))
  .map(([name, alias]) => [alias, name]));

export interface CompiledBiffFormula {
  readonly tokens: Uint8Array;
  readonly tokenBoundaries: readonly number[];
  readonly arrays: Uint8Array;
  readonly arrayBoundaries: readonly number[];
  readonly arrayStrings: readonly { start: number; end: number }[];
  readonly diagnostics: readonly Diagnostic[];
  readonly nameDependencies: readonly number[];
}

export class BiffFormulaWriter {
  readonly externalSheets: { book?: number; first: number; last: number }[] = [];
  readonly externalBooks: { workbook: string; sheets: string[]; names: { name: string; sheet?: number; definition?: RetainedExternalName }[] }[] = [];
  readonly externNames: string[] = [];
  readonly macroNames: string[] = [];
  private readonly workbookIndices = new Map<string, number>();
  private readonly linkIndices = new Map<string, number>();
  private readonly relocations: { tokens: Uint8Array; offset: number; index: number; kind: "sheet" | "name" }[] = [];
  private readonly retainedNames: Map<string, Map<string, RetainedExternalName>>;
  private readonly portableNames: Map<string, ExternalBookDefinitions>;
  constructor(readonly book: Workbook, readonly revision: 7 | 8, readonly context: CapabilityContext) {
    this.retainedNames = revision === 8 ? retainedBiffExternalNames(book, context) : new Map();
    let work = 0;
    this.portableNames = revision === 8 ? retainedExternalNameDefinitions(book, (amount = 1) => {
      context.signal.throwIfAborted(); work += amount;
      if (work > (context.limits.workbookWork ?? context.limits.outputBytes * 8))
        throw new SsconvertError("resource-limit", "ssconvert BIFF external definition work limit exceeded");
    }) : new Map();
  }
  private externalBook(workbook: string): number {
    let index = this.workbookIndices.get(workbook);
    if (index === undefined) {
      index = this.externalBooks.length;
      const retained = this.retainedNames.get(workbook)?.values().next().value;
      const sheets = retained?.sheets ?? this.portableNames.get(workbook)?.sheets ?? [];
      if (sheets.length >= 0xfffe || sheets.some(sheet => !sheet || sheet.length > 31))
        throw new SsconvertError("unsupported-feature", "Excel BIFF external sheet table exceeds version limits");
      this.externalBooks.push({ workbook, sheets: [...sheets], names: [] });
      this.workbookIndices.set(workbook, index);
    }
    return index;
  }
  private externalScope(book: number, sheet: string): number {
    if (!sheet || sheet.length > 31) throw new SsconvertError("unsupported-feature", "Excel BIFF external sheet name exceeds version limits");
    const sheets = this.externalBooks[book]!.sheets;
    const key = foldSheetName(sheet);
    let index = sheets.findIndex(name => name !== undefined && foldSheetName(name) === key);
    if (index < 0) {
      index = sheets.length;
      if (index >= 0xfffe) throw new SsconvertError("unsupported-feature", "Excel BIFF external sheet index exceeds version limits");
      sheets.push(sheet);
    }
    return index;
  }
  private externalDefinition(bookIndex: number, definition: ExternalNameDefinition): RetainedExternalName {
    const book = this.externalBooks[bookIndex]!;
    const parsed = parseExpression(definition.expression, { position: { sheet: this.book.sheets[0]?.id ?? "", row: 0, column: 0 },
      signal: this.context.signal, maximumDepth: this.context.limits.formulaDepth,
      maximumLength: this.context.limits.workbookTextBytes ?? this.context.limits.outputBytes,
      maximumNodes: this.context.limits.workbookNodes ?? this.context.limits.cells });
    const unsupported = (): never => { throw new SsconvertError("unsupported-feature", "Unsupported BIFF external name definition"); };
    if (!parsed.ok) return unsupported();
    let root = parsed.document.root;
    while (root.kind === "parentheses") root = root.child;
    if (root.kind === "literal" && root.value.kind === "error")
      return { sheets: book.sheets, tokens: new Uint8Array([0x1c, biffError(root.value.value)]) };
    if (root.kind !== "reference" || root.label || root.first.workbook !== book.workbook || !root.first.sheet ||
      root.last?.workbook !== undefined && root.last.workbook !== book.workbook) return unsupported();
    const endpoints = [root.first, root.last ?? root.first];
    for (const endpoint of endpoints) {
      if (!endpoint.row || !endpoint.column || endpoint.row.relative || endpoint.column.relative ||
        !Number.isInteger(endpoint.row.value) || endpoint.row.value < 0 || endpoint.row.value > 65535 ||
        !Number.isInteger(endpoint.column.value) || endpoint.column.value < 0 || endpoint.column.value > 255) return unsupported();
    }
    const firstSheet = root.first.sheet, lastSheet = root.last?.sheet ?? firstSheet;
    if (foldSheetName(firstSheet) !== foldSheetName(lastSheet)) {
      // Appending an unknown endpoint would invent the membership of the span.
      const sheets = this.portableNames.get(book.workbook)?.sheets;
      if (!sheets?.some(sheet => foldSheetName(sheet) === foldSheetName(firstSheet)) ||
        !sheets.some(sheet => foldSheetName(sheet) === foldSheetName(lastSheet))) return unsupported();
    }
    const tokens = new Uint8Array(root.last ? 13 : 9), view = new DataView(tokens.buffer);
    tokens[0] = root.last ? 0x3b : 0x3a;
    view.setUint16(1, this.externalScope(bookIndex, firstSheet), true);
    view.setUint16(3, this.externalScope(bookIndex, lastSheet), true);
    view.setUint16(5, root.first.row!.value, true);
    if (root.last) {
      view.setUint16(7, root.last.row!.value, true);
      view.setUint16(9, root.first.column!.value, true); view.setUint16(11, root.last.column!.value, true);
    } else view.setUint16(7, root.first.column!.value, true);
    return { sheets: book.sheets, tokens };
  }
  private sheetLink(book: number | undefined, first: number, last: number): number {
    const key = `${book ?? -1}:${first}:${last}`;
    let index = this.linkIndices.get(key);
    if (index === undefined) {
      index = this.externalSheets.length;
      this.externalSheets.push({ ...(book === undefined ? {} : { book }), first, last });
      this.linkIndices.set(key, index);
    }
    return index;
  }
  /** Resolve indices only after all cell, array and defined-name expressions are compiled. */
  finalize(definitions: readonly CompiledBiffFormula[] = []): readonly number[] {
    const count = (this.book.names?.length ?? 0) + this.macroNames.length;
    const discovered = new Int32Array(count).fill(-1), lowest = new Int32Array(count);
    const active = new Uint8Array(count), pending: number[] = [], order: number[] = [];
    let sequence = 0;
    for (let index = 0; index < count; index++) {
      if (discovered[index] !== -1) continue;
      const stack = [{ index, next: 0 }];
      while (stack.length) {
        this.context.signal.throwIfAborted();
        const current = stack[stack.length - 1]!;
        if (discovered[current.index] === -1) {
          discovered[current.index] = lowest[current.index] = sequence++;
          active[current.index] = 1;
          pending.push(current.index);
        }
        const dependencies = definitions[current.index]?.nameDependencies ?? [];
        if (current.next < dependencies.length) {
          const dependency = dependencies[current.next++]!;
          if (discovered[dependency] === -1) stack.push({ index: dependency, next: 0 });
          else if (active[dependency]) lowest[current.index] = Math.min(lowest[current.index]!, discovered[dependency]!);
        } else {
          stack.pop();
          if (stack.length) {
            const parent = stack[stack.length - 1]!.index;
            lowest[parent] = Math.min(lowest[parent]!, lowest[current.index]!);
          }
          if (lowest[current.index] === discovered[current.index]) {
            const component: number[] = [];
            let member: number;
            do {
              this.context.signal.throwIfAborted();
              member = pending.pop()!;
              active[member] = 0;
              component.push(member);
            } while (member !== current.index);
            // A cyclic component has no dependency-first order. Keep its own
            // declaration order without discarding ordering for other names.
            component.sort((left, right) => left - right);
            for (const name of component) order.push(name);
          }
        }
      }
    }
    const indices = new Map(order.map((index, position) => [index, position + 1]));
    let legacyCount = this.book.sheets.length + 2;
    const legacyBases = this.externalBooks.map(book => {
      const base = legacyCount; legacyCount += book.sheets.length + 1; return base;
    });
    if (this.revision === 7 && legacyCount > 32767)
      throw new SsconvertError("unsupported-feature", "Excel BIFF7 external link index exceeds version limits");
    for (const relocation of this.relocations) {
      this.context.signal.throwIfAborted();
      let index = relocation.kind === "sheet" ? relocation.index + Number(this.externNames.length > 0) : indices.get(relocation.index)!;
      if (relocation.kind === "sheet" && this.revision === 7) {
        const link = this.externalSheets[relocation.index]!;
        index = legacyBases[link.book!]! + (link.first === 0xfffe ? this.externalBooks[link.book!]!.sheets.length : link.first) + 1;
      }
      const view = new DataView(relocation.tokens.buffer, relocation.tokens.byteOffset);
      if (relocation.kind === "name" && this.revision === 8) view.setUint32(relocation.offset, index, true);
      else {
        if (index > 65535) throw new SsconvertError("unsupported-feature", "Excel BIFF formula index exceeds version limits");
        view.setUint16(relocation.offset, index, true);
      }
    }
    return order;
  }
  compile(source: string, sheet: string, row: number, column: number, definition?: NamedExpression, arrayStringLiterals?: boolean): CompiledBiffFormula {
    const parse = (expression: string, position: ParsePosition, literals = arrayStringLiterals ?? false): FormulaNode => {
      const parsed = parseExpression(expression, { maximumDepth: this.context.limits.formulaDepth, workbook: this.book, position, arrayStringLiterals: literals, signal: this.context.signal,
        maximumNodes: this.context.limits.workbookNodes ?? this.context.limits.cells,
        maximumLength: this.context.limits.workbookTextBytes ?? this.context.limits.outputBytes });
      if (!parsed.ok) throw new SsconvertError("unsupported-feature", `Cannot export Excel formula: ${expression}`);
      let work = 0;
      return expandIndexSheetAreas(parsed.document, () => {
        this.context.signal.throwIfAborted();
        if (++work > (this.context.limits.workbookNodes ?? this.context.limits.cells))
          throw new SsconvertError("resource-limit", "ssconvert BIFF formula node limit exceeded");
      }).root;
    };
    const relative = definition !== undefined;
    const root = definition ? parseNamedExpression(definition, this.book, parse, () => this.context.signal.throwIfAborted()) :
      parse(source, { sheet, row, column });
    const bytes: number[] = [], arrays: number[] = [], diagnostics: Diagnostic[] = [];
    const tokenBoundaries: number[] = [], arrayBoundaries: number[] = [];
    const arrayStrings: { start: number; end: number }[] = [];
    const boundary = () => {
      if (bytes.length && tokenBoundaries.at(-1) !== bytes.length) tokenBoundaries.push(bytes.length);
    };
    let sheetLossReported = false;
    const relocations: { offset: number; index: number; kind: "sheet" | "name" }[] = [];
    const push = (part: Uint8Array | readonly number[], target = bytes): void => {
      if (part.length > this.context.limits.outputBytes - bytes.length - arrays.length)
        throw new SsconvertError("resource-limit", "ssconvert BIFF formula bytes limit exceeded");
      for (const byte of part) target.push(byte);
    };
    const reference = (endpoint: ReferenceEndpoint): Uint8Array => {
      const r = endpoint.row!, c = endpoint.column!;
      const actualRow = r.value + (r.relative ? row : 0), actualColumn = c.value + (c.relative ? column : 0);
      if (actualRow < 0 || actualRow >= (this.revision === 8 ? 65536 : 16384) || actualColumn < 0 || actualColumn >= 256)
        throw new SsconvertError("unsupported-feature", "Excel BIFF formula reference exceeds version limits");
      const rowBits = relative && r.relative ? r.value : actualRow, colBits = relative && c.relative ? c.value : actualColumn;
      return this.revision === 8 ? words(rowBits, (colBits & 255) | (r.relative ? 0x8000 : 0) | (c.relative ? 0x4000 : 0)) :
        new Uint8Array([rowBits & 255, (rowBits >> 8 & 63) | (r.relative ? 128 : 0) | (c.relative ? 64 : 0), colBits & 255]);
    };
    const literal = (value: CellValue): void => {
      if (value.kind === "number") {
        if (value.value >= 0 && value.value <= 65535 && Number.isInteger(value.value)) push([30, ...words(value.value)]);
        else { const data = new Uint8Array(9); data[0] = 31; new DataView(data.buffer).setFloat64(1, value.value, true); push(data); }
      } else if (value.kind === "boolean") push([29, Number(value.value)]);
      else if (value.kind === "error") push([28, biffError(value.value)]);
      else if (value.kind === "blank") push([22]);
      else {
        const chunks: string[] = []; let chunk = "";
        for (const character of value.value) { if (chunk.length + character.length > 255) { chunks.push(chunk); chunk = ""; } chunk += character; }
        chunks.push(chunk);
        chunks.forEach((text, index) => {
          push([23]); push(biffString(text, this.revision, this.context, 1)); if (index) push([8]); boundary();
        });
        if (chunks.length > 1) push([21]);
      }
    };
    const visit = (node: FormulaNode): void => {
      this.context.signal.throwIfAborted();
      boundary();
      if (node.kind === "table-column") throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: table column reference in BIFF output");
      if (node.kind === "invoke") throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: function invocation in BIFF output");
      if (node.kind === "literal") literal(node.value);
      else if (node.kind === "omitted") push([22]);
      else if (node.kind === "parentheses") {
        visit(node.child);
        // One wrapper denotes the set itself. Additional wrappers are genuine
        // parentheses and must survive, including in aggregate arguments.
        if (node.child.kind !== "binary" || node.child.op !== "union") push([21]);
      }
      else if (node.kind === "unary") { visit(node.child); push([node.op === "+" ? 18 : node.op === "-" ? 19 : 20]); }
      else if (node.kind === "binary") {
        // BIFF's union importer extends an existing left set. PtgParen would
        // change evaluation rather than preserve an ordinary nested set.
        if (node.op === "union" && node.left.kind === "parentheses" &&
          node.left.child.kind === "binary" && node.left.child.op === "union")
          diagnostics.push({ code: "biff-loss-warning", severity: "warning",
            message: "BIFF flattens a nested left union set; reference-area structure may change" });
        const opcode = operators[node.op]; if (opcode === undefined) throw new SsconvertError("unsupported-feature", `Unsupported Excel operator '${node.op}'`);
        visit(node.left); visit(node.right); push([opcode]);
      } else if (node.kind === "reference") {
        if (node.label) {
          if (node.label.kind !== "radical" && node.label.semantics === "openformula")
            throw new SsconvertError("unsupported-feature", "Excel BIFF live label reference cannot retain OpenFormula automatic-range semantics");
          if (definition)
            throw new SsconvertError("unsupported-feature", "Excel BIFF live label reference in a named expression is not yet supported");
          const anchor = node.first, r = anchor.row, c = anchor.column;
          if (this.revision !== 8 || node.last || !r || !c || r.relative !== c.relative ||
            anchor.workbook !== undefined || anchor.sheet !== undefined)
            throw new SsconvertError("unsupported-feature", "Excel BIFF live label reference requires a local BIFF8 anchor with matching row/column relativity");
          // Unlike RefN in NAME/shared formulas, ELF stores an absolute label
          // address. ColElfU supplies one relative flag for both coordinates.
          const labelRow = r.value + (r.relative ? row : 0), labelColumn = c.value + (c.relative ? column : 0);
          if (labelRow < 0 || labelRow >= 65536 || labelColumn < 0 || labelColumn >= 256)
            throw new SsconvertError("unsupported-feature", "Excel BIFF live label reference exceeds version limits");
          const columnBits = labelColumn | (r.relative ? 0x8000 : 0) | (node.label.quoted ? 0x4000 : 0);
          if (node.label.kind === "radical") {
            const data = node.label.data;
            const areaClass = node.label.dataClass === "reference" ? 0x20 : node.label.dataClass === "value" ? 0x40 : 0x60;
            const preceding = node.label.preceding;
            if (preceding) {
              if (node.label.quoted || preceding.length >= 0x3fffffff)
                throw new SsconvertError("unsupported-feature", "Excel BIFF multiple label flags or count cannot be represented");
              const count = preceding.length + 1;
              push([0x18, 11, 0, 0, 0, 0]);
              push(words(count & 0xffff, Math.floor(count / 65536) | (r.relative ? 0x8000 : 0)), arrays);
              for (const ref of [...preceding.map(member => member.first), anchor]) {
                this.context.signal.throwIfAborted();
                if (!ref.row || !ref.column || ref.row.relative !== r.relative || ref.column.relative !== r.relative || ref.sheet !== undefined || ref.workbook !== undefined)
                  throw new SsconvertError("unsupported-feature", "Excel BIFF multiple labels require local cells with matching relativity");
                const bytes = reference(ref);
                push([bytes[0]!, bytes[1]!, bytes[2]!, 0], arrays);
              }
            } else push([0x18, 10, ...words(labelRow, columnBits)]);
            if (!data) push([areaClass | 0x0b, ...new Uint8Array(8)]);
            else {
              if ([data.first, data.last].some(ref => !ref.row || !ref.column || ref.sheet !== undefined || ref.workbook !== undefined))
                throw new SsconvertError("unsupported-feature", "Excel BIFF radical label requires a local explicit area");
              const first = reference(data.first), last = reference(data.last);
              const a = new DataView(first.buffer), b = new DataView(last.buffer);
              if (!isBiffRadicalArea(labelRow, labelColumn, [a.getUint16(0, true), b.getUint16(0, true), a.getUint16(2, true) & 255, b.getUint16(2, true) & 255]) ||
                preceding && (labelColumn !== first[2] || first[2] !== last[2]))
                throw new SsconvertError("unsupported-feature", "Excel BIFF radical label must adjoin its explicit area");
              push([areaClass | 5]); push(first.subarray(0, 2)); push(last.subarray(0, 2)); push(first.subarray(2)); push(last.subarray(2));
            }
          } else push([0x18, (node.label.axis === "row" ? 2 : 3) + (node.label.referenceClass === "value" ? 4 : 0), ...words(labelRow, columnBits)]);
          return;
        }
        if (!sheetLossReported && (node.first.sheetRelative && (node.first.sheet || node.last?.sheet) || node.last?.sheet && node.last.sheetRelative)) {
          // LibreOffice's BIFF exporter resolves tabs at the formula anchor and
          // writes fixed EXTERNSHEET links, losing explicit sheet relativity.
          const location = definition ? `name '${definition.name}'` :
            `cell '${this.book.sheets.find(candidate => candidate.id === sheet)?.name ?? sheet}' R${row + 1}C${column + 1}`;
          diagnostics.push({ code: "biff-loss-warning", severity: "warning",
            message: `Excel BIFF exports relative sheet references in ${location} as fixed sheet references; copying across sheets or evaluating names from another sheet can change results` });
          sheetLossReported = true;
        }
        if (node.last?.workbook && node.last.workbook !== node.first.workbook)
          throw new SsconvertError("unsupported-feature", "Excel BIFF range spans different workbooks");
        const endpoint = (ref: ReferenceEndpoint, end: boolean): ReferenceEndpoint => ({ ...ref,
          row: ref.row ?? { value: end ? this.revision === 8 ? 65535 : 16383 : 0, relative: false },
          column: ref.column ?? { value: end ? 255 : 0, relative: false } });
        const first = reference(endpoint(node.first, false)), last = node.last ? reference(endpoint(node.last, true)) : undefined;
        const qualified = node.first.sheet !== undefined || node.last?.sheet !== undefined || !!node.first.workbook;
        let index = 0, firstSheet = 0, lastSheet = 0;
        if (qualified) {
          if (node.first.workbook) {
            if (node.first.sheet === undefined) throw new SsconvertError("unsupported-feature", "Excel BIFF external reference requires a sheet");
            const lastName = node.last?.sheet ?? node.first.sheet;
            if (this.revision === 8 && foldSheetName(node.first.sheet) !== foldSheetName(lastName)) {
              const sheets = this.retainedNames.get(node.first.workbook)?.values().next().value?.sheets ??
                this.portableNames.get(node.first.workbook)?.sheets;
              const endpoints = [foldSheetName(node.first.sheet), foldSheetName(lastName)];
              if (!sheets || endpoints.some(endpoint => !sheets.some(sheet => foldSheetName(sheet) === endpoint)))
                throw new SsconvertError("unsupported-feature", "Excel BIFF external span requires retained sheet order");
            }
            const book = this.externalBook(node.first.workbook);
            firstSheet = this.externalScope(book, node.first.sheet);
            lastSheet = node.last?.sheet === undefined ? firstSheet : this.externalScope(book, node.last.sheet);
            if (this.revision === 7 && firstSheet !== lastSheet)
              throw new SsconvertError("unsupported-feature", "Excel BIFF7 external range cannot span sheets");
            index = this.sheetLink(book, firstSheet, lastSheet);
          } else {
            firstSheet = node.first.sheet === undefined ? this.book.sheets.findIndex(s => s.id === sheet) :
              this.book.sheets.findIndex(s => foldSheetName(s.name) === foldSheetName(node.first.sheet!));
            lastSheet = node.last?.sheet !== undefined ? this.book.sheets.findIndex(s => foldSheetName(s.name) === foldSheetName(node.last!.sheet!)) : firstSheet;
            if (firstSheet < 0) firstSheet = 0xffff;
            if (lastSheet < 0) lastSheet = 0xffff;
            index = this.sheetLink(undefined, firstSheet, lastSheet);
          }
        }
        push([qualified ? last ? 0x5b : 0x5a : last ? relative ? 0x4d : 0x45 : relative ? 0x4c : 0x44]);
        if (qualified) {
          if (this.revision === 8) { relocations.push({ offset: bytes.length, index, kind: "sheet" }); push(words(index)); }
          else { const prefix = new Uint8Array(14), view = new DataView(prefix.buffer);
            if (node.first.workbook) relocations.push({ offset: bytes.length, index, kind: "sheet" });
            else {
              const link = firstSheet === 0xffff ? this.book.sheets.length + 2 : firstSheet + 1;
              view.setInt16(0, -link, true); view.setUint16(10, firstSheet, true); view.setUint16(12, lastSheet, true);
            }
            push(prefix); }
        }
        if (last) { push(first.subarray(0, 2)); push(last.subarray(0, 2)); push(first.subarray(2)); push(last.subarray(2)); }
        else push(first);
      } else if (node.kind === "name") {
        if (node.relocation) throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: live name relocation in BIFF output");
        if (node.workbook) {
          const bookIndex = this.externalBook(node.workbook), book = this.externalBooks[bookIndex]!;
          const scope = node.sheet === undefined ? undefined : this.externalScope(bookIndex, node.sheet);
          let index = book.names.findIndex(name => name.name === node.name && name.sheet === scope);
          if (index < 0) {
            let definition = this.retainedNames.get(node.workbook)?.get(externalNameKey(node.name, node.sheet));
            const portable = this.portableNames.get(node.workbook)?.names.get(externalNameKey(node.name, node.sheet));
            if (!definition && portable) definition = this.externalDefinition(bookIndex, portable);
            index = book.names.length;
            book.names.push({ name: node.name, ...(scope === undefined ? {} : { sheet: scope }), ...(definition ? { definition } : {}) });
          }
          const link = this.sheetLink(bookIndex, this.revision === 7 ? 0xfffe : scope ?? 0xfffe, this.revision === 7 ? 0xfffe : scope ?? 0xfffe);
          const data = new Uint8Array(this.revision === 8 ? 7 : 25), view = new DataView(data.buffer);
          data[0] = 0x59;
          if (this.revision === 8) view.setUint32(3, index + 1, true);
          else {
            if (index >= 65535) throw new SsconvertError("unsupported-feature", "Excel BIFF external name index exceeds version limits");
            view.setUint16(11, index + 1, true);
          }
          relocations.push({ offset: bytes.length + 1, index: link, kind: "sheet" }); push(data);
          return;
        }
        const current = this.book.sheets.find(s => s.id === sheet) ??
          this.book.sheets.find(s => foldSheetName(s.name) === foldSheetName(sheet));
        const scope = node.sheet === undefined ? current :
          this.book.sheets.find(s => foldSheetName(s.name) === foldSheetName(node.sheet!));
        const matches = (name: { readonly name: string }): boolean => name.name === node.name;
        let index = node.workbook === "" && node.sheet === undefined ? -1 : this.book.names?.findIndex(n => matches(n) && n.sheet !== undefined && scope !== undefined &&
          n.sheet === scope.id) ?? -1;
        if (index < 0 && (node.sheet === undefined || scope !== undefined))
          index = this.book.names?.findIndex(n => matches(n) && n.sheet === undefined) ?? -1;
        if (index < 0) { push([28, 29]); return; }
        if (node.sheet !== undefined && scope !== undefined && this.revision === 8) {
          const data = new Uint8Array(7), view = new DataView(data.buffer);
          data[0] = 0x59;
          const scopeIndex = this.book.sheets.indexOf(scope);
          const externalIndex = this.sheetLink(undefined, scopeIndex, scopeIndex);
          relocations.push({ offset: bytes.length + 1, index: externalIndex, kind: "sheet" });
          view.setUint16(1, externalIndex, true); view.setUint16(3, index + 1, true);
          relocations.push({ offset: bytes.length + 3, index, kind: "name" });
          push(data);
        } else {
          // Internal NAME indices already identify their owning worksheet.
          // Calc cannot resolve our legacy NameX qualification for duplicates.
          const data = new Uint8Array(this.revision === 8 ? 5 : 15); data[0] = 0x43;
          new DataView(data.buffer).setUint16(1, index + 1, true);
          relocations.push({ offset: bytes.length + 1, index, kind: "name" }); push(data);
        }
      } else if (node.kind === "call") {
        const sourceName = node.name.toUpperCase();
        const name = functionAliases.get(sourceName) ?? sourceName, known = functions.get(name);
        const macro = macroFunctions.has(name), external = !known || known.id === 255;
        const spec = macro && name === "IFERROR" ? { id: 255, min: 2, max: 2 } : external ?
          { id: 255, min: node.args.length, max: node.args.length } : known!;
        if (external || macro) {
          const data = new Uint8Array(macro ? this.revision === 8 ? 5 : 15 : this.revision === 8 ? 7 : 25);
          const view = new DataView(data.buffer);
          if (macro) {
            const macroName = `_xlfn.${name}`;
            let index = this.macroNames.indexOf(macroName);
            if (index < 0) { index = this.macroNames.length; this.macroNames.push(macroName); }
            data[0] = 0x23; relocations.push({ offset: bytes.length + 1, index: (this.book.names?.length ?? 0) + index, kind: "name" });
            view.setUint16(1, (this.book.names?.length ?? 0) + index + 1, true);
          } else {
            let index = this.externNames.indexOf(name);
            if (index < 0) { index = this.externNames.length; this.externNames.push(name); }
            data[0] = 0x39;
            view.setUint16(1, this.revision === 8 ? 0 : this.book.sheets.length + 1, true);
            if (this.revision === 8) view.setUint32(3, index + 1, true);
            else {
              if (index >= 65535) throw new SsconvertError("unsupported-feature", "Excel BIFF formula index exceeds version limits");
              view.setUint16(11, index + 1, true);
            }
          }
          push(data);
        }
        const count = Math.min(node.args.length, spec.max);
        if (node.args.length > spec.max) diagnostics.push({ code: "biff-loss-warning", severity: "warning",
          message: `Too many arguments for function '${node.name}', MS Excel can only handle ${spec.max} not ${node.args.length}` });
        for (const arg of node.args.slice(0, count)) visit(arg);
        for (let i = count; i < spec.min; i++) push([22]);
        if (external || macro) push([0x42, Math.max(count, spec.min) + 1, ...words(255)]);
        else if (spec.min === spec.max) push([0x41, ...words(spec.id)]);
        else push([0x42, Math.max(count, spec.min), ...words(spec.id)]);
      } else {
        const columns = node.rows[0]?.length ?? 0;
        if (!columns || columns > 256 || node.rows.length > 65536) throw new SsconvertError("unsupported-feature", "Excel BIFF array dimensions exceed limits");
        push([0x40, ...new Uint8Array(7)]);
        push([this.revision === 8 ? columns - 1 : columns & 255, ...words(node.rows.length - (this.revision === 8 ? 1 : 0))], arrays);
        arrayBoundaries.push(arrays.length);
        for (const arrayRow of node.rows) for (const item of arrayRow) {
          if (item.kind !== "literal") throw new SsconvertError("unsupported-feature", "Excel BIFF array requires literals");
          const value = item.value;
          if (value.kind === "string") {
            const start = arrays.length + 4;
            push([2], arrays); push(biffString(value.value, this.revision, this.context, this.revision === 8 ? 2 : 1), arrays);
            if (this.revision === 8 && arrays.length > start) arrayStrings.push({ start, end: arrays.length });
          }
          else { const data = new Uint8Array(9), view = new DataView(data.buffer);
            data[0] = value.kind === "number" ? 1 : value.kind === "boolean" ? 4 : value.kind === "error" ? 16 : 0;
            if (value.kind === "number") view.setFloat64(1, value.value, true);
            else if (value.kind === "boolean") data[1] = Number(value.value);
            else if (value.kind === "error") data[1] = biffError(value.value); push(data, arrays); }
          arrayBoundaries.push(arrays.length);
        }
      }
      boundary();
    };
    visit(root);
    boundary();
    if (bytes.length > 0xffff)
      throw new SsconvertError("unsupported-feature", "Excel BIFF formula token length exceeds version limits");
    const tokens = new Uint8Array(bytes);
    for (const relocation of relocations) this.relocations.push({ ...relocation, tokens });
    return { tokens, tokenBoundaries, arrays: new Uint8Array(arrays), arrayBoundaries, arrayStrings, diagnostics,
      nameDependencies: relocations.filter(relocation => relocation.kind === "name").map(relocation => relocation.index) };
  }
}
