import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {docxStoryTarget} from "./docx-stories.js";

/** The scoped Word97 export retains one plain ranged comment in a body paragraph. */
export function docxWord97Comment(root: XmlElement, entries: ReadonlyMap<string, Uint8Array>) {
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  const markers: XmlElement[] = [], pending = [root];
  while (pending.length) {
    const element = pending.pop()!;
    if (["commentRangeStart", "commentRangeEnd", "commentReference"].includes(element.localName)) markers.push(element);
    for (const child of element.children) pending.push(child);
  }
  if (!markers.length) return;
  const starts = markers.filter(element => element.localName === "commentRangeStart"), ends = markers.filter(element => element.localName === "commentRangeEnd");
  const references = markers.filter(element => element.localName === "commentReference");
  const id = references[0] && attribute(references[0], "id");
  if (starts.length !== 1 || ends.length !== 1 || references.length !== 1 || id === undefined || markers.some(element => attribute(element, "id") !== id))
    throw new Error("DOC comment export supports one matching range and reference");
  const relationshipBytes = entries.get("word/_rels/document.xml.rels");
  const relationships = relationshipBytes ? parseXml(new TextDecoder().decode(relationshipBytes)).children.filter(child => child.localName === "Relationship" && attribute(child, "Type")?.endsWith("/comments")) : [];
  if (relationships.length !== 1) throw new Error("Missing or invalid DOCX comments relationship");
  const relationship = relationships[0]!;
  const path = docxStoryTarget("comments", attribute(relationship, "Type"), attribute(relationship, "Target"), attribute(relationship, "TargetMode"));
  const bytes = entries.get(path);
  if (!bytes) throw new Error("Missing referenced DOCX comments part");
  const part = parseXml(new TextDecoder().decode(bytes));
  const comments = part.children.filter(child => child.localName === "comment" && attribute(child, "id") === id);
  if (part.localName !== "comments" || comments.length !== 1) throw new Error("Missing or invalid referenced DOCX comment");
  const comment = comments[0]!, author = attribute(comment, "author") ?? "", initials = attribute(comment, "initials") ?? "";
  if (author.length > 0xffff || initials.length > 9) throw new Error("DOC comment author or initials exceed Word97 limits");
  const date = new Date(attribute(comment, "date") ?? "");
  if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1900 || date.getUTCFullYear() > 2411)
    throw new Error("Invalid Word97 comment date");
  const paragraphs: string[] = [];
  for (const paragraph of comment.children) {
    if (paragraph.localName !== "p") throw new Error("DOC comments support plain text paragraphs only");
    let text = "";
    for (const run of paragraph.children) {
      if (run.localName === "pPr") continue;
      if (run.localName !== "r") throw new Error("DOC comments support plain text runs only");
      for (const node of run.children) {
        if (node.localName === "rPr" || node.localName === "annotationRef") continue;
        if (node.localName === "t") text += node.text;
        else if (node.localName === "tab") text += "\t";
        else if (node.localName === "cr" || node.localName === "br" && [undefined, "textWrapping"].includes(attribute(node, "type"))) text += "\v";
        else throw new Error(`Unsupported DOCX comment text: ${node.localName}`);
      }
    }
    paragraphs.push(text);
  }
  return {start: starts[0]!, end: ends[0]!, reference: references[0]!, text: paragraphs.join("\r"), author, initials,
    date: (date.getUTCMinutes() | date.getUTCHours() << 6 | date.getUTCDate() << 11 | (date.getUTCMonth() + 1) << 16 | (date.getUTCFullYear() - 1900) << 20 | date.getUTCDay() << 29) >>> 0};
}
