import { SaxesParser } from "saxes/saxes.js";
import { XmlLimitError } from "./errors.js";
import type { XmlContent, XmlElement, XmlLimits, XmlName } from "./index.js";

export type XmlStreamEvent =
  | { readonly type: "open" | "close"; readonly element: XmlElement; readonly parent: XmlElement | undefined }
  | { readonly type: "content"; readonly continuation?: boolean; readonly content: Exclude<XmlContent, XmlElement>; readonly parent: XmlElement | undefined };

export interface XmlStreamLimits extends XmlLimits {
  /** Validate the full document but return only its root name, without a retained tree. */
  readonly retainTree?: boolean;
  /** Ordered node events, awaited after each parser window. Requires retainTree:
   * false; elements carry metadata without child/content arrays. Individual XML
   * tokens remain resident until the underlying parser completes them. */
  readonly events?: (event: XmlStreamEvent) => void | Promise<void>;
  /** Detach selected non-root subtrees and await their consumer before parsing
   * the next 512-unit window. By default nested matches belong to the selected ancestor. */
  readonly streamElements?: {
    /** Also detach preceding sibling content when selecting a subtree, before
     * the parser advances. The final trailing content remains in the parent. */
    readonly captureBefore?: boolean;
    /** Detach nested matches too, consuming descendants before their ancestors. */
    readonly includeNested?: boolean;
    readonly matches: (element: XmlName, parent: XmlName | undefined, depth: number) => boolean;
    readonly consume: (element: XmlElement, parent: XmlElement, before?: readonly XmlContent[]) => void | Promise<void>;
  };
}

/** Incremental source consumption. Individual XML tokens and optional trees remain resident. */
export async function parseXmlStream(
  source: AsyncIterable<string> | Iterable<string>,
  limits: XmlStreamLimits = {},
  checkpoint?: (units: number) => void | Promise<void>
): Promise<XmlElement> {
  if (limits.recover) throw new TypeError("XML stream recovery is unsupported; use parseXmlSteps");
  for (const key of ["maxDepth", "maxNodes", "maxAttributes", "maxAttributesPerElement", "maxNamespaces", "maxContentNodes", "maxTextLength"] as const) {
    const value = limits[key];
    if (value !== undefined && value !== Infinity && (!Number.isSafeInteger(value) || value < 1))
      throw new RangeError("XML limits must be positive integers");
  }
  const counters = { maxNodes: 0, maxAttributes: 0, maxContentNodes: 0, maxTextLength: 0 };
  function bound(key: keyof typeof counters | "maxDepth" | "maxAttributesPerElement" | "maxNamespaces", value: number) {
    if (value > (limits[key] ?? Infinity)) throw new XmlLimitError(key, "XML resource limit exceeded");
  }
  function charge(key: keyof typeof counters, value = 1) { counters[key] += value; bound(key, counters[key]); }
  const retainContent = limits.retainContent !== false, tree = limits.retainTree !== false, retain = tree && retainContent;
  const events = limits.events;
  if (events && tree) throw new TypeError("XML events require retainTree: false");
  const describe = retain || !!events;
  const queued: XmlStreamEvent[] = [];
  const streaming = limits.streamElements;
  if (streaming && !retain) throw new TypeError("XML subtree streaming requires retained content and tree mode");
  let selectedCount = 0;
  const completed: { element: XmlElement; parent: XmlElement; before: readonly XmlContent[] }[] = [];
  const stack: { element: XmlElement; namespaces: Map<string, string>; selected: boolean; before: readonly XmlContent[] }[] = [];
  const prolog: XmlContent[] = [], epilog: XmlContent[] = [];
  const emptyNamespaces = new Map<string, string>();
  let root: XmlElement | undefined, declaration: string | undefined;
  const parser = new SaxesParser({ xmlns: true, defaultXMLVersion: "1.0", forceXMLVersion: true });
  parser.on("error", error => { throw new SyntaxError(`Invalid XML: ${error.message}`); });
  parser.on("doctype", () => { throw new SyntaxError("Invalid XML: DTD and entity declarations are forbidden"); });
  let prefix = "", capturing = describe;
  parser.on("xmldecl", value => {
    const encoding = value.encoding?.toUpperCase();
    const expectedEncoding = limits.expectedEncoding?.toUpperCase();
    if (value.version !== "1.0" || encoding !== undefined &&
      (![
        "UTF-8", "UTF-16", "UTF-16LE", "UTF-16BE", "UTF-32BE", "ISO-8859-1", "LATIN1",
        "ASCII", "US-ASCII", "ANSI_X3.4-1968", "ISO-8859-2", "ISO-8859-15",
        "WINDOWS-1252", "CP1252", "LATIN2", "SHIFT_JIS", "SHIFT-JIS", "SJIS", "MS_KANJI", "EUC-JP"
      ].includes(encoding) ||
       expectedEncoding !== undefined && encoding !== expectedEncoding &&
       !(encoding === "UTF-16" && ["UTF-16LE", "UTF-16BE"].includes(expectedEncoding))))
      throw new SyntaxError("Invalid XML: unsupported XML declaration");
    if (describe) declaration = prefix.slice(0, prefix.indexOf("?>") + 2);
    prefix = ""; capturing = false;
  });
  parser.on("opentag", tag => {
    charge("maxNodes"); bound("maxDepth", stack.length + 1);
    const attrs = Object.values(tag.attributes);
    charge("maxAttributes", attrs.length); bound("maxAttributesPerElement", attrs.length);
    const parent = stack.at(-1);
    let namespaces = parent?.namespaces ?? new Map([["xml", "http://www.w3.org/XML/1998/namespace"]]);
    const bindings = Object.entries(tag.ns);
    if (bindings.length) {
      namespaces = new Map(namespaces);
      for (const [name, uri] of bindings) namespaces.set(name, uri);
      bound("maxNamespaces", namespaces.size);
    }
    for (const attr of attrs) charge("maxTextLength", attr.value.length);
    const name = { name: tag.name, namespace: tag.uri, localName: tag.local };
    limits.onElement?.(name, parent?.element, stack.length + 1);
    const selected = (!selectedCount || streaming?.includeNested === true) && !!streaming?.matches(name, parent?.element, stack.length + 1);
    if (selected && !parent) throw new TypeError("XML subtree streaming cannot select the root");
    let before: readonly XmlContent[] = [];
    if (selected) {
      selectedCount++;
      if (streaming?.captureBefore) {
        before = (parent!.element.content as XmlContent[]).splice(0);
        parent!.element.children.length = 0;
        parent!.element.text = '';
      }
    }
    charge("maxContentNodes", 1 + (retainContent || events ? attrs.length : 0));
    const element: XmlElement = { kind: "element", ...name, children: [], content: [], text: "",
      attributes: describe ? attrs.map(attr => ({ name: attr.name, localName: attr.local, namespace: attr.uri, value: attr.value })) : [],
      namespaces: describe ? namespaces : emptyNamespaces,
      ...(!root && describe ? { prolog, epilog, ...(declaration === undefined ? {} : { declaration }) } : {}) };
    if (parent && tree && !selected) {
      parent.element.children.push(element);
      if (retain) (parent.element.content as XmlContent[]).push(element);
    } else if (!parent) root = element;
    stack.push({ element, namespaces, selected, before });
    if (events) queued.push({ type: "open", element, parent: parent?.element });
  });
  parser.on("closetag", () => {
    const frame = stack.pop()!;
    if (events) queued.push({ type: "close", element: frame.element, parent: stack.at(-1)?.element });
    if (frame.selected) { completed.push({ element: frame.element, parent: stack.at(-1)!.element, before: frame.before }); selectedCount--; }
  });
  async function drain() {
    for (const entry of completed) { await checkpoint?.(0); await streaming!.consume(entry.element, entry.parent, entry.before); }
    completed.length = 0;
    for (const event of queued) { await checkpoint?.(0); await events!(event); }
    queued.length = 0;
  }
  function append(content: Exclude<XmlContent, XmlElement>) {
    charge("maxTextLength", content.text.length);
    charge("maxContentNodes");
    const parent = stack.at(-1)?.element;
    if (events) queued.push({ type: "content", content, parent });
    if (tree && parent && (content.kind === "text" || content.kind === "cdata")) parent.text += content.text;
    if (retain) (parent ? parent.content as XmlContent[] : root ? epilog : prolog).push(content);
  }
  parser.on("text", text => { if (text.length) append({ kind: "text", text }); });
  parser.on("cdata", text => append({ kind: "cdata", text }));
  parser.on("comment", text => append({ kind: "comment", text }));
  parser.on("processinginstruction", value => append({ kind: "processing-instruction", target: value.target, text: value.body }));
  let cr = false, first = true;
  function write(text: string) {
    if (!text) return;
    if (first) { first = false; if (text.charCodeAt(0) === 0xfeff) { parser.write(text[0]!); text = text.slice(1); } }
    if (cr) { if (text.startsWith("\n")) text = text.slice(1); cr = false; }
    cr = text.endsWith("\r");
    text = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    if (capturing) {
      prefix += text;
      if (prefix.length >= 6 && !(prefix.startsWith("<?xml") && " \t\n".includes(prefix[5]!))) { prefix = ""; capturing = false; }
    }
    parser.write(text);
  }
  await checkpoint?.(0);
  for await (const text of source) {
    if (typeof text !== "string") throw new TypeError("XML producer must yield strings");
    for (let i = 0; i < text.length; i += 512) {
      await checkpoint?.(0);
      write(text.slice(i, i + 512));
      if (completed.length || queued.length) await drain();
      await checkpoint?.(Math.min(512, text.length - i));
    }
  }
  await checkpoint?.(0);
  parser.close();
  if (completed.length || queued.length) await drain();
  if (!root) throw new SyntaxError("Invalid XML: incomplete document");
  return root;
}
