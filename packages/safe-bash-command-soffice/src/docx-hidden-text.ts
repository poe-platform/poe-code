import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml, openRetainedXmlDocument, type RetainedXml, type RetainedXmlDocument, type RetainedXmlNode, type XmlLexicalToken } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import { SpanMap } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

import { docxTableLook } from "./docx-table-bands.js";
import { docxTableParagraphProperty, docxTableParagraphRegions } from "./docx-table-paragraph-property.js";

async function shortText(source: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder(); let value = "";
  for await (const bytes of source) {
    if (value.length + bytes.length > 128) return "";
    value += decoder.decode(bytes, {stream: true});
  }
  return value + decoder.decode();
}
async function wordName(document: RetainedXmlDocument, node: RetainedXmlNode, name: string): Promise<boolean> {
  if (await shortText(document.raw(node.localName)) !== name) return false;
  return ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"].includes(await shortText(document.namespace(node)));
}
async function child(document: RetainedXmlDocument, node: RetainedXmlNode | undefined, name: string): Promise<RetainedXmlNode | undefined> {
  if (node) for await (const entry of document.children(node))
    if (entry.kind === "element" && await wordName(document, entry, name)) return entry;
  return undefined;
}
async function attribute(document: RetainedXmlDocument, node: RetainedXmlNode, name: string): Promise<RetainedXmlNode | undefined> {
  for await (const entry of document.attributes(node)) if (await wordName(document, entry, name)) return entry;
  return undefined;
}
async function onOff(document: RetainedXmlDocument, node: RetainedXmlNode | undefined): Promise<boolean | undefined> {
  if (!node) return undefined;
  const value = await attribute(document, node, "val");
  if (!value) return true;
  const setting = await shortText(document.text(value));
  if (["1", "true", "on"].includes(setting)) return true;
  if (["0", "false", "off"].includes(setting)) return false;
  throw new Error("Invalid DOCX hidden-text on/off value");
}

/** Filter only the PDF index; source XML ranges and original archive bytes stay intact. */
export async function* docxVisibleTokens(xml: RetainedXml, tokens: AsyncIterable<XmlLexicalToken>, styles: SofficeSnapshot | undefined, settings: SofficeSnapshot | undefined, storage: PagedStorage, context: RetainedSofficeContext): AsyncGenerator<XmlLexicalToken> {
  const options = {signal: context.signal, workingStorage: {fs: context.fs, directory: context.cwd}};
  async function* read(span: SofficeSnapshot) {
    for (let offset = 0; offset < span.size; offset += 16384) {
      context.signal.throwIfAborted();
      yield new Uint8Array(await storage.read(span.position + offset, Math.min(16384, span.size - offset)));
    }
  }
  const contains = async (source: RetainedXml, name: string) => {
    for await (const token of source.tokens()) {
      if (token.kind !== "start-name" || token.range.length < name.length) continue;
      const length = Math.min(name.length + 1, token.range.length);
      const tail = await shortText(source.read({start: token.range.start + token.range.length - length, length}));
      if (tail === name || tail === ":" + name) return true;
    }
    return false;
  };
  if (settings) {
    const source = await openRetainedXml(read(settings), options);
    try {
      if (await contains(source, "printHiddenText")) {
        const document = await openRetainedXmlDocument(read(settings), options);
        try {
          if (await onOff(document, await child(document, document.root, "printHiddenText")))
            throw new Error("Unsupported DOCX printHiddenText");
        } finally { await document.close(); }
      }
    } finally { await source.close(); }
  }
  let hidden = await contains(xml, "vanish");
  if (!hidden && styles) {
    const source = await openRetainedXml(read(styles), options);
    try { hidden = await contains(source, "vanish"); } finally { await source.close(); }
  }
  if (!hidden) { yield* tokens; return; }
  const document = await openRetainedXmlDocument(xml.read({start: 0, length: xml.byteLength}), options);
  let styleDocument: RetainedXmlDocument | undefined;
  try {
    const styleIndex = new SpanMap(storage, context.signal), discarded = new IntegerTable(storage);
    const retain = async (source: AsyncIterable<Uint8Array>): Promise<SofficeSnapshot> => {
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of source) { context.signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
      return {position, size};
    };
    let defaultHidden: boolean | undefined, defaultParagraph: RetainedXmlNode | undefined, defaultTable: RetainedXmlNode | undefined;
    if (styles) {
      styleDocument = await openRetainedXmlDocument(read(styles), options);
      const defaults = await child(styleDocument, styleDocument.root, "docDefaults");
      const runDefaults = await child(styleDocument, defaults, "rPrDefault");
      defaultHidden = await onOff(styleDocument, await child(styleDocument, await child(styleDocument, runDefaults, "rPr"), "vanish"));
      for await (const style of styleDocument.children(styleDocument.root)) {
        if (style.kind !== "element" || !await wordName(styleDocument, style, "style")) continue;
        const id = await attribute(styleDocument, style, "styleId");
        const type = await attribute(styleDocument, style, "type"), isDefault = await attribute(styleDocument, style, "default");
        if (type && await shortText(styleDocument.text(type)) === "character") {
          const name = await child(styleDocument, style, "name");
          const value = name && await attribute(styleDocument, name, "val");
          let nonempty = false;
          if (value) for await (const bytes of styleDocument.text(value)) {
            if (bytes.length) { nonempty = true; break; }
          }
          if (!nonempty) continue;
        }
        if (id) await styleIndex.set(await retain(styleDocument.text(id)), {position: styleDocument.reference(style), size: 0});
        if (type && isDefault && await shortText(styleDocument.text(type)) === "paragraph" && ["1", "true", "on"].includes(await shortText(styleDocument.text(isDefault)))) defaultParagraph = style;
        if (type && isDefault && await shortText(styleDocument.text(type)) === "table" && ["1", "true", "on"].includes(await shortText(styleDocument.text(isDefault)))) defaultTable = style;
      }
    }
    const lookup = async (owner: RetainedXmlDocument, reference: RetainedXmlNode | undefined) => {
      if (!reference || !styleDocument) return undefined;
      const id = await attribute(owner, reference, "val");
      const stored = id && await styleIndex.get(await retain(owner.text(id)));
      return stored ? styleDocument.node(stored.position) : undefined;
    };
    const value = async (owner: RetainedXmlDocument, node: RetainedXmlNode | undefined, name: string) => {
      const field = node && await attribute(owner, node, name);
      return field ? shortText(owner.text(field)) : undefined;
    };
    async function* children(node: RetainedXmlNode, name: string) {
      for await (const entry of document.children(node))
        if (entry.kind === "element" && await wordName(document, entry, name)) yield entry;
    }
    const tableHidden = new IntegerTable(storage);
    for await (const table of document.elements(document.root)) {
      if (!styleDocument || !await wordName(document, table, "tbl")) continue;
      const properties = await child(document, table, "tblPr");
      let style = await lookup(document, await child(document, properties, "tblStyle")) ?? defaultTable;
      let look = await child(document, properties, "tblLook"), lookOwner = document;
      let whole: boolean | undefined, count = 0;
      const regions: (boolean | undefined)[] = [];
      while (style) {
        if (++count > styleDocument.nodeCount) throw new Error("Invalid DOCX hidden-text style cycle");
        await yieldTurn(context.signal);
        whole ??= await onOff(styleDocument, await child(styleDocument, await child(styleDocument, style, "rPr"), "vanish")) ?? defaultHidden;
        for await (const conditional of styleDocument.children(style)) {
          if (conditional.kind !== "element" || !await wordName(styleDocument, conditional, "tblStylePr")) continue;
          const region = docxTableParagraphRegions.indexOf(await value(styleDocument, conditional, "type") ?? "");
          if (region >= 0) regions[region] ??= await onOff(styleDocument, await child(styleDocument, await child(styleDocument, conditional, "rPr"), "vanish"));
        }
        if (!look) { look = await child(styleDocument, await child(styleDocument, style, "tblPr"), "tblLook"); lookOwner = styleDocument; }
        style = await lookup(styleDocument, await child(styleDocument, style, "basedOn"));
      }
      regions[0] ??= whole;
      const mask = docxTableLook(await value(lookOwner, look, "val"), await value(lookOwner, look, "firstRow"), await value(lookOwner, look, "lastRow"), await value(lookOwner, look, "noHBand"), await value(lookOwner, look, "firstColumn"), await value(lookOwner, look, "lastColumn"), await value(lookOwner, look, "noVBand"));
      const rows = children(table, "tr"); let rowIndex = 0;
      for (let current = await rows.next(); !current.done; rowIndex++) {
        const row = current.value, next = await rows.next();
        const header = await onOff(document, await child(document, await child(document, row, "trPr"), "tblHeader")) ?? false;
        const cells = children(row, "tc"); let column = 0;
        for (let cell = await cells.next(); !cell.done; column++) {
          const nextCell = await cells.next();
          const hidden = docxTableParagraphProperty(regions, mask, rowIndex, !!next.done, header, column, !!nextCell.done);
          for await (const paragraph of document.elements(cell.value)) {
            if (await wordName(document, paragraph, "p")) await tableHidden.set(BigInt(paragraph.name.start), hidden === undefined ? 0n : hidden ? 2n : 1n);
          }
          cell = nextCell;
        }
        current = next;
      }
    }
    const toggle = async (style: RetainedXmlNode | undefined) => {
      let hidden = false, specified = false, count = 0;
      while (style && styleDocument) {
        if (++count > styleDocument.nodeCount) throw new Error("Invalid DOCX hidden-text style cycle");
        await yieldTurn(context.signal);
        // Each chain uses the nearest authored setting before toggling layers.
        const property = await onOff(styleDocument, await child(styleDocument, await child(styleDocument, style, "rPr"), "vanish"));
        if (!specified && property !== undefined) hidden = property;
        specified ||= property !== undefined;
        style = await lookup(styleDocument, await child(styleDocument, style, "basedOn"));
      }
      return {hidden, specified};
    };
    for await (const paragraph of document.elements(document.root)) {
      if (!await wordName(document, paragraph, "p")) continue;
      const properties = await child(document, paragraph, "pPr"), reference = await child(document, properties, "pStyle");
      const paragraphStyle = reference ? await lookup(document, reference) : defaultParagraph;
      const paragraphToggle = await toggle(paragraphStyle);
      const paragraphHidden = paragraphToggle.specified ? paragraphToggle.hidden : defaultHidden ?? false;
      const table = await tableHidden.get(BigInt(paragraph.name.start));
      let hiddenRuns = false, visibleRuns = false;
      for await (const run of document.elements(paragraph)) {
        if (!await wordName(document, run, "r")) continue;
        const properties = await child(document, run, "rPr");
        const direct = await onOff(document, await child(document, properties, "vanish"));
        const style = await lookup(document, await child(document, properties, "rStyle"));
        const characterToggle = await toggle(style);
        // Document defaults participate in character toggles, but do not hide text alone.
        const hidden = direct ?? (characterToggle.specified ? characterToggle.hidden && !paragraphHidden : table && !paragraphToggle.specified ? table === 2n : paragraphToggle.hidden);
        if (hidden) { hiddenRuns = true; await discarded.set(BigInt(run.name.start), 1n); }
        else for await (const content of document.children(run)) {
          if (content.kind !== "element" || await wordName(document, content, "rPr") || await wordName(document, content, "delText")) continue;
          if (await wordName(document, content, "t")) {
            for await (const bytes of document.text(content)) if (bytes.length) { visibleRuns = true; break; }
          } else visibleRuns = true;
        }
      }
      if (hiddenRuns && !visibleRuns) await discarded.set(BigInt(paragraph.name.start), 1n);
    }
    // A section boundary is structural even when its paragraph has no paint.
    // Keep one empty anchor if filtering would otherwise erase the final section.
    let bodyDepth: number | undefined, blockDepth = 0;
    let hasBlock = false, hiddenParagraph: RetainedXmlNode | undefined;
    for await (const {node, depth} of document.nodes()) {
      context.signal.throwIfAborted();
      if (bodyDepth === undefined) {
        if (node.kind === "element" && await wordName(document, node, "body")) bodyDepth = depth;
        continue;
      }
      if (node.kind !== "element") continue;
      if (depth <= bodyDepth) break;
      if (blockDepth && depth > blockDepth) continue;
      blockDepth = 0;
      if (await wordName(document, node, "tbl")) { hasBlock = true; blockDepth = depth; }
      else if (await wordName(document, node, "p")) {
        blockDepth = depth;
        const section = await child(document, await child(document, node, "pPr"), "sectPr");
        if (section) {
          await discarded.set(BigInt(node.name.start), 0n);
          hasBlock = false; hiddenParagraph = undefined;
        } else if (await discarded.get(BigInt(node.name.start))) hiddenParagraph = node;
        else hasBlock = true;
      }
    }
    if (!hasBlock && hiddenParagraph) await discarded.set(BigInt(hiddenParagraph.name.start), 0n);
    let depth = 0;
    for await (const token of tokens) {
      context.signal.throwIfAborted();
      if (token.kind === "start-name" && (depth || await discarded.get(BigInt(token.range.start)))) depth++;
      if (!depth) yield token;
      else if (token.kind === "end-name" || token.kind === "start-end" && token.empty) depth--;
    }
  } finally {
    try { await styleDocument?.close(); } finally { await document.close(); }
  }
}
