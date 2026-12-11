import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXmlDocument, type RetainedXmlDocument, type RetainedXmlNode } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

async function small(source: AsyncIterable<Uint8Array>): Promise<string> {
  let value = "";
  for await (const bytes of source) {
    if (value.length + bytes.length > 128) return "";
    value += new TextDecoder().decode(bytes);
  }
  return value;
}
async function word(document: RetainedXmlDocument, node: RetainedXmlNode, name: string): Promise<boolean> {
  if (await small(document.raw(node.localName)) !== name) return false;
  const namespace = await small(document.namespace(node));
  return namespace === "http://schemas.openxmlformats.org/wordprocessingml/2006/main" || namespace === "http://purl.oclc.org/ooxml/wordprocessingml/main";
}
async function child(document: RetainedXmlDocument, node: RetainedXmlNode | undefined, name: string): Promise<RetainedXmlNode | undefined> {
  if (node) for await (const candidate of document.children(node))
    if (candidate.kind === "element" && await word(document, candidate, name)) return candidate;
  return undefined;
}
async function attribute(document: RetainedXmlDocument, node: RetainedXmlNode, name: string): Promise<RetainedXmlNode | undefined> {
  for await (const candidate of document.attributes(node)) if (await word(document, candidate, name)) return candidate;
  return undefined;
}
async function enabled(document: RetainedXmlDocument, node: RetainedXmlNode): Promise<boolean> {
  const value = await attribute(document, node, "val");
  return !value || ["true", "1", "on"].includes(await small(document.text(value)));
}

/** Index display-only caps by source text position, using bounded backing storage. */
export async function retainDocxCaps(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext): Promise<IntegerTable | undefined> {
  let found = false;
  for (const source of [xml, styles]) {
    if (source) for await (const ignored of source.elements(0, source.count, ["caps"], true, true)) { found = true; break; }
  }
  if (!found) return undefined;
  const open = (source: OfficeXml) => openRetainedXmlDocument(source.xml.read({start: 0, length: source.xml.byteLength}), {
    signal: context.signal, workingStorage: {fs: context.fs, directory: context.cwd}
  });
  const document = await open(xml);
  let definitions: RetainedXmlDocument | undefined, failed = true;
  try {
    definitions = styles ? await open(styles) : undefined;
    const names = new SpanMap(storage, context.signal), caps = new IntegerTable(storage), scopes = new IntegerTable(storage);
    const retain = async (source: AsyncIterable<Uint8Array>): Promise<SofficeSnapshot> => {
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of source) { context.signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
      return {position, size};
    };
    let defaultCaps = false, defaultStyle: RetainedXmlNode | undefined, styleCount = 0;
    if (definitions) {
      const defaults = await child(definitions, definitions.root, "docDefaults");
      const properties = await child(definitions, await child(definitions, defaults, "rPrDefault"), "rPr");
      const value = await child(definitions, properties, "caps");
      if (value) defaultCaps = await enabled(definitions, value);
      for await (const style of definitions.children(definitions.root)) {
        if (style.kind !== "element" || !await word(definitions, style, "style")) continue;
        const id = await attribute(definitions, style, "styleId");
        if (id) { await names.set(await retain(definitions.text(id)), {position: definitions.reference(style), size: 0}); styleCount++; }
        const type = await attribute(definitions, style, "type"), fallback = await attribute(definitions, style, "default");
        if (type && fallback && await small(definitions.text(type)) === "paragraph" && ["true", "1", "on"].includes(await small(definitions.text(fallback)))) defaultStyle = style;
      }
    }
    const lookup = async (owner: RetainedXmlDocument, selector: RetainedXmlNode | undefined) => {
      const id = selector && await attribute(owner, selector, "val");
      const entry = id && await names.get(await retain(owner.text(id)));
      return entry && definitions ? definitions.node(entry.position) : undefined;
    };
    const inherit = async (style: RetainedXmlNode | undefined, active: boolean) => {
      for (let visited = 0; style && definitions; visited++) {
        if (visited % 64 === 0) await yieldTurn(context.signal);
        if (visited >= styleCount) throw new Error("Invalid DOCX style inheritance cycle");
        const property = await child(definitions, await child(definitions, style, "rPr"), "caps");
        // Word run properties in styles toggle the inherited value; direct
        // formatting below assigns it, including an explicit false reset.
        if (property && await enabled(definitions, property)) active = !active;
        style = await lookup(definitions, await child(definitions, style, "basedOn"));
      }
      return active;
    };
    let count = 0;
    for await (const {node, depth} of document.nodes()) {
      context.signal.throwIfAborted();
      if (++count % 256 === 0) await yieldTurn(context.signal);
      if (node.kind !== "element") continue;
      let active = depth > 1 ? await scopes.get(BigInt(depth - 1)) === 1n : defaultCaps;
      if (await word(document, node, "p")) {
        const selector = await child(document, await child(document, node, "pPr"), "pStyle");
        active = await inherit(await lookup(document, selector) ?? defaultStyle, defaultCaps);
      } else if (await word(document, node, "r")) {
        const properties = await child(document, node, "rPr");
        active = await inherit(await lookup(document, await child(document, properties, "rStyle")), active);
        const property = await child(document, properties, "caps");
        if (property) active = await enabled(document, property);
      } else if (active && await word(document, node, "t")) await caps.set(BigInt(node.name.start), 1n);
      await scopes.set(BigInt(depth), active ? 1n : 0n);
    }
    failed = false;
    return caps;
  } finally {
    try { await definitions?.close().catch(error => { if (!failed) throw error; }); }
    finally { await document.close().catch(error => { if (!failed) throw error; }); }
  }
}
