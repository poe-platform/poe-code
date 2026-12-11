import { SsconvertError } from "@poe-code/spreadsheet-engine/contracts";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import type { Workbook, UnsupportedRecord, ImportedValue } from "@poe-code/spreadsheet-ast";
import { retainedExternalNameDefinitions, externalNameKey, type ExternalBookDefinitions, type ExternalNameDefinition } from "@poe-code/spreadsheet-engine/codecs/external-name-definitions";
import type { FormulaNode, ParsePosition } from "@poe-code/spreadsheet-engine/formulas/ast";
import { metadataNode, escapeXlsx, type MetadataNode, type ElementWriter } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { excelGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { quoteFormulaString, serializeReference } from "@poe-code/spreadsheet-engine/formulas/serialization";

/** An XLSX link table is ordered independently of workbook relationship IDs. */
export class XlsxExternalLinkWriter {
  readonly books = new Map<string, { index: number; sheets: Map<string, string>; names: Map<string, { name: string; sheet?: string }>; definitions: ReadonlyMap<string, ExternalNameDefinition> }>();
  readonly handled = new Set<UnsupportedRecord>();
  private readonly caches = new Map<string, { record: UnsupportedRecord; node: MetadataNode }>();
  private readonly definitions: Map<string, ExternalBookDefinitions>;
  constructor(book: Workbook, private readonly charge: (amount?: number) => void) {
    this.definitions = retainedExternalNameDefinitions(book, charge);
    for (const record of book.unsupportedRecords ?? []) {
      charge();
      if (record.kind !== "externalLink" || !record.data || typeof record.data !== "object" || Array.isArray(record.data)) continue;
      const retained = (record.data as Readonly<Record<string, ImportedValue>>).externalNameDefinitions;
      if (!retained || typeof retained !== "object" || Array.isArray(retained) || !("workbook" in retained) || typeof retained.workbook !== "string") continue;
      const node = metadataNode(record.data, charge);
      if (node) this.caches.set(retained.workbook, { record, node });
    }
  }
  private register(workbook: string, sheets: readonly (string | undefined)[]) {
    this.charge(workbook.length + 1);
    let book = this.books.get(workbook);
    if (!book) {
      const retained = this.definitions.get(workbook);
      book = { index: this.books.size + 1, sheets: new Map(), names: new Map(), definitions: retained?.names ?? new Map() };
      this.books.set(workbook, book);
      for (const sheet of retained?.sheets ?? []) {
        this.charge(sheet.length + 1);
        book.sheets.set(foldSheetName(sheet), sheet);
      }
    }
    for (const sheet of sheets) if (sheet !== undefined) { this.charge(sheet.length + 1); const key = foldSheetName(sheet); if (!book.sheets.has(key)) book.sheets.set(key, sheet); }
    return book;
  }
  cache(target: string, xml: ElementWriter): string {
    const retained = this.caches.get(target);
    const render = (node: MetadataNode): string => {
      this.charge();
      if (node.namespace !== "http://schemas.openxmlformats.org/spreadsheetml/2006/main" ||
        Object.keys(node.attributes).some(name => name === "xmlns" || name.includes(":") && name !== "xml:space"))
        throw new SsconvertError("unsupported-feature", "Unsupported XLSX external cache namespace or relationship");
      return xml(node.name, node.attributes, escapeXlsx(node.text) + node.children.map(render).join(""));
    };
    const book = retained?.node.children.find(node => node.name === "externalBook");
    const cache = book?.children.find(node => node.name === "sheetDataSet");
    const result = cache ? render(cache) : xml("sheetDataSet");
    if (retained && book && retained.node.children.length === 1 && !retained.node.text.trim()
      && !Object.keys(retained.node.attributes).length && !book.text.trim()
      && Object.keys(book.attributes).every(name => {
        this.charge(); return name.endsWith(":id")
          && book.attributeNamespaces?.[name] === "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
      }) && book.children.every(node => {
        this.charge(); return node.namespace === book.namespace && ["sheetNames", "definedNames", "sheetDataSet"].includes(node.name);
      })) this.handled.add(retained.record);
    return result;
  }
  reference(node: Extract<FormulaNode, { kind: "reference" }>, position: ParsePosition): string {
    if (node.first.sheet && node.last?.sheet && foldSheetName(node.first.sheet) !== foldSheetName(node.last.sheet)) {
      const sheets = this.definitions.get(node.first.workbook!)?.sheets;
      const endpoints = [foldSheetName(node.first.sheet), foldSheetName(node.last.sheet)];
      if (!sheets || endpoints.some(endpoint => !sheets.some(sheet => {
        this.charge(sheet.length + 1);
        return foldSheetName(sheet) === endpoint;
      }))) throw new SsconvertError("unsupported-feature", "XLSX external span requires retained sheet order");
    }
    const { index } = this.register(node.first.workbook!, [node.first.sheet, node.last?.sheet]);
    const sheet = node.first.sheet ?? position.sheet;
    const span = node.last?.sheet && node.last.sheet !== sheet ? sheet + ":" + node.last.sheet : sheet;
    const { workbook: ignoredFirstBook, sheet: ignoredFirstSheet, sheetRelative: ignoredFirstRelative, ...first } = node.first;
    const { workbook: ignoredLastBook, sheet: ignoredLastSheet, sheetRelative: ignoredLastRelative, ...last } = node.last ?? node.first;
    const address = serializeReference(first, node.last ? last : undefined, excelGrammar, position);
    return quoteFormulaString(`[${index}]${span}`, "'", excelGrammar) + "!" + address;
  }
  name(node: Extract<FormulaNode, { kind: "name" }>): string {
    const book = this.register(node.workbook!, [node.sheet]);
    this.charge(node.name.length + 1); book.names.set(externalNameKey(node.name, node.sheet), { name: node.name, ...(node.sheet === undefined ? {} : { sheet: node.sheet }) });
    const { index } = book;
    return (node.sheet ? quoteFormulaString(`[${index}]${node.sheet}`, "'", excelGrammar) : `[${index}]`) + "!" + node.name;
  }
}
