import {escapeHtmlText as escape} from "./html-escape.js";

export interface RtfList {id: number; start: number; number: number; format: number; bullet?: string | undefined}

export function rtfListDefinition(list: RtfList): string {
  return `<w:abstractNum w:abstractNumId="${list.id}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="${list.start}"/><w:numFmt w:val="${list.format === 23 ? "bullet" : list.format === 1 ? "upperRoman" : list.format === 4 ? "lowerLetter" : "decimal"}"/><w:lvlText w:val="${escape(list.bullet ?? "%1.")}"/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>`;
}

export function rtfListMetadata(metadata: Record<string, string>): void {
  metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>');
  metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>')
    .replace("</Relationships>", '<Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>');
}
