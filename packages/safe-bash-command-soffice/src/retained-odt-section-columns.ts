import {openRetainedXmlDocument, type RetainedXml, type RetainedXmlDocument, type RetainedXmlNode} from "@poe-code/office-xml";
import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {SpanMap} from "./retained-office-xml.js";
import type {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import type {RetainedSofficeContext} from "./retained-input.js";
import type {DocxStories} from "./docx-stories.js";
import {odtLength} from "./odt-length.js";

const textNamespace = "urn:oasis:names:tc:opendocument:xmlns:text:1.0";
const styleNamespace = "urn:oasis:names:tc:opendocument:xmlns:style:1.0";
const officeNamespace = "urn:oasis:names:tc:opendocument:xmlns:office:1.0";
const foNamespace = "urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0";
type Columns = Pick<DocxStories, "columnCount" | "columnGap" | "balanceColumns" | "columns" | "columnSeparator">;

/** Retain section membership by source position; body text and styles stay in caller storage. */
export async function retainOdtSectionColumns(source: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, blocks: RetainedOfficeBlocks): Promise<IntegerTable | undefined> {
  const {signal} = context;
  let hasSections = false;
  for await (const token of source.tokens()) {
    if (token.kind !== "start-name" || token.range.length > 256) continue;
    let name = "";
    for await (const bytes of source.read(token.range)) name += new TextDecoder().decode(bytes);
    if (name === "section" || name.endsWith(":section")) {hasSections = true; break;}
  }
  if (!hasSections) return undefined;
  const open = (xml: RetainedXml) => openRetainedXmlDocument(xml.read({start: 0, length: xml.byteLength}), {signal, workingStorage: {fs: context.fs, directory: context.cwd}});
  const content = await open(source);
  let definitions: RetainedXmlDocument | undefined;
  const small = async (bytes: AsyncIterable<Uint8Array>) => {
    const decoder = new TextDecoder(); let value = "", size = 0;
    for await (const chunk of bytes) {
      if ((size += chunk.length) > 4096) throw new Error("Invalid ODT section attribute");
      value += decoder.decode(chunk, {stream: true});
    }
    return value + decoder.decode();
  };
  const attribute = async (xml: RetainedXmlDocument, node: RetainedXmlNode, name: string, namespace: string) => {
    for await (const part of xml.attributes(node))
      if (await small(xml.raw(part.localName)) === name && await small(xml.namespace(part)) === namespace) return small(xml.text(part));
    return undefined;
  };
  const key = async (value: string) => {
    const bytes = new TextEncoder().encode(value);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  try {
    if (styles) definitions = await open(styles);
    const named = new SpanMap(storage, signal);
    let styleCount = 0;
    for (const xml of [definitions, content]) if (xml) for await (const node of xml.elements(xml.root)) {
      if (await small(xml.raw(node.localName)) !== "style" || await small(xml.namespace(node)) !== styleNamespace ||
          await attribute(xml, node, "family", styleNamespace) !== "section") continue;
      const name = await attribute(xml, node, "name", styleNamespace);
      if (name === undefined) continue;
      const value: Columns & {parent?: string} = {};
      const parent = await attribute(xml, node, "parent-style-name", styleNamespace);
      if (parent !== undefined) value.parent = parent;
      for await (const properties of xml.children(node)) {
        if (properties.kind !== "element" || await small(xml.raw(properties.localName)) !== "section-properties" || await small(xml.namespace(properties)) !== styleNamespace) continue;
        const unbalanced = await attribute(xml, properties, "dont-balance-text-columns", textNamespace);
        if (unbalanced !== undefined) value.balanceColumns = unbalanced !== "true" && unbalanced !== "1";
        for await (const columns of xml.children(properties)) {
          if (columns.kind !== "element" || await small(xml.raw(columns.localName)) !== "columns" || await small(xml.namespace(columns)) !== styleNamespace) continue;
          value.columnCount = Number(await attribute(xml, columns, "column-count", foNamespace) ?? 1);
          value.columnGap = odtLength(await attribute(xml, columns, "column-gap", foNamespace) ?? "0pt");
          if (!Number.isSafeInteger(value.columnCount) || value.columnCount < 1 || value.columnCount > 32767 || value.columnGap < 0)
            throw new Error("Invalid ODT section columns");
          const explicit: {weight: number; left: number; right: number}[] = [];
          value.columnSeparator = false;
          for await (const column of xml.children(columns)) {
            if (column.kind !== "element" || await small(xml.namespace(column)) !== styleNamespace) continue;
            const name = await small(xml.raw(column.localName));
            if (name === "column-sep") {value.columnSeparator = true; continue;}
            if (name !== "column") continue;
            const relative = await attribute(xml, column, "rel-width", styleNamespace);
            const weight = relative?.endsWith("*") ? Number(relative.slice(0, -1)) : 0;
            const left = odtLength(await attribute(xml, column, "start-indent", foNamespace) ?? "0pt");
            const right = odtLength(await attribute(xml, column, "end-indent", foNamespace) ?? "0pt");
            if (!Number.isSafeInteger(weight) || weight <= 0 || left < 0 || right < 0 || explicit.length >= value.columnCount)
              throw new Error("Invalid ODT explicit section columns");
            explicit.push({weight, left, right});
          }
          if (explicit.length) {
            if (explicit.length !== value.columnCount) throw new Error("Invalid ODT explicit column count");
            const margins = blocks.pageSize.margins ?? blocks.stories?.margins;
            const available = blocks.pageSize.width - (margins?.left ?? 54) - (margins?.right ?? 54);
            const total = explicit.reduce((sum, column) => sum + column.weight, 0);
            value.columns = explicit.map((column, index) => ({
              width: column.weight * available / total - column.left - column.right,
              gap: column.right + (explicit[index + 1]?.left ?? 0)
            }));
            if (value.columns.some(column => column.width <= 0)) throw new Error("Invalid ODT explicit column width");
          }
        }
      }
      await named.set(await key(name), await key(JSON.stringify(value)));
      styleCount++;
    }
    const membership = new IntegerTable(storage);
    let section = 0;
    const base = blocks.stories ?? {header: [], footer: [], margins: blocks.pageSize.margins ?? {top: 54, bottom: 54, left: 54, right: 54, header: 0, footer: 0}};
    const startSection = async (columns: Columns) => {
      const stories = {...base};
      delete stories.columnCount; delete stories.columnGap; delete stories.balanceColumns; delete stories.columns; delete stories.columnSeparator;
      Object.assign(stories, columns);
      await blocks.setSectionStories(++section, stories);
    };
    async function walk(node: RetainedXmlNode, columns: Columns, depth = 0): Promise<void> {
      if (depth > 64) throw new Error("Unsupported ODT section nesting: more than 64 levels");
      for await (const child of content.children(node)) {
        signal.throwIfAborted();
        if (child.kind !== "element") continue;
        const name = await small(content.raw(child.localName)), namespace = await small(content.namespace(child));
        if (namespace === textNamespace && name === "section") {
          const resolved: Columns = {};
          let style = await attribute(content, child, "style-name", textNamespace), remaining = styleCount + 1;
          while (style !== undefined) {
            if (!remaining--) throw new Error("Cyclic ODT section style inheritance");
            const span = await named.get(await key(style));
            if (!span) break;
            const value = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as Columns & {parent?: string};
            if (value.columnCount !== undefined && resolved.columnCount === undefined) {
              resolved.columnCount = value.columnCount;
              resolved.columnSeparator = value.columnSeparator ?? false;
              if (value.columnGap !== undefined) resolved.columnGap = value.columnGap;
              if (value.columns) resolved.columns = value.columns;
            }
            if (value.balanceColumns !== undefined) resolved.balanceColumns ??= value.balanceColumns;
            style = value.parent;
          }
          const sectionColumns = {...resolved, columnCount: resolved.columnCount ?? 1, columnGap: resolved.columnGap ?? 0, balanceColumns: resolved.balanceColumns ?? true};
          await startSection(sectionColumns);
          await walk(child, sectionColumns, depth + 1);
          await startSection(columns);
        } else if (namespace === textNamespace && ["list", "list-item", "list-header"].includes(name)) {
          await walk(child, columns, depth + 1);
        } else if (!(namespace === textNamespace && name === "tracked-changes")) await membership.set(BigInt(child.name.start), BigInt(section));
      }
    }
    for await (const body of content.elements(content.root)) {
      if (await small(content.raw(body.localName)) !== "text" || await small(content.namespace(body)) !== officeNamespace) continue;
      await walk(body, base);
      break;
    }
    await membership.set(0n, BigInt(section + 1));
    return membership;
  } finally {await definitions?.close(); await content.close();}
}
