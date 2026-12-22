import { replaceWord97Text } from "./word97-text.js";
import { documentByteView } from "./byte-input.js";
import { replacePackageText } from "./package-text-replace.js";
import { bookmarkInventory } from "./bookmarks.js";
import { parseFields } from "./field-parser.js";
import { documentDialects, dialectForNamespace } from "./dialect.js";
import { assertOutsideRevisionRanges, revisionInfo, containsActiveTableHistory } from "./revision-markup.js";
import { archiveSettings } from "./archive.js";
import { validateDocxInvocation } from "./invocation.js";
import { xmlValue } from "./create-content.js";
import { openDocumentLocations } from "./locations.js";
import { closedRecord, encodeGeneratedLocation as encodeLocation, SelectionError, type Location } from "./location-token.js";
import { pathContains } from "./location-index.js";
import { TextSelectionIndex } from "./text-selection.js";
import { resolveDocxSelection } from "./simple-selection.js";
import { stageTrackedText, type TrackedTextEdit } from "./tracked-text.js";
import { DocumentArchiveEditor } from "./package-write.js";
import { type XmlElement } from "./package-xml.js";
import { UnsupportedEditError, replaceSplitTextRunXml, splitNativeTextRunXml, type DocumentXmlEditor } from "./xml-write.js";
import { assertDocumentEditable, publishDocumentArchive, type PublicationContext, type PublicationInput } from "./publication.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { activeControlLocks } from "./protection.js";
import { compatibilityContainers } from "./compatibility.js";
import { activeXmlChildren } from "./xml-active-children.js";
import { formattedRunProperties, runElementOpen } from "./run-properties.js";
import type { DocumentBudget } from "./budget.js";

export type DummyTextOptions = DocxOperationArguments<"lorem.set"> & { readonly input?: PublicationInput };
export type TextReplaceOptions = DocxOperationArguments<"text.replace"> & { readonly input?: PublicationInput };
export interface TextMutationData {
  readonly changed: boolean;
  readonly changes: readonly { readonly kind: "replace"; readonly before: Location; readonly after: Location }[];
  readonly output: { readonly path: string | null; readonly bytes: number; readonly sha256: string } | null;
  readonly dryRun: boolean;
}
interface Leaf { node: XmlElement; run: XmlElement; editor: DocumentXmlEditor; text: string; start: number; }
interface Match { empty?: { node: XmlElement; editor: DocumentXmlEditor }; insert?: string; paragraph: Location; leaves: { leaf: Leaf; start: number; end: number; insert?: string }[]; unsupported: boolean; }
interface Edit { start: number; end: number; insert: string; }

export function textMarkup(node: XmlElement, text: string | readonly { text: string; preserve: boolean }[], preserveTextControls = false, inPlace = false): string {
  const prefix = node.name.includes(":") ? node.name.slice(0, node.name.indexOf(":")) + ":" : "";
  const name = node.localName === "delText" ? "delText" : "t";
  const attributes = node.attributes.filter(attribute => attribute.namespace !== "http://www.w3.org/XML/1998/namespace" || attribute.localName !== "space")
    .filter(attribute => ["t", "delText"].includes(node.localName) || ["http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace"].includes(attribute.namespace));
  // In-place siblings inherit the same parent bindings; retain only declarations
  // owned by the source node. Detached/split fragments still need full context.
  const open = (localName: string) => inPlace
    ? `<${prefix}${localName}${attributes.map(attribute => ` ${attribute.name}="${xmlValue(attribute.value)}"`).join("")}>`
    : runElementOpen({ ...node, name: prefix + localName, localName, attributes });
  let result = "", pending = "";
  const flush = () => {
    if (pending) result += open(name).slice(0, -1) + ` xml:space="preserve">${xmlValue(pending)}</${prefix}${name}>`;
    pending = "";
  };
  const pieces = typeof text === "string" ? [{ text, preserve: preserveTextControls }] : text;
  for (const piece of pieces) for (const char of piece.text) {
    if (!piece.preserve && (char === "\t" || char === "\n" || char === "\r")) {
      flush();
      result += open(char === "\t" ? "tab" : "br").slice(0, -1) + "/>";
    } else pending += char;
  }
  flush();
  return result;
}

/** Preserving literal replacement over owned bytes and explicit publication capabilities. */
export async function replaceDocumentText(input: Uint8Array, options: TextReplaceOptions, context: PublicationContext): Promise<TextMutationData> {
  closedRecord(options, ["input", ...Object.keys(options ?? {})]);
  const settings = archiveSettings(context);
  const { input: identity, ...operationOptions } = options;
  const invocation = validateDocxInvocation({ operation: "text.replace", inputs: [identity?.path ?? "document"], options: operationOptions }, settings.budget);
  const opts = invocation.options as DocxOperationArguments<"text.replace">;
  xmlValue(opts.find); xmlValue(opts.with);
  input = documentByteView(input);
  if (input.length >= 8 && [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((value, index) => input[index] === value))
    return replaceWord97Text(input, { ...opts, ...(identity ? { input: identity } : {}) }, context);
  return mutateDocumentText(input, identity, context, "text.replace", settings, invocation);
}

/** Seeded placeholder text only; this is not anonymization. */
export async function setDocumentDummyText(input: Uint8Array, options: DummyTextOptions, context: PublicationContext): Promise<TextMutationData> {
  closedRecord(options, ["input", ...Object.keys(options ?? {})]);
  const settings = archiveSettings(context);
  const { input: identity, ...operationOptions } = options;
  const invocation = validateDocxInvocation({ operation: "lorem.set", inputs: [identity?.path ?? "document"], options: operationOptions }, settings.budget);
  return mutateDocumentText(input, identity, context, "lorem.set", settings, invocation);
}

async function mutateDocumentText(input: Uint8Array, identity: PublicationInput | undefined, context: PublicationContext,
  operation: "text.replace" | "lorem.set", settings: ReturnType<typeof archiveSettings>, invocation: ReturnType<typeof validateDocxInvocation>): Promise<TextMutationData> {
  const dummy = operation === "lorem.set";
  const opts = invocation.options as DocxOperationArguments<"text.replace"> & Omit<Partial<DocxOperationArguments<"lorem.set">>, "scope">;
  const budget = settings.budget.lower(Object.fromEntries((opts.limit ?? []).map(item => [item.name, item.value])));
  const document = await openDocumentLocations(input, { ...settings, budget }, "inventory");
  let selection = resolveDocxSelection(document, invocation);
  const archive = document.snapshot();
  assertDocumentEditable(archive, { ...settings, budget }, archive);
  const editor = new DocumentArchiveEditor(archive, {}, undefined, budget);
  if (opts.scope === "package") {
    const changes = replacePackageText(document, archive, editor, opts, settings.limits, budget);
    return publishTextChanges(editor, archive, changes, identity, opts, context, { ...settings, budget }, operation);
  }
  // Marker-based resources own a sibling interval, not an XML subtree.
  let boundary: { start: readonly number[]; end: readonly number[] } | undefined;
  if (selection.length === 1 && ["bookmark", "field", "annotation"].includes(selection[0]!.kind)) {
    const target = selection[0]!;
    const xml = editor.xml(target.value.part.slice(1));
    let node = xml.root;
    for (const index of target.value.path) node = node.children[index]!;
    if (node.localName === "bookmarkStart" || node.localName === "fldChar") {
      const story = document.list("story", { scope: "all-stories" }).find(story => story.value.story === target.value.story)!;
      let end: readonly number[] | undefined;
      if (node.localName === "bookmarkStart") {
        const marker = bookmarkInventory(new Map([[target.value.part, xml]]), budget).starts.find(marker => marker.node === node);
        if (marker?.issues.some(issue => !["overlap", "crossing"].includes(issue)))
          throw new UnsupportedEditError("The selected bookmark has unsupported boundaries.");
        end = marker?.end?.path;
      } else {
        let root = xml.root;
        for (const index of story.value.path) root = root.children[index]!;
        end = parseFields(root, story.value.path, budget, xml.compatibility.content).find(field => field.node === node)?.endPath;
      }
      if (!end) throw new UnsupportedEditError("The selected text resource has no closing boundary.");
      boundary = { start: target.value.path, end };
      selection = [story];
    }
  }
  const selected = new TextSelectionIndex(selection, budget);
  const matches: Match[] = [];
  const fields = new Map<string, boolean[]>();
  const reviewRanges = new Map<string, Set<string>>();
  const partLocks = new Map<XmlElement, ReadonlySet<XmlElement>>();
  for (const paragraph of document.list("paragraph", { scope: "all-stories" })) {
    budget.charge("work", paragraph.value.path.length);
    const targets = selected.overlapping(paragraph);
    const xml = editor.xml(paragraph.value.part.slice(1));
    const containers = new Set(xml.compatibility[compatibilityContainers]);
    const branches = new Map(xml.compatibility.branches.map(branch => [branch.alternateContent, branch.selected]));
    const activeChildren = activeXmlChildren(xml, budget);
    const containsActiveRevision = (element: XmlElement): boolean => {
      const pending = [element];
      budget.charge("retainedBytes", 8);
      while (pending.length) {
        budget.charge("work", 1);
        const current = pending.pop()!;
        if (revisionInfo(current) !== undefined) return true;
        const children = activeChildren(current);
        for (let index = children.length - 1; index >= 0; index--) {
          budget.charge("retainedBytes", 8);
          pending.push(children[index]!);
        }
      }
      return false;
    };
    let node = xml.root;
    const ancestors: XmlElement[] = [node];
    for (const index of paragraph.value.path) { node = node.children[index]!; ancestors.push(node); }
    const w = node.namespace;
    const wordDrawingNamespace = documentDialects[dialectForNamespace(w)!].wp;
    let storyOwner: XmlElement | undefined;
    for (const owner of ancestors) if (owner.namespace === w && ["body", "hdr", "ftr", "comment", "footnote", "endnote", "txbxContent"].includes(owner.localName) || owner.namespace === wordDrawingNamespace && owner.localName === "txbxContent") storyOwner = owner;
    const attr = (element: XmlElement, name: string) => element.attributes.find(a => a.namespace === w && a.localName === name)?.value;
    const visible = (name: string) => !(opts.view === "original" && ["ins", "moveTo"].includes(name) ||
      (opts.view ?? "final") === "final" && ["del", "moveFrom"].includes(name));
    const field = fields.get(paragraph.value.story) ?? [];
    fields.set(paragraph.value.story, field);
    let pieces: Leaf[] = [], logicalOffset = 0;
    const paragraphPieces: Leaf[] = [];
    let paragraphUnsafe = false;
    const ranges = reviewRanges.get(paragraph.value.story) ?? new Set<string>();
    reviewRanges.set(paragraph.value.story, ranges);
    let lockedOwners = partLocks.get(xml.root);
    if (!lockedOwners) {
      lockedOwners = new Set([...activeControlLocks(xml.root, xml.compatibility, budget)].filter(([lock]) => attr(lock, "val") !== "unlocked").map(([, binding]) => binding.owner));
      partLocks.set(xml.root, lockedOwners);
    }
    const rowProperties = ancestors.filter(n => n.namespace === w && n.localName === "tr")
      .flatMap(row => activeChildren(row).filter(props => props.namespace === w && props.localName === "trPr"));
    let unsupported = ancestors.some(n => lockedOwners.has(n) || !!revisionInfo(n) && !["ins", "del"].includes(n.localName)) ||
      ancestors.some(owner => containsActiveTableHistory(owner, activeChildren, budget));
    const flush = () => {
      if (dummy) {
        paragraphPieces.push(...pieces);
        paragraphUnsafe ||= pieces.length > 0 && (unsupported || ranges.size > 0);
        pieces = [];
        return;
      }
      const text = pieces.map(piece => piece.text).join("");
      budget.charge("work", text.length + 1);
      budget.charge("retainedBytes", text.length * 2);
      for (let offset = 0; offset <= text.length - opts.find.length;) {
        budget.charge("work", text.length - offset + opts.find.length);
        const start = text.indexOf(opts.find, offset);
        if (start < 0) break;
        const end = start + opts.find.length;
        let position = 0;
        const leaves: Match["leaves"] = [];
        for (const leaf of pieces) {
          budget.charge("work", 1);
          const from = Math.max(start, position), to = Math.min(end, position + leaf.text.length);
          if (from < to) leaves.push({ leaf, start: leaf.start + from - position, end: leaf.start + to - position });
          position += leaf.text.length;
        }
        budget.check("matches", matches.length + 1);
        budget.charge("retainedBytes", 256 + leaves.length * 64);
        matches.push({ paragraph, leaves, unsupported: unsupported || ranges.size > 0 });
        offset = end;
      }
      pieces = [];
    };
    if (ancestors.some(n => n.namespace === w && !visible(n.localName)) ||
      rowProperties.some(props => activeChildren(props).some(marker => marker.namespace === w && !visible(marker.localName)))) continue;
    const path = [...paragraph.value.path];
    budget.charge("retainedBytes", path.length * 8);
    type TraversalRequest = { current: XmlElement; index: number; run: XmlElement | undefined; runOffset: { value: number } };
    const visit = function* (current: XmlElement, run?: XmlElement, runOffset = { value: 0 }): Generator<TraversalRequest, void, void> {
      budget.charge("work", targets.length + 1);
      if (current.namespace !== w) {
        if (branches.has(current)) {
          const selectedBranch = branches.get(current);
          if (selectedBranch) {
            budget.charge("work", current.children.length + 1); budget.charge("retainedBytes", 136);
            yield { current: selectedBranch, index: current.children.indexOf(selectedBranch), run, runOffset };
          }
        } else if (containers.has(current)) {
          for (let index = 0; index < current.children.length; index++) {
            budget.charge("work", 1); budget.charge("retainedBytes", 136);
            yield { current: current.children[index]!, index, run, runOffset };
          }
        } else flush();
        return;
      }
      const name = current.localName;
      const review = revisionInfo(current);
      if (review && (name.endsWith("RangeStart") || name.endsWith("RangeEnd"))) {
        flush();
        const key = name.slice(0, name.lastIndexOf("Range")) + ":" + (review.id ?? "");
        if (name.endsWith("RangeStart")) ranges.add(key); else ranges.delete(key);
        return;
      }
      if (["rPr", "pPr", "sdtPr", "sdtEndPr", "lastRenderedPageBreak"].includes(name)) return;
      if ((name === "annotationRef" && storyOwner?.localName === "comment" ||
        name === "footnoteRef" && storyOwner?.localName === "footnote" ||
        name === "endnoteRef" && storyOwner?.localName === "endnote") && !current.children.length && !current.text.trim()) return;
      if (name === "fldChar") {
        flush();
        const type = attr(current, "fldCharType");
        if (type === "begin") field.push(false);
        else if (type === "separate" && field.length) field[field.length - 1] = true;
        else if (type === "end") field.pop();
        return;
      }
      const text = name === "t" || name === "delText" ? current.text : name === "tab" || name === "ptab" ? "\t" : name === "cr" ? "\n"
        : name === "br" ? attr(current, "type") === "page" ? "\f" : attr(current, "type") === "column" ? "\v" : "\n"
        : name === "noBreakHyphen" ? "\u2011" : name === "softHyphen" ? "\u00ad" : undefined;
      if (text !== undefined && run) {
        if (field.includes(false) || name === "delText" && (opts.view ?? "final") === "final") { flush(); return; }
        const scalars = [...text];
        budget.charge("work", text.length);
        budget.charge("retainedBytes", scalars.length * 8);
        budget.charge("work", targets.reduce((work, target) => work + target.value.path.length, 0));
        const inBoundary = !boundary || compareTextPaths(boundary.start, path, budget) < 0 && compareTextPaths(path, boundary.end, budget) < 0;
        const target = inBoundary ? targets.find(target => pathContains(target.value.path, path)) : undefined;
        const offset = target?.kind === "run" ? runOffset.value : logicalOffset;
        const range = target?.value.range;
        const from = range ? Math.max(0, Math.min(scalars.length, range.start - offset)) : 0;
        const to = range ? Math.max(from, Math.min(scalars.length, range.end - offset)) : scalars.length;
        if (!target || from === to) flush();
        else {
          if (from) flush();
          pieces.push({ node: current, run, editor: xml, text: scalars.slice(from, to).join(""), start: scalars.slice(0, from).join("").length });
          if (to < scalars.length) flush();
        }
        logicalOffset += scalars.length; runOffset.value += scalars.length;
        return;
      }
      const container = ["hyperlink", "smartTag", "sdt", "sdtContent", "fldSimple", "ins", "del", "moveTo", "moveFrom"].includes(name);
      const changedProperties = ["p", "r"].includes(name) && activeChildren(current).some(props => props.namespace === w &&
        props.localName === name + "Pr" && containsActiveRevision(props));
      if (container || changedProperties) flush();
      if (!visible(name)) return;
      if (!["p", "r"].includes(name) && !container) { flush(); return; }
      const previous = unsupported;
      unsupported ||= lockedOwners.has(current) || changedProperties || ["moveTo", "moveFrom"].includes(name);
      const childOffset = name === "r" ? { value: 0 } : runOffset;
      for (let i = 0; i < current.children.length; i++) {
        budget.charge("work", 1); budget.charge("retainedBytes", 136);
        yield { current: current.children[i]!, index: i, run: name === "r" ? current : run, runOffset: childOffset };
      }
      if (container || changedProperties) flush();
      unsupported = previous;
    };
    budget.charge("retainedBytes", 128);
    const pending = [visit(node)];
    while (pending.length) {
      const step = pending[pending.length - 1]!.next();
      if (step.done) { pending.pop(); if (pending.length) path.pop(); }
      else {
        const request = step.value;
        path.push(request.index);
        pending.push(visit(request.current, request.run, request.runOffset));
      }
    }
    flush();
    if (dummy && targets.length) {
      const text = paragraphPieces.map(piece => piece.text).join("");
      budget.charge("work", text.length + 1);
      let count = 0, inside = false;
      for (const scalar of text) {
        if (scalar.trim() === "") inside = false;
        else if (!inside) { count++; inside = true; }
      }
      count = opts.words ?? count;
      if (count === 0) continue;
      const leaves: Match["leaves"] = paragraphPieces.filter(leaf => leaf.node.localName === "t").map(leaf => ({ leaf, start: leaf.start, end: leaf.start + leaf.text.length }));
      const empty = !leaves.length && targets.some(target => target.kind === "paragraph" && target.value.range === null && target.token === paragraph.token) && node.children.every(child => child.namespace === w && child.localName === "pPr") ? { node, editor: xml } : undefined;
      if (!leaves.length && !empty) throw new UnsupportedEditError("Explicit word insertion requires an editable empty paragraph or existing text leaf.");
      budget.check("matches", matches.length + 1);
      budget.charge("work", count);
      budget.charge("retainedBytes", count * 12 + leaves.length * 64 + 256);
      budget.check("xmlPartBytes", count * 6);
      const vocabulary = ["amber", "birch", "cedar", "delta", "elm", "fern", "grove", "heath"];
      const seed = ((opts.seed! % 4294967296) + 4294967296) % 4294967296;
      const words: string[] = [];
      for (let i = 0; i < count; i++) { await budget.checkpoint(1); words.push(vocabulary[(seed + i) % 8]!); }
      const insert = words.join(" ");
      let offset = 0, leafIndex = 0;
      for (let i = 0; i < paragraphPieces.length; i++) {
        const piece = paragraphPieces[i]!;
        if (piece.node.localName !== "t") {
          if (piece.text.trim()) throw new UnsupportedEditError("Dummy words cannot preserve non-whitespace text controls.");
          continue;
        }
        const item = leaves[leafIndex++]!;
        let end = leafIndex === leaves.length ? insert.length : Math.min(insert.length, offset + piece.text.length);
        // Retained native whitespace must fall between generated words.
        if (paragraphPieces[i + 1] && paragraphPieces[i + 1]!.node.localName !== "t") {
          while (end < insert.length && insert[end] !== " ") { budget.charge("work", 1); end++; }
        }
        item.insert = insert.slice(offset, end);
        offset = end;
      }
      matches.push({ paragraph, leaves, unsupported: paragraphUnsafe || !!empty && unsupported, insert, ...(empty ? { empty } : {}) });
    }
  }
  const chosen = opts.first ? matches.slice(0, 1) : opts.occurrence === undefined ? matches : matches.slice(opts.occurrence - 1, opts.occurrence);
  if (!chosen.length && !opts.allowEmpty && (!dummy || opts.words !== undefined)) throw new SelectionError("missing-selection");
  if (chosen.some(match => match.unsupported)) throw new UnsupportedEditError("Affected text includes protected or unsupported structures.");
  for (const match of chosen) {
    if (match.empty) {
      match.empty.editor.assertShapeEditAllowed(match.empty.node);
      assertOutsideRevisionRanges(match.empty.editor.root, match.empty.node, budget, match.empty.editor.compatibility.branches);
    }
    for (const { leaf } of match.leaves) {
      leaf.editor.assertShapeEditAllowed(leaf.node);
      assertOutsideRevisionRanges(leaf.editor.root, leaf.run, budget, leaf.editor.compatibility.branches);
    }
  }
  if (chosen.some(match => document.references(match.paragraph.token).length > 1)) throw new SelectionError("ambiguous-selection");
  const explicit = opts.bold !== undefined || opts.italic !== undefined;
  const changedMatches = chosen.filter(match => {
    if (dummy) return !!match.empty || match.leaves.some(item => item.insert !== item.leaf.text);
    if (opts.find !== opts.with || match.leaves.some(item => item.leaf.run !== match.leaves[0]!.leaf.run)) return true;
    if (!explicit) return false;
    const first = match.leaves[0]!.leaf, children = activeXmlChildren(first.editor, budget);
    const props = children(first.run).find(child => child.namespace === first.run.namespace && child.localName === "rPr");
    return formattedRunProperties(first.editor, first.run, { ...(opts.bold === undefined ? {} : { bold: opts.bold }), ...(opts.italic === undefined ? {} : { italic: opts.italic }) }, children) !== (props ? first.editor.sourceXml(props) : "");
  });
  const edits = new Map<Leaf["node"], { leaf: Leaf; edits: Edit[] }>();
  for (const match of changedMatches) {
    if (match.empty) match.empty.editor.insertChildren(match.empty.node, `<w:r xmlns:w="${xmlValue(match.empty.node.namespace)}"><w:t xml:space="preserve">${xmlValue(match.insert!)}</w:t></w:r>`);
    match.leaves.forEach(({ leaf, start, end, insert: dummyInsert }, i) => {
      const record = edits.get(leaf.node) ?? { leaf, edits: [] };
      const insert = dummy ? dummyInsert! : i ? "" : opts.with;
      record.edits.push({ start, end, insert });
      edits.set(leaf.node, record);
    });
  }
  if (opts.trackChanges) {
    const tracked: TrackedTextEdit[] = [];
    for (const match of changedMatches) {
      const first = match.leaves[0]!, last = match.leaves.at(-1)!;
      const xml = first.leaf.editor;
      let paragraph = xml.root;
      for (const i of match.paragraph.value.path) paragraph = paragraph.children[i]!;
      let position = 0, start = -1, end = -1;
      budget.charge("retainedBytes", 8);
      const pending = [paragraph];
      const children = activeXmlChildren(xml, budget);
      while (pending.length) {
        const node = pending.pop()!;
        budget.charge("work", 1);
        const info = revisionInfo(node);
        if (node.namespace !== paragraph.namespace || info?.support === "opaque" || info?.type === "delete" || info?.markup.startsWith("moveFrom") ||
          ["rPr", "pPr", "instrText", "delInstrText", "drawing", "pict", "object"].includes(node.localName)) continue;
        const text = node.localName === "t" ? node.text : ["tab", "ptab", "br", "cr", "noBreakHyphen", "softHyphen"].includes(node.localName) ? "\n" : undefined;
        if (text !== undefined) {
          if (node === first.leaf.node) start = position + [...text.slice(0, first.start)].length;
          if (node === last.leaf.node) end = position + [...text.slice(0, last.end)].length;
          position += [...text].length;
        } else {
          const active = children(node);
          budget.charge("retainedBytes", active.length * 8);
          for (let index = active.length - 1; index >= 0; index--) pending.push(active[index]!);
        }
      }
      tracked.push({ paragraph: match.paragraph, start, end, text: opts.with, ...(opts.bold === undefined ? {} : { bold: opts.bold }), ...(opts.italic === undefined ? {} : { italic: opts.italic }) });
    }
    stageTrackedText(editor, tracked, { author: opts.author!, timestamp: opts.timestamp! }, budget, settings.limits);
  }
  const nativeSplits = new Map<XmlElement, DocumentXmlEditor>();
  const runs = new Map<XmlElement, { editor: DocumentXmlEditor; patches: Map<XmlElement, string>; whole?: { properties: string; props?: XmlElement } }>();
  for (const { leaf, edits: changes } of opts.trackChanges ? [] : edits.values()) {
    const original = leaf.node.localName === "t" || leaf.node.localName === "delText" ? leaf.node.text : leaf.text;
    let offset = 0, markup = "";
    const pieces: { text: string; preserve: boolean }[] = [];
    for (const change of changes) {
      // Keep source text controls distinct from newly requested WML breaks/tabs.
      pieces.push({ text: original.slice(offset, change.start), preserve: true }, { text: change.insert, preserve: false });
      if (explicit) {
        markup += textMarkup(leaf.node, original.slice(offset, change.start), true);
        if (change.insert) markup += `</${leaf.run.name}>` + formattedRun(leaf, change.insert, opts, budget) + runOpen(leaf.run) + runProperties(leaf);
      }
      offset = change.end;
    }
    pieces.push({ text: original.slice(offset), preserve: true });
    if (!explicit) leaf.editor.replaceElement(leaf.node, textMarkup(leaf.node, pieces, false, true));
    else {
      const children = activeXmlChildren(leaf.editor, budget);
      const content = children(leaf.run).filter(child => child.namespace !== leaf.run.namespace || child.localName !== "rPr");
      const complete = content.length > 0 && content.every(child => {
        budget.charge("work", 1);
        const item = edits.get(child);
        const original = child.namespace === leaf.run.namespace && ["t", "delText"].includes(child.localName) ? child.text : item?.leaf.text;
        return original === "" || original !== undefined && item?.leaf.run === leaf.run && item.edits[0]!.start === 0 && item.edits.at(-1)!.end === original.length &&
          item.edits.every((change, index) => index === 0 || item.edits[index - 1]!.end === change.start);
      });
      if (complete) {
        const run = runs.get(leaf.run) ?? { editor: leaf.editor, patches: new Map<XmlElement, string>() };
        if (!run.whole) {
          const props = children(leaf.run).find(child => child.namespace === leaf.run.namespace && child.localName === "rPr");
          const properties = formattedRunProperties(leaf.editor, leaf.run,
            { ...(opts.bold === undefined ? {} : { bold: opts.bold }), ...(opts.italic === undefined ? {} : { italic: opts.italic }) }, children);
          run.whole = { properties, ...(props ? { props } : {}) };
          if (props) run.patches.set(props, properties);
        }
        run.patches.set(leaf.node, textMarkup(leaf.node, pieces));
        runs.set(leaf.run, run);
        continue;
      }
      if (leaf.run.children.some(child => child.namespace !== leaf.run.namespace || child.localName === "rPr" && child.children.some(property => property.namespace !== leaf.run.namespace))) { nativeSplits.set(leaf.run, leaf.editor); continue; }
      markup += textMarkup(leaf.node, original.slice(offset), true);
      const run = runs.get(leaf.run) ?? { editor: leaf.editor, patches: new Map() };
      run.patches.set(leaf.node, markup); runs.set(leaf.run, run);
    }
  }
  for (const [run, xml] of nativeSplits) {
    const children = activeXmlChildren(xml, budget), props = children(run).find(child => child.namespace === run.namespace && child.localName === "rPr");
    const originalProperties = props ? xml.sourceXml(props) : "";
    const changedProperties = formattedRunProperties(xml, run, { ...(opts.bold === undefined ? {} : { bold: opts.bold }), ...(opts.italic === undefined ? {} : { italic: opts.italic }) }, children);
    const fragments: { formatted: boolean; properties: string; content: Map<XmlElement, string> }[] = [];
    const append = (leaf: XmlElement, markup: string, formatted: boolean) => {
      if (!markup) return;
      let fragment = fragments.at(-1);
      if (!fragment || fragment.formatted !== formatted) { fragment = { formatted, properties: formatted ? changedProperties : originalProperties, content: new Map() }; fragments.push(fragment); }
      fragment.content.set(leaf, (fragment.content.get(leaf) ?? "") + markup);
    };
    for (const leaf of children(run)) {
      if (leaf === props) continue;
      const item = edits.get(leaf);
      if (!item) { append(leaf, xml.sourceXml(leaf), false); continue; }
      const original = ["t", "delText"].includes(leaf.localName) ? leaf.text : item.leaf.text;
      let offset = 0;
      for (const change of item.edits) {
        append(leaf, textMarkup(leaf, original.slice(offset, change.start), true), false);
        append(leaf, textMarkup(leaf, change.insert), true);
        offset = change.end;
      }
      append(leaf, textMarkup(leaf, original.slice(offset), true), false);
    }
    if (!fragments.length) fragments.push({ formatted: false, properties: originalProperties, content: new Map() });
    xml[splitNativeTextRunXml](run, fragments);
  }
  for (const [run, { editor: xml, patches, whole }] of runs) {
    const markup = whole && !whole.props ? runOpen(run) + whole.properties + xml.sourceXml(run, patches, true) + `</${run.name}>` : xml.sourceXml(run, patches);
    xml[replaceSplitTextRunXml](run, markup);
  }
  const changes = changedMatches.map(match => {
    const before = match.paragraph;
    const value = { ...before.value, generation: 1 };
    return { kind: "replace" as const, before, after: { ...before, value, token: encodeLocation(value) } };
  });
  return publishTextChanges(editor, archive, changes, identity, opts, context, { ...settings, budget }, operation);
}

async function publishTextChanges(editor: DocumentArchiveEditor, archive: ReturnType<DocumentArchiveEditor["snapshot"]>,
  changes: TextMutationData["changes"], identity: PublicationInput | undefined, opts: TextReplaceOptions,
  context: PublicationContext, settings: ReturnType<typeof archiveSettings>, operation: "text.replace" | "lorem.set"): Promise<TextMutationData> {
  const publication = { ...(identity ? { input: identity } : {}), ...(opts.output === undefined ? {} : { output: opts.output }),
    ...(opts.inPlace === undefined ? {} : { inPlace: opts.inPlace }), ...(opts.force === undefined ? {} : { force: opts.force }),
    ...(opts.dryRun === undefined ? {} : { dryRun: opts.dryRun }), ...(opts.json === undefined ? {} : { json: opts.json }) };
  const changed = changes.length > 0, budget = settings.budget;
  const prospective: TextMutationData = { changed, changes, dryRun: opts.dryRun ?? false, output: opts.dryRun ? null : {
    path: opts.inPlace ? identity?.path ?? null : opts.output === "-" ? null : opts.output ?? null, bytes: Math.min(settings.limits.maxArchiveBytes, Number.MAX_SAFE_INTEGER), sha256: "0".repeat(64) } };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation, ok: true,
    data: prospective, affected: changes.length, locations: changes.map(c => c.after), warnings: [], errors: [] }) + "\n").length);
  const result = await publishDocumentArchive(editor.snapshot(), publication, { ...context, budget }, archive);
  return { changed, changes, dryRun: opts.dryRun ?? false, output: result.published.length ? {
    path: result.published[0]!.path, bytes: result.published[0]!.bytes, sha256: result.archiveSha256! } : null };
}

function runOpen(run: XmlElement): string {
  return `<${run.name}${[...run.namespaces].filter(([prefix]) => prefix !== "xml").map(([prefix, value]) => ` ${prefix ? "xmlns:" + prefix : "xmlns"}="${xmlValue(value)}"`).join("")}${run.attributes.filter(a => a.namespace !== "http://www.w3.org/2000/xmlns/").map(a => ` ${a.name}="${xmlValue(a.value)}"`).join("")}>`;
}
function runProperties(leaf: Leaf): string {
  const props = leaf.run.children.find(child => child.namespace === leaf.run.namespace && child.localName === "rPr");
  return props ? leaf.editor.sourceXml(props) : "";
}
function formattedRun(leaf: Leaf, text: string, opts: DocxOperationArguments<"text.replace">, budget: DocumentBudget): string {
  const properties = formattedRunProperties(leaf.editor, leaf.run,
    { ...(opts.bold === undefined ? {} : { bold: opts.bold }), ...(opts.italic === undefined ? {} : { italic: opts.italic }) },
    activeXmlChildren(leaf.editor, budget));
  return runOpen(leaf.run) + properties + textMarkup(leaf.node, text) + `</${leaf.run.name}>`;
}

function compareTextPaths(left: readonly number[], right: readonly number[], budget: DocumentBudget): number {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    budget.charge("work", 1);
    if (left[i] !== right[i]) return left[i]! - right[i]!;
  }
  return left.length - right.length;
}
