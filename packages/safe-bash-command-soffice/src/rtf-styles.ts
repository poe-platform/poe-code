import {escapeHtmlText as escape} from "./html-escape.js";
import type {RtfTextStep} from "./rtf-text.js";

export type RtfStyle = Omit<Extract<RtfTextStep, {kind: "style-definition"}>, "kind"> & {sourceFontFamily?: string | undefined; textColor?: string | undefined};

export const rtfDocxStylesPrefix = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">';

export function rtfDocxStyle(style: RtfStyle): string {
  const {family, index, name, basedOn, next, alignment, bold, italic, size, sourceFontFamily, textColor, autoKerning} = style;
  const prefix = family === "character" ? "RtfChar" : "RtfStyle";
  return `<w:style w:type="${family}" w:styleId="${prefix}${index}"><w:name w:val="${escape(name ?? `Style ${index}`)}"/>`
    + (basedOn === undefined || basedOn === index ? "" : `<w:basedOn w:val="${prefix}${basedOn}"/>`)
    + (next === undefined ? "" : `<w:next w:val="${prefix}${next}"/>`)
    + (alignment ? `<w:pPr><w:jc w:val="${alignment}"/></w:pPr>` : "")
    + `<w:rPr>${sourceFontFamily ? `<w:rFonts w:ascii="${escape(sourceFontFamily)}" w:hAnsi="${escape(sourceFontFamily)}"/>` : ""}`
    + (bold === undefined ? "" : `<w:b w:val="${bold}"/>`) + (italic === undefined ? "" : `<w:i w:val="${italic}"/>`)
    + (size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`) + (textColor ? `<w:color w:val="${textColor}"/>` : "")
    + (autoKerning === undefined ? "" : `<w:kern w:val="${autoKerning ? 2 : 0}"/>`) + '</w:rPr></w:style>';
}

export function rtfDocxStyleMetadata(metadata: Record<string, string>): void {
  metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>')
    .replace("</Relationships>", '<Relationship Id="rtfStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>');
}

export function rtfOdtStyle(style: RtfStyle): string {
  const {family, index, name, basedOn, next, alignment, bold, italic, size, sourceFontFamily, textColor, autoKerning} = style;
  const prefix = family === "character" ? "RtfChar" : "RtfStyle";
  return `<style:style style:name="${prefix}${index}" style:display-name="${escape(name ?? `Style ${index}`)}" style:family="${family === "character" ? "text" : "paragraph"}"`
    + (basedOn === undefined || basedOn === index ? "" : ` style:parent-style-name="${prefix}${basedOn}"`)
    + (next === undefined ? "" : ` style:next-style-name="${prefix}${next}"`) + ">"
    + (alignment ? `<style:paragraph-properties fo:text-align="${alignment === "both" || alignment === "distribute" ? "justify" : alignment}"${alignment === "distribute" ? ' fo:text-align-last="justify" style:justify-single-word="false"' : ""}/>` : "")
    + `<style:text-properties${sourceFontFamily ? ` fo:font-family="${escape(sourceFontFamily)}"` : ""}`
    + (bold === undefined ? "" : ` fo:font-weight="${bold ? "bold" : "normal"}"`) + (italic === undefined ? "" : ` fo:font-style="${italic ? "italic" : "normal"}"`)
    + (size === undefined ? "" : ` fo:font-size="${size}pt"`) + (textColor === "auto" ? ' style:use-window-font-color="true"' : textColor ? ` fo:color="#${textColor}"` : "")
    + (autoKerning === undefined ? "" : ` style:letter-kerning="${autoKerning}"`) + '/></style:style>';
}
