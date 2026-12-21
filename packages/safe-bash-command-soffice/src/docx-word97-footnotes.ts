import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";
import {docxStoryTarget} from "./docx-stories.js";
import {docxStyleFonts} from "./docx-style-fonts.js";
import {DocxRunFonts} from "./docx-run-font.js";

/** Keep automatic footnotes editable without invoking PDF layout. */
export function docxWord97Footnotes(references: readonly XmlElement[], sections: readonly XmlElement[], entries: ReadonlyMap<string, Uint8Array>): Map<XmlElement, DocBlock> {
  const result = new Map<XmlElement, DocBlock>();
  if (!references.length) return result;
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  if (sections.length > 1)
    throw new Error("DOC footnote export supports one section");
  const settingsBytes = entries.get("word/settings.xml");
  const settings = settingsBytes ? parseXml(new TextDecoder().decode(settingsBytes)) : undefined;
  for (const owner of settings ? [...sections, settings] : sections) for (const properties of owner.children.filter(child => child.localName === "footnotePr")) {
    for (const property of properties.children) {
      const value = attribute(property, "val");
      if (property.localName === "footnote" || property.localName === "numFmt" && value === "decimal" ||
          property.localName === "numStart" && value === "1" || property.localName === "numRestart" && value === "continuous" ||
          property.localName === "pos" && value === "pageBottom") continue;
      throw new Error("DOC footnote export supports default decimal numbering at the bottom of the page");
    }
  }
  const relationshipBytes = entries.get("word/_rels/document.xml.rels");
  const relationships = relationshipBytes ? parseXml(new TextDecoder().decode(relationshipBytes)).children.filter(child => child.localName === "Relationship" && attribute(child, "Type")?.endsWith("/footnotes")) : [];
  if (relationships.length !== 1) throw new Error("Missing or invalid DOCX footnotes relationship");
  const relationship = relationships[0]!;
  const path = docxStoryTarget("footnotes", attribute(relationship, "Type"), attribute(relationship, "Target"), attribute(relationship, "TargetMode"));
  const bytes = entries.get(path);
  if (!bytes) throw new Error("Missing referenced DOCX footnotes part");
  const part = parseXml(new TextDecoder().decode(bytes));
  if (part.localName !== "footnotes") throw new Error("Invalid DOCX footnotes part");
  const notes = new Map<string, XmlElement>();
  for (const note of part.children) {
    if (note.localName !== "footnote") throw new Error("Invalid DOCX footnotes entry");
    if (["separator", "continuationSeparator", "continuationNotice"].includes(attribute(note, "type") ?? "")) continue;
    const id = attribute(note, "id");
    if (!id || notes.has(id)) throw new Error("Invalid duplicate DOCX footnote id");
    notes.set(id, note);
  }
  const styleBytes = entries.get("word/styles.xml"), themeBytes = entries.get("word/theme/theme1.xml");
  const style = docxStyleFonts(styleBytes);
  const fonts = new DocxRunFonts(styleBytes ? parseXml(new TextDecoder().decode(styleBytes)) : undefined, themeBytes ? parseXml(new TextDecoder().decode(themeBytes)) : undefined);
  for (const reference of references) {
    if (![undefined, "0", "false", "off"].includes(attribute(reference, "customMarkFollows")))
      throw new Error("DOC footnote export supports automatic references only");
    const id = attribute(reference, "id"), note = id && notes.get(id);
    if (!note) throw new Error("Missing or repeated DOCX footnote reference");
    notes.delete(id!);
    const paragraph = note.children[0];
    if (note.children.length !== 1 || paragraph?.localName !== "p")
      throw new Error("DOC footnote export supports one text paragraph per note");
    const block: DocBlock = {kind: "paragraph", text: "", styles: []};
    let markers = 0;
    for (const run of paragraph.children) {
      if (run.localName === "pPr") continue;
      if (run.localName !== "r") throw new Error("DOC footnote export supports plain text runs only");
      const inherited = style(paragraph, run), start = block.text!.length;
      if (inherited.hidden) continue;
      for (const child of run.children) {
        if (child.localName === "rPr") continue;
        if (child.localName === "footnoteRef") {
          if (block.text || markers++) throw new Error("Invalid DOCX footnote marker");
          block.text = "\x02";
        } else if (child.localName === "t") block.text += child.text;
        else throw new Error(`Unsupported DOCX footnote text: ${child.localName}`);
      }
      block.styles!.push({start, end: block.text!.length, bold: inherited.bold, italic: inherited.italic,
        fontFamily: fonts.resolve(paragraph, run).fontFamily, size: inherited.size, color: inherited.color,
        underline: inherited.underline, strike: inherited.strike});
    }
    if (markers !== 1) throw new Error("DOC footnote export requires an automatic note marker");
    result.set(reference, block);
  }
  return result;
}
