import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml, openRetainedXmlDocument, type RetainedXml, type RetainedXmlDocument, type RetainedXmlNode, type XmlLexicalToken } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import { SpanMap } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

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
    let defaultHidden = false, defaultParagraph: RetainedXmlNode | undefined;
    if (styles) {
      styleDocument = await openRetainedXmlDocument(read(styles), options);
      const defaults = await child(styleDocument, styleDocument.root, "docDefaults");
      const runDefaults = await child(styleDocument, defaults, "rPrDefault");
      defaultHidden = await onOff(styleDocument, await child(styleDocument, await child(styleDocument, runDefaults, "rPr"), "vanish")) ?? false;
      for await (const style of styleDocument.children(styleDocument.root)) {
        if (style.kind !== "element" || !await wordName(styleDocument, style, "style")) continue;
        const id = await attribute(styleDocument, style, "styleId");
        if (id) await styleIndex.set(await retain(styleDocument.text(id)), {position: styleDocument.reference(style), size: 0});
        const type = await attribute(styleDocument, style, "type"), isDefault = await attribute(styleDocument, style, "default");
        if (type && isDefault && await shortText(styleDocument.text(type)) === "paragraph" && ["1", "true", "on"].includes(await shortText(styleDocument.text(isDefault)))) defaultParagraph = style;
      }
    }
    const lookup = async (owner: RetainedXmlDocument, reference: RetainedXmlNode | undefined) => {
      if (!reference || !styleDocument) return undefined;
      const id = await attribute(owner, reference, "val");
      const stored = id && await styleIndex.get(await retain(owner.text(id)));
      return stored ? styleDocument.node(stored.position) : undefined;
    };
    const toggle = async (style: RetainedXmlNode | undefined) => {
      let hidden = false, count = 0;
      while (style && styleDocument) {
        if (++count > styleDocument.nodeCount) throw new Error("Invalid DOCX hidden-text style cycle");
        await yieldTurn(context.signal);
        // In a style, true toggles the inherited property; false leaves it unchanged.
        if (await onOff(styleDocument, await child(styleDocument, await child(styleDocument, style, "rPr"), "vanish"))) hidden = !hidden;
        style = await lookup(styleDocument, await child(styleDocument, style, "basedOn"));
      }
      return hidden;
    };
    for await (const paragraph of document.elements(document.root)) {
      if (!await wordName(document, paragraph, "p")) continue;
      const properties = await child(document, paragraph, "pPr"), reference = await child(document, properties, "pStyle");
      const paragraphStyle = reference ? await lookup(document, reference) : defaultParagraph;
      const paragraphHidden = defaultHidden !== await toggle(paragraphStyle);
      let hiddenRuns = false, visibleRuns = false;
      for await (const run of document.elements(paragraph)) {
        if (!await wordName(document, run, "r")) continue;
        const properties = await child(document, run, "rPr");
        const direct = await onOff(document, await child(document, properties, "vanish"));
        const style = await lookup(document, await child(document, properties, "rStyle"));
        const hidden = direct ?? (paragraphHidden !== await toggle(style));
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
