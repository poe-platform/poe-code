import { archiveSettings, type ArchiveContext, type DocumentArchive } from "./archive.js";
import { DocxUsageError } from "./argument-json.js";
import { validateDocxInvocation } from "./invocation.js";
import { xmlValue } from "./create-content.js";
import { dialectForNamespace, documentDialects } from "./dialect.js";
import { addressKey, LocationIndex } from "./location-index.js";
import { closedRecord, encodeGeneratedLocation as encodeLocation, type Location } from "./location-token.js";
import { openDocumentLocations } from "./locations.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { DocumentPackage } from "./package.js";
import { relationshipXmlIds, relationshipXmlRows } from "./relationship-xml.js";
import { findRelationshipPart } from "./relationship-part.js";
import { parseDocumentXml, type XmlElement } from "./package-xml.js";
import { paragraphTextRun } from "./paragraph-content.js";
import { assertDocumentEditable, publishDocumentArchive, type PublicationContext, type PublicationInput } from "./publication.js";
import { runElementOpen } from "./run-properties.js";
import { resolveDocxSelection } from "./simple-selection.js";
import { DocumentXmlEditor, editActiveRelationshipXml, UnsupportedEditError } from "./xml-write.js";
import { activeXmlChildren } from "./xml-active-children.js";
import { hyperlinkHistory } from "./hyperlink-history.js";
import { compatibilityContainers } from "./compatibility.js";

export type LinkEditOperation = "links.add" | "links.set" | "links.remove";
export type LinkEditRequest = { [K in LinkEditOperation]: { readonly operation: K; readonly options: DocxOperationArguments<K>; readonly input?: PublicationInput } }[LinkEditOperation];
export interface LinkEditData {
  readonly changed: boolean;
  readonly changes: readonly { readonly kind: "insert" | "target" | "unwrap" | "remove"; readonly before: Location; readonly after: Location }[];
  readonly output: { readonly path: string | null; readonly bytes: number; readonly sha256: string } | null;
  readonly dryRun: boolean;
}
export interface LinkListData {
  readonly items: readonly { readonly location: Location<"link">; readonly text: string; readonly address: string; readonly fragment: string; readonly url: string; readonly history: boolean; readonly contains_page_break: boolean }[];
}
const relationshipsNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";
const attribute = (node: XmlElement | undefined, namespace: string, name: string) => node?.attributes.find(a => a.namespace === namespace && a.localName === name)?.value;

/** Noncreating, inert link inventory with distinct stored address and anchor values. */
export async function inspectDocumentLinks(input: Uint8Array, options: DocxOperationArguments<"links.list">, context: ArchiveContext): Promise<LinkListData> {
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: "links.list", inputs: ["document"], options }, settings.budget);
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(item => [item.name, item.value])));
  const document = await openDocumentLocations(input, { ...settings, budget });
  const selected = resolveDocxSelection(document, invocation);
  budget.check("matches", selected.length);
  const archive = document.snapshot();
  const graph = new DocumentPackage(archive, settings.limits, budget);
  const roots = new Map<string, XmlElement>();
  const items: LinkListData["items"][number][] = [];
  for (const location of selected) {
    await budget.checkpoint();
    let root = roots.get(location.value.part);
    if (!root) { root = parseDocumentXml(graph.getPart(location.value.part).bytes, {}, budget).root; roots.set(location.value.part, root); }
    let node = root;
    for (const i of location.value.path) node = node.children[i]!;
    const { w, r } = documentDialects[dialectForNamespace(node.namespace)!];
    const id = attribute(node, r, "id");
    const edge = id === undefined ? undefined : graph.relationships(location.value.part).find(e => e.rId === id);
    if (edge && (edge.reltype !== r + "/hyperlink" || !edge.is_external)) throw new UnsupportedEditError("Link target relationship must be external or use an internal anchor.");
    const address = edge?.target_ref ?? "", fragment = attribute(node, w, "anchor") ?? "";
    const children = activeXmlChildren(root, budget);
    let text = "", contains_page_break = false;
    const visit = (current: XmlElement) => {
      budget.charge("work", 1);
      if (current.namespace !== w) return;
      if (current.localName === "t") text += current.text;
      else if (current.localName === "tab" || current.localName === "ptab") text += "\t";
      else if (current.localName === "noBreakHyphen") text += "\u2011";
      else if (current.localName === "softHyphen") text += "\u00ad";
      else if (current.localName === "cr" || current.localName === "br" && (!attribute(current, w, "type") || attribute(current, w, "type") === "textWrapping")) text += "\n";
      else if (current.localName === "lastRenderedPageBreak") contains_page_break = true;
      else if (["hyperlink", "r"].includes(current.localName)) for (const child of children(current)) visit(child);
    };
    visit(node);
    items.push({ location: location as Location<"link">, text, address, fragment, url: address ? address + (fragment ? "#" + fragment : "") : "", history: hyperlinkHistory(attribute(node, w, "history")), contains_page_break });
  }
  const data = { items };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: "links.list", ok: true, data, affected: 0, locations: items.map(i => i.location), warnings: [], errors: [] }) + "\n").length);
  return data;
}

/** Link edits preserve label XML and collect only unused relationships in their owner. */
export async function editDocumentLinks(input: Uint8Array, request: LinkEditRequest, context: PublicationContext): Promise<LinkEditData> {
  closedRecord(request, ["operation", "options", "input"]);
  if (!["links.add", "links.set", "links.remove"].includes(request.operation)) throw new DocxUsageError("Expected a link editing operation.");
  const settings = archiveSettings(context);
  const invocation = validateDocxInvocation({ operation: request.operation, inputs: [request.input?.path ?? "document"], options: request.options }, settings.budget);
  const options = invocation.options as DocxOperationArguments<"links.add"> & DocxOperationArguments<"links.remove">;
  const budget = settings.budget.lower(Object.fromEntries((options.limit ?? []).map(item => [item.name, item.value])));
  const document = await openDocumentLocations(input, { ...settings, budget });
  const selected = resolveDocxSelection(document, invocation);
  budget.check("matches", selected.length);
  let archive = document.snapshot();
  assertDocumentEditable(archive, { ...settings, budget });
  const graph = new DocumentPackage(archive, settings.limits, budget);
  const mainPart = graph.getPart(document.list("story", { scope: "body" })[0]!.value.part), main = mainPart.name;
  const dialect = dialectForNamespace(parseDocumentXml(mainPart.bytes, {}, budget).root.namespace)!;
  const { w, r } = documentDialects[dialect];
  const members = new Map(archive.members.map(m => [m.name, m]));
  const grouped = new Map<string, Location[]>();
  for (const location of selected) grouped.set(location.value.part, [...grouped.get(location.value.part) ?? [], location]);
  const updates: { before: Location; path: readonly number[]; kind: LinkEditData["changes"][number]["kind"]; locationKind: "link" | "paragraph" }[] = [];
  for (const [part, locations] of grouped) {
    const name = graph.getPart(part).name, member = members.get(name)!;
    let xml = new DocumentXmlEditor(member.bytes, {}, undefined, budget);
    const split = name.lastIndexOf("/");
    const relName = findRelationshipPart(graph, part, budget)?.name ?? name.slice(0, split + 1) + "_rels/" + name.slice(split + 1) + ".rels";
    const relMember = members.get(relName);
    let rels = new DocumentXmlEditor(relMember?.bytes ?? new TextEncoder().encode(`<Relationships xmlns="${relationshipsNamespace}"/>`), {}, undefined, budget);
    const retired = new Set<string>(), reserved = relationshipXmlIds(rels.root, budget);
    const references = (root: XmlElement) => {
      const ids = new Set<string>();
      const visit = (node: XmlElement) => {
        budget.charge("work", 1);
        for (const a of node.attributes) if (a.namespace === r) ids.add(a.value);
        for (const child of node.children) visit(child);
      };
      visit(root); return ids;
    };
    for (const id of references(xml.root)) reserved.add(id);
    // Descending paths keep every not-yet-edited input address stable during unwrapping.
    locations.sort((a, b) => {
      const left = a.value.path, right = b.value.path;
      for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return right[i]! - left[i]!;
      return right.length - left.length;
    });
    for (const [position, before] of locations.entries()) {
      await budget.checkpoint();
      // Sibling patches keep their input nodes. Refresh before an ancestor so
      // its replacement includes already-edited descendants.
      const previous = locations[position - 1];
      if (previous && before.value.path.length < previous.value.path.length &&
        before.value.path.every((value, i) => previous.value.path[i] === value) && xml.dirtyNodes.length)
        xml = new DocumentXmlEditor(xml.serialize(), {}, undefined, budget);
      let node = xml.root, parent = node;
      const ancestors = [node];
      for (const position of before.value.path) { parent = node; node = node.children[position]!; ancestors.push(node); }
      if (ancestors.some(n => n.namespace === w && ["ins", "del", "moveFrom", "moveTo", "sdt", "fldSimple"].includes(n.localName))) throw new UnsupportedEditError("Links inside tracked or controlled content require dedicated operations.");
      const adding = request.operation === "links.add";
      const containers = new Set(xml.compatibility[compatibilityContainers]);
      let paragraphPosition = ancestors.length - 2;
      while (paragraphPosition > 0 && containers.has(ancestors[paragraphPosition]!)) paragraphPosition--;
      const paragraph = ancestors[paragraphPosition]!;
      if (node.namespace !== w || (adding ? node.localName !== "p" : node.localName !== "hyperlink" || paragraph.namespace !== w || paragraph.localName !== "p")) throw new UnsupportedEditError("Link insertion requires a paragraph; link edits require a direct paragraph hyperlink.");
      const oldId = attribute(node, r, "id"), anchor = attribute(node, w, "anchor");
      const oldEdge = relationshipXmlRows(rels.root, budget).find(edge => edge.rId === oldId);
      if (oldEdge && (oldEdge.reltype !== r + "/hyperlink" || !oldEdge.is_external)) throw new UnsupportedEditError("Unsupported link relationship.");
      if (!adding && request.operation === "links.set" && attribute(node, w, "docLocation") === undefined && (options.target !== undefined ? oldEdge?.target_ref === options.target && anchor === undefined : anchor === options.bookmark && oldId === undefined)) continue;
      let destination = "";
      if (request.operation !== "links.remove") {
        if (options.target !== undefined) {
          const edge = relationshipXmlRows(rels.root, budget).find(edge => edge.reltype === r + "/hyperlink" && edge.is_external && edge.target_ref === options.target);
          let id = edge?.rId;
          if (!id) {
            let n = 1; while (reserved.has("rId" + n)) { budget.charge("work", 1); n++; }
            id = "rId" + n; reserved.add(id);
            rels.insertChildren(rels.root, `<Relationship xmlns="${relationshipsNamespace}" Id="${id}" Type="${r}/hyperlink" Target="${xmlValue(options.target)}" TargetMode="External"/>`);
            rels = new DocumentXmlEditor(rels.serialize(), {}, undefined, budget);
          }
          destination = ` xmlns:lr="${r}" lr:id="${id}"`;
        } else destination = ` xmlns:lw="${w}" lw:anchor="${xmlValue(options.bookmark!)}"`;
      }
      if (adding) {
        const path = [...before.value.path, node.children.length];
        xml.insertChildren(node, `<lh:hyperlink xmlns:lh="${w}"${destination}>${paragraphTextRun(w, options.text)}</lh:hyperlink>`);
        updates.push({ before, path, kind: "insert", locationKind: "link" });
      } else if (request.operation === "links.set") {
        const open = runElementOpen({ ...node, attributes: node.attributes.filter(a => !(a.namespace === r && a.localName === "id") && !(a.namespace === w && ["anchor", "docLocation"].includes(a.localName))) });
        // Prefixes are chosen from the existing bindings to avoid shadowing label namespaces.
        const targetAttribute = options.target !== undefined ? { namespace: r, name: "id", value: relationshipXmlRows(rels.root, budget).find(edge => edge.reltype === r + "/hyperlink" && edge.is_external && edge.target_ref === options.target)!.rId } : { namespace: w, name: "anchor", value: options.bookmark! };
        let prefix = [...node.namespaces].find(([p, ns]) => p && ns === targetAttribute.namespace)?.[0];
        if (!prefix) { prefix = "link"; while (node.namespaces.has(prefix)) prefix += "x"; }
        const declaration = node.namespaces.get(prefix) === targetAttribute.namespace ? "" : ` xmlns:${prefix}="${targetAttribute.namespace}"`;
        xml.replaceElement(node, open.slice(0, -1) + declaration + ` ${prefix}:${targetAttribute.name}="${xmlValue(targetAttribute.value)}">` + xml.sourceXml(node, new Map(), true) + `</${node.name}>`);
        updates.push({ before, path: before.value.path, kind: "target", locationKind: "link" });
      } else {
        const bindingsChanged = [...node.namespaces].some(([prefix, uri]) => parent.namespaces.get(prefix) !== uri);
        const inherited = node.attributes.filter(a => a.namespace === "http://www.w3.org/XML/1998/namespace" && ["space", "lang"].includes(a.localName));
        const label = options.deleteContent ? "" : xml.sourceXml(node, bindingsChanged || inherited.length ? new Map(node.children.map(child => {
          const attributes = [...child.attributes, ...inherited.filter(a => !child.attributes.some(b => b.namespace === a.namespace && b.localName === a.localName))];
          return [child, runElementOpen({ ...child, attributes }) + xml.sourceXml(child, new Map(), true) + `</${child.name}>`];
        })) : new Map(), true);
        xml.replaceElement(node, label);
        updates.push({ before, path: before.value.path.slice(0, paragraphPosition), kind: options.deleteContent ? "remove" : "unwrap", locationKind: "paragraph" });
      }
      if (oldId) retired.add(oldId);
    }
    if (xml.dirtyNodes.length) xml = new DocumentXmlEditor(xml.serialize(), {}, undefined, budget);
    const used = references(xml.root);
    for (const id of retired) if (!used.has(id)) {
      const edge = relationshipXmlRows(rels.root, budget).find(row => row.rId === id);
      if (edge) {
        rels[editActiveRelationshipXml](edge.element, null);
        rels = new DocumentXmlEditor(rels.serialize(), {}, undefined, budget);
      }
    }
    members.set(name, { ...member, bytes: xml.serialize() });
    if (relMember || rels.root.children.length) members.set(relName, { ...(relMember ?? { name: relName, directory: false, modified: new Date("1980-01-01T00:00:00Z") }), bytes: rels.serialize() });
  }
  archive = { ...archive, members: [...members.values()] } satisfies DocumentArchive;
  const index = new LocationIndex(archive, settings.limits, main, dialect, budget);
  const changes = updates.sort((a, b) => selected.indexOf(a.before) - selected.indexOf(b.before)).map(({ before, path, kind, locationKind }) => {
    const entry = index.byAddress.get(addressKey({ ...before.value, path }))?.find(e => e.kind === locationKind);
    if (!entry) throw new UnsupportedEditError("Link edit could not resolve its resulting location.");
    const value = { ...before.value, generation: 1, path, range: null };
    const after = { kind: locationKind, value, token: encodeLocation(value), positions: entry.positions } as Location;
    return { kind, before, after };
  });
  const publication = { ...(request.input ? { input: request.input } : {}), ...(options.output === undefined ? {} : { output: options.output }), ...(options.inPlace === undefined ? {} : { inPlace: options.inPlace }), ...(options.force === undefined ? {} : { force: options.force }), ...(options.dryRun === undefined ? {} : { dryRun: options.dryRun }), ...(options.json === undefined ? {} : { json: options.json }) };
  const prospective = { changed: changes.length > 0, changes, dryRun: options.dryRun ?? false, output: options.dryRun ? null : { path: options.inPlace ? request.input?.path ?? null : options.output === "-" ? null : options.output ?? null, bytes: Math.min(settings.limits.maxArchiveBytes, Number.MAX_SAFE_INTEGER), sha256: "0".repeat(64) } };
  budget.check("serializedOutput", new TextEncoder().encode(JSON.stringify({ version: 1, operation: request.operation, ok: true, data: prospective, affected: changes.length, locations: changes.map(c => c.after), warnings: [], errors: [] }) + "\n").length);
  const result = await publishDocumentArchive(archive, publication, { ...context, budget });
  return { changed: changes.length > 0, changes, dryRun: options.dryRun ?? false, output: result.published.length ? { path: result.published[0]!.path, bytes: result.published[0]!.bytes, sha256: result.archiveSha256! } : null };
}
