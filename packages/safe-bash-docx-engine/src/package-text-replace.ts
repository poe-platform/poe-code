import type { DocumentBudget } from "./budget.js";
import { documentDialects } from "./dialect.js";
import { encodeGeneratedLocation, SelectionError, type Location } from "./location-token.js";
import type { DocumentLocations } from "./locations.js";
import type { DocxOperationArguments } from "./operation-types.js";
import { DocumentPackage } from "./package.js";
import { isXmlContentType, type XmlAttribute, type XmlContent, type XmlElement } from "./package-xml.js";
import type { DocumentArchiveEditor } from "./package-write.js";
import type { TextMutationData } from "./text-replace.js";
import { nativeScalarTextSource, type DocumentXmlEditor } from "./xml-write.js";
import type { ArchiveLimits, DocumentArchive } from "./archive.js";

type TextToken = Extract<XmlContent, { text: string }>;
interface Piece { owner: XmlElement; token: TextToken | XmlAttribute | XmlElement; text: string }
interface Match { location: Location; xml: DocumentXmlEditor; pieces: { piece: Piece; start: number; end: number }[] }

/** Search original decoded values, retaining the XML owners and revision containers. */
export function replacePackageText(document: DocumentLocations, archive: DocumentArchive, editor: DocumentArchiveEditor,
  options: DocxOperationArguments<"text.replace">, limits: ArchiveLimits, budget: DocumentBudget): TextMutationData["changes"] {
  const matches: Match[] = [];
  const locations = new Map(document.list("part").map(location => [location.value.part, location]));
  const word = (node: XmlElement) => node.namespace === documentDialects.transitional.w || node.namespace === documentDialects.strict.w;
  for (const part of new DocumentPackage(archive, limits, budget).parts) {
    if (!isXmlContentType(part.content_type) || part.content_type === "application/vnd.openxmlformats-package.relationships+xml") continue;
    const xml = editor.xml(part.name), location = locations.get(part.partname)!;
    const consumed = new Set<XmlContent>();
    const search = (pieces: Piece[]) => {
      const text = pieces.map(piece => piece.text).join("");
      budget.charge("work", text.length + pieces.length);
      budget.charge("retainedBytes", text.length * 2 + pieces.length * 32);
      for (let offset = 0; offset <= text.length - options.find.length;) {
        budget.charge("work", text.length - offset + options.find.length);
        const start = text.indexOf(options.find, offset);
        if (start < 0) break;
        const end = start + options.find.length;
        let position = 0;
        const affected: Match["pieces"] = [];
        for (const piece of pieces) {
          budget.charge("work", 1);
          const from = Math.max(start, position), to = Math.min(end, position + piece.text.length);
          if (from < to) affected.push({ piece, start: from - position, end: to - position });
          position += piece.text.length;
        }
        budget.check("matches", matches.length + 1);
        budget.charge("retainedBytes", 256 + affected.length * 64);
        matches.push({ location, xml, pieces: affected });
        offset = end;
      }
    };
    const paragraph = (root: XmlElement) => {
      let pieces: Piece[] = [];
      const flush = () => { if (pieces.length) search(pieces); pieces = []; };
      const pending: (XmlElement | null)[] = [root];
      while (pending.length) {
        budget.charge("work", 1);
        const node = pending.pop();
        if (!node) { flush(); continue; }
        if (word(node) && ["rPr", "pPr"].includes(node.localName)) continue;
        if (word(node) && ["t", "delText", "instrText", "delInstrText"].includes(node.localName) && !node.children.length) {
          if (pieces.length && pieces[0]!.owner.localName !== node.localName) flush();
          pieces.push({ owner: node, token: node, text: node.text });
          for (const token of node.content) consumed.add(token);
          continue;
        }
        if (node !== root && !(word(node) && node.localName === "r")) flush();
        if (node !== root && word(node) && node.localName === "p") continue;
        // Barriers isolate hyperlinks, fields, revisions, controls and drawings.
        if (node !== root && !(word(node) && node.localName === "r")) pending.push(null);
        budget.charge("retainedBytes", node.children.length * 8 + 8);
        for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
      }
      flush();
    };
    const pending = [xml.root];
    while (pending.length) {
      budget.charge("work", 1);
      const node = pending.pop()!;
      if (word(node) && node.localName === "p") paragraph(node);
      for (const attribute of node.attributes) {
        if (["http://www.w3.org/2000/xmlns/", "http://www.w3.org/XML/1998/namespace"].includes(attribute.namespace)) continue;
        search([{ owner: node, token: attribute, text: attribute.value }]);
      }
      let pieces: Piece[] = [];
      for (const token of node.content) {
        budget.charge("work", 1);
        if ((token.kind === "text" || token.kind === "cdata") && !consumed.has(token)) pieces.push({ owner: node, token, text: token.text });
        else if (token.kind === "element") { if (pieces.length) search(pieces); pieces = []; }
      }
      if (pieces.length) search(pieces);
      budget.charge("retainedBytes", node.children.length * 8);
      for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]!);
    }
  }
  const selected = options.first ? matches.slice(0, 1) : options.occurrence === undefined ? matches : matches.slice(options.occurrence - 1, options.occurrence);
  if (!selected.length && !options.allowEmpty) throw new SelectionError("missing-selection");
  if (options.find === options.with) return [];
  const edits = new Map<Piece["token"], { piece: Piece; xml: DocumentXmlEditor; edits: { start: number; end: number; insert: string }[] }>();
  for (const match of selected) for (const [index, change] of match.pieces.entries()) {
    const item = edits.get(change.piece.token) ?? { piece: change.piece, xml: match.xml, edits: [] };
    item.edits.push({ start: change.start, end: change.end, insert: index === 0 ? options.with : "" });
    edits.set(change.piece.token, item);
  }
  for (const { piece, xml, edits: changes } of edits.values()) {
    let offset = 0, text = "";
    for (const change of changes) { text += piece.text.slice(offset, change.start) + change.insert; offset = change.end; }
    text += piece.text.slice(offset);
    budget.charge("work", text.length); budget.charge("retainedBytes", text.length * 2);
    if (!("kind" in piece.token)) xml.setAttribute(piece.owner, piece.token.name, text);
    else if (piece.token.kind === "element") xml.replaceElement(piece.token, xml[nativeScalarTextSource](piece.token, text, text.trim() === text ? {} : { preserveSpace: true }));
    else xml.setText(piece.token, text);
  }
  return selected.map(({ location: before }) => {
    const value = { ...before.value, generation: 1 };
    return { kind: "replace", before, after: { ...before, value, token: encodeGeneratedLocation(value) } };
  });
}
