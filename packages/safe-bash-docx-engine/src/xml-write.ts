import { storedMeasure } from "./stored-measure.js";
import { copiedNativeProperties } from "./native-property-copy.js";
import { InputTypeError, ResourceLimitError } from "./archive.js";
import { OwnershipError } from "./model-errors.js";
import { documentXmlCache, DocumentBudget } from "./budget.js";
import { opaqueXmlContent } from "./xml-retention.js";
import {
  parseDocumentXml, documentXmlSettings, InvalidXmlError, type DocumentXml, type DocumentXmlLimits,
  type XmlContent, type XmlElement, type XmlAttribute
} from "./package-xml.js";

import { MarkupCompatibility, compatibilityContainers, compatibilitySettings, compatibilityProfileForRoot, hasCompatibilityMarkup, type CompatibilityProfile, type ExpandedXmlName } from "./compatibility.js";
import { dialectForNamespace, validateXmlDialect, type DocumentDialect } from "./dialect.js";

import {admitEquationFragment,inspectEquationFragment,mathNamespace} from './equation-fragments.js';
import {documentDialects} from './dialect.js';
import {assertOutsideRevisionRanges} from './revision-markup.js';
import { collectShapeCarriers, type ShapeCarrierCensus } from "./shape-carriers.js";
import { activeXmlChildren } from "./xml-active-children.js";
import { relationshipXmlRows } from "./relationship-xml.js";
import { propertyGroupDefinition, readPropertyNodes } from "./property-values.js";
import { svgImageAlternate } from "./svg-image-carrier.js";

type Token = XmlContent | XmlAttribute;
function containsMath(root: XmlElement, budget: DocumentBudget): boolean {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    budget.charge("work", 1);
    if (node.namespace === mathNamespace(false) || node.namespace === mathNamespace(true)) return true;
    budget.charge("retainedBytes", node.children.length * 8);
    for (const child of node.children) pending.push(child);
  }
  return false;
}
interface Span { start: number; end: number; owner: XmlContent; contentStart?: number; contentEnd?: number; empty?: boolean; attributeStart?: number; attributeEnd?: number }

export class UnsupportedEditError extends Error {
  readonly code = "unsupported-edit";
}

/** Internal list-editor authority; not part of the public XML-view surface. */
export const replaceListPropertyXml = Symbol("replace-list-property-xml");

/** Internal comment-domain range insertion with preallocation ownership checks. */
export const replaceCommentRangeXml = Symbol("replace-comment-range-xml");

/** Internal tab-domain insertion/movement; generic opaque-owner guards stay closed. */
export const replaceNativeTabCollectionXml = Symbol("replace-native-tab-collection-xml");

/** Internal read of admitted document siblings; grants no XML mutation authority. */
export const sourceRootEnvelope = Symbol("source-root-envelope");

/** Internal typed body append; generic XML insertion retains its compatibility guard. */
export const appendBodyBlocks = Symbol("append-body-blocks");

/** Internal typed paragraph boundary insertion; opaque-parent XML guards remain closed. */
export const insertParagraphBefore = Symbol("insert-paragraph-before");
export const insertParagraphAfter = Symbol("insert-paragraph-after");

/** Internal table-domain insertion beside an active physical row. */
export const insertTableRowXml = Symbol("insert-table-row-xml");
/** Internal checked table-row removal with surviving span promotion. */
export const removeTableRowXml = Symbol("remove-table-row-xml");
/** Internal note-domain deletion after complete reference/ownership checks. */
export const removeNoteBodyXml = Symbol("remove-note-body-xml");

/** Internal style-domain authority for active native definitions. */
export const replaceActiveStyleXml = Symbol("replace-active-style-xml");
/** Internal latent-style creation at the selected native style boundary. */
export const insertActiveLatentStyles = Symbol("insert-active-latent-styles");

/** Internal native relationship authority; generic XML guards remain unchanged. */
export const editActiveRelationshipXml = Symbol("edit-active-relationship-xml");
/** Internal image authority; rebind both members of an admitted SVG/raster pair. */
export const rebindSvgImageXml = Symbol("rebind-svg-image-xml");

/** Internal property-domain authority over selected native declarations. */
export const editActivePropertyXml = Symbol("edit-active-property-xml");

/** Internal text-domain split; opaque payloads retain the generic refusal. */
export const replaceSplitTextRunXml = Symbol("replace-split-text-run-xml");

/** Internal native text fragments; retained inactive content belongs to the first fragment. */
export const splitNativeTextRunXml = Symbol("split-native-text-run-xml");
export const nativeElementSourceTokens = Symbol("native-element-source-tokens");
/** Internal lexical read of owned inert XML; grants no editing authority. */
export const nativeXmlTriviaSource = Symbol("native-xml-trivia-source");
/** Internal scalar source assembly; projection tokens must belong to the owner. */
export const nativeScalarTextSource = Symbol("native-scalar-text-source");

/** Internal preserving caret assembly after native scalar splitting. */
export const replaceSplitParagraphXml = Symbol("replace-split-paragraph-xml");

/** Copy supported paragraph properties to the suffix without duplicating inert data. */
export const copiedSplitParagraphProperties = Symbol("copied-split-paragraph-properties");

/** Internal native frame dimensions; retained alternate geometry stays protected. */
export const editInlineShapeExtentXml = Symbol("edit-inline-shape-extent-xml");

const cloneableRunProperties = new Set("rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath".split(" "));
const cloneableParagraphProperties = new Set("pPr pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr ilvl numId suppressLineNumbers pBdr top left bottom right between bar start end shd tabs tab suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols col formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings".split(" "));

function cloneableRunProperty(element: XmlElement, w: string, containers: ReadonlySet<XmlElement>, budget: DocumentBudget, children: (node: XmlElement) => readonly XmlElement[] = node => node.children): boolean {
  budget.charge("work", 1 + element.attributes.length);
  const storedProperty = (node: XmlElement): boolean => {
    budget.charge("retainedBytes", 40);
    const pending = [{ node, index: -1 }];
    while (pending.length) {
      const frame = pending.at(-1)!;
      if (frame.index === -1) {
        budget.charge("work", 1);
        if (frame.node.namespace === w && frame.node.localName !== "rPr" && !cloneableRunProperties.has(frame.node.localName)) return false;
        frame.index = 0;
      }
      const child = frame.node.children[frame.index++];
      if (!child) { pending.pop(); continue; }
      budget.charge("retainedBytes", 40); pending.push({ node: child, index: -1 });
    }
    return true;
  };
  return (element.namespace === w && (element.localName === "rPr" || cloneableRunProperties.has(element.localName) && !children(element).length) ||
    element.namespace === "http://schemas.openxmlformats.org/markup-compatibility/2006" || containers.has(element)) &&
    element.attributes.every(attribute => [w, "http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace", "http://schemas.openxmlformats.org/markup-compatibility/2006"].includes(attribute.namespace) ||
      attribute.namespace === "" && element.localName === "Choice" && attribute.localName === "Requires") &&
    element.children.every(child => (child.namespace === w || containers.has(child)) && storedProperty(child)) &&
    children(element).every(child => cloneableRunProperty(child, w, containers, budget, children));
}

function unsupported(): never {
  throw new UnsupportedEditError("The XML edit cannot establish faithful preservation.");
}

// Index only XML already admitted by the namespace-aware parser. Every retained
// token must match; no omitted subtree may be reconstructed from a partial view.
const sourceIndexes = new WeakMap<DocumentXml, {
  readonly source: string;
  readonly spans: Map<Token, Span>;
  readonly work: number;
  readonly retainedBytes: number;
}>();
const editorOwners = new WeakMap<DocumentXml, {
  readonly elements: ReadonlySet<XmlElement>;
  readonly namespaces: ReadonlyMap<ReadonlyMap<string, string>, ReadonlyMap<string, string>>;
}>();
function indexSource(document: DocumentXml, source: string, budget: DocumentBudget): Map<Token, Span> {
  const cacheable = Object.isFrozen(document);
  if (cacheable) budget.charge("work", source.length);
  const cached = cacheable ? sourceIndexes.get(document) : undefined;
  if (cached?.source === source) {
    budget.charge("work", cached.work);
    budget.charge("retainedBytes", cached.retainedBytes);
    return cached.spans;
  }
  const before = cacheable ? budget.usage : undefined;
  const spans = new Map<Token, Span>();
  let offset = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const consume = (value: string): void => {
    if (!source.startsWith(value, offset)) unsupported();
    offset += value.length;
  };
  const whitespace = (): void => {
    while (offset < source.length && " \t\r\n".includes(source[offset]!)) offset++;
  };
  const until = (delimiter: string): number => {
    const end = source.indexOf(delimiter, offset);
    if (end < 0) unsupported();
    return end;
  };
  const visit = (root: XmlContent): void => {
    type Frame = { node: XmlContent; close?: undefined } | { node: XmlElement; close: { start: number; contentStart: number } };
    budget.charge("retainedBytes", 64);
    const pending: Frame[] = [{ node: root }];
    while (pending.length) {
      const { node, close } = pending.pop()!;
      budget.charge("work", 1);
      if (close && node.kind === "element") {
        const contentEnd = offset;
        consume("</" + node.name);
        whitespace();
        consume(">");
        spans.set(node, { ...close, end: offset, contentEnd, owner: node });
        continue;
      }
    if (node.kind === "element") {
      const start = offset;
      consume("<" + node.name);
      for (const attribute of node.attributes) {
        whitespace();
        const attributeStart = offset;
        consume(attribute.name);
        whitespace();
        consume("=");
        whitespace();
        const quote = source[offset++];
        if (quote !== '"' && quote !== "'") unsupported();
        const start = offset;
        offset = until(quote);
        offset++;
        spans.set(attribute, { start, end: offset - 1, owner: node, attributeStart, attributeEnd: offset });
      }
      whitespace();
      if (source.startsWith("/>", offset)) {
        if (node.content.length) unsupported();
        const contentStart = offset;
        offset += 2;
        spans.set(node, { start, end: offset, contentStart, contentEnd: contentStart, empty: true, owner: node });
      } else {
        consume(">");
        const contentStart = offset;
        budget.charge("retainedBytes", 64 * (node.content.length + 1));
        pending.push({ node, close: { start, contentStart } });
        for (let i = node.content.length - 1; i >= 0; i--) pending.push({ node: node.content[i]! });
      }
      continue;
    }
    let suffix = "";
    if (node.kind === "comment") { consume("<!--"); suffix = "-->"; }
    else if (node.kind === "cdata") { consume("<![CDATA["); suffix = "]]>"; }
    else if (node.kind === "processing-instruction") {
      consume("<?" + node.target);
      whitespace();
      suffix = "?>";
    }
    const start = offset;
    if (suffix) offset = until(suffix);
    else {
      const next = source.indexOf("<", offset);
      offset = next < 0 ? source.length : next;
      if (offset === start) unsupported();
    }
    spans.set(node, { start, end: offset, owner: node });
    offset += suffix.length;
    }
  };
  if (document.root.declaration !== undefined) {
    consume("<?xml");
    offset = until("?>") + 2;
  }
  for (const node of document.root.prolog ?? []) visit(node);
  visit(document.root);
  for (const node of document.root.epilog ?? []) visit(node);
  if (offset !== source.length) unsupported();
  if (before) {
    budget.charge("retainedBytes", 128);
    const after = budget.usage;
    sourceIndexes.set(document, { source, spans, work: after.work - before.work, retainedBytes: after.retainedBytes - before.retainedBytes });
  }
  return spans;
}

function escapeValue(value: string, attribute: boolean): string {
  let escaped = "";
  for (const char of value) {
    if (char === "&") escaped += "&amp;";
    else if (char === "<") escaped += "&lt;";
    else if (char === ">") escaped += "&gt;";
    else if (char === "\r") escaped += "&#13;";
    else if (attribute && char === "\n") escaped += "&#10;";
    else if (attribute && char === "\t") escaped += "&#9;";
    else if (attribute && char === '"') escaped += "&quot;";
    else if (attribute && char === "'") escaped += "&apos;";
    else escaped += char;
  }
  return escaped;
}

export class DocumentXmlEditor {
  readonly #budget: DocumentBudget;
  readonly #profile: CompatibilityProfile;
  #compatibility: MarkupCompatibility | undefined;
  #guardCompatibility = false;
  readonly #document: DocumentXml;
  readonly #source: string;
  readonly #limits: DocumentXmlLimits;
  readonly #spans: Map<Token, Span>;
  readonly #patches = new Map<Token, string>();
  #candidate: { document: DocumentXml; release?: () => void } | undefined;
  readonly #namespaces: ReadonlyMap<ReadonlyMap<string, string>, ReadonlyMap<string, string>>;
  readonly #elements: ReadonlySet<XmlElement>;
  readonly #dialect: DocumentDialect | undefined;
  #shapes: ShapeCarrierCensus | undefined;
  readonly #boxViews = new Map<XmlElement, MarkupCompatibility>();

  constructor(bytes: Uint8Array, limits: DocumentXmlLimits = {}, profile: CompatibilityProfile | undefined = undefined, budget = new DocumentBudget()) {
    this.#budget = budget;
    this.#limits = documentXmlSettings(limits, budget);
    this.#document = parseDocumentXml(bytes, this.#limits, budget);
    this.#profile = compatibilitySettings(profile === undefined ? compatibilityProfileForRoot(this.#document.root) : profile);
    budget.charge("retainedBytes", bytes.length * 8);
    budget.charge("work", bytes.length * 8);
    this.#dialect = dialectForNamespace(this.#document.root.namespace);
    this.#guardCompatibility = this.#dialect !== undefined;
    this.#source = new TextDecoder(this.#document.encoding, { fatal: true, ignoreBOM: true }).decode(this.#document.bytes);
    this.#spans = indexSource(this.#document, this.#source, this.#budget);
    const cacheable = Object.isFrozen(this.#document);
    if (cacheable) budget.charge("retainedBytes", 128);
    const cached = cacheable ? editorOwners.get(this.#document) : undefined;
    if (cached) {
      this.#elements = cached.elements;
      this.#namespaces = cached.namespaces;
      if (!this.#guardCompatibility) for (const node of this.#elements) {
        if (hasCompatibilityMarkup(node, this.#profile)) { this.#guardCompatibility = true; break; }
      }
      return;
    }
    const elements = new Set<XmlElement>();
    const namespaces = new Map<ReadonlyMap<string, string>, ReadonlyMap<string, string>>();
    const stack: XmlContent[] = [this.#document.root];
    const immutable = budget[documentXmlCache].immutableRoots?.has(this.#document.root) === true;
    while (stack.length) {
      const node = stack.pop()!;
      if (node.kind === "element") {
        elements.add(node);
        if (!this.#guardCompatibility && hasCompatibilityMarkup(node, this.#profile)) this.#guardCompatibility = true;
        if (!namespaces.has(node.namespaces))
          namespaces.set(node.namespaces, new Map(node.namespaces));
        if (!immutable) {
          for (const attribute of node.attributes) Object.freeze(attribute);
          Object.freeze(node.content);
          Object.freeze(node.children);
          Object.freeze(node.attributes);
          if (node.prolog) Object.freeze(node.prolog);
          if (node.epilog) Object.freeze(node.epilog);
        }
        for (const child of node.content) stack.push(child);
        if (node.prolog) for (const child of node.prolog) stack.push(child);
        if (node.epilog) for (const child of node.epilog) stack.push(child);
      }
      if (!immutable) Object.freeze(node);
    }
    this.#elements = elements;
    this.#namespaces = namespaces;
    if (cacheable) editorOwners.set(this.#document, { elements, namespaces });
  }

  get compatibility(): MarkupCompatibility {
    return this.#compatibility ??= new MarkupCompatibility(this.root, this.#profile, this.#budget);
  }

  get root(): XmlElement { return this.#document.root; }

  [sourceRootEnvelope](): readonly [string, string] {
    const span = this.#spans.get(this.root)!;
    const length = this.#source.length - (span.end - span.start);
    this.#budget.charge("work", length);
    this.#budget.charge("retainedBytes", length * 2);
    return [this.#source.slice(0, span.start), this.#source.slice(span.end)];
  }

  get dirtyNodes(): readonly XmlContent[] {
    return [...new Set([...this.#patches.keys()].map(token => this.#spans.get(token)!.owner))];
  }

  /** Every affected native box must admit the operation, even before a no-op edit. */
  assertShapeEditAllowed(node: XmlElement): void {
    this.#assertOwnedElement(node);
    if (!this.#dialect) return;
    const span = this.#spans.get(node);
    if (!span) unsupported();
    for (const carrier of this.#shapeCensus().rawCarriers) {
      for (const body of this.#shapeCensus().bodyRoots) {
        const bodySpan = this.#spans.get(body)!;
        const carrierSpan = this.#spans.get(carrier.node)!;
        if (!(carrierSpan.start <= bodySpan.start && bodySpan.end <= carrierSpan.end)) continue;
        if (span.start <= bodySpan.start && bodySpan.end <= span.end || bodySpan.start <= span.start && span.end <= bodySpan.end) {
          if (!carrier.active || carrier.refusalReasons.length || !carrier.bodies.some(b => b.node === body)) unsupported();
        }
      }
    }
  }

  #shapeCensus(): ShapeCarrierCensus {
    return this.#shapes ??= collectShapeCarriers(this.root, this.#dialect!, this.#budget,
      new Map(this.compatibility.branches.map(branch => [branch.alternateContent, branch.selected])));
  }

  #canEdit(token: Token): boolean {
    if (this.compatibility.canEdit(token)) return true;
    if (!this.#dialect) return false;
    const span = this.#spans.get(token);
    if (!span) return false;
    for (const carrier of this.#shapeCensus().carriers) {
      if (carrier.refusalReasons.length) continue;
      for (const body of carrier.bodies) {
        const boundary = this.#spans.get(body.node)!;
        if (boundary.contentStart! <= span.start && span.end <= boundary.contentEnd!) {
          let view = this.#boxViews.get(body.node);
          if (!view) { view = new MarkupCompatibility(body.node, this.#profile, this.#budget); this.#boxViews.set(body.node, view); }
          return view.canEdit(token);
        }
      }
    }
    return false;
  }

  /** Exact admitted source, for engine-authored fragments retaining lexical XML. */
  [nativeElementSourceTokens](node: XmlElement, omittedAttribute?: XmlAttribute): readonly [string, string] {
    this.#assertOwnedElement(node);
    const span = this.#spans.get(node)!;
    const openingEnd = span.empty ? span.end : span.contentStart!;
    const closingStart = span.empty ? span.end : span.contentEnd!;
    this.#budget.charge("work", openingEnd - span.start + span.end - closingStart);
    this.#budget.charge("retainedBytes", (openingEnd - span.start + span.end - closingStart) * 2 + 16);
    let opening = this.#source.slice(span.start, openingEnd);
    if (omittedAttribute) {
      this.#budget.charge("work", opening.length);
      this.#budget.charge("retainedBytes", opening.length * 4 + 24);
      if (!node.attributes.includes(omittedAttribute)) throw new OwnershipError("Expected an attribute owned by this XML element.");
      if (omittedAttribute.namespace === "http://www.w3.org/2000/xmlns/") unsupported();
      const attribute = this.#spans.get(omittedAttribute)!;
      if (attribute.attributeStart! < span.start || attribute.attributeEnd! > openingEnd) unsupported();
      opening = this.#source.slice(span.start, attribute.attributeStart!) + this.#source.slice(attribute.attributeEnd!, openingEnd);
    }
    return [opening, this.#source.slice(closingStart, span.end)];
  }

  [nativeXmlTriviaSource](node: XmlContent): string {
    if (!node || typeof node !== "object" || !["comment", "processing-instruction"].includes(node.kind))
      throw new InputTypeError("Expected an XML comment or processing instruction.");
    const span = this.#spans.get(node);
    if (!span) throw new OwnershipError("Expected XML trivia owned by this editor.");
    let start = span.start;
    if (node.kind === "comment") start -= 4;
    else if (node.kind === "processing-instruction") {
      while (start > 0 && " \t\r\n".includes(this.#source[start - 1]!)) {
        this.#budget.charge("work", 1); start--;
      }
      start -= node.target.length + 2;
    }
    const end = span.end + (node.kind === "comment" ? 3 : 2);
    this.#budget.charge("work", end - start);
    this.#budget.charge("retainedBytes", (end - start) * 2);
    return this.#source.slice(start, end);
  }

  [nativeScalarTextSource](node: XmlElement, text: string, options: { readonly content?: readonly XmlContent[]; readonly preserveSpace?: true } = {}): string {
    this.#assertOwnedElement(node);
    if (typeof text !== "string") throw new InputTypeError("Expected XML scalar text.");
    const content = options.content ?? node.content, span = this.#spans.get(node)!;
    const maximum = span.end - span.start + text.length * 6 + node.name.length + 3 + (options.preserveSpace ? 24 : 0);
    this.#budget.charge("retainedBytes", maximum * 8);
    this.#budget.charge("work", maximum * 4);
    const chunks: string[] = [];
    let offset = span.contentStart!, replaced = false;
    for (const token of content) {
      if (token.kind !== "text" && token.kind !== "cdata") continue;
      const scalar = this.#spans.get(token);
      if (!scalar) throw new OwnershipError("Expected owned XML scalar content.");
      const start = scalar.start - (token.kind === "cdata" ? 9 : 0);
      const end = scalar.end + (token.kind === "cdata" ? 3 : 0);
      if (start < offset || end > span.contentEnd!) unsupported();
      chunks.push(this.#source.slice(offset, start), replaced ? "" : escapeValue(text, false));
      offset = end; replaced = true;
    }
    chunks.push(this.#source.slice(offset, span.contentEnd!), replaced ? "" : escapeValue(text, false));
    let source = this.#source.slice(span.start, span.contentStart!) + (span.empty ? ">" : "") + chunks.join("") + (span.empty ? `</${node.name}>` : this.#source.slice(span.contentEnd!, span.end));
    if (options.preserveSpace) {
      const space = node.attributes.find(attribute => attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === "space");
      if (space) {
        const attribute = this.#spans.get(space)!;
        source = source.slice(0, attribute.start - span.start) + "preserve" + source.slice(attribute.end - span.start);
      } else {
        const index = span.contentStart! - span.start - (span.empty ? 0 : 1);
        source = source.slice(0, index) + ' xml:space="preserve"' + source.slice(index);
      }
    }
    return source;
  }

  /** Exact admitted source, for engine-authored fragments retaining lexical XML. */
  sourceXml(node: XmlElement, replacements: ReadonlyMap<XmlElement, string> = new Map(), contentOnly = false): string {
    this.#assertOwnedElement(node);
    const span = this.#spans.get(node)!;
    this.#budget.charge("work", span.end - span.start);
    this.#budget.charge("retainedBytes", (span.end - span.start) * 2);
    let offset = contentOnly ? span.contentStart! : span.start;
    const chunks: string[] = [];
    const descendants = [...replacements.keys()];
    for (const child of descendants) {
      this.#assertOwnedElement(child);
      const childSpan = this.#spans.get(child);
      if (child === node || !childSpan || childSpan.start < span.contentStart! || childSpan.end > span.contentEnd!) unsupported();
    }
    descendants.sort((left, right) => this.#spans.get(left)!.start - this.#spans.get(right)!.start);
    for (const child of descendants) {
      const replacement = replacements.get(child);
      if (replacement === undefined) continue;
      if (typeof replacement !== "string") throw new InputTypeError("Expected XML markup.");
      const childSpan = this.#spans.get(child)!;
      if (childSpan.start < offset) unsupported();
      this.#budget.charge("work", replacement.length);
      this.#budget.charge("retainedBytes", replacement.length * 2);
      chunks.push(this.#source.slice(offset, childSpan.start), replacement);
      offset = childSpan.end;
    }
    chunks.push(this.#source.slice(offset, contentOnly ? span.contentEnd! : span.end));
    return chunks.join("");
  }

  /** Replace an owned editable subtree; validate the complete candidate atomically. */
  replaceElement(node: XmlElement, xml: string): void {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    this.#assertOwnedElement(node);
    if (node === this.root || this.#patches.has(node)) unsupported();
    this.assertShapeEditAllowed(node);
    if (this.#guardCompatibility && !this.#canEdit(node)) unsupported();
    this.#stageReplacement(node, xml, !this.#canReplaceSubtree(node, token => this.#canEdit(token)), true);
  }

  [replaceCommentRangeXml](paragraph: XmlElement, xml: string): void {
    this.#assertOwnedElement(paragraph);
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    if (!this.#dialect || paragraph.namespace !== documentDialects[this.#dialect].w ||
      paragraph.localName !== "p" || this.#patches.has(paragraph) || !this.#canEdit(paragraph)) unsupported();
    this.assertShapeEditAllowed(paragraph);
    this.#stageReplacement(paragraph, xml,
      !this.#canReplaceSubtree(paragraph, token => this.#canEdit(token)), true, true);
  }

  [splitNativeTextRunXml](node: XmlElement, fragments: readonly { readonly properties: string; readonly content: ReadonlyMap<XmlElement, string> }[], stage = true, wrap?: (markup: string, index: number) => string): readonly string[] {
    this.#assertOwnedElement(node);
    const children = activeXmlChildren(this, this.#budget), active = children(node);
    const props = active.filter(child => child.namespace === node.namespace && child.localName === "rPr");
    const leaves = active.filter(child => !props.includes(child));
    const containers = new Set(this.compatibility[compatibilityContainers]);
    const branchElements = new Set(this.compatibility.branches.flatMap(branch => branch.alternateContent.children).filter(child => child.namespace === "http://schemas.openxmlformats.org/markup-compatibility/2006" && ["Choice", "Fallback"].includes(child.localName)));
    let previousCacheFragment = -1;

    if (!this.#dialect || node.namespace !== documentDialects[this.#dialect].w || node.localName !== "r" || !this.#canEdit(node) || this.#patches.has(node) || props.length > 1 || !fragments.length ||
      node.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !this.#canEdit(attribute)) || props.some(property => !cloneableRunProperty(property, node.namespace, containers, this.#budget, children)) ||
      leaves.some(leaf => {
        if (leaf.namespace !== node.namespace || !["t", "delText", "tab", "ptab", "br", "cr", "noBreakHyphen", "softHyphen", "lastRenderedPageBreak", "footnoteRef", "endnoteRef", "annotationRef"].includes(leaf.localName)) return true;
        // Cached layout metadata is carried once, unchanged, rather than edited or cloned.
        if (leaf.localName === "lastRenderedPageBreak") {
          const original = this.sourceXml(leaf);
          let copies = 0;
          for (const [index, fragment] of fragments.entries()) {
            this.#budget.charge("work", 1);
            if (!fragment.content.has(leaf)) continue;
            if (fragment.content.get(leaf) !== original || index < previousCacheFragment) return true;
            previousCacheFragment = index;
            copies++;
          }
          return leaf.children.length > 0 || copies !== 1;
        }
        return leaf.content.some(content => content.kind !== "text") || leaf.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !this.#canEdit(attribute));
      }) ||
      fragments.some(fragment => [...fragment.content.keys()].some(leaf => !leaves.includes(leaf)))) unsupported();
    const selected = new Set<XmlElement>([...leaves, ...props]);
    const paths = new Set<XmlElement>();
    this.#budget.charge("retainedBytes", 40);
    const traversal = [{ element: node, index: -1, found: false }];
    while (traversal.length) {
      const frame = traversal.at(-1)!, element = frame.element;
      if (frame.index === -1) {
        this.#budget.charge("work", 1);
        frame.index = 0;
        if (selected.has(element)) {
          paths.add(element); traversal.pop();
          if (traversal.length) traversal.at(-1)!.found = true;
          continue;
        }
      }
      const child = element.children[frame.index++];
      if (child) {
        this.#budget.charge("retainedBytes", 40);
        traversal.push({ element: child, index: -1, found: false });
        continue;
      }
      if (frame.found) {
        if (element !== node && !containers.has(element)) unsupported();
        if (element.content.some(content => (content.kind === "text" || content.kind === "cdata") && content.text.trim()) ||
          element !== node && element.attributes.some(attribute => !["http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace", "http://schemas.openxmlformats.org/markup-compatibility/2006"].includes(attribute.namespace) &&
            !(attribute.namespace === "" && element.localName === "Choice" && attribute.localName === "Requires"))) unsupported();
        paths.add(element);
      }
      traversal.pop();
      if (frame.found && traversal.length) traversal.at(-1)!.found = true;
    }
    const open = (element: XmlElement, attributes = element.attributes) => `<${element.name}${[...element.namespaces].filter(([prefix]) => prefix !== "xml").map(([prefix, uri]) => ` ${prefix ? "xmlns:" + prefix : "xmlns"}="${escapeValue(uri, true)}"`).join("")}${attributes.filter(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/").map(attribute => ` ${attribute.name}="${escapeValue(attribute.value, true)}"`).join("")}>`;
    const markup = fragments.map((fragment, index) => {
      const patches = new Map<XmlElement, string>(leaves.map(leaf => [leaf, fragment.content.get(leaf) ?? ""]));
      if (props[0]) patches.set(props[0], index ? copiedNativeProperties(fragment.properties, props[0], this.root, this.#profile, this.#budget) : fragment.properties);
      if (index) {
        this.#budget.charge("retainedBytes", 40);
        const pending = [{ element: node, index: 0 }];
        while (pending.length) {
          const frame = pending.at(-1)!, child = frame.element.children[frame.index++];
          this.#budget.charge("work", 1);
          if (!child) { pending.pop(); continue; }
          if (selected.has(child)) continue;
          if (paths.has(child)) {
            this.#budget.charge("retainedBytes", 40);
            pending.push({ element: child, index: 0 });
          } else if (branchElements.has(child)) {
            const attributes = child.attributes.filter(attribute => ["http://www.w3.org/2000/xmlns/", "http://schemas.openxmlformats.org/markup-compatibility/2006"].includes(attribute.namespace) || attribute.namespace === "" && child.localName === "Choice" && attribute.localName === "Requires");
            patches.set(child, attributes.length === child.attributes.length ? this[nativeElementSourceTokens](child).join("") : open(child, attributes) + `</${child.name}>`);
          } else patches.set(child, "");
        }
      }
      let content: string;
      if (!index) content = this.sourceXml(node, patches, true);
      else {
        const chunks: string[] = [];
        this.#budget.charge("retainedBytes", 48);
        const pending = [{ element: node, index: 0, closing: "" }];
        while (pending.length) {
          const frame = pending.at(-1)!, item = frame.element.content[frame.index++];
          this.#budget.charge("work", 1);
          if (!item) {
            pending.pop();
            if (pending.length) chunks.push(frame.closing);
            continue;
          }
          if (item.kind !== "element") {
            if (item.kind === "text" || item.kind === "cdata") chunks.push(escapeValue(item.text, false));
            continue;
          }
          this.#budget.charge("work", 1 + item.content.length);
          const replacement = patches.get(item);
          if (replacement !== undefined) chunks.push(replacement);
          else if (!paths.has(item)) chunks.push(this.sourceXml(item));
          else {
            this.#budget.charge("retainedBytes", 48);
            const [opening, closing] = this[nativeElementSourceTokens](item);
            chunks.push(opening); pending.push({ element: item, index: 0, closing });
          }
        }
        content = chunks.join("");
      }
      return open(node) + (props.length ? "" : fragment.properties) + content + `</${node.name}>`;
    });
    const wrapped = wrap ? markup.map((fragment, index) => {
      const result = wrap(fragment, index);
      if (typeof result !== "string") throw new InputTypeError("Expected XML markup.");
      return result;
    }) : markup;
    this.assertShapeEditAllowed(node);
    if (stage) this.#stageReplacement(node, wrapped.join(""), false, true);
    return wrapped;
  }

  [replaceSplitParagraphXml](node: XmlElement, markup: string): void {
    this.#assertOwnedElement(node);
    const children = activeXmlChildren(this, this.#budget);
    if (!this.#dialect || node.namespace !== documentDialects[this.#dialect].w || node.localName !== "p" || !this.#canEdit(node) || this.#patches.has(node) ||
      children(node).some(child => child.namespace !== node.namespace || !["pPr", "r", "bookmarkStart", "bookmarkEnd", "commentRangeStart", "commentRangeEnd", "proofErr", "permStart", "permEnd"].includes(child.localName))) unsupported();
    for (const run of children(node).filter(child => child.localName === "r")) {
      if (children(run).some(child => child.namespace !== node.namespace || !["rPr", "t", "tab", "ptab", "br", "cr", "noBreakHyphen", "softHyphen", "lastRenderedPageBreak", "footnoteRef", "endnoteRef", "annotationRef"].includes(child.localName))) unsupported();
    }
    this.assertShapeEditAllowed(node);
    this.#stageReplacement(node, markup, false, true);
  }

  [copiedSplitParagraphProperties](paragraph: XmlElement, props: XmlElement): string {
    this.#assertOwnedElement(paragraph);
    this.#assertOwnedElement(props);
    const children = activeXmlChildren(this, this.#budget), containers = new Set(this.compatibility[compatibilityContainers]);
    const validate = (node: XmlElement): void => {
      this.#budget.charge("work", 1 + node.attributes.length);
      // This owner moves once; it is never independently cloned or semantically edited.
      if (node.namespace === paragraph.namespace && node.localName === "sectPr" && this.#canEdit(node)) return;
      if (!this.#canEdit(node) || node.namespace !== paragraph.namespace || !(cloneableParagraphProperties.has(node.localName) || cloneableRunProperties.has(node.localName)) || node.attributes.some(attribute => !["http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace", "http://schemas.openxmlformats.org/markup-compatibility/2006"].includes(attribute.namespace) && !this.#canEdit(attribute)) ||
        node.children.some(child => child.namespace !== paragraph.namespace && !containers.has(child)) || node.content.some(item => item.kind !== "element" && (item.kind !== "text" || item.text.trim()))) unsupported();
      for (const child of children(node)) validate(child);
    };
    if (props.localName !== "pPr" || !children(paragraph).includes(props)) unsupported();
    validate(props);
    return copiedNativeProperties(this.sourceXml(props), props, this.root, this.#profile, this.#budget, true);
  }

  /** Native formatting alternatives can follow each fragment of a split run. */
  [replaceSplitTextRunXml](node: XmlElement, xml: string): void {
    this.#assertOwnedElement(node);
    const containers = new Set(this.compatibility[compatibilityContainers]);

    if (!this.#dialect || node.namespace !== documentDialects[this.#dialect].w || node.localName !== "r" ||
      node.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !this.#canEdit(attribute)) ||
      node.children.some(child => child.namespace !== node.namespace || !["rPr", "t", "tab", "ptab", "br", "cr", "noBreakHyphen", "softHyphen", "lastRenderedPageBreak", "footnoteRef", "endnoteRef", "annotationRef"].includes(child.localName) ||
        (child.localName === "rPr" ? !cloneableRunProperty(child, node.namespace, containers, this.#budget) : child.children.length > 0 || child.localName !== "lastRenderedPageBreak" && child.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !this.#canEdit(attribute))))) {
      this.replaceElement(node, xml);
      return;
    }
    this.assertShapeEditAllowed(node);
    if (!this.#canEdit(node) || this.#patches.has(node)) unsupported();
    const caches = node.children.filter(child => child.localName === "lastRenderedPageBreak");
    if (caches.length) {
      // Physical run splitting may move retained cache metadata. Prove its raw
      // identity and namespace context from actual XML, never comment substrings.
      const bindings = [...node.namespaces].filter(([prefix]) => prefix !== "xml").map(([prefix, uri]) => ` ${prefix ? "xmlns:" + prefix : "xmlns"}="${escapeValue(uri, true)}"`).join("");
      const candidate = new DocumentXmlEditor(new TextEncoder().encode(`<fragment${bindings}>${xml}</fragment>`), this.#limits, this.#profile, this.#budget);
      const retained: XmlElement[] = [];
      const collect = (parent: XmlElement): void => {
        this.#budget.charge("work", 1 + parent.children.length);
        for (const child of parent.children) {
          if (child.namespace === node.namespace && child.localName === "lastRenderedPageBreak") {
            if (parent.namespace !== node.namespace || parent.localName !== "r" || child.children.length) unsupported();
            retained.push(child);
          }
          collect(child);
        }
      };
      collect(candidate.root);
      if (retained.length !== caches.length || caches.some((cache, index) => {
        const after = retained[index]!;
        this.#budget.charge("work", 1 + cache.namespaces.size);
        return candidate.sourceXml(after) !== this.sourceXml(cache) || after.namespaces.size !== cache.namespaces.size ||
          [...cache.namespaces].some(([prefix, uri]) => after.namespaces.get(prefix) !== uri);
      })) unsupported();
    }
    this.#stageReplacement(node, xml, false, true);
  }

  #canReplaceSubtree(node: XmlElement, canEdit: (token: Token) => boolean): boolean {
    const pending = [node];
    while (pending.length) {
      const element = pending.pop()!;
      this.#budget.charge("work", 1);
      if (this.#guardCompatibility && (!canEdit(element) ||
        element.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !canEdit(attribute)))) return false;
      for (let index = element.children.length - 1; index >= 0; index--) pending.push(element.children[index]!);
    }
    return true;
  }

  /** Resolve the selected declaration, retaining its physical compatibility carrier. */
  [replaceActiveStyleXml](node: XmlElement, xml: string): void {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    if (!this.#elements.has(node) || this.#patches.has(node) || !this.#dialect ||
      this.root.namespace !== documentDialects[this.#dialect].w || this.root.localName !== "styles" ||
      node.namespace !== this.root.namespace || node.localName !== "style" ||
      !activeXmlChildren(this, this.#budget)(this.root).includes(node)) unsupported();
    const view = this.compatibility;
    if (!this.#canEdit(node)) unsupported();
    this.#stageReplacement(node, xml, !this.#canReplaceSubtree(node, token => view.canEdit(token)), true);
  }

  [insertActiveLatentStyles](): void {
    if (!this.#dialect || this.root.namespace !== documentDialects[this.#dialect].w ||
      this.root.localName !== "styles" || this.#patches.size) unsupported();
    const children = activeXmlChildren(this, this.#budget)(this.root);
    if (children.some(node => node.namespace === this.root.namespace && node.localName === "latentStyles")) unsupported();
    const markup = `<st:latentStyles xmlns:st="${this.root.namespace}"/>`;
    const firstStyle = children.find(node => node.namespace === this.root.namespace && node.localName === "style");
    if (!firstStyle) { this.insertChildren(this.root, markup); return; }
    if (!this.#canEdit(firstStyle)) unsupported();
    const containingParent = (parent: XmlElement): XmlElement | undefined => {
      this.#budget.charge("work", 1);
      if (parent.children.includes(firstStyle)) return parent;
      for (const child of parent.children) {
        const found = containingParent(child);
        if (found) return found;
      }
      return undefined;
    };
    const parent = containingParent(this.root);
    if (!parent) unsupported();
    this.#stageInsertion(parent, markup, firstStyle);
  }

  /** Rebind a coherent pair, or add an alternate to an editable raster carrier. */
  [rebindSvgImageXml](blip: XmlElement, rasterId: string, vectorId: string): void {
    this.#assertOwnedElement(blip);
    if (!this.#dialect || !rasterId || !vectorId) unsupported();
    const ns = documentDialects[this.#dialect];
    let parent: XmlElement | undefined;
    for (const node of this.#elements) {
      this.#budget.charge("work", 1 + node.children.length);
      if (node.children.includes(blip)) { parent = node; break; }
    }
    if (blip.namespace !== ns.a || blip.localName !== "blip" || !parent ||
      parent.namespace !== ns.pic || parent.localName !== "blipFill" || !this.#canEdit(parent) ||
      blip.attributes.some(value => value.namespace === ns.r && value.localName === "link")) unsupported();
    this.assertShapeEditAllowed(blip);
    assertOutsideRevisionRanges(this.root, blip, this.#budget, this.compatibility.branches);
    const alternate = this.#canEdit(blip) ? undefined : svgImageAlternate(blip, this.#budget);
    const span = this.#spans.get(blip)!;
    const bindings = [[blip, ns.r, rasterId], ...(alternate ? [[alternate, documentDialects.transitional.r, vectorId] as const] : [])] as const;
    const patches = bindings.map(([node, namespace, value]) => {
      const attribute = node.attributes.find(attribute => attribute.namespace === namespace && attribute.localName === "embed");
      if (!attribute) unsupported();
      return { start: this.#spans.get(attribute)!.start, end: this.#spans.get(attribute)!.end, value: escapeValue(value, true), changed: attribute.value !== value };
    });
    if (!alternate) {
      const extension = `<di:ext xmlns:di="${ns.a}" uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" xmlns:vr="${documentDialects.transitional.r}" vr:embed="${escapeValue(vectorId, true)}"/></di:ext>`;
      const list = blip.children.find(node => node.namespace === ns.a && node.localName === "extLst");
      const target = list ?? blip, targetSpan = this.#spans.get(target)!;
      const markup = list ? extension : `<di:extLst xmlns:di="${ns.a}">${extension}</di:extLst>`;
      patches.push({ start: targetSpan.contentEnd!, end: targetSpan.empty ? targetSpan.end : targetSpan.contentEnd!,
        value: targetSpan.empty ? ">" + markup + `</${target.name}>` : markup, changed: true });
    }
    if (!patches.some(patch => patch.changed)) return;
    let source = this.sourceXml(blip);
    for (const patch of patches.sort((left, right) => right.start - left.start))
      source = source.slice(0, patch.start - span.start) + patch.value + source.slice(patch.end - span.start);
    this.#acceptOwnedPatch(blip, source, alternate ? 0 : 3);
  }

  /** Change native fields in the selected row without reconstructing its carrier. */
  [editActiveRelationshipXml](node: XmlElement, values: Readonly<Partial<Record<"Type" | "Target" | "TargetMode", string | null>>> | null): void {
    if (!this.#elements.has(node) || !relationshipXmlRows(this.root, this.#budget).some(row => row.element === node)) unsupported();
    const span = this.#spans.get(node)!;
    for (const patched of this.#patches.keys()) {
      const other = this.#spans.get(patched)!;
      if (span.start < other.end && other.start < span.end) unsupported();
    }
    if (values === null) { this.#stageReplacement(node, ""); return; }
    const patches: {start: number; end: number; value: string}[] = [];
    let inserted = 0;
    for (const [name, value] of Object.entries(values)) {
      if (!["Type", "Target", "TargetMode"].includes(name) || value !== null && typeof value !== "string") throw new InputTypeError("Expected native relationship fields.");
      const attribute = node.attributes.find(attribute => !attribute.namespace && attribute.localName === name);
      if (attribute) {
        if (attribute.value === value) continue;
        const field = this.#spans.get(attribute)!;
        patches.push(value === null
          ? {start: field.attributeStart!, end: field.attributeEnd!, value: ""}
          : {start: field.start, end: field.end, value: escapeValue(value, true)});
      } else if (value !== null) {
        const offset = span.empty ? span.contentStart! : span.contentStart! - 1;
        patches.push({start: offset, end: offset, value: ` ${name}="${escapeValue(value, true)}"`});
        inserted++;
      }
    }
    if (!patches.length) return;
    let source = this.#source.slice(span.start, span.end);
    for (const patch of patches.sort((left, right) => right.start - left.start))
      source = source.slice(0, patch.start - span.start) + patch.value + source.slice(patch.end - span.start);
    this.#acceptOwnedPatch(node, source, inserted);
  }

  /** The list domain validates active references and retains every other token. */
  [replaceListPropertyXml](node: XmlElement, xml: string): void {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    if (!this.#elements.has(node) || this.#patches.has(node) || !this.#dialect ||
      node.namespace !== documentDialects[this.#dialect].w || node.localName !== "pPr") unsupported();
    this.assertShapeEditAllowed(node);
    this.#stageReplacement(node, xml);
  }

  #stageReplacement(node:XmlElement,xml:string,preserveOpaque=false,checkMath=false,preflightOwnership=false):void {
    this.#budget.charge("retainedBytes", xml.length * 8);
    this.#budget.charge("work", xml.length * 4);
    this.#budget.charge("retainedBytes", 192);
    const owner: { release?: () => void } = {};
    this.#patches.set(node, xml);
    try {
      const bindings = [...node.namespaces].filter(([prefix]) => prefix !== "xml").map(([prefix, value]) => ` ${prefix ? "xmlns:" + prefix : "xmlns"}="${escapeValue(value, true)}"`).join("");
      const fragment = parseDocumentXml(new TextEncoder().encode(`<fragment${bindings}>${xml}</fragment>`), this.#limits, this.#budget);
      if (checkMath && containsMath(fragment.root, this.#budget)) preserveOpaque = true;
      // Reused parses need not charge xmlNodes again; insertion still owns its
      // actual fragment nodes and attributes, excluding the synthetic wrapper.
      this.#budget.charge("retainedBytes", 64 + fragment.root.content.length * 8);
      const pending = [...fragment.root.content];
      let inserted = 0;
      while (pending.length) {
        const token = pending.pop()!;
        this.#budget.charge("work", 1); inserted++;
        if (token.kind === "element") {
          inserted += token.attributes.length;
          this.#budget.charge("work", token.attributes.length);
          this.#budget.charge("retainedBytes", token.content.length * 8);
          for (const child of token.content) pending.push(child);
        }
      }
      if (!preflightOwnership) this.#budget.charge("insertedNodes", inserted);
      const serialized = this.serialize();
      // Full candidate parts are owned snapshots, unlike repeatable fragments.
      // Subsequent package validation can share this exact bounded parse.
      const cache = this.#budget[documentXmlCache];
      cache.admitted?.add(serialized);
      (cache.candidates ??= new WeakMap()).set(serialized, owner);
      const candidate = parseDocumentXml(serialized, this.#limits, this.#budget);
      if (this.#dialect) validateXmlDialect(candidate.root, this.#dialect, this.#profile, this.#budget);
      if (preserveOpaque && opaqueXmlContent(this.root, this.#budget, this.#profile) !== opaqueXmlContent(candidate.root, this.#budget, this.#profile)) unsupported();
      if (preflightOwnership) this.#budget.charge("insertedNodes", inserted);
      // Release only this editor's superseded parse, after every check passes.
      // Cache hits carry no release authority over another owner's tree.
      if (candidate !== this.#candidate?.document) {
        this.#candidate?.release?.();
        this.#candidate = { document: candidate, ...owner };
      }
    } catch (error) { owner.release?.(); this.#patches.delete(node); throw error; }
  }

  /** Explicit bounded math authority; generic subtree replacement remains conservative. */
  replaceEquationElement(node:XmlElement,markup:string):void {
    this.#assertOwnedElement(node);
    if(typeof markup!=="string")throw new InputTypeError("Expected equation markup.");
    if(!this.#elements.has(node)||node===this.root||this.#patches.has(node)||!this.#dialect)unsupported();
    const namespace=mathNamespace(this.#dialect==='strict');
    if(node.namespace!==namespace||!['oMath','oMathPara'].includes(node.localName)||inspectEquationFragment(node,namespace,this.#budget).length)unsupported();
    const fragment=admitEquationFragment(new TextEncoder().encode(markup),namespace,this.#budget);
    if(fragment.root.localName!==node.localName)unsupported();
    this.#assertEquationHost(node);
    this.assertShapeEditAllowed(node);this.#stageReplacement(node,fragment.xml);
  }

  /** Append one bounded math root without granting generic compatibility insertion. */
  appendEquationElement(paragraph:XmlElement,markup:string):void {
    this.#assertOwnedElement(paragraph);
    if(typeof markup!=="string")throw new InputTypeError("Expected equation markup.");
    if(!this.#elements.has(paragraph)||this.#patches.has(paragraph)||!this.#dialect||paragraph.namespace!==documentDialects[this.#dialect].w||paragraph.localName!=='p')unsupported();
    const fragment=admitEquationFragment(new TextEncoder().encode(markup),mathNamespace(this.#dialect==='strict'),this.#budget);
    this.#assertEquationHost(paragraph);this.assertShapeEditAllowed(paragraph);
    this.#stageInsertion(paragraph,fragment.xml);
  }

  #assertEquationHost(node:XmlElement):void {
    const namespace=mathNamespace(this.#dialect==='strict'),w=documentDialects[this.#dialect!].w;
    let chain:XmlElement[]|undefined;
    const search=(current:XmlElement,parents:XmlElement[]):void=>{this.#budget.charge('work',1);if(current===node){chain=[...parents,current];return;}for(const child of current.children){if(chain)return;search(child,[...parents,current]);}};
    search(this.root,[]);if(!chain)unsupported();
    let paragraphIndex=-1;for(let i=chain.length-1;i>=0;i--)if(chain[i]!.namespace===w&&chain[i]!.localName==='p'){paragraphIndex=i;break;}if(paragraphIndex<0)unsupported();
    const native=['document','body','hdr','ftr','footnotes','footnote','endnotes','endnote','comments','comment','tbl','tr','tc','p'];
    const mc='http://schemas.openxmlformats.org/markup-compatibility/2006';
    if(chain.slice(0,paragraphIndex+1).some(n=>n.namespace===w?!native.includes(n.localName):n.namespace!==mc||!['AlternateContent','Choice','Fallback'].includes(n.localName))||chain.slice(paragraphIndex+1,-1).some(n=>n.namespace!==mc||!['AlternateContent','Choice','Fallback'].includes(n.localName)))unsupported();
    const paragraph=chain[paragraphIndex]!,view=this.compatibility,active=new Set<XmlElement>();
    const projected=(content:typeof view.content):void=>{for(const item of content){this.#budget.charge('work',1);if('source' in item){active.add(item.source);this.#budget.charge('retainedBytes',32);if(item.disposition==='understood')projected(item.content);}}};projected(view.content);
    if(!active.has(node)||!active.has(paragraph))unsupported();
    const check=(current:XmlElement):void=>{this.#budget.charge('work',1+current.attributes.length);if(current.namespace===mc&&current.localName==='AlternateContent'){view.branches.find(b=>b.alternateContent===current)?.selected?.children.forEach(check);return;}if(!active.has(current))return;
      if(![w,namespace].includes(current.namespace)||current.namespace===w&&['sdt','fldSimple','fldChar','instrText','ins','del','moveFrom','moveTo','pPrChange','rPrChange','moveFromRangeStart','moveFromRangeEnd','moveToRangeStart','moveToRangeEnd'].includes(current.localName)||current.attributes.some(a=>![w,namespace,mc,'','http://www.w3.org/XML/1998/namespace','http://www.w3.org/2000/xmlns/'].includes(a.namespace)))unsupported();current.children.forEach(check);};check(paragraph);
    assertOutsideRevisionRanges(this.root,paragraph,this.#budget,view.branches);
  }

  /** Replace only scalar text content while preserving the exact owned element shell. */
  replaceScalarText(node: XmlElement, text: string): void {
    if (typeof text !== "string") throw new InputTypeError("Expected an XML text string.");
    this.#assertOwnedElement(node);
    if (this.#patches.has(node) || node.children.length) unsupported();
    if (this.#guardCompatibility && (!this.#canEdit(node) || node.content.some(token => !this.#canEdit(token)))) unsupported();
    this.assertShapeEditAllowed(node);
    this.#stageScalarText(node, text);
  }

  /** Preserve original tab tokens while admitting a proven insertion or position move. */
  [replaceNativeTabCollectionXml](owner: XmlElement, markup: string, tabs: XmlElement, leaf: string, position: number, moving?: XmlElement): void {
    this.#assertOwnedElement(owner); this.#assertOwnedElement(tabs);
    if (this.#guardCompatibility && !this.#canEdit(owner)) unsupported();
    this.assertShapeEditAllowed(owner);
    const ownerSpan = this.#spans.get(owner)!;
    for (const patched of this.#patches.keys()) {
      const span = this.#spans.get(patched)!;
      if (ownerSpan.start < span.end && span.start < ownerSpan.end) unsupported();
    }
    const children = activeXmlChildren(this, this.#budget), stops = children(tabs).filter(n => n.namespace === tabs.namespace && n.localName === "tab");
    if (!this.#dialect || tabs.namespace !== documentDialects[this.#dialect].w || tabs.localName !== "tabs" || !this.#canEdit(tabs) ||
      !Number.isSafeInteger(position) || position < -2147483648 || position > 2147483647 || moving && (!stops.includes(moving) || !this.#canEdit(moving))) unsupported();
    const bindings = [...tabs.namespaces].filter(([p]) => p !== "xml").map(([p, uri]) => ` ${p ? "xmlns:" + p : "xmlns"}="${escapeValue(uri, true)}"`).join("");
    const fragmentSource = `<fragment${bindings}>${leaf}</fragment>`, fragment = parseDocumentXml(new TextEncoder().encode(fragmentSource), this.#limits, this.#budget), added = fragment.root.children[0];
    if (fragment.root.content.length !== 1 || !added || added.namespace !== tabs.namespace || added.localName !== "tab" ||
      added.attributes.find(a => a.namespace === tabs.namespace && a.localName === "pos")?.value !== String(position)) unsupported();
    const attributes = (node: XmlElement, omitPosition = false) => node.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/" && !(omitPosition && a.namespace === tabs.namespace && a.localName === "pos")).map(a => [a.namespace, a.localName, a.value]).sort();
    const spans = indexSource(fragment, fragmentSource, this.#budget), addedSpan = spans.get(added)!;
    if (moving) {
      if (JSON.stringify(attributes(added, true)) !== JSON.stringify(attributes(moving, true)) ||
        JSON.stringify([...added.namespaces]) !== JSON.stringify([...moving.namespaces]) ||
        fragmentSource.slice(addedSpan.contentStart!, addedSpan.contentEnd!) !== this.sourceXml(moving, new Map(), true)) unsupported();
    } else if (added.content.length || added.attributes.some(a => a.namespace !== "http://www.w3.org/2000/xmlns/" && (a.namespace !== tabs.namespace || !["pos", "val", "leader"].includes(a.localName)))) unsupported();
    const next = stops.find(n => n !== moving && storedMeasure(n.attributes.find(a => a.namespace === tabs.namespace && a.localName === "pos")?.value ?? "").emu > position * 635), patches = new Map<XmlElement, string>();
    if (moving) patches.set(moving, "");
    if (next) patches.set(next, leaf + this.sourceXml(next));
    const expected = this.sourceXml(tabs, patches, true) + (next ? "" : leaf);
    const pathTo = (root: XmlElement, target: XmlElement): number[] | undefined => {
      this.#budget.charge("work", 1);
      if (root === target) return [];
      for (const [i, child] of root.children.entries()) { const path = pathTo(child, target); if (path) return [i, ...path]; }
      return undefined;
    };
    const ownerPath = pathTo(this.root, owner);
    if (!ownerPath || owner === this.root || !pathTo(owner, tabs)) unsupported();
    this.#acceptOwnedPatch(owner, markup, moving ? 0 : 1);
    try {
      const candidate = parseDocumentXml(this.serialize(), this.#limits, this.#budget),
        source = new TextDecoder(candidate.encoding, { fatal: true, ignoreBOM: true }).decode(candidate.bytes),
        projected = activeXmlChildren(candidate.root, this.#budget);
      let afterOwner = candidate.root; for (const index of ownerPath) afterOwner = afterOwner.children[index]!;
      const afterProps = afterOwner.localName === "pPr" ? afterOwner : projected(afterOwner).find(n => n.namespace === tabs.namespace && n.localName === "pPr"), afterTabs = afterOwner.localName === "tabs" ? afterOwner : afterProps && projected(afterProps).find(n => n.namespace === tabs.namespace && n.localName === "tabs");
      if (!afterTabs) unsupported();
      const candidateSpans = indexSource(candidate, source, this.#budget), span = candidateSpans.get(afterTabs)!;
      if (source.slice(span.contentStart!, span.contentEnd!) !== expected || JSON.stringify(attributes(afterTabs)) !== JSON.stringify(attributes(tabs)) || JSON.stringify([...afterTabs.namespaces]) !== JSON.stringify([...tabs.namespaces])) unsupported();
      if (moving) {
        const afterStops = projected(afterTabs).filter(n => n.namespace === tabs.namespace && n.localName === "tab"), moved = afterStops[stops.filter(n => n !== moving && storedMeasure(n.attributes.find(a => a.namespace === tabs.namespace && a.localName === "pos")?.value ?? "").emu <= position * 635).length]!;
        const inheritedContext = (root: XmlElement, target: XmlElement) => {
          const path = pathTo(root, target); if (!path) unsupported(); const context = new Map<string, readonly string[]>(); let node = root;
          for (const index of [...path, -1]) {for (const a of node.attributes) if (a.namespace === "http://www.w3.org/XML/1998/namespace" && ["lang", "space", "base"].includes(a.localName)) context.set(a.localName, a.localName === "base" ? [...context.get("base") ?? [], a.value] : [a.value]); if (index !== -1) node = node.children[index]!;}
          return JSON.stringify([...context]);
        };
        if (!moved || inheritedContext(this.root, moving) !== inheritedContext(candidate.root, moved)) unsupported();
      }
      const restoreTabs = (node: XmlElement): XmlElement => {
        this.#budget.charge("work", 1 + node.children.length + node.content.length);
        this.#budget.charge("retainedBytes", 192 + node.children.length * 64 + node.content.length * 8);
        if (node === afterTabs) return tabs;
        const children = new Map(node.children.map(child => [child, restoreTabs(child)]));
        return {...node, children: [...children.values()], content: node.content.map(item => item.kind === "element" ? children.get(item)! : item)};
      };
      if (opaqueXmlContent(this.root, this.#budget, this.#profile) !== opaqueXmlContent(restoreTabs(candidate.root), this.#budget, this.#profile)) unsupported();
    } catch (error) { this.#patches.delete(owner); throw error; }
  }

  /** Resolve native property ownership before editing within its physical MCE carrier. */
  [editActivePropertyXml](node: XmlElement, value: string | null): void {
    if (value !== null && typeof value !== "string") throw new InputTypeError("Expected scalar property text or removal.");
    if (!this.#elements.has(node) || this.#patches.size) unsupported();
    for (const dialect of ["strict", "transitional"] as const) for (const group of ["core", "extended", "custom"] as const) {
      const definition = propertyGroupDefinition(group, dialect);
      if (this.root.namespace !== definition.namespace || this.root.localName !== definition.root) continue;
      const property = readPropertyNodes(this.root, group, dialect, this.#budget).find(property => property.node === node);
      if (!property?.value?.writable || !property.valueNode || !property.valueContent) unsupported();
      if (value === null) {
        if (property.valueNode.children.length || node !== property.valueNode &&
          (node.children.length !== 1 || node.children[0] !== property.valueNode)) unsupported();
        const view = new MarkupCompatibility(node, this.#profile, this.#budget);
        if (!this.#canReplaceSubtree(node, token => view.canEdit(token))) unsupported();
        this.#stageReplacement(node, "");
      } else this.#stageScalarText(property.valueNode, value, property.valueContent);
      return;
    }
    unsupported();
  }

  #stageScalarText(node: XmlElement, text: string, content: readonly XmlContent[] = node.content): void {
    const length = content.reduce((size, token) => size + (token.kind === "text" || token.kind === "cdata" ? token.text.length : 0), 0);
    this.#budget.charge("retainedBytes", length * 2 + content.length * 16);
    this.#budget.charge("work", length + content.length);
    if (content.filter(token => token.kind === "text" || token.kind === "cdata").map(token => token.text).join("") === text) return;
    this.#budget.charge("insertedNodes", text.length ? 1 : 0);
    const patch = this[nativeScalarTextSource](node, text, { content });
    this.#patches.set(node, patch);
    try {
      const candidate = parseDocumentXml(this.serialize(), this.#limits, this.#budget);
      if (this.#dialect) validateXmlDialect(candidate.root, this.#dialect, this.#profile, this.#budget);
    } catch (error) { this.#patches.delete(node); throw error; }
  }

  [removeNoteBodyXml](note: XmlElement): void {
    this.#assertOwnedElement(note);
    if (!this.#dialect || !["footnote", "endnote"].includes(note.localName) ||
        note.namespace !== documentDialects[this.#dialect].w || this.root.localName !== note.localName + "s" ||
        !activeXmlChildren(this, this.#budget)(this.root).includes(note) || this.#patches.has(note)) unsupported();
    this.assertShapeEditAllowed(note);
    const containers = new Set(this.compatibility[compatibilityContainers]), pending = [note];
    while (pending.length) {
      const node = pending.pop()!;
      this.#budget.charge("work", 1 + node.attributes.length);
      if (!containers.has(node) && (!this.#canEdit(node) || node.attributes.some(a =>
        !["http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace"].includes(a.namespace) && !this.#canEdit(a)))) unsupported();
      this.#budget.charge("retainedBytes", node.children.length * 8);
      for (const child of node.children) pending.push(child);
    }
    this.#stageReplacement(note, "", false, true);
  }

  /** Inserts admitted markup at an owned child boundary, retaining source tokens. */
  [appendBodyBlocks](body: XmlElement, xml: string): readonly number[] {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    const children = activeXmlChildren(this, this.#budget);
    if (!this.#dialect || this.root.localName !== "document" || body.namespace !== this.root.namespace ||
      body.localName !== "body" || !children(this.root).includes(body)) unsupported();
    const sections = children(body).filter(node => node.namespace === body.namespace && node.localName === "sectPr");
    if (sections.length > 1) unsupported();
    const section = sections[0], target = section ?? body;
    let path: readonly number[] | undefined;
    const locate = (node: XmlElement, current: readonly number[]): void => {
      this.#budget.charge("work", 1);
      if (node === target) { path = current; return; }
      for (const [index, child] of node.children.entries()) {
        if (path) break;
        this.#budget.charge("retainedBytes", (current.length + 1) * 8);
        locate(child, [...current, index]);
      }
    };
    locate(this.root, []);
    if (!path) unsupported();
    const insertionPath: readonly number[] = section ? path : [...path, body.children.length];
    let parent = this.root;
    for (const index of insertionPath.slice(0, -1)) parent = parent.children[index]!;
    this.#stageInsertion(parent, xml, section);
    return insertionPath;
  }

  [insertParagraphBefore](paragraph: XmlElement, xml: string): readonly number[] {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    this.#assertOwnedElement(paragraph);
    if (!this.#dialect || paragraph.namespace !== documentDialects[this.#dialect].w ||
      paragraph.localName !== "p" || !this.#canEdit(paragraph)) unsupported();
    this.assertShapeEditAllowed(paragraph);
    const fragment = parseDocumentXml(new TextEncoder().encode(`<root>${xml}</root>`), this.#limits, this.#budget);
    if (fragment.root.children.length !== 1 || fragment.root.children[0]!.namespace !== paragraph.namespace ||
      fragment.root.children[0]!.localName !== "p" || fragment.root.content.some(node => node.kind !== "element")) unsupported();
    let path: readonly number[] | undefined;
    let parent: XmlElement | undefined;
    const locate = (node: XmlElement, current: readonly number[]): void => {
      this.#budget.charge("work", 1);
      for (const [index, child] of node.children.entries()) {
        this.#budget.charge("retainedBytes", (current.length + 1) * 8);
        if (child === paragraph) { path = [...current, index]; parent = node; return; }
        locate(child, [...current, index]);
        if (path) return;
      }
    };
    locate(this.root, []);
    if (!path || !parent) unsupported();
    this.#stageInsertion(parent, xml, paragraph, true);
    return path;
  }

  /** Insert beside an editable native anchor without rewriting its MCE carrier. */
  [insertParagraphAfter](paragraph: XmlElement, xml: string, path: readonly number[]): readonly number[] {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    this.#assertOwnedElement(paragraph);
    if (!this.#dialect || paragraph.namespace !== documentDialects[this.#dialect].w ||
      paragraph.localName !== "p" || !this.#canEdit(paragraph) || !path.length) unsupported();
    this.assertShapeEditAllowed(paragraph);
    const fragment = parseDocumentXml(new TextEncoder().encode(`<root>${xml}</root>`), this.#limits, this.#budget);
    if (fragment.root.children.length !== 1 || fragment.root.children[0]!.namespace !== paragraph.namespace ||
      fragment.root.children[0]!.localName !== "p" || fragment.root.content.some(node => node.kind !== "element")) unsupported();
    let parent = this.root;
    for (const index of path.slice(0, -1)) {
      this.#budget.charge("work", 1);
      if (!Number.isSafeInteger(index) || index < 0 || !parent.children[index]) unsupported();
      parent = parent.children[index]!;
    }
    const index = path.at(-1)!;
    if (!Number.isSafeInteger(index) || index < 0 || parent.children[index] !== paragraph) unsupported();
    this.#stageInsertion(parent, xml, parent.children[index + 1], true);
    return [...path.slice(0, -1), index + 1];
  }

  /** Insert a typed row while retaining the physical boundary's original carrier. */
  [insertTableRowXml](row: XmlElement, xml: string, before: boolean): void {
    this.#assertOwnedElement(row);
    if (typeof xml !== "string" || !this.#dialect || row.namespace !== documentDialects[this.#dialect].w || row.localName !== "tr" || !this.#canEdit(row)) unsupported();
    this.assertShapeEditAllowed(row);
    const fragment = parseDocumentXml(new TextEncoder().encode(`<root>${xml}</root>`), this.#limits, this.#budget);
    if (fragment.root.children.length !== 1 || fragment.root.children[0]!.namespace !== row.namespace || fragment.root.children[0]!.localName !== "tr" || fragment.root.content.some(item => item.kind !== "element")) unsupported();
    const pending = [this.root];
    while (pending.length) {
      const parent = pending.pop()!;
      this.#budget.charge("work", 1 + parent.children.length);
      const index = parent.children.indexOf(row);
      if (index >= 0) {
        this.#stageInsertion(parent, xml, before ? row : parent.children[index + 1], true);
        return;
      }
      for (const child of parent.children) pending.push(child);
    }
    unsupported();
  }

  [removeTableRowXml](table: XmlElement, row: XmlElement, markup: string): void {
    this.#assertOwnedElement(table);
    this.#assertOwnedElement(row);
    if (typeof markup !== "string" || !this.#dialect || table.namespace !== documentDialects[this.#dialect].w || table.localName !== "tbl" || row.namespace !== table.namespace || row.localName !== "tr" || !this.#canEdit(table) || !this.#canEdit(row) || this.#patches.has(table)) unsupported();
    this.assertShapeEditAllowed(table);
    const containers = new Set(this.compatibility[compatibilityContainers]), pending = [row];
    while (pending.length) {
      const node = pending.pop()!;
      this.#budget.charge("work", 1 + node.attributes.length);
      if (!containers.has(node) && (!this.#canEdit(node) || node.attributes.some(a => !["http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace"].includes(a.namespace) && !this.#canEdit(a)))) unsupported();
      for (const child of node.children) pending.push(child);
    }
    const expected = parseDocumentXml(new TextEncoder().encode(this.sourceXml(this.root, new Map([[row, ""]]))), this.#limits, this.#budget);
    const candidate = parseDocumentXml(new TextEncoder().encode(this.sourceXml(this.root, new Map([[table, markup]]))), this.#limits, this.#budget);
    if (opaqueXmlContent(expected.root, this.#budget, this.#profile) !== opaqueXmlContent(candidate.root, this.#budget, this.#profile)) unsupported();
    this.#stageReplacement(table, markup, false, true);
  }

  /** Inserts admitted markup at an owned child boundary, retaining source tokens. */
  insertChildren(parent: XmlElement, xml: string, before?: XmlElement): void {
    if (typeof xml !== "string") throw new InputTypeError("Expected XML markup.");
    this.#assertOwnedElement(parent);
    if (before !== undefined) this.#assertOwnedElement(before);
    if (before && !parent.children.includes(before)) unsupported();
    if (this.#guardCompatibility && !this.#canEdit(parent)) unsupported();
    this.assertShapeEditAllowed(parent);
    this.#stageInsertion(parent,xml,before,true);
  }

  #stageInsertion(parent:XmlElement,xml:string,before?:XmlElement,checkMath=false):void {
    const span = this.#spans.get(parent)!;
    const offset = before ? this.#spans.get(before)!.start : span.contentEnd!;
    const prefix = this.#source.slice(span.start, offset);
    const suffix = this.#source.slice(offset, span.end);
    const patch = span.empty ? prefix + ">" + xml + `</${parent.name}>` : prefix + xml + suffix;
    this.#budget.charge("retainedBytes", patch.length * 8);
    this.#budget.charge("work", patch.length * 4);
    if (this.#patches.has(parent)) unsupported();
    this.#patches.set(parent, patch);
    try {
      const serialized = this.serialize();
      if (this.#dialect && this.root.localName === "styles"
        || this.#budget[documentXmlCache].immutableRoots?.has(this.root)) {
        const cache = this.#budget[documentXmlCache];
        cache.staged ??= new WeakSet();
        cache.staged.add(serialized);
      }
      const candidate = parseDocumentXml(serialized, this.#limits, this.#budget);
      if (this.#dialect) validateXmlDialect(candidate.root, this.#dialect, this.#profile, this.#budget);
      const inserted = parseDocumentXml(new TextEncoder().encode(`<root>${xml}</root>`), this.#limits, this.#budget);
      if (checkMath && containsMath(inserted.root, this.#budget)) unsupported();
      const count = (node: XmlContent): number => node.kind === "element" ? 1 + node.content.reduce((n, child) => n + count(child), 0) : 1;
      this.#budget.charge("insertedNodes", inserted.root.content.reduce((n, node) => n + count(node), 0));
    } catch (error) { this.#patches.delete(parent); throw error; }
  }

  setText(node: XmlContent, text: string): void {
    if (typeof text !== "string") throw new InputTypeError("Expected an XML text string.");
    if (!node || typeof node !== "object" || !["element", "text", "cdata", "comment", "processing-instruction"].includes(node.kind)) throw new InputTypeError("Expected an XML content node.");
    if (!this.#spans.has(node)) throw new OwnershipError("Expected content owned by this XML editor.");
    if (node.kind === "element") unsupported();
    if (node.kind !== "text" && text.includes("\r")) unsupported();
    if (node.kind === "cdata" && text.includes("]]>")) unsupported();
    if (node.kind === "comment" && (text.includes("--") || text.endsWith("-"))) unsupported();
    if (node.kind === "processing-instruction" && (text.includes("?>") || (text.length && " \t\n".includes(text[0]!)))) unsupported();
    this.#stage(node, text, node.text, node.kind === "text");
  }

  setAttribute(element: XmlElement, name: string | ExpandedXmlName, value: string): void {
    if ((typeof name !== "string" && (!name || typeof name !== "object" || Array.isArray(name) ||
      typeof name.namespace !== "string" || typeof name.localName !== "string" ||
      Object.keys(name).some(key => key !== "namespace" && key !== "localName"))) || typeof value !== "string")
      throw new InputTypeError("Expected an XML attribute name or expanded name and string value.");
    this.#assertOwnedElement(element);
    const attribute = element.attributes.find(item => typeof name === "string" ? item.name === name :
      item.namespace === name.namespace && item.localName === name.localName);
    if (!attribute || attribute.namespace === "http://www.w3.org/2000/xmlns/") unsupported();
    this.#stage(attribute, value, attribute.value, true);
  }

  /** Leading scalar XML text, retaining every child and non-text token. */
  setLeadingText(element: XmlElement, value: string | null): void {
    this.#assertOwnedEdit(element);
    const leading: XmlContent[] = [];
    for (const token of element.content) {
      if (token.kind !== "text" && token.kind !== "cdata") break;
      leading.push(token);
    }
    if (this.#guardCompatibility && leading.some(token => !this.#canEdit(token))) unsupported();
    const span = this.#spans.get(element)!;
    const end = leading.length ? this.#spans.get(leading.at(-1)!)!.end + (leading.at(-1)!.kind === "cdata" ? 3 : 0) : span.contentStart!;
    const patch = this.#source.slice(span.start, span.contentStart!) + (span.empty ? ">" : "")
      + escapeValue(value ?? "", false) + (span.empty ? `</${element.name}>` : this.#source.slice(end, span.end));
    this.#acceptOwnedPatch(element, patch, value ? 1 : 0);
  }

  /** Tail text is owned by the containing element, never by an external resource. */
  setElementTail(element: XmlElement, value: string | null): void {
    this.#assertOwnedElement(element);
    const parent = [...this.#elements].find(node => node.children.includes(element));
    const owner = parent ?? element;
    this.#assertOwnedEdit(owner);
    const content = parent?.content ?? this.root.epilog ?? [];
    const index = parent ? content.indexOf(element) + 1 : 0;
    let end = this.#spans.get(element)!.end;
    for (let offset = index; offset < content.length; offset++) {
      const token = content[offset]!;
      if (token.kind !== "text" && token.kind !== "cdata") break;
      if (parent && this.#guardCompatibility && !this.#canEdit(token)) unsupported();
      end = this.#spans.get(token)!.end + (token.kind === "cdata" ? 3 : 0);
    }
    if (!parent) {
      if (end !== this.#spans.get(element)!.end) {
        let first = true;
        for (const token of content) {
          if (token.kind !== "text") break;
          this.setText(token, first ? value ?? "" : "");
          first = false;
        }
        return;
      }
      if (!value) return;
      this.#acceptOwnedPatch(element, this.sourceXml(element) + escapeValue(value ?? "", false), value ? 1 : 0);
      return;
    }
    const span = this.#spans.get(parent)!;
    const start = this.#spans.get(element)!.end;
    this.#acceptOwnedPatch(parent, this.#source.slice(span.start, start) + escapeValue(value ?? "", false) + this.#source.slice(end, span.end), value ? 1 : 0);
  }

  /** Native frame dimensions may edit an active branch with empty alternatives. */
  [editInlineShapeExtentXml](inline: XmlElement, extent: XmlElement, axis: "cx" | "cy", value: number): void {
    this.#assertOwnedElement(inline); this.#assertOwnedElement(extent);
    if (!this.#dialect || this.#patches.size || !Number.isSafeInteger(value) || value < 0 || !["cx", "cy"].includes(axis)) unsupported();
    const ns = documentDialects[this.#dialect], children = activeXmlChildren(this, this.#budget);
    if (inline.namespace !== ns.wp || inline.localName !== "inline" || extent.children.length) unsupported();
    const frames = children(inline).filter(node => node.namespace === ns.wp && node.localName === "extent");
    if (frames.length !== 1) unsupported();
    const transforms: XmlElement[] = [];
    const visit = (node: XmlElement): void => {
      this.#budget.charge("work", 1);
      if (!this.#profile.understoodNamespaces.includes(node.namespace) || node.localName === "extLst") unsupported();
      if (node.namespace === ns.a && node.localName === "xfrm") transforms.push(...children(node).filter(child => child.namespace === ns.a && child.localName === "ext"));
      for (const child of children(node)) visit(child);
    };
    if (extent !== frames[0] && (extent.namespace !== ns.a || extent.localName !== "ext")) unsupported();
    this.assertShapeEditAllowed(inline);
    if (this.#canEdit(extent)) { this.setQualifiedAttribute(extent, { namespace: "", localName: axis }, String(value)); return; }
    visit(inline);
    if (transforms.length > 1 || extent !== frames[0] && transforms[0] !== extent) unsupported();
    const ownerSpan = this.#spans.get(inline)!, extentSpan = this.#spans.get(extent)!;
    let alternatives = 0;
    for (const branch of this.compatibility.branches) {
      this.#budget.charge("work", 1 + branch.alternateContent.children.length);
      const span = this.#spans.get(branch.alternateContent)!;
      if (!(span.start <= ownerSpan.start && ownerSpan.end <= span.end || ownerSpan.start <= span.start && span.end <= ownerSpan.end || span.start <= extentSpan.start && extentSpan.end <= span.end)) continue;
      alternatives++;
      if (!branch.selected || branch.alternateContent.children.some(node => node !== branch.selected && node.children.length)) unsupported();
    }
    if (!alternatives) unsupported();
    for (const node of this.#elements) {
      this.#budget.charge("work", 1);
      const span = this.#spans.get(node)!;
      if (span.start > ownerSpan.start || ownerSpan.end > span.end) continue;
      if (node.namespace === mathNamespace(false) || node.namespace === mathNamespace(true) ||
        node.namespace === ns.a && ["ext", "extLst"].includes(node.localName) ||
        node.namespace === ns.w && ["pict", "object"].includes(node.localName)) unsupported();
    }
    const attributes = extent.attributes.filter(attribute => attribute.namespace === "" && attribute.localName === axis);
    if (attributes.length !== 1) unsupported();
    const attributeSpan = this.#spans.get(attributes[0]!)!;
    this.#stageReplacement(extent, this.#source.slice(extentSpan.start, attributeSpan.start) + String(value) + this.#source.slice(attributeSpan.end, extentSpan.end));
  }

  /** Qualified attribute insertion/removal preserves unrelated lexical shells. */
  setQualifiedAttribute(element: XmlElement, name: ExpandedXmlName, value: string | null): void {
    this.#assertOwnedEdit(element);
    if (name.namespace === "http://www.w3.org/2000/xmlns/" || name.localName === "xmlns") unsupported();
    const existing = element.attributes.find(attribute => attribute.namespace === name.namespace && attribute.localName === name.localName);
    const understood = this.#profile.understoodNamespaces.includes(name.namespace)
      || this.#profile.understoodElements?.some(node => node.namespace === element.namespace && node.localName === element.localName
        && node.attributes.some(attribute => attribute.namespace === name.namespace && attribute.localName === name.localName));
    if (existing && this.#guardCompatibility && !this.#canEdit(existing)) unsupported();
    if (!existing && this.#guardCompatibility && !understood) unsupported();
    if (!existing && value === null) return;
    if (existing && value !== null) { this.setAttribute(element, name, value); return; }
    if (existing?.value === value) return;
    const span = this.#spans.get(element)!;
    let patch: string;
    if (existing) {
      const attribute = this.#spans.get(existing)!;
      patch = value === null
        ? this.#source.slice(span.start, attribute.attributeStart!) + this.#source.slice(attribute.attributeEnd!, span.end)
        : this.#source.slice(span.start, attribute.start) + escapeValue(value, true) + this.#source.slice(attribute.end, span.end);
    } else {
      let prefix = "", declaration = "";
      if (name.namespace) {
        prefix = [...element.namespaces].find(([prefix, namespace]) => prefix && namespace === name.namespace)?.[0] ?? "xv";
        if (!element.namespaces.has(prefix)) declaration = ` xmlns:${prefix}="${escapeValue(name.namespace, true)}"`;
        else if (element.namespaces.get(prefix) !== name.namespace) {
          while (element.namespaces.has(prefix)) prefix += "v";
          declaration = ` xmlns:${prefix}="${escapeValue(name.namespace, true)}"`;
        }
      }
      const offset = span.empty ? span.contentStart! : span.contentStart! - 1;
      patch = this.#source.slice(span.start, offset) + declaration + ` ${prefix ? prefix + ":" : ""}${name.localName}="${escapeValue(value!, true)}"` + this.#source.slice(offset, span.end);
    }
    this.#acceptOwnedPatch(element, patch, existing ? 0 : 1);
  }

  #assertOwnedElement(element: XmlElement): void {
    if (!element || typeof element !== "object" || element.kind !== "element") throw new InputTypeError("Expected an XML element.");
    if (!this.#elements.has(element)) throw new OwnershipError("Expected an element owned by this XML editor.");
  }

  #assertOwnedEdit(element: XmlElement): void {
    this.#assertOwnedElement(element);
    if (this.#patches.size || this.#guardCompatibility && !this.#canEdit(element)) unsupported();
    this.assertShapeEditAllowed(element);
  }

  #acceptOwnedPatch(element: XmlElement, patch: string, inserted: number): void {
    this.#budget.charge("work", patch.length * 4);
    this.#budget.charge("retainedBytes", patch.length * 8);
    this.#patches.set(element, patch);
    try {
      const serialized = this.serialize();
      if (this.#dialect && this.root.localName === "styles") {
        const cache = this.#budget[documentXmlCache];
        cache.staged ??= new WeakSet();
        cache.staged.add(serialized);
      }
      const candidate = parseDocumentXml(serialized, this.#limits, this.#budget);
      if (this.#dialect) validateXmlDialect(candidate.root, this.#dialect, this.#profile, this.#budget);
      this.#budget.charge("insertedNodes", inserted);
    } catch (error) { this.#patches.delete(element); throw error; }
  }

  #stage(token: Token, value: string, original: string, escape: boolean): void {
    if (value.length > (this.#limits.maxBytes ?? Infinity))
      throw new ResourceLimitError("XML output byte limit exceeded.");
    this.#budget.charge("work", value.length * 8);
    this.#budget.charge("retainedBytes", value.length * 12);
    for (const char of value) {
      const point = char.codePointAt(0)!;
      if (!(point === 9 || point === 10 || point === 13 ||
        (point >= 0x20 && point <= 0xd7ff) || (point >= 0xe000 && point <= 0xfffd) ||
        (point >= 0x10000 && point <= 0x10ffff)))
        throw new InvalidXmlError("Invalid XML character in replacement value.");
    }
    if (value !== original && this.#guardCompatibility && !this.#canEdit(token)
      && !("kind" in token && token.kind === "text" && this.root.epilog?.includes(token))) unsupported();
    const owner = this.#spans.get(token)!.owner;
    const element = owner.kind === "element" ? owner : [...this.#elements].find(n => n.content.includes(owner));
    if (element) this.assertShapeEditAllowed(element);
    const before = new Map(this.#patches);
    if (value === original) this.#patches.delete(token);
    else {
      let patch = escape ? escapeValue(value, !("kind" in token)) : value;
      if ("kind" in token && token.kind === "processing-instruction" && value &&
        !" \t\r\n".includes(this.#source[this.#spans.get(token)!.start - 1]!)) patch = " " + patch;
      this.#patches.set(token, patch);
    }
    try {
      // Validate the whole candidate before accepting a staged mutation. This also
      // checks characters, document siblings, encoding and cumulative output limits.
      const candidate = parseDocumentXml(this.serialize(), this.#limits, this.#budget);
      if (this.#dialect && this.#patches.size) validateXmlDialect(candidate.root, this.#dialect, this.#profile, this.#budget);
    } catch (error) {
      this.#patches.clear();
      for (const [key, patch] of before) this.#patches.set(key, patch);
      throw error;
    }
  }

  serialize(): Uint8Array {
    for (const [current, original] of this.#namespaces) {
      if (current.size !== original.size) unsupported();
      for (const [prefix, uri] of original) if (current.get(prefix) !== uri) unsupported();
    }
    if (!this.#patches.size) {
      this.#budget.charge("work", this.#document.bytes.length);
      this.#budget.charge("retainedBytes", this.#document.bytes.length);
      return new Uint8Array(this.#document.bytes);
    }
    const patches = [...this.#patches].map(([token, value]) => ({ ...this.#spans.get(token)!, value }));
    patches.sort((a, b) => a.start - b.start);
    const maxBytes = this.#limits.maxBytes ?? Infinity;
    let length = this.#source.length;
    for (const patch of patches) length += patch.value.length - (patch.end - patch.start);
    const utf8 = this.#document.encoding === "UTF-8";
    if (length * (utf8 ? 1 : 2) > maxBytes)
      throw new ResourceLimitError("XML output byte limit exceeded.");
    this.#budget.charge("retainedBytes", length * 8);
    this.#budget.charge("work", length * 4);
    const chunks: string[] = [];
    let offset = 0;
    for (const patch of patches) {
      if (patch.start < offset) unsupported();
      chunks.push(this.#source.slice(offset, patch.start), patch.value);
      offset = patch.end;
    }
    chunks.push(this.#source.slice(offset));
    const source = chunks.join("");
    let bytes: Uint8Array;
    if (utf8) bytes = new TextEncoder().encode(source);
    else {
      bytes = new Uint8Array(source.length * 2);
      const view = new DataView(bytes.buffer);
      for (let index = 0; index < source.length; index++)
        view.setUint16(index * 2, source.charCodeAt(index), this.#document.encoding === "UTF-16LE");
    }
    if (bytes.length > maxBytes) throw new ResourceLimitError("XML output byte limit exceeded.");
    return bytes;
  }
}
