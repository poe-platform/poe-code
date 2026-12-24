import {escapeHtmlText as escape} from "./html-escape.js";

export interface RtfListLevel {start: number; format: number; text: string; follow: number; alignment: number; isLegal: boolean; leftIndent?: number | undefined; firstLineIndent?: number | undefined; font?: number | undefined; sourceFontFamily?: string | undefined; size?: number | undefined; bold?: boolean | undefined; italic?: boolean | undefined; strike?: boolean | undefined}
export interface RtfList {id: number; level: number; number: number; levels: RtfListLevel[]}

export function rtfListDefinition(list: RtfList): string {
  return `<w:abstractNum w:abstractNumId="${list.id}"><w:multiLevelType w:val="${list.levels.length === 1 ? "singleLevel" : "multilevel"}"/>${list.levels.map((level, index) => {
    const text = [...level.text].map(char => char.charCodeAt(0) < 9 ? `%${char.charCodeAt(0) + 1}` : char).join("");
    return `<w:lvl w:ilvl="${index}"><w:start w:val="${level.start}"/><w:numFmt w:val="${level.format === 23 ? "bullet" : level.format === 1 ? "upperRoman" : level.format === 2 ? "lowerRoman" : level.format === 3 ? "upperLetter" : level.format === 4 ? "lowerLetter" : "decimal"}"/>${level.isLegal ? "<w:isLgl/>" : ""}<w:suff w:val="${level.follow === 1 ? "space" : level.follow === 2 ? "nothing" : "tab"}"/><w:lvlText w:val="${escape(text)}"/><w:lvlJc w:val="${level.alignment === 2 ? "right" : level.alignment === 1 ? "center" : "left"}"/>${level.leftIndent === undefined && level.firstLineIndent === undefined ? "" : `<w:pPr><w:ind${level.leftIndent === undefined ? "" : ` w:left="${level.leftIndent}"`}${level.firstLineIndent === undefined ? "" : ` w:${level.firstLineIndent <= 0 ? "hanging" : "firstLine"}="${Math.abs(level.firstLineIndent)}"`}/></w:pPr>`}${level.sourceFontFamily || level.size || level.bold !== undefined || level.italic !== undefined || level.strike !== undefined ? `<w:rPr>${level.bold === undefined ? "" : level.bold ? "<w:b/>" : '<w:b w:val="0"/>'}${level.italic === undefined ? "" : level.italic ? "<w:i/>" : '<w:i w:val="0"/>'}${level.strike === undefined ? "" : level.strike ? "<w:strike/>" : '<w:strike w:val="0"/>'}${level.sourceFontFamily ? `<w:rFonts w:ascii="${escape(level.sourceFontFamily)}" w:hAnsi="${escape(level.sourceFontFamily)}"/>` : ""}${level.size ? `<w:sz w:val="${level.size * 2}"/>` : ""}</w:rPr>` : ""}</w:lvl>`;
  }).join("")}</w:abstractNum>`;
}

export function rtfListMetadata(metadata: Record<string, string>): void {
  metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>');
  metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>')
    .replace("</Relationships>", '<Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>');
}
