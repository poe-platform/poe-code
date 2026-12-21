import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";
import {DocxRunFonts} from "./docx-run-font.js";
import {docxStyleFonts} from "./docx-style-fonts.js";
import {docxStoryTarget} from "./docx-stories.js";

/** Retain note text separately from the body, without PDF layout or labels. */
export function docxWord97Endnotes(references: readonly XmlElement[], sections: readonly XmlElement[], entries: ReadonlyMap<string, Uint8Array>): Map<XmlElement, DocBlock[]> {
  const result = new Map<XmlElement, DocBlock[]>();
  if (!references.length) return result;
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  if (references.length !== 1 || sections.length > 1)
    throw new Error("DOC endnote export supports one automatic endnote in one section");
  const reference = references[0]!;
  if (![undefined, "0", "false", "off"].includes(attribute(reference, "customMarkFollows")))
    throw new Error("DOC endnote export supports automatic marks only");
  const settings = entries.get("word/settings.xml");
  for (const owner of [...sections, ...(settings ? [parseXml(new TextDecoder().decode(settings))] : [])])
    for (const properties of owner.children.filter(child => child.localName === "endnotePr")) for (const property of properties.children) {
      const value = attribute(property, "val");
      if (property.localName === "endnote" || property.localName === "numFmt" && value === "lowerRoman"
        || property.localName === "numStart" && value === "1" || property.localName === "numRestart" && value === "continuous"
        || property.localName === "pos" && value === "docEnd") continue;
      throw new Error("DOC endnote export supports default lower-Roman numbering at document end");
    }
  const relationshipBytes = entries.get("word/_rels/document.xml.rels");
  const relationships = relationshipBytes ? parseXml(new TextDecoder().decode(relationshipBytes)).children.filter(child => child.localName === "Relationship" && attribute(child, "Type")?.endsWith("/endnotes")) : [];
  if (relationships.length !== 1) throw new Error("Missing or invalid DOCX endnotes relationship");
  const relationship = relationships[0]!;
  const path = docxStoryTarget("endnotes", attribute(relationship, "Type"), attribute(relationship, "Target"), attribute(relationship, "TargetMode"));
  const bytes = entries.get(path);
  if (!bytes) throw new Error("Missing referenced DOCX endnotes part");
  const part = parseXml(new TextDecoder().decode(bytes));
  if (part.localName !== "endnotes") throw new Error("Invalid DOCX endnotes part");
  const id = attribute(reference, "id");
  const notes = part.children.filter(child => child.localName === "endnote" && id && attribute(child, "id") === id && [undefined, "normal"].includes(attribute(child, "type")));
  if (notes.length !== 1) throw new Error("Missing or invalid referenced DOCX endnote");
  const styleBytes = entries.get("word/styles.xml"), themeBytes = entries.get("word/theme/theme1.xml");
  const style = docxStyleFonts(styleBytes);
  const fonts = new DocxRunFonts(styleBytes ? parseXml(new TextDecoder().decode(styleBytes)) : undefined, themeBytes ? parseXml(new TextDecoder().decode(themeBytes)) : undefined);
  const blocks: DocBlock[] = [];
  let markers = 0;
  for (const paragraph of notes[0]!.children) {
    if (paragraph.localName !== "p") throw new Error("DOC endnote export supports text paragraphs only");
    const block: DocBlock = {kind: "paragraph", text: "", styles: []};
    for (const run of paragraph.children) {
      if (["pPr", "bookmarkStart", "bookmarkEnd", "proofErr"].includes(run.localName)) continue;
      if (run.localName !== "r") throw new Error("DOC endnote export supports plain text runs only");
      const inherited = style(paragraph, run), start = block.text!.length;
      if (inherited.hidden) continue;
      for (const node of run.children) {
        if (node.localName === "rPr") continue;
        if (node.localName === "endnoteRef") {
          if (markers++ || blocks.length || block.text) throw new Error("Invalid DOCX endnote marker");
          block.text += "\x02";
        } else if (node.localName === "t") block.text += node.text;
        else if (node.localName === "tab") block.text += "\t";
        else if (node.localName === "cr" || node.localName === "br" && [undefined, "textWrapping"].includes(attribute(node, "type"))) block.text += "\n";
        else throw new Error(`Unsupported DOCX endnote text: ${node.localName}`);
      }
      block.styles!.push({start, end: block.text!.length, bold: inherited.bold, italic: inherited.italic,
        fontFamily: fonts.resolve(paragraph, run).fontFamily, size: inherited.size, color: inherited.color,
        underline: inherited.underline, strike: inherited.strike});
    }
    blocks.push(block);
  }
  if (markers !== 1) throw new Error("Missing DOCX endnote marker");
  result.set(reference, blocks);
  return result;
}
