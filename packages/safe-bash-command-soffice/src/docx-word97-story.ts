import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";
import {DocxRunFonts} from "./docx-run-font.js";
import {docxStyleFonts} from "./docx-style-fonts.js";
import {docxStoryMargin, docxStoryTarget} from "./docx-stories.js";

export interface Word97Story {blocks: DocBlock[]; margin: number}

/** Retain editable header/footer text without invoking PDF measurement or pagination. */
export function docxWord97Story(sections: readonly XmlElement[], entries: ReadonlyMap<string, Uint8Array>, kind: "header" | "footer"): Word97Story | undefined {
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  const references = sections.flatMap(section => section.children.filter(child => child.localName === `${kind}Reference`));
  const defaults = references.filter(reference => attribute(reference, "type") === "default");
  if (!defaults.length) return;
  if (sections.length !== 1 || defaults.length !== 1 || references.length !== 1)
    throw new Error(`DOC ${kind} export supports one section with a default ${kind}`);
  const settings = entries.get("word/settings.xml");
  const titlePage = sections[0]!.children.find(child => child.localName === "titlePg");
  const even = settings && parseXml(new TextDecoder().decode(settings)).children.find(child => child.localName === "evenAndOddHeaders");
  if ([titlePage, even].some(setting => setting && !["0", "false", "off"].includes(attribute(setting, "val") ?? "")))
    throw new Error(`DOC ${kind} export supports the default ${kind} only`);
  const relationshipBytes = entries.get("word/_rels/document.xml.rels");
  const id = attribute(defaults[0]!, "id");
  const relationships = relationshipBytes ? parseXml(new TextDecoder().decode(relationshipBytes)).children.filter(child => child.localName === "Relationship" && id && attribute(child, "Id") === id) : [];
  if (relationships.length !== 1) throw new Error(`Missing or invalid DOCX ${kind} relationship`);
  const relationship = relationships[0]!;
  const path = docxStoryTarget(kind, attribute(relationship, "Type"), attribute(relationship, "Target"), attribute(relationship, "TargetMode"));
  const bytes = entries.get(path);
  if (!bytes) throw new Error(`Missing referenced DOCX ${kind}`);
  const root = parseXml(new TextDecoder().decode(bytes));
  if (root.localName !== (kind === "header" ? "hdr" : "ftr")) throw new Error(`Invalid DOCX ${kind} part`);
  const styleBytes = entries.get("word/styles.xml"), themeBytes = entries.get("word/theme/theme1.xml");
  const style = docxStyleFonts(styleBytes);
  const fonts = new DocxRunFonts(styleBytes ? parseXml(new TextDecoder().decode(styleBytes)) : undefined, themeBytes ? parseXml(new TextDecoder().decode(themeBytes)) : undefined);
  const blocks: DocBlock[] = [];
  for (const paragraph of root.children) {
    if (["bookmarkStart", "bookmarkEnd", "proofErr"].includes(paragraph.localName)) continue;
    if (paragraph.localName !== "p") throw new Error(`DOC ${kind} export supports text paragraphs only`);
    const block: DocBlock = {kind: "paragraph", text: "", styles: []};
    for (const run of paragraph.children) {
      if (["pPr", "bookmarkStart", "bookmarkEnd", "proofErr"].includes(run.localName)) continue;
      if (run.localName !== "r") throw new Error(`DOC ${kind} export supports plain text runs only`);
      const inherited = style(paragraph, run), start = block.text!.length;
      for (const part of run.children) {
        if (part.localName === "rPr") continue;
        if (part.localName === "t") block.text += part.text;
        else if (part.localName === "tab") block.text += "\t";
        else if (part.localName === "noBreakHyphen") block.text += "\u2011";
        else if (part.localName === "softHyphen") block.text += "\u00ad";
        else if (part.localName === "cr" || part.localName === "br" && [undefined, "textWrapping"].includes(attribute(part, "type"))) block.text += "\n";
        else throw new Error(`Unsupported DOCX ${kind} text: ${part.localName}`);
      }
      block.styles!.push({start, end: block.text!.length, bold: inherited.bold, italic: inherited.italic,
        fontFamily: fonts.resolve(paragraph, run).fontFamily, size: inherited.size, color: inherited.color,
        underline: inherited.underline, strike: inherited.strike});
    }
    blocks.push(block);
  }
  const margins = sections[0]!.children.find(child => child.localName === "pgMar");
  return {blocks, margin: docxStoryMargin(margins && attribute(margins, kind), 36)};
}
