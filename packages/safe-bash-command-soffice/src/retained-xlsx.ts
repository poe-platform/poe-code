import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { calculateMissingXlsxFormulas } from "./xlsx-formulas.js";
import type { CellValue } from "@poe-code/spreadsheet-engine";
import { yieldTurn } from "safe-bash-contracts/yield";
import { resolvePath } from "@poe-code/safe-fs/core";
import { xlsxDisplayText } from "./xlsx-dates.js";
import { RetainedSpans } from "./retained-spans.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { createZipCodec } from "@poe-code/office-package/zip";
import { openRetainedXml, openRetainedXmlDocument, resolveOfficeResources, type RetainedXmlDocument, type RetainedXmlNode, type RetainedXml, type XmlLexicalToken, type XmlRange } from "@poe-code/office-xml";
import { IntegerTable, PagedStorage } from "@poe-code/safe-fs/storage";
import { retainXmlText } from "./retained-xml-text.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";


class Cursor {
  readonly tokens: AsyncGenerator<XmlLexicalToken>;
  constructor(readonly xml: RetainedXml, private readonly storage: PagedStorage, private readonly signal: AbortSignal,
    document: RetainedXmlDocument, namespace: string, context: RetainedSofficeContext) { this.tokens = this.namespacedTokens(document, namespace, context); }
  private async *namespacedTokens(document: RetainedXmlDocument, namespace: string, context: RetainedSofficeContext): AsyncGenerator<XmlLexicalToken> {
    // Keep parser allocations separate from the contiguous cell text being retained.
    const stack = new PagedStorage(context), lengths = new IntegerTable(stack);
    const elements = document.elements(document.root);
    let depth = 0;
    let attributes: ReturnType<RetainedXmlDocument["attributes"]> | undefined;
    let attribute: RetainedXmlNode | undefined;
    try {
      for await (const token of this.xml.tokens()) {
        this.signal.throwIfAborted();
        if (token.kind === "start-name") {
          const next = await elements.next();
          if (next.done) throw new Error("Missing XLSX element");
          attributes = document.attributes(next.value);
          attribute = (await attributes.next()).value;
          let uri = "";
          for await (const bytes of document.namespace(next.value)) {
            uri += new TextDecoder().decode(bytes);
            if (uri.length > namespace.length) break;
          }
          // Namespace-free documents remain supported for existing callers.
          const length = uri === "" || uri === namespace ? next.value.localName.length : 0;
          await lengths.set(BigInt(depth++), BigInt(length));
          yield { ...token, range: { start: token.range.start + token.range.length - length, length } };
        } else if (token.kind === "attribute-name" && attribute && attribute.name.start === token.range.start) {
          let uri = "";
          const relationshipNamespace = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
          for await (const bytes of document.namespace(attribute)) {
            uri += new TextDecoder().decode(bytes);
            if (uri.length > relationshipNamespace.length) break;
          }
          yield { ...token, range: uri === "" || uri === relationshipNamespace ? attribute.localName : token.range };
          attribute = (await attributes!.next()).value;
        } else if (token.kind === "end-name") {
          const length = Number(await lengths.get(BigInt(--depth)));
          yield { ...token, range: { start: token.range.start + token.range.length - length, length } };
        } else {
          if (token.kind === "start-end") {
            await attributes?.return(undefined); attributes = undefined; attribute = undefined;
            if (token.empty) depth--;
          }
          yield token;
        }
      }
    } finally {
      try { await attributes?.return(undefined); }
      finally { try { await elements.return(undefined); } finally { await stack.close(); } }
    }
  }
  async name(range: XmlRange): Promise<string> {
    if (range.length > 16) return "";
    let text = "";
    for await (const bytes of this.xml.read(range)) text += new TextDecoder().decode(bytes);
    return text;
  }
  async open(attribute?: (name: string, range: XmlRange) => Promise<void>): Promise<number | undefined> {
    let name = "";
    for (;;) {
      this.signal.throwIfAborted();
      const next = await this.tokens.next(); if (next.done) return undefined;
      if (next.value.kind === "attribute-name") name = await this.name(next.value.range);
      else if (next.value.kind === "attribute-value" && attribute) {
        await attribute(name, next.value.range);
      }
      else if (next.value.kind === "start-end") return next.value.empty ? undefined : next.value.range.start;
    }
  }
  async field(tag: string, exact?: XmlRange): Promise<SofficeSnapshot | undefined> {
    const start = await this.open(); if (start === undefined) return undefined;
    async function* text(cursor: Cursor): AsyncGenerator<Uint8Array> {
      for (;;) {
        cursor.signal.throwIfAborted();
        const next = await cursor.tokens.next(); if (next.done) return;
        if (next.value.kind === "end-name" && await cursor.name(next.value.range) === tag) return;
        if (next.value.kind === "text") yield* cursor.xml.read(next.value.range);
      }
    }
    const value = await retainXmlText(this.storage, text(this), this.signal, false);
    return exact && start !== exact.start + exact.length + 1 ? undefined : value;
  }
}

/** XLSX cat keeps shared strings, cells and output spans in caller-owned storage. */
export async function retainXlsxText(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext, document?: RetainedOfficeBlocks, displayFormats: boolean | "standard" = false, exportFormulas = false, sheetNames?: string[]): Promise<SofficeSnapshot> {
  const { signal } = context, codec = createZipCodec(), limits = resolveOfficeResources({ archiveLimits: { chunkSize: 16384 } }).archiveLimits;
  let shared: SofficeSnapshot | undefined, sheet: SofficeSnapshot | undefined, fallback: SofficeSnapshot | undefined, fallbackName: string | undefined;
  let stylesXml: SofficeSnapshot | undefined, workbookXml: SofficeSnapshot | undefined, relationshipsXml: SofficeSnapshot | undefined;
  const worksheets = new Map<string, SofficeSnapshot>();
  const formulaEntries = new Map<string, SofficeSnapshot>();
  await codec.readZipArchive({ size: source.size, read: (offset, maximum) => storage.read(source.position + offset, Math.min(16384, maximum, source.size - offset)) }, limits, signal, {
    storage, async onEntry(entry) {
      if (fallbackName === undefined && entry.name.startsWith("xl/worksheets/sheet")) fallbackName = entry.name;
      const formulaEntry = ["xl/workbook.xml", "xl/_rels/workbook.xml.rels", "xl/sharedStrings.xml"].includes(entry.name) || entry.name.startsWith("xl/worksheets/") && entry.name.endsWith(".xml");
      const selected = formulaEntry || displayFormats && entry.name === "xl/styles.xml";
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of codec.decodeZipEntry(entry, limits, signal)) {
        signal.throwIfAborted(); if (selected) { await storage.append(bytes); size += bytes.length; }
      }
      if (formulaEntry) formulaEntries.set(entry.name, { position, size });
      if (sheetNames && entry.name.startsWith("xl/worksheets/") && entry.name.endsWith(".xml")) worksheets.set(entry.name, { position, size });
      if (entry.name === "xl/_rels/workbook.xml.rels") relationshipsXml = { position, size };
      if (entry.name === "xl/styles.xml") stylesXml = { position, size };
      if (entry.name === "xl/workbook.xml") workbookXml = { position, size };
      if (entry.name === "xl/sharedStrings.xml") shared = { position, size };
      if (entry.name === "xl/worksheets/sheet1.xml") sheet = { position, size };
      if (entry.name === fallbackName) fallback = { position, size };
    }
  });
  const strings = new IntegerTable(storage); let stringCount = 0;
  const open = async (snapshot: SofficeSnapshot) => openRetainedXml((async function* () {
    for (let offset = 0; offset < snapshot.size; offset += 16384) {
      signal.throwIfAborted(); yield new Uint8Array(await storage.read(snapshot.position + offset, Math.min(16384, snapshot.size - offset)));
    }
  })(), { signal, workingStorage: { fs: context.fs, directory: context.cwd } });
  const parse = async (snapshot: SofficeSnapshot, run: (cursor: Cursor) => Promise<void>,
    namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main") => {
    const xml = await open(snapshot); let failed = true;
    try {
      const document = await openRetainedXmlDocument(xml.read({ start: 0, length: xml.byteLength }),
        { signal, workingStorage: { fs: context.fs, directory: context.cwd } });
      const cursor = new Cursor(xml, storage, signal, document, namespace, context);
      try { await run(cursor); failed = false; }
      finally { try { await cursor.tokens.return(undefined); } finally { await document.close(); } }
    } finally { await xml.close().catch(error => { if (!failed) throw error; }); }
  };
  const formats = new IntegerTable(storage), styles = new IntegerTable(storage);
  let date1904 = false;
  if (displayFormats && workbookXml) await parse(workbookXml, async cursor => {
    for await (const token of cursor.tokens) if (token.kind === "start-name" && await cursor.name(token.range) === "workbookPr")
      await cursor.open(async (name, range) => { if (name === "date1904") date1904 = ["1", "true", "on"].includes(await cursor.name(range)); });
  });
  if (displayFormats && stylesXml) await parse(stylesXml, async cursor => {
    let inCells = false, count = 0;
    for await (const token of cursor.tokens) {
      const name = await cursor.name(token.range);
      if (name === "cellXfs") { inCells = token.kind === "start-name" && await cursor.open() !== undefined; continue; }
      if (token.kind !== "start-name") continue;
      if (name === "numFmt") {
        let id = NaN, value: SofficeSnapshot | undefined;
        await cursor.open(async (name, range) => {
          if (name === "numFmtId") id = Number(await cursor.name(range));
          else if (name === "formatCode") value = await retainXmlText(storage, cursor.xml.read(range), signal, false);
        });
        if (value && Number.isSafeInteger(id) && id >= 0) {
          await formats.set(BigInt(id) * 2n, BigInt(value.position));
          await formats.set(BigInt(id) * 2n + 1n, BigInt(value.size));
        }
      } else if (name === "xf" && inCells) {
        let id = 0;
        await cursor.open(async (name, range) => { if (name === "numFmtId") id = Number(await cursor.name(range)); });
        if (Number.isSafeInteger(id) && id >= 0) await styles.set(BigInt(count), BigInt(id));
        count++;
      }
    }
  });
  if (shared) await parse(shared, async cursor => {
    const spans = new RetainedSpans(storage, signal);
    for (;;) {
      const next = await cursor.tokens.next(); if (next.done) break;
      if (next.value.kind !== "start-name" || await cursor.name(next.value.range) !== "si" || await cursor.open() === undefined) continue;
      const first = spans.count;
      for (;;) {
        const token = await cursor.tokens.next(); if (token.done) break;
        const name = await cursor.name(token.value.range);
        if (token.value.kind === "end-name" && name === "si") break;
        if (token.value.kind === "start-name" && name === "t") { const value = await cursor.field("t"); if (value) await spans.add(value); }
      }
      const value = await decodeString(storage, await spans.finish(first), signal);
      await strings.set(BigInt(stringCount * 2), BigInt(value.position)); await strings.set(BigInt(stringCount * 2 + 1), BigInt(value.size)); stringCount++;
    }
  });
  const selectedSheets: { name: string; source: SofficeSnapshot }[] = [];
  if (sheetNames && workbookXml && relationshipsXml) {
    const targets = new Map<string, string>();
    const attributeText = async (cursor: Cursor, range: XmlRange) => {
      const span = await retainXmlText(storage, cursor.xml.read(range), signal, false);
      let text = "";
      const decoder = new TextDecoder();
      for (let offset = 0; offset < span.size; offset += 16384) {
        signal.throwIfAborted();
        text += decoder.decode(await storage.read(span.position + offset, Math.min(16384, span.size - offset)), { stream: true });
      }
      return text + decoder.decode();
    };
    await parse(relationshipsXml, async cursor => {
      for await (const token of cursor.tokens) if (token.kind === "start-name" && await cursor.name(token.range) === "Relationship") {
        let id = "", target = "";
        await cursor.open(async (name, range) => {
          if (name === "Id") id = await attributeText(cursor, range);
          if (name === "Target") target = await attributeText(cursor, range);
        });
        targets.set(id, resolvePath("/xl", target).slice(1));
      }
    }, "http://schemas.openxmlformats.org/package/2006/relationships");
    await parse(workbookXml, async cursor => {
      for await (const token of cursor.tokens) if (token.kind === "start-name" && await cursor.name(token.range) === "sheet") {
        let name = "", id = "";
        await cursor.open(async (key, range) => {
          if (key === "name") name = await attributeText(cursor, range);
          if (key.split(":").at(-1) === "id") id = await attributeText(cursor, range);
        });
        const source = worksheets.get(targets.get(id) ?? "");
        if (!source) throw new Error(`Missing worksheet: ${name}`);
        selectedSheets.push({ name, source });
      }
    });
  } else if (sheetNames) {
    for (const [index, source] of Array.from(worksheets.values()).entries()) selectedSheets.push({ name: `Sheet${index + 1}`, source });
  } else if (sheet ?? fallback) selectedSheets.push({ name: "Sheet1", source: (sheet ?? fallback)! });
  const empty = { position: 0, size: 0 };
  const output = new RetainedSpans(storage, signal, !document), tab = { position: await storage.append(Uint8Array.of(9)), size: 1 }, newline = { position: await storage.append(Uint8Array.of(10)), size: 1 };
  let formulaXml: Map<string, string> | undefined;
  for (const [index, selected] of selectedSheets.entries()) {
    let calculated = new Map<string, CellValue>();
    let hasFormulas = false;
    if (!exportFormulas) await parse(selected.source, async cursor => {
      for await (const token of cursor.tokens) if (token.kind === "start-name" && await cursor.name(token.range) === "f") { hasFormulas = true; break; }
    });
    if (hasFormulas) {
      if (!formulaXml) {
        formulaXml = new Map();
        for (const [name, snapshot] of formulaEntries) {
          const decoder = new TextDecoder(); let text = "";
          for (let offset = 0; offset < snapshot.size; offset += 16384) {
            signal.throwIfAborted();
            text += decoder.decode(await storage.read(snapshot.position + offset, Math.min(16384, snapshot.size - offset)), { stream: true });
          }
          formulaXml.set(name, text + decoder.decode());
        }
      }
      const path = [...formulaEntries].find(([, source]) => source.position === selected.source.position)![0];
      const calculation = calculateMissingXlsxFormulas(formulaXml, path, signal);
      let step = calculation.next();
      while (!step.done) { await yieldTurn(signal); step = calculation.next(); }
      calculated = step.value;
    }
    if (index) await document?.addPageBreak();
    sheetNames?.push(selected.name);
    document?.beginTable();
    const equals = exportFormulas ? { position: await storage.append(Uint8Array.of(61)), size: 1 } : undefined;
    let rows = 0;
    await parse(selected.source, async cursor => {
      for (;;) {
        const next = await cursor.tokens.next(); if (next.done) break;
        if (next.value.kind !== "start-name" || await cursor.name(next.value.range) !== "row") continue;
        let number = rows + 1;
        const start = await cursor.open(async (name, range) => {
          if (name === "r") {
            const value = Number(await cursor.name(range));
            if (Number.isSafeInteger(value) && value > 0 && value <= 1048576) number = value;
          }
        });
        while (rows < number - 1) {
          signal.throwIfAborted();
          if (rows++) await output.add(newline);
          await document?.cell(empty, false, false); await document?.endRow();
        }
        if (rows++) await output.add(newline);
        let columns = 0;
        if (start !== undefined) for (;;) {
          const next = await cursor.tokens.next(); if (next.done) break;
          const name = await cursor.name(next.value.range);
          if (next.value.kind === "end-name" && name === "row") break;
          if (next.value.kind !== "start-name" || name !== "c") continue;
          let style = 0;
          let type = "", typed = false, column: number | undefined;
          const start = await cursor.open(async (name, range) => {
            if (name === "s") style = Number(await cursor.name(range));
            const local = name.split(":").at(-1);
            if (local === "t" && !typed && range.length) { type = await cursor.name(range); typed = true; }
            else if (local?.toLowerCase() === "r" && column === undefined) column = await columnIndex(cursor.xml, range);
          });
          let value: SofficeSnapshot | undefined, inline: SofficeSnapshot | undefined, formula: SofficeSnapshot | undefined;
          if (start !== undefined) for (;;) {
            const next = await cursor.tokens.next(); if (next.done) break;
            const name = await cursor.name(next.value.range);
            if (next.value.kind === "end-name" && name === "c") break;
            if (next.value.kind === "start-name" && name === "v" && !value) value = await cursor.field("v", next.value.range);
            else if (next.value.kind === "start-name" && name === "t" && !inline) inline = await cursor.field("t");
            else if (exportFormulas && next.value.kind === "start-name" && name === "f") formula = await cursor.field("f");
          }
          while (column !== undefined && columns < column) { if (columns++) await output.add(tab); await document?.cell(empty, false, false); signal.throwIfAborted(); }
          if (columns++) await output.add(tab);
          if (formula?.size && equals) {
            const spans = new RetainedSpans(storage, signal);
            await spans.add(equals); await spans.add(formula);
            value = await spans.finish();
            type = "str";
          } else if (type === "inlineStr" || type === "str") {
            const text = type === "inlineStr" ? inline : value;
            value = text ? await decodeString(storage, text, signal) : undefined;
          } else if (type === "s" && value) {
            const index = await sharedIndex(storage, value, signal);
            value = Number.isSafeInteger(index) && index >= 0 && index < stringCount ? { position: Number(await strings.get(BigInt(index * 2))), size: Number(await strings.get(BigInt(index * 2 + 1))) } : undefined;
          }
          const result = calculated.get(`${rows - 1}:${columns - 1}`);
          if (result) {
            type = result.kind === "string" ? "str" : result.kind === "boolean" ? "b" : result.kind === "error" ? "e" : "n";
            const bytes = new TextEncoder().encode(result.kind === "blank" ? "" : String(result.kind === "boolean" ? Number(result.value) : result.value));
            value = { position: await storage.append(bytes), size: bytes.length };
          }
          if (displayFormats && value && (type === "" || type === "n") && value.size <= 64 && Number.isSafeInteger(style) && style >= 0) {
            const id = await styles.get(BigInt(style)) ?? 0n, size = Number(await formats.get(id * 2n + 1n) ?? 0n);
            let format: string | number = Number(id);
            if (size) {
              const position = Number(await formats.get(id * 2n)), decoder = new TextDecoder();
              format = "";
              for (let offset = 0; offset < size; offset += 16384) {
                signal.throwIfAborted();
                format += decoder.decode(await storage.read(position + offset, Math.min(16384, size - offset)), { stream: true });
              }
              format += decoder.decode();
            }
            const raw = new TextDecoder().decode(await storage.read(value.position, value.size));
            const text = xlsxDisplayText(raw, format, date1904, displayFormats !== "standard");
            if (text !== raw) { const bytes = new TextEncoder().encode(text); value = { position: await storage.append(bytes), size: bytes.length }; }
          }
          if (type === "b" && value && value.size <= 5) {
            const raw = new TextDecoder().decode(await storage.read(value.position, value.size));
            const bytes = new TextEncoder().encode(raw === "1" || raw === "true" ? "TRUE" : "FALSE");
            value = { position: await storage.append(bytes), size: bytes.length };
          }
          if (value) await output.add(value);
          await document?.cell(value ?? empty, false, ["s", "inlineStr", "str"].includes(type));
        }
        if (!columns) await document?.cell(empty, false, false);
        await document?.endRow();
      }
    });
    await document?.endTable(true);
  }
  if (!selectedSheets.length) { document?.beginTable(); await document?.endTable(true); }
  return output.finish();
}

async function columnIndex(xml: RetainedXml, range: XmlRange): Promise<number | undefined> {
  let column = 0, digits = 0, letters = 0;
  for await (const bytes of xml.read(range)) for (const byte of bytes) {
    const upper = byte >= 97 && byte <= 122 ? byte - 32 : byte;
    if (upper >= 65 && upper <= 90 && !digits) { column = column * 26 + upper - 64; letters++; }
    else if (byte >= 48 && byte <= 57 && letters) digits++;
    else return undefined;
  }
  if (!letters || !digits) return undefined;
  if (!Number.isSafeInteger(column)) throw new RangeError("Column index exceeds safe storage addressing");
  return column - 1;
}

async function sharedIndex(storage: PagedStorage, source: SofficeSnapshot, signal: AbortSignal): Promise<number> {
  let value = 0, sign = 1, started = false, digits = false;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  for (let offset = 0; offset < source.size; offset += 16384) {
    signal.throwIfAborted();
    for (const character of decoder.decode(await storage.read(source.position + offset, Math.min(16384, source.size - offset)), { stream: true })) {
      if (!started && !character.trim()) continue;
      if (!started && (character === "+" || character === "-")) { started = true; sign = character === "-" ? -1 : 1; continue; }
      started = true;
      if (character < "0" || character > "9") return digits ? sign * value : NaN;
      digits = true; value = value * 10 + Number(character);
    }
  }
  return digits ? sign * value : NaN;
}

/** Decode after XML entities, keeping escapes and surrogate pairs intact across pages. */
async function decodeString(storage: PagedStorage, source: SofficeSnapshot, signal: AbortSignal): Promise<SofficeSnapshot> {
  const position = storage.allocate(0), decoder = new TextDecoder("utf-8", { ignoreBOM: true }), encoder = new TextEncoder();
  let pending = "", decoded = "", size = 0;
  for (let offset = 0; offset < source.size; offset += 16384) {
    signal.throwIfAborted();
    pending += decoder.decode(await storage.read(source.position + offset, Math.min(16384, source.size - offset)), { stream: true });
    let end = 0;
    while (end < pending.length - 7) {
      end += pending[end] === "_" && decodeXlsxString(pending.slice(end, end + 7)).length === 1 ? 7 : 1;
    }
    decoded += decodeXlsxString(pending.slice(0, end));
    pending = pending.slice(end);
    decoded = decoded.replaceAll("\r\n", "\n");
    // Keep the final character for a possible surrogate pair or CRLF.
    const tail = decoded.length > 1 && decoded.charCodeAt(decoded.length - 1) >= 0xdc00 && decoded.charCodeAt(decoded.length - 1) <= 0xdfff ? 2 : 1;
    const bytes = encoder.encode(decoded.slice(0, -tail));
    await storage.append(bytes); size += bytes.length;
    decoded = decoded.slice(-tail);
  }
  const bytes = encoder.encode((decoded + decodeXlsxString(pending + decoder.decode())).replaceAll("\r\n", "\n"));
  await storage.append(bytes); size += bytes.length;
  return { position, size };
}
