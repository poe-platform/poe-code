import { archiveSettings, InvalidValueError, type ArchiveContext } from "./archive.js";
import { bookmarkInventory } from "./bookmarks.js";
import { updateBookmarkReferences } from "./bookmark-references.js";
import { DocumentPackage } from "./package.js";
import { parseStoredDateTime } from "./stored-date-time.js";
import { storedBooleanValue } from "./stored-lexical.js";
import { validateDocxInvocation } from "./invocation.js";
import { xmlValue } from "./create-content.js";
import { parseFields, assertOutsideFields } from "./field-parser.js";
import { assertOutsideRevisionRanges, containsRevision } from "./revision-markup.js";
import { pathContains } from "./location-index.js";
import { closedRecord, encodeGeneratedLocation as encodeLocation, SelectionError, type Location } from "./location-token.js";
import { openDocumentLocations } from "./locations.js";
import type { DocxOperationArguments, DocxBinaryInput } from "./operation-types.js";
import { DocumentArchiveEditor } from "./package-write.js";
import { isXmlContentType, type XmlContent, type XmlElement } from "./package-xml.js";
import { assertDocumentEditable, publishDocumentArchive, type PublicationContext, type PublicationInput } from "./publication.js";
import { nativeElementSourceTokens, nativeScalarTextSource, nativeXmlTriviaSource, UnsupportedEditError, type DocumentXmlEditor } from "./xml-write.js";
import { activeXmlChildren } from "./xml-active-children.js";
import type { DocumentBudget } from "./budget.js";
import { replaceControlPicture, finishControlPictures, readControlPicture, acquireControlPng, type ControlBinaryResolver, type ControlPicture } from "./control-picture.js";

const w14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const w15 = "http://schemas.microsoft.com/office/word/2012/wordml";
export interface ControlContext extends PublicationContext { readonly binaryResolver?: ControlBinaryResolver; }
export interface ControlSnapshot {
  readonly location: Location<"control">;
  readonly kind: "plain-text" | "rich-text" | "checkbox" | "dropdown" | "combo-box" | "date" | "picture" | "repeating-section" | "repeating-item" | "unsupported";
  readonly id: string | null; readonly tag: string | null; readonly alias: string | null;
  readonly lock: string; readonly placeholder: boolean;
  readonly binding: null | { readonly storeItemId: string | null; readonly xpath: string | null; readonly prefixMappings: string | null };
  readonly value: string | boolean | ControlPicture | null;
  readonly choices: readonly { readonly value: string; readonly label: string }[];
  readonly support: "supported" | "unsupported"; readonly reason: string | null;
}
export interface ControlReadData { readonly items: readonly ControlSnapshot[]; }
export interface ControlEditData {
  readonly changed: boolean; readonly changes: readonly { readonly kind: "replace"; readonly before: Location; readonly after: Location }[];
  readonly output: { readonly path: string | null; readonly bytes: number; readonly sha256: string } | null; readonly dryRun: boolean;
}
function attr(node: XmlElement | undefined, name: string, namespace = node?.namespace): string | null {
  return node?.attributes.find(attribute => attribute.namespace === namespace && attribute.localName === name)?.value ?? null;
}
function controlChildren(xml: DocumentXmlEditor, budget: DocumentBudget) {
  const all = activeXmlChildren(xml, budget);
  return { all, one(node: XmlElement, name: string, namespace = node.namespace): XmlElement | undefined {
    const result = all(node).filter(element => element.namespace === namespace && element.localName === name);
    if (result.length > 1) throw new UnsupportedEditError("Repeated control properties are unsupported.");
    return result[0];
  } };
}
function walk(node: XmlElement, budget: DocumentBudget): XmlElement[] {
  budget.charge("retainedBytes", 192);
  const result: XmlElement[] = [], pending = [node];
  while (pending.length) {
    const current = pending.pop()!;
    budget.charge("work", 1); budget.charge("retainedBytes", 8); result.push(current);
    budget.charge("retainedBytes", current.children.length * 8);
    for (let index = current.children.length - 1; index >= 0; index--) pending.push(current.children[index]!);
  }
  return result;
}
function owners(root: XmlElement, path: readonly number[]): XmlElement[] {
  const result = [root]; for (const index of path) result.push(result.at(-1)!.children[index]!); return result;
}
function logicalText(content: XmlElement, children: (node: XmlElement) => readonly XmlElement[], budget: DocumentBudget): string {
  budget.charge("retainedBytes", 192);
  const pending: (XmlElement | string)[] = [content], chunks: string[] = [];
  let length = 0;
  while (pending.length) {
    const node = pending.pop()!;
    const text = typeof node === "string" ? node : node.namespace !== content.namespace ? undefined :
      node.localName === "t" ? node.text : node.localName === "tab" ? "\t" : ["br", "cr"].includes(node.localName) ? "\n" : undefined;
    if (text !== undefined) {
      budget.charge("work", text.length); budget.charge("retainedBytes", 8);
      chunks.push(text); length += text.length; continue;
    }
    const nested = children(node as XmlElement);
    const separated = (node as XmlElement).localName === "sdtContent" && nested.every(n => n.localName === "p");
    budget.charge("retainedBytes", nested.length * (separated ? 16 : 8));
    for (let index = nested.length - 1; index >= 0; index--) {
      pending.push(nested[index]!); if (separated && index > 0) pending.push("\n");
    }
  }
  budget.charge("retainedBytes", length * 2); return chunks.join("");
}
export function inspectControlSnapshot(node: XmlElement, location: Location<"control">, archive: ReturnType<DocumentArchiveEditor["snapshot"]>, context: ArchiveContext, xml: DocumentXmlEditor): ControlSnapshot {
  const budget = archiveSettings(context).budget;
  const { one: child, all: children } = controlChildren(xml, budget);
  let kind: ControlSnapshot["kind"] = "unsupported", value: ControlSnapshot["value"] = null, reason: string | null = null;
  let properties: XmlElement | undefined, content: XmlElement | undefined;
  const choices: { value: string; label: string }[] = [];
  try {
    properties = child(node, "sdtPr"); content = child(node, "sdtContent");
    if (!properties || !content) throw new UnsupportedEditError("A control requires one properties and content owner.");
    if (children(properties).some(owner => owner.namespace === node.namespace && ["docPartObj", "docPartList", "citation", "bibliography", "equation", "group"].includes(owner.localName) || owner.namespace === w14 && ["repeatingSection", "repeatingSectionItem"].includes(owner.localName))) throw new UnsupportedEditError("This stored control type has no verified scalar semantics.");
    const kinds = children(properties).filter(n => n.namespace === node.namespace && ["text", "richText", "dropDownList", "comboBox", "date", "picture"].includes(n.localName) || n.namespace === w14 && n.localName === "checkbox" || n.namespace === w15 && ["repeatingSection", "repeatingSectionItem"].includes(n.localName));
    if (kinds.length > 1) throw new UnsupportedEditError("Conflicting control types are unsupported.");
    const type = kinds[0];
    const names: Readonly<Record<string, ControlSnapshot["kind"]>> = { text: "plain-text", checkbox: "checkbox", dropDownList: "dropdown", comboBox: "combo-box", date: "date", picture: "picture", richText: "rich-text", repeatingSection: "repeating-section", repeatingSectionItem: "repeating-item" };
    kind = type ? names[type.localName]! : "rich-text";
    value = logicalText(content, children, budget);
    if (["repeating-section", "repeating-item"].includes(kind)) value = null;
    if (kind === "checkbox") { value = null; const checked = attr(child(type!, "checked", w14), "val", w14); if (!["0", "1", "true", "false"].includes(checked ?? "")) throw new UnsupportedEditError("Malformed checkbox state."); value = checked === "1" || checked === "true"; }
    if (kind === "dropdown" || kind === "combo-box") {
      for (const item of children(type!)) {
        if (item.namespace !== node.namespace || item.localName !== "listItem") throw new UnsupportedEditError("Unsupported choice declaration.");
        const stored = attr(item, "value"), label = attr(item, "displayText");
        if (stored === null || label === null || choices.some(choice => choice.value === stored)) throw new UnsupportedEditError("Choice values must be distinct declared values.");
        choices.push({ value: stored, label });
      }
    }
    if (kind === "date") value = attr(type!, "fullDate");
    if (kind === "picture") { value = null; value = readControlPicture(archive, location.value.part, content, context); }
  } catch (error) { if (!(error instanceof UnsupportedEditError)) throw error; reason = error.message; }
  const metadata: { -readonly [Field in "id" | "tag" | "alias" | "lock"]: ControlSnapshot[Field] } = { id: null, tag: null, alias: null, lock: "unknown" };
  let placeholder = false, binding: ControlSnapshot["binding"] = null;
  if (properties) for (const field of ["id", "tag", "alias", "lock", "dataBinding", "showingPlcHdr"] as const) {
    try {
      const descriptor = child(properties, field);
      if (field === "dataBinding") {
        if (descriptor) binding = { storeItemId: attr(descriptor, "storeItemID"), xpath: attr(descriptor, "xpath"), prefixMappings: attr(descriptor, "prefixMappings") };
      } else if (field === "showingPlcHdr") {
        const stored = attr(descriptor, "val"), state = descriptor ? stored === null ? true : storedBooleanValue(stored) : false;
        if (state === null) throw new UnsupportedEditError("Malformed control placeholder state.");
        placeholder = state;
      } else if (field === "lock") metadata.lock = attr(descriptor, "val") ?? "unlocked";
      else metadata[field] = attr(descriptor, "val");
    } catch (error) { if (!(error instanceof UnsupportedEditError)) throw error; reason ??= error.message; }
  }
  return { location, kind, ...metadata, placeholder, binding,
    value, choices, support: reason === null ? "supported" : "unsupported", reason };
}
export async function openControlInventory(input: Uint8Array, options: DocxOperationArguments<"controls.list">, context: ArchiveContext) {
  const settings = archiveSettings(context); const document = await openDocumentLocations(input, settings); const archive = document.snapshot();
  const query = { ...(options.scope ? { scope: options.scope } : {}), ...(options.section ? { section: options.section } : {}) };
  let owner: Location | undefined = options.select ? document.resolve(options.select) : undefined;
  if (owner?.value.range) throw new UnsupportedEditError("Control selection requires a whole owner.");
  if (options.comment !== undefined || options.note !== undefined) owner = document.at("story", (options.comment ?? options.note)!, { scope: options.comment !== undefined ? "comments" : options.scope! });
  for (const kind of ["table", "cell", "paragraph", "run", "image", "link", "bookmark", "field"] as const) if (options[kind] !== undefined) {
    if (kind === "cell") owner = document.cell(owner!.token, options.cell!);
    else owner = document.at(kind, options[kind] as number, owner ? { owner: owner.token } : query);
  }
  let selected = document.list("control", owner ? { owner: owner.token } : query);
  if (options.control !== undefined) { const item = selected[options.control - 1]; if (!item) throw new SelectionError("missing-selection"); selected = [item]; }
  if (options.select && !selected.length) throw new SelectionError("missing-selection");
  const editor = new DocumentArchiveEditor(archive, {}, undefined, settings.budget);
  return { document, archive, editor, items: selected.map(location => { const xml = editor.xml(location.value.part.slice(1)); return inspectControlSnapshot(owners(xml.root, location.value.path).at(-1)!, location, archive, settings, xml); }) };
}
export async function inspectDocumentControls(input: Uint8Array, options: DocxOperationArguments<"controls.list"> = {}, context: ArchiveContext): Promise<ControlReadData> {
  const settings = archiveSettings(context); const invocation = validateDocxInvocation({ operation: "controls.list", inputs: ["document"], options }, settings.budget);
  const opts = invocation.options as typeof options; const budget = settings.budget.lower(Object.fromEntries((opts.limit ?? []).map(item => [item.name, item.value])));
  const result = await openControlInventory(input, opts, { ...settings, budget }); return { items: result.items };
}
function opening(node: XmlElement): string {
  return `<${node.name}${node.attributes.map(a => ` ${a.name}="${xmlValue(a.value)}"`).join("")}>`;
}
function retainedControlTrivia(xml: DocumentXmlEditor, node: XmlElement, budget: DocumentBudget): string {
  budget.charge("retainedBytes", 192);
  const pending: XmlContent[] = [node], chunks: string[] = [];
  while (pending.length) {
    const token = pending.pop()!;
    budget.charge("work", 1);
    if (token.kind === "element") {
      budget.charge("retainedBytes", token.content.length * 8);
      for (let index = token.content.length - 1; index >= 0; index--) pending.push(token.content[index]!);
    } else if (token.kind === "comment" || token.kind === "processing-instruction") {
      budget.charge("retainedBytes", 8);
      chunks.push(xml[nativeXmlTriviaSource](token));
    }
  }
  return chunks.join("");
}
function textReplacement(xml: DocumentXmlEditor, content: XmlElement, text: string, budget: DocumentBudget, font?: string, cursorMarkers?: ReadonlySet<XmlElement>): string {
  const { one: child } = controlChildren(xml, budget);
  const w = content.namespace; const nodes = walk(content, budget);
  // Cached proofing hints are stale after scalar replacement. Only discard whole
  // ranges inside the replaced content; a boundary outside it must stay untouched.
  budget.charge("retainedBytes", 192);
  const proofing = new Set<XmlElement>(), openProofs = new Set<string>();
  for (const owner of nodes) {
    budget.charge("work", 1);
    if (owner !== content && (owner.namespace !== w || owner.localName !== "p")) continue;
    for (const marker of owner.children) {
      budget.charge("work", 1);
      if (marker.namespace !== w || marker.localName !== "proofErr") continue;
      const type = attr(marker, "type");
      if (!type || !["spellStart", "spellEnd", "gramStart", "gramEnd"].includes(type) || marker.children.length || marker.text.trim()) throw new UnsupportedEditError("Malformed control proofing hint.");
      const kind = type.slice(0, 4), start = type.endsWith("Start");
      if (start === openProofs.has(kind)) throw new UnsupportedEditError("Control proofing hints must form complete ranges.");
      if (start) openProofs.add(kind); else openProofs.delete(kind);
      budget.charge("retainedBytes", 32); proofing.add(marker);
    }
  }
  if (openProofs.size) throw new UnsupportedEditError("Control proofing hints must form complete ranges.");
  if (nodes.some(node => node.namespace !== w || !proofing.has(node) && !cursorMarkers?.has(node) && !["sdtContent", "p", "pPr", "r", "rPr", "t", "tab", "br", "cr"].includes(node.localName) &&
    !nodes.some(owner => ["pPr", "rPr"].includes(owner.localName) && walk(owner, budget).includes(node)))) throw new UnsupportedEditError("Only ordinary text containers support scalar filling.");
  if (content.children.some(n => !proofing.has(n) && !cursorMarkers?.has(n) && !["r", "p"].includes(n.localName)) || content.children.some(n => n.localName === "p") && content.children.some(n => n.localName !== "p")) throw new UnsupportedEditError("Mixed text containers are unsupported.");
  const first = nodes.find(n => n.namespace === w && n.localName === "r"); const prefix = content.name.includes(":") ? content.name.slice(0, content.name.indexOf(":") + 1) : "";
  const name = (local: string) => prefix + local; const properties = first && child(first, "rPr");
  let propertyXml = properties ? xml.sourceXml(properties) : "";
  if (font) {
    const fonts = properties && child(properties, "rFonts"); const fontName = fonts?.name ?? name("rFonts");
    const retained = fonts?.attributes.filter(attribute => attribute.namespace !== w || !["ascii", "hAnsi", "eastAsia", "cs", "asciiTheme", "hAnsiTheme", "eastAsiaTheme", "cstheme"].includes(attribute.localName)).map(attribute => ` ${attribute.name}="${xmlValue(attribute.value)}"`).join("") ?? "";
    const inner = fonts ? xml.sourceXml(fonts, new Map(), true) : "";
    const namespaces = (fonts ?? properties ?? first ?? content).namespaces;
    let fontPrefix = [...namespaces].find(([prefix, namespace]) => prefix && namespace === w)?.[0];
    let declaration = "";
    if (!fontPrefix) {
      fontPrefix = "w";
      while (namespaces.has(fontPrefix)) { budget.charge("work", 1); fontPrefix += "w"; }
      declaration = ` xmlns:${fontPrefix}="${xmlValue(w)}"`;
    }
    const fontXml = `<${fontName}${retained}${declaration}${["ascii", "hAnsi", "eastAsia", "cs"].map(local => ` ${fontPrefix}:${local}="${xmlValue(font)}"`).join("")}${inner ? ">" + inner + `</${fontName}>` : "/>"}`;
    propertyXml = properties ? opening(properties) + xml.sourceXml(properties, fonts ? new Map([[fonts, fontXml]]) : new Map(), true) + (fonts ? "" : fontXml) + `</${properties.name}>` : `<${name("rPr")}>${fontXml}</${name("rPr")}>`;
  }
  const firstLeaf = first?.children.find(node => node.localName === "t") ?? first?.children.find(node => node !== properties);
  const textLeaf = firstLeaf?.localName === "t" ? firstLeaf : undefined;
  const textName = textLeaf?.name ?? name("t");
  const textAttributes = textLeaf?.attributes.filter(attribute => !(attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === "space")).map(attribute => ` ${attribute.name}="${xmlValue(attribute.value)}"`).join("") ?? "";
  let value = "", fragment = "", firstText: string | undefined, firstTextMarkup = "";
  const flush = () => { if (fragment) {
    const markup = `<${textName}${textAttributes} xml:space="preserve">${xmlValue(fragment)}</${textName}>`;
    if (!value) { firstText = fragment; firstTextMarkup = markup; }
    value += markup; fragment = "";
  } };
  for (const char of text) { if (char === "\t" || char === "\n") { flush(); value += `<${name(char === "\t" ? "tab" : "br")}/>`; } else fragment += char; } flush();
  let firstOpening = first ? opening(first) : "";
  if (first) {
    const inheritance = new Map<string, string>();
    const collect = (owner: XmlElement, inherited: ReadonlyMap<string, string>): boolean => {
      const next = new Map(inherited); for (const attribute of owner.attributes) if (attribute.namespace === "http://www.w3.org/XML/1998/namespace") {
        if (!["lang", "space"].includes(attribute.localName) && owner !== content && owner !== first) throw new UnsupportedEditError("Moving a run with unsupported inherited XML semantics is unsupported.");
        if (["lang", "space"].includes(attribute.localName)) next.set(attribute.localName, attribute.value);
      }
      if (owner === first) { for (const [key, value] of next) inheritance.set(key, value); return true; }
      return owner.children.some(child => collect(child, next));
    }; collect(content, new Map());
    const namespaces = [...first.namespaces].filter(([prefix]) => prefix !== "xml" && !first.attributes.some(attribute => attribute.namespace === "http://www.w3.org/2000/xmlns/" && (prefix ? attribute.localName === prefix : attribute.name === "xmlns"))).map(([prefix, uri]) => ` ${prefix ? "xmlns:" + prefix : "xmlns"}="${xmlValue(uri)}"`).join("");
    const lifted = [...inheritance].filter(([name]) => !first.attributes.some(attribute => attribute.namespace === "http://www.w3.org/XML/1998/namespace" && attribute.localName === name)).map(([name, value]) => ` xml:${name}="${xmlValue(value)}"`).join("");
    firstOpening = firstOpening.slice(0, -1) + namespaces + lifted + ">";
  }
  let run: string;
  if (first) {
    const replacements = new Map<XmlElement, string>(); let filled = false;
    for (const node of first.children) {
      if (node === properties) replacements.set(node, propertyXml);
      else if (node === firstLeaf) {
        replacements.set(node, node === textLeaf
          ? xml[nativeScalarTextSource](node, firstText ?? "", { preserveSpace: true }) + value.slice(firstTextMarkup.length)
          : value + retainedControlTrivia(xml, node, budget));
        filled = true;
      } else replacements.set(node, retainedControlTrivia(xml, node, budget));
    }
    run = firstOpening + (properties ? "" : propertyXml) + xml.sourceXml(first, replacements, true) + (filled ? "" : value) + `</${first.name}>`;
  } else run = `<${name("r")}>${propertyXml}${value}</${name("r")}>`;
  const paragraph = content.children[0]?.localName === "p" ? content.children[0] : undefined;
  const pPr = paragraph && child(paragraph, "pPr");
  const replacements = new Map<XmlElement, string>();
  for (const node of content.children) {
    if (node.localName === "p") {
      const nested = new Map(node.children.map(element => [element, element === first ? run : element === pPr ? xml.sourceXml(element) : retainedControlTrivia(xml, element, budget)]));
      replacements.set(node, xml.sourceXml(node, nested, true));
    } else replacements.set(node, node === first ? run : retainedControlTrivia(xml, node, budget));
  }
  const inner = xml.sourceXml(content, replacements, true) + (first ? "" : run);
  return opening(content) + (paragraph ? opening(paragraph) + inner + `</${paragraph.name}>` : inner) + `</${content.name}>`;
}
export interface ControlScalarInput { readonly text?: string; readonly checked?: boolean; readonly choice?: string; readonly date?: string; }
export function prepareControlPlaceholder(xml: DocumentXmlEditor, node: XmlElement, item: ControlSnapshot, context: ArchiveContext): () => void {
  const { budget } = archiveSettings(context), { one: child } = controlChildren(xml, budget);
  const properties = child(node, "sdtPr")!, content = child(node, "sdtContent")!;
  if (!properties || !content || item.support !== "supported" || !["plain-text", "rich-text", "checkbox", "dropdown", "combo-box", "date"].includes(item.kind)) throw new UnsupportedEditError("A placeholder requires an admitted scalar control.");
  let scalar: (() => void) | undefined;
  if (item.kind === "checkbox") scalar = prepareControlValue(xml, node, item, { checked: false }, context, false);
  else {
    if (item.kind === "date") prepareControlValue(xml, node, item, { date: "2000-01-01" }, context);
    const replacement = textReplacement(xml, content, "", budget); scalar = () => xml.replaceElement(content, replacement);
  }
  const current = item.kind === "date" ? child(properties, "date") : item.kind === "dropdown" ? child(properties, "dropDownList") : item.kind === "combo-box" ? child(properties, "comboBox") : undefined;
  let currentXml: string | undefined;
  if (current && current.attributes.some(attribute => attribute.namespace === node.namespace && ["fullDate", "lastValue"].includes(attribute.localName))) currentXml = `<${current.name}${current.attributes.filter(attribute => attribute.namespace !== node.namespace || !["fullDate", "lastValue"].includes(attribute.localName)).map(attribute => ` ${attribute.name}="${xmlValue(attribute.value)}"`).join("")}>${xml.sourceXml(current, new Map(), true)}</${current.name}>`;
  const existing = child(properties, "showingPlcHdr"); const prefix = properties.name.includes(":") ? properties.name.slice(0, properties.name.indexOf(":") + 1) : "";
  const replacements = new Map<XmlElement, string>(); if (current && currentXml !== undefined) replacements.set(current, currentXml);
  if (existing && !item.placeholder && item.kind !== "checkbox") {
    const state = existing.attributes.find(attribute => attribute.namespace === node.namespace && attribute.localName === "val");
    const [head, tail] = xml[nativeElementSourceTokens](existing, state);
    replacements.set(existing, head + xml.sourceXml(existing, new Map(), true) + tail);
  }
  const propertyXml = opening(properties) + xml.sourceXml(properties, replacements, true) + (existing ? "" : `<${prefix}showingPlcHdr/>`) + `</${properties.name}>`;
  return () => { scalar(); if (item.kind !== "checkbox" && (!existing || currentXml !== undefined || !item.placeholder)) xml.replaceElement(properties, propertyXml); };
}
export function prepareControlValue(xml: DocumentXmlEditor, node: XmlElement, item: ControlSnapshot, values: ControlScalarInput, context: ArchiveContext, clearPlaceholder = true, cursorMarkers?: ReadonlySet<XmlElement>): () => void {
  const { budget } = archiveSettings(context); const { text, checked, choice, date } = values;
  const { one: child } = controlChildren(xml, budget);
  const properties = child(node, "sdtPr")!, content = child(node, "sdtContent")!;
  if (!properties || !content || item.support !== "supported" || walk(content, budget).some(n => n.namespace === node.namespace && n.localName === "sdt")) throw new UnsupportedEditError("Scalar filling requires an admitted leaf control.");
  for (const owner of walk(content, budget)) { budget.charge("work", owner.children.length + owner.attributes.length + 1); if (!xml.compatibility.canEdit(owner) || owner.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !xml.compatibility.canEdit(attribute))) throw new UnsupportedEditError("Affected control content is opaque."); }
  const stages: (() => void)[] = [];
    const placeholder = child(properties, "showingPlcHdr"); let value: string | undefined, font: string | undefined;
    if (["plain-text", "rich-text"].includes(item.kind) && text !== undefined) value = text;
    else if (["dropdown", "combo-box"].includes(item.kind) && choice !== undefined) { const declaration = item.choices.find(item => item.value === choice); if (!declaration) throw new InvalidValueError("Expected a declared control choice value."); value = declaration.label; }
    else if (item.kind === "checkbox" && checked !== undefined) {
      const checkbox = child(properties, "checkbox", w14)!;
      if (walk(checkbox, budget).some(owner => !xml.compatibility.canEdit(owner) || owner.attributes.some(attribute => attribute.namespace !== "http://www.w3.org/2000/xmlns/" && !xml.compatibility.canEdit(attribute)))) throw new UnsupportedEditError("Checkbox metadata includes unsupported elements or attributes.");
      for (const name of ["checkedState", "uncheckedState"]) {
        const state = child(checkbox, name, w14), glyph = attr(state, "val", w14), font = attr(state, "font", w14);
        if (!glyph || glyph.length > 6 || [...glyph].some(c => !"0123456789abcdefABCDEF".includes(c)) || !font || font.trim() !== font || [...font].some(c => c.codePointAt(0)! < 32)) throw new UnsupportedEditError("Checkbox requires both declared glyph and font mappings.");
        const code = Number.parseInt(glyph, 16); if (code === 0 || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff) throw new UnsupportedEditError("Invalid checkbox Unicode glyph.");
      }
      const state = child(checkbox, checked ? "checkedState" : "uncheckedState", w14);
      const glyph = attr(state, "val", w14); font = attr(state, "font", w14) ?? undefined;
      if (!glyph || glyph.length > 6 || [...glyph].some(c => !"0123456789abcdefABCDEF".includes(c)) || !font || font.trim() !== font) throw new UnsupportedEditError("Checkbox requires a declared glyph and font.");
      const code = Number.parseInt(glyph, 16); if (code === 0 || code > 0x10ffff || code >= 0xd800 && code <= 0xdfff) throw new UnsupportedEditError("Invalid checkbox Unicode glyph.");
      value = String.fromCodePoint(code); const current = child(checkbox, "checked", w14)!; stages.push(() => xml.setAttribute(current, { namespace: w14, localName: "val" }, checked ? "1" : "0"));
    } else if (item.kind === "date" && date !== undefined) {
      const stored = child(properties, "date")!; const format = attr(child(stored, "dateFormat"), "val") ?? "yyyy-MM-dd", language = attr(child(stored, "lid"), "val"), calendar = attr(child(stored, "calendar"), "val");
      if (!["yyyy-MM-dd", "MM-dd-yyyy", "dd/MM/yyyy", "M/d/yyyy"].includes(format) || language !== null && !["en-US", "en-GB"].includes(language) || calendar !== null && calendar !== "gregorian") throw new UnsupportedEditError("Stored date formatting has no deterministic support.");
      if (date.length !== 10 || date[4] !== "-" || date[7] !== "-" || [...date].some((c, index) => index !== 4 && index !== 7 && !"0123456789".includes(c))) throw new InvalidValueError("Expected a Gregorian date yyyy-MM-dd.");
      const canonical = date + "T00:00:00Z";
      parseStoredDateTime(canonical, "xsd");
      value = format === "MM-dd-yyyy" ? date.slice(5, 7) + "-" + date.slice(8) + "-" + date.slice(0, 4) : format === "dd/MM/yyyy" ? date.slice(8) + "/" + date.slice(5, 7) + "/" + date.slice(0, 4) : format === "M/d/yyyy" ? Number(date.slice(5, 7)) + "/" + Number(date.slice(8)) + "/" + date.slice(0, 4) : date;
      if (attr(stored, "fullDate") !== null) stages.push(() => xml.setAttribute(stored, { namespace: node.namespace, localName: "fullDate" }, canonical));
      else {
        let prefix = [...stored.namespaces].find(([prefix, namespace]) => prefix && namespace === node.namespace)?.[0];
        let declaration = "";
        if (!prefix) {
          prefix = "w";
          while (stored.namespaces.has(prefix)) { budget.charge("work", 1); prefix += "w"; }
          declaration = ` xmlns:${prefix}="${xmlValue(node.namespace)}"`;
        }
        const [head, tail] = xml[nativeElementSourceTokens](stored), end = head.endsWith("/>") ? "/>" : ">";
        const replacement = head.slice(0, -end.length) + declaration + ` ${prefix}:fullDate="${canonical}"` + end + xml.sourceXml(stored, new Map(), true) + tail;
        stages.push(() => xml.replaceElement(stored, replacement)); }
    } else throw new UnsupportedEditError("The explicit value does not match the control type.");
    if (value !== undefined) { const replacement = textReplacement(xml, content, value, budget, font, cursorMarkers); stages.push(() => xml.replaceElement(content, replacement)); }
    if (placeholder && clearPlaceholder) {
      const trivia = retainedControlTrivia(xml, placeholder, budget);
      stages.push(() => xml.replaceElement(placeholder, trivia));
    }
  return () => { for (const stage of stages) stage(); };
}
export async function editDocumentControls(input: Uint8Array, options: DocxOperationArguments<"controls.set"> & { readonly input?: PublicationInput }, context: ControlContext): Promise<ControlEditData> {
  const settings = archiveSettings(context); const { input: identity, ...args } = options;
  closedRecord(options, [...Object.keys(args), "input"]);
  const invocation = validateDocxInvocation({ operation: "controls.set", inputs: [identity?.path ?? "document"], options: args }, settings.budget);
  const opts = invocation.options as DocxOperationArguments<"controls.set">; const budget = settings.budget.lower(Object.fromEntries((opts.limit ?? []).map(item => [item.name, item.value])));
  const { output, inPlace, force, dryRun, json, all, allowEmpty, text, checked, choice, date, file, ...selectors } = opts; delete selectors.limit;
  const result = await openControlInventory(input, selectors, { ...settings, budget }); assertDocumentEditable(result.archive, { ...settings, budget }, result.archive);
  const chosen = result.document.select(result.items.map(item => item.location), { ...(all === undefined ? {} : { all }), ...(allowEmpty === undefined ? {} : { allowEmpty }) }, "mutation");
  const stages: (() => void)[] = []; let picture: Uint8Array | undefined;
  for (const location of chosen) {
    budget.charge("work", 1); const item = result.items.find(item => item.location.token === location.token)!;
    const xml = result.editor.xml(location.value.part.slice(1)); const ancestors = owners(xml.root, location.value.path); const node = ancestors.at(-1)!;
    const { one: child } = controlChildren(xml, budget);
    if (item.support !== "supported" || item.binding || item.lock !== "unlocked" || result.document.references(location.token).length > 1) throw new UnsupportedEditError("This control is unsupported, bound, locked or shared.");
    for (const owner of ancestors.slice(0, -1)) if (owner.namespace === node.namespace && owner.localName === "sdt") {
      const ancestor = inspectControlSnapshot(owner, item.location, result.archive, { ...settings, budget }, xml);
      if (ancestor.support !== "supported" || ancestor.kind === "unsupported") throw new UnsupportedEditError("Control ancestors require verified admission.");
      const ancestorPr = child(owner, "sdtPr"); if (!ancestorPr || attr(child(ancestorPr, "lock"), "val") && attr(child(ancestorPr, "lock"), "val") !== "unlocked" || child(ancestorPr, "dataBinding")) throw new UnsupportedEditError("Control ancestors must be admitted, unlocked and unbound.");
    }
    const properties = child(node, "sdtPr")!, content = child(node, "sdtContent")!;
    if (containsRevision(node) || ancestors.slice(0, -1).some(owner => ["ins", "del", "moveFrom", "moveTo"].includes(owner.localName))) throw new UnsupportedEditError("Control filling cannot cross revision owners.");
    const story = result.document.list("story", { scope: "all-stories" }).filter(owner => owner.value.story === location.value.story && pathContains(owner.value.path, location.value.path)).sort((a, b) => b.value.path.length - a.value.path.length)[0];
    if (!story) throw new UnsupportedEditError("Controls require an admitted story owner.");
    assertOutsideFields(parseFields(ancestors[story.value.path.length]!, story.value.path, budget, xml.compatibility.content), location.value.path);
    assertOutsideRevisionRanges(xml.root, node, budget, xml.compatibility.branches);
    const contentNodes = walk(content, budget);
    if (contentNodes.some(n => n.namespace === node.namespace && n.localName === "sdt")) throw new UnsupportedEditError("Scalar filling cannot erase nested controls.");
    // Admit only a wholly replaced caret marker, after checking the complete
    // package for malformed ranges and consumers (including other stories).
    const cursorMarkers = new Set<XmlElement>();
    budget.charge("retainedBytes", 192);
    if (text !== undefined && ["plain-text", "rich-text"].includes(item.kind) && contentNodes.some(n => n.namespace === node.namespace && ["bookmarkStart", "bookmarkEnd"].includes(n.localName))) {
      budget.charge("retainedBytes", 192 + contentNodes.length * 32);
      const contained = new Set(contentNodes);
      const graph = new DocumentPackage(result.archive, settings.limits, budget);
      const editors = new Map(graph.parts.filter(part => isXmlContentType(part.content_type))
        .map(part => [part.partname, result.editor.xml(part.partname.slice(1))]));
      const found = bookmarkInventory(editors, budget, node);
      if (found.issues.length) throw new UnsupportedEditError("Bookmark structure is unsafe: " + found.issues.join("; "));
      for (const marker of found.starts) {
        budget.charge("work", 1);
        if (!contained.has(marker.node) && !(marker.end && contained.has(marker.end.node))) continue;
        if (marker.name !== "_GoBack" || !marker.end || !contained.has(marker.node) || !contained.has(marker.end.node) ||
          marker.end.parent !== marker.parent || marker.parent.children[marker.parent.children.indexOf(marker.node) + 1] !== marker.end.node)
          throw new UnsupportedEditError("Control filling only discards internal unreferenced empty _GoBack bookmarks.");
        updateBookmarkReferences(editors, marker.name, null, "reject", budget, graph);
        budget.charge("retainedBytes", 64);
        cursorMarkers.add(marker.node); cursorMarkers.add(marker.end.node);
      }
    }
    if (item.kind === "picture" && file !== undefined) {
      if (!item.value || typeof item.value !== "object" || item.value.external || !item.value.contentType?.toLowerCase().startsWith("image/")) throw new UnsupportedEditError("Only an existing internal picture occurrence supports filling.");
      picture ??= await acquireControlPng(file as DocxBinaryInput, { ...context, budget });
      stages.push(() => replaceControlPicture(result.editor, result.archive, location.value.part, content, picture!, { ...settings, budget }));
    } else stages.push(prepareControlValue(xml, node, item, { ...(text === undefined ? {} : { text }), ...(checked === undefined ? {} : { checked }), ...(choice === undefined ? {} : { choice }), ...(date === undefined ? {} : { date }) }, { ...settings, budget }, true, cursorMarkers));

    if (item.kind === "picture") {
      const placeholder = child(properties, "showingPlcHdr");
      if (placeholder) {
        const trivia = retainedControlTrivia(xml, placeholder, budget);
        stages.push(() => xml.replaceElement(placeholder, trivia));
      }
    }
  }
  const changes = chosen.map(before => { const value = { ...before.value, generation: 1 }; return { kind: "replace" as const, before, after: { ...before, value, token: encodeLocation(value) } }; });
  const prospective = { changed: chosen.length > 0, changes, output: dryRun ? null : { path: inPlace ? identity?.path ?? null : output ?? null, bytes: Math.min(settings.limits.maxArchiveBytes, Number.MAX_SAFE_INTEGER), sha256: "0".repeat(64) }, dryRun: dryRun ?? false };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: "controls.set", ok: true, data: prospective, affected: changes.length, locations: changes.map(change => change.after), warnings: [], errors: [] }) + "\n").length);
  for (const stage of stages) stage();
  const published = await publishDocumentArchive(finishControlPictures(result.editor, result.archive, { ...settings, budget }), { ...(identity ? { input: identity } : {}), ...(output === undefined ? {} : { output }), ...(inPlace ===undefined ? {} : { inPlace }), ...(force === undefined ? {} : { force }), ...(dryRun === undefined ? {} : { dryRun }), ...(json === undefined ? {} : { json }) }, { ...context, budget }, result.archive);
  return { ...prospective, output: published.published.length ? { path: published.published[0]!.path, bytes: published.published[0]!.bytes, sha256: published.archiveSha256! } : null };
}
