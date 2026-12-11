import { collectDiagramObservations } from "./diagram-observations.js";
import { UnsupportedDiagramMutationError } from "./diagrams.js";
import {collectEquationUnits,UnsupportedEquationMutationError} from './equations.js';
import {mathNamespace} from './equation-fragments.js';
import { assertOutsideRevisionRanges, assertFormattingHistoryEditable } from "./revision-markup.js";
import { styleAllocationIds } from "./style-allocation.js";
import { renderInsertedTable } from "./table-insertion.js";
import { archiveSettings, InvalidValueError } from "./archive.js";
import { DocxUsageError } from "./argument-json.js";
import { validateDocxInvocation } from "./invocation.js";
import { renderContent, xmlValue } from "./create-content.js";
import { dialectForNamespace, documentDialects } from "./dialect.js";
import { addressKey, LocationIndex } from "./location-index.js";
import { closedRecord, encodeGeneratedLocation as encodeLocation, type Location } from "./location-token.js";
import { openDocumentLocations } from "./locations.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { DocumentPackage } from "./package.js";
import { DocumentArchiveEditor } from "./package-write.js";
import { parseDocumentXml } from "./package-xml.js";
import { copiedSplitParagraphProperties, replaceSplitParagraphXml, replaceNativeTabCollectionXml } from "./xml-write.js";
import { paragraphTextRun, replaceParagraphContent, splitParagraphContent } from "./paragraph-content.js";
import { paragraphProperties, newTabStopXml, paragraphUnits } from "./paragraph-properties.js";
import { assertDocumentEditable, publishDocumentArchive, type PublicationContext, type PublicationInput } from "./publication.js";
import { runElementOpen } from "./run-properties.js";
import { resolveDocxSelection } from "./simple-selection.js";
import { appendBodyBlocks, UnsupportedEditError } from "./xml-write.js";
import { addDocumentStylesPart } from "./styles-part.js";
import { activeXmlChildren } from "./xml-active-children.js";
import { selectNamedStyles } from "./style-names.js";
import { openComments } from "./comments-state.js";
import { commentParagraphNamespace, synchronizeCommentExtensions } from "./comment-extensions.js";

export type ParagraphEditOperation = "paragraphs.set" | "paragraphs.add" | "runs.add" | "tables.add";
export type ParagraphEditRequest = { [K in ParagraphEditOperation]: { readonly operation: K; readonly options: DocxOperationArguments<K>; readonly input?: PublicationInput } }[ParagraphEditOperation];
export interface ParagraphEditData {
  readonly changed: boolean;
  readonly changes: readonly { readonly kind: "format" | "replace" | "insert"; readonly before: Location; readonly after: Location }[];
  readonly output: { readonly path: string | null; readonly bytes: number; readonly sha256: string } | null;
  readonly dryRun: boolean;
}

/** Paragraph edits and inline insertion share selection, XML preservation and publication. */
export async function editDocumentParagraphs(input: Uint8Array, request: ParagraphEditRequest, context: PublicationContext): Promise<ParagraphEditData> {
  closedRecord(request, ["operation", "options", "input"]);
  if (!["paragraphs.set", "paragraphs.add", "runs.add", "tables.add"].includes(request.operation)) throw new DocxUsageError("Expected a block or inline editing operation.");
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: request.operation, inputs: [request.input?.path ?? "document"], options: request.options }, settings.budget);
  const opts = invocation.options as DocxOperationArguments<"paragraphs.set"> & DocxOperationArguments<"paragraphs.add"> & DocxOperationArguments<"runs.add"> & DocxOperationArguments<"tables.add">;
  const budget = settings.budget.lower(Object.fromEntries((opts.limit ?? []).map(item => [item.name, item.value])));
  const document = await openDocumentLocations(input, { ...settings, budget });
  const selected = resolveDocxSelection(document, invocation);
  let archive = document.snapshot();
  assertDocumentEditable(archive, { ...settings, budget });
  const body = document.list("story", { scope: "body" })[0]!;
  const graph = new DocumentPackage(archive, settings.limits, budget);
  const mainPart = graph.getPart(body.value.part), main = mainPart.name;
  const dialect = dialectForNamespace(parseDocumentXml(mainPart.bytes, {}, budget).root.namespace)!;
  const w = documentDialects[dialect].w;
  const stylesEdge = graph.relationships("/" + main).find(edge => edge.reltype === documentDialects[dialect].r + "/styles");
  const styles = stylesEdge && !stylesEdge.is_external ? parseDocumentXml(stylesEdge.target_part.bytes, {}, budget).root : undefined;
  const styleChildren = styles ? activeXmlChildren(styles, budget) : (node: import("./package-xml.js").XmlElement) => node.children;
  let styleId: string | undefined;
  if (opts.style !== undefined && request.operation !== "tables.add") {
    const candidates = styles ? styleChildren(styles).filter(node => node.namespace === w && node.localName === "style" && (node.attributes.find(a => a.namespace === w && a.localName === "type")?.value ?? "paragraph") === (request.operation === "runs.add" ? "character" : "paragraph")) : [];
    const found = selectNamedStyles(candidates, opts.style, styleChildren, budget);
    if (found.length !== 1) throw new InvalidValueError("Expected one existing style of the selected kind.");
    styleId = found[0]!.attributes.find(a => a.namespace === w && a.localName === "styleId")?.value;
    if (!styleId) throw new InvalidValueError("Selected style has no identifier.");
  }
  let headingStyles = "";
  if (opts.level !== undefined) {
    if (opts.style !== undefined) throw new DocxUsageError("Heading level and style cannot be combined.");
    const rendered = renderContent({ version: 1, blocks: [{ kind: "paragraph", level: opts.level }] }, w, budget, styles, undefined, styleAllocationIds(graph.parts, budget));
    const paragraph = parseDocumentXml(new TextEncoder().encode(rendered.body), {}, budget).root;
    styleId = paragraph.children[0]!.children[0]!.attributes.find(a => a.namespace === w && a.localName === "val")!.value;
    headingStyles = rendered.styles;
    if (headingStyles && !stylesEdge) {
      archive = addDocumentStylesPart(archive, { package: graph, mainPart: main, dialect }, headingStyles, budget).archive;
      headingStyles = "";
    }
  }
  let tableMarkup: string | undefined;
  if (request.operation === "tables.add") {
    const anchor = selected[0];
    const mainRoot = parseDocumentXml(archive.members.find(m => m.name === main)!.bytes, {}, budget).root;
    const owner = anchor ? graph.getPart(anchor.value.part) : mainPart;
    const root = owner.name !== main ? parseDocumentXml(owner.bytes, {}, budget).root : mainRoot;
    const rendered = renderInsertedTable(opts, anchor, root, mainRoot, styles, budget, styleAllocationIds(graph.parts, budget));
    tableMarkup = rendered.body;
    headingStyles = selected.length ? rendered.styles : "";
    if (headingStyles && !stylesEdge) {
      archive = addDocumentStylesPart(archive, { package: graph, mainPart: main, dialect }, headingStyles, budget).archive;
      headingStyles = "";
    }
  }
  const commentStories = new Set(document.list("story", { scope: "comments" }).map(location => location.value.story));
  const commentSelections = ["paragraphs.add", "tables.add"].includes(request.operation)
    ? selected.filter(location => commentStories.has(location.value.story)) : [];
  const comments = commentSelections.length ? await openComments(input, { ...settings, budget }) : undefined;
  const commentRecords = new Map<string, NonNullable<typeof comments>["records"][number]>();
  if (comments?.modern) for (const before of commentSelections) {
    const record = comments.records.find(record => record.location?.value.story === before.value.story);
    const path = record?.location?.value.path;
    const appendsToStory = before.kind === "story" && path?.length === before.value.path.length;
    const appendsAfterLast = before.kind === "paragraph" && path?.length === before.value.path.length - 1 && before.value.path.at(-1) === record!.node.children.length - 1;
    if (!record || request.operation !== "paragraphs.add" || opts.before || before.value.range || !appendsToStory && !appendsAfterLast)
      throw new UnsupportedEditError("Modern comments support paragraph append only at the end of the comment.");
    commentRecords.set(before.value.story, record);
  }
  const commentIds = comments ? synchronizeCommentExtensions(comments, [...commentRecords.values()], "append") : new Map<number, string>();
  const editor = new DocumentArchiveEditor(archive, {}, undefined, budget);
  if (headingStyles) {
    const xml = editor.xml(stylesEdge!.target_part.name);
    xml.insertChildren(xml.root, headingStyles);
  }
  const updates: { before: Location; path: readonly number[]; kind: "format" | "replace" | "insert" }[] = [];
  for (const before of selected) {
    budget.charge("work", 1);
    const comment = commentRecords.get(before.value.story);
    const xml = comment?.editor ?? editor.xml(before.value.part.slice(1));
    let node = xml.root, parent = node;
    const ancestors = [node];
    for (const index of before.value.path) { parent = node; node = node.children[index]!; ancestors.push(node); }
    if (ancestors.some(n => n.namespace === w && ["ins", "del", "moveFrom", "moveTo"].includes(n.localName)))
      throw new UnsupportedEditError("Tracked paragraph edits require explicit revision operations.");
    // Body append validates its insertion boundary without editing earlier shapes.
    if (request.operation !== "paragraphs.add" || node.namespace !== w || node.localName !== "body")
      xml.assertShapeEditAllowed(node);
    const children = activeXmlChildren(xml, budget);
    assertFormattingHistoryEditable(xml.root, node, children, budget);
    const props = children(node).find(c => c.namespace === w && c.localName === "pPr");
    const originalProps = props ? xml.sourceXml(props) : "";
    if (request.operation === "paragraphs.set") {
      if (opts.text !== undefined) {
        const observations = collectDiagramObservations(xml.root, dialect, before.value.part, budget);
        const equations=collectEquationUnits(node,mathNamespace(dialect==='strict'),budget);
        if(equations.length)throw new UnsupportedEquationMutationError(before);
        if (observations.some(observation => before.value.path.every((index, i) => observation.path[i] === index))) throw new UnsupportedDiagramMutationError(before);
        assertOutsideRevisionRanges(xml.root, node, budget, xml.compatibility.branches, children);
      }
      const properties = paragraphProperties(xml, node, opts, styleId, children);
      const original = xml.sourceXml(node);
      const replacement = opts.text !== undefined ? replaceParagraphContent(xml, node, properties, opts.text ?? "", budget, { graph: () => graph, owner: before.value.part, context: { ...settings, budget } })
        : props ? xml.sourceXml(node, new Map([[props, properties]]))
        : runElementOpen(node) + properties + xml.sourceXml(node, new Map(), true) + `</${node.name}>`;
      if (properties === originalProps && opts.text === undefined || replacement === original) continue;
      const tabs = props && children(props).find(c => c.namespace === w && c.localName === "tabs");
      if (opts.tabStopAdd && tabs) xml[replaceNativeTabCollectionXml](node, replacement, tabs, newTabStopXml(w, opts.tabStopAdd), paragraphUnits(opts.tabStopAdd.position));
      else xml.replaceElement(node, replacement);
      updates.push({ before, path: before.value.path, kind: opts.text === undefined ? "format" : "replace" });
      continue;
    }
    const range = before.value.range;
    if (range && (range.start !== range.end || before.kind !== "paragraph")) throw new DocxUsageError("Insertion requires a collapsed paragraph range.");
    if (opts.before !== undefined && (before.kind !== "paragraph" || range)) throw new DocxUsageError("Before requires a whole paragraph anchor.");
    const run = paragraphTextRun(w, opts.text ?? "", request.operation === "runs.add" ? styleId : undefined, opts.break);
    if (request.operation === "runs.add") {
      if (before.kind !== "paragraph") throw new DocxUsageError("Inline insertion requires a paragraph.");
      if (range) {
        const [prefix, suffix] = splitParagraphContent(xml, node, range.start, budget, [originalProps, ""]);
        xml[replaceSplitParagraphXml](node, runElementOpen(node) + prefix + run + suffix + `</${node.name}>`);
      } else xml.insertChildren(node, run);
      updates.push({ before, path: before.value.path, kind: "insert" });
      continue;
    }
    const paragraphId = comment && commentIds.get(comment.id);
    const markup = tableMarkup ?? `<pi:p xmlns:pi="${w}"${paragraphId ? ` xmlns:w14="${commentParagraphNamespace}" w14:paraId="${paragraphId}"` : ""}>${styleId === undefined ? "" : `<pi:pPr><pi:pStyle pi:val="${xmlValue(styleId)}"/></pi:pPr>`}${opts.text === undefined ? "" : run}</pi:p>`;
    if (before.kind === "paragraph") {
      const position = before.value.path.at(-1)!;
      if (!["body", "tc", "hdr", "ftr", "footnote", "endnote", "comment", "txbxContent", "sdtContent"].includes(parent.localName) || parent.namespace !== w)
        throw new UnsupportedEditError("Paragraph insertion requires a supported block container.");
      if (range) {
        if (node.attributes.some(attribute => ![w, "http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace", "http://schemas.openxmlformats.org/markup-compatibility/2006"].includes(attribute.namespace))) throw new UnsupportedEditError("Caret insertion cannot duplicate opaque paragraph attributes.");
        const sections = props ? children(props).filter(c => c.namespace === w && c.localName === "sectPr") : [];
        if (sections.length > 1) throw new UnsupportedEditError("Caret insertion requires one section-property owner.");
        const section = sections[0];
        const prefixProps = props && section ? xml.sourceXml(props, new Map([[section, ""]])) : originalProps;
        const suffixProps = props ? xml[copiedSplitParagraphProperties](node, props) : "";
        const [prefix, suffix] = splitParagraphContent(xml, node, range.start, budget, [prefixProps, suffixProps]);
        xml[replaceSplitParagraphXml](node, runElementOpen(node) + prefix + `</${node.name}>` + markup + runElementOpen(node) + suffix + `</${node.name}>`);
        updates.push({ before, path: [...before.value.path.slice(0, -1), position + 1], kind: "insert" });
      } else {
        const original = xml.sourceXml(node);
        const terminal = tableMarkup && parent.localName === "tc" && parent.children.at(-1) === node && !opts.before ? `<w:p xmlns:w="${w}"/>` : "";
        xml.replaceElement(node, opts.before ? markup + original : original + markup + terminal);
        updates.push({ before, path: [...before.value.path.slice(0, -1), position + (opts.before ? 0 : 1)], kind: "insert" });
      }
    } else {
      if (!["body", "tc", "hdr", "ftr", "footnote", "endnote", "comment", "txbxContent"].includes(node.localName) || node.namespace !== w)
        throw new UnsupportedEditError("Block insertion requires a story or cell container.");
      if (node.localName === "body") {
        const path = xml[appendBodyBlocks](node, markup);
        updates.push({before, path, kind: "insert"});
        continue;
      }
      const section = node.children.find(c => c.namespace === w && c.localName === "sectPr");
      xml.insertChildren(node, markup + (tableMarkup && node.localName === "tc" ? `<w:p xmlns:w="${w}"/>` : ""), section);
      updates.push({ before, path: [...before.value.path, section ? node.children.indexOf(section) : node.children.length], kind: "insert" });
    }
  }
  budget.check("matches", updates.length);
  let candidate = editor.snapshot();
  if (comments) {
    const staged = new Map([...comments.editors].filter(([, xml]) => xml.dirtyNodes.length)
      .map(([name, xml]) => [comments.graph.getPart(name).name, xml.serialize()]));
    candidate = { ...candidate, members: candidate.members.map(member => ({ ...member, bytes: staged.get(member.name) ?? member.bytes })) };
  }
  const index = new LocationIndex(candidate, settings.limits, main, dialect, budget);
  const changes = updates.map(({ before, path, kind }) => {
    const kindOfResult = tableMarkup ? "table" : "paragraph";
    const entry = index.byAddress.get(addressKey({ ...before.value, path }))?.find(e => e.kind === kindOfResult);
    if (!entry) throw new UnsupportedEditError("Paragraph edit could not resolve its resulting location.");
    const value = { ...before.value, generation: 1, path, range: null };
    const after: Location = { kind: kindOfResult, value, token: encodeLocation(value), positions: entry.positions };
    return { kind, before, after };
  });
  const publication = { ...(request.input ? { input: request.input } : {}), ...(opts.output === undefined ? {} : { output: opts.output }), ...(opts.inPlace === undefined ? {} : { inPlace: opts.inPlace }), ...(opts.force === undefined ? {} : { force: opts.force }), ...(opts.dryRun === undefined ? {} : { dryRun: opts.dryRun }), ...(opts.json === undefined ? {} : { json: opts.json }) };
  const prospective = { changed: changes.length > 0, changes, dryRun: opts.dryRun ?? false, output: opts.dryRun ? null : { path: opts.inPlace ? request.input?.path ?? null : opts.output === "-" ? null : opts.output ?? null, bytes: Math.min(settings.limits.maxArchiveBytes, Number.MAX_SAFE_INTEGER), sha256: "0".repeat(64) } };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: request.operation, ok: true, data: prospective, affected: changes.length, locations: changes.map(c => c.after), warnings: [], errors: [] }) + "\n").length);
  const result = await publishDocumentArchive(candidate, publication, { ...context, budget });
  return { changed: changes.length > 0, changes, dryRun: opts.dryRun ?? false, output: result.published.length ? { path: result.published[0]!.path, bytes: result.published[0]!.bytes, sha256: result.archiveSha256! } : null };
}

export type TableConstructionRequest = Extract<ParagraphEditRequest, { operation: "tables.add" }>;
/** The table utility uses the same transaction and insertion engine as paragraphs. */
export const editDocumentTables: (input: Uint8Array, request: TableConstructionRequest, context: PublicationContext) => Promise<ParagraphEditData> = editDocumentParagraphs;
