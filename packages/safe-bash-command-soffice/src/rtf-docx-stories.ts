import type {DocxStories} from "./docx-stories.js";

/** Add default RTF stories to either DOCX writer's format-owned parts. */
export function rtfDocxStories(stories: DocxStories<unknown> | undefined, metadata: Record<string, string>): string {
  if (!stories) return "";
  let references = "";
  for (const kind of ["header", "footer"] as const) {
    if (!stories[kind].length) continue;
    const tag = kind === "header" ? "hdr" : "ftr";
    const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    let body = "", paragraph = "";
    for (const part of stories[kind]) {
      if ("alignment" in part) {
        paragraph += `<w:pPr><w:jc w:val="${part.alignment}"/>${part.lineSpacing ? `<w:spacing w:line="${part.lineSpacing.line}" w:lineRule="${part.lineSpacing.rule}"/>` : ""}</w:pPr>`;
      } else if ("text" in part || "field" in part) {
        if ("paragraphEnd" in part && part.paragraphEnd) {body += `<w:p>${paragraph}</w:p>`; paragraph = ""; continue;}
        const family = part.sourceFontFamily ?? (part.fontFamily === "Times-Roman" ? "Times New Roman" : part.fontFamily === "Helvetica" ? "Arial" : part.fontFamily === "Courier" ? "Courier New" : part.fontFamily);
        const font = family ? `<w:rFonts w:ascii="${escape(family)}" w:hAnsi="${escape(family)}"/>` : "";
        const properties = `${font}${part.bold ? "<w:b/>" : ""}${part.italic ? "<w:i/>" : ""}${part.color ? `<w:color w:val="${part.color}"/>` : ""}${part.size === undefined ? "" : `<w:sz w:val="${Math.round(part.size * 2)}"/>`}${part.autoKerning === false ? '<w:kern w:val="0"/>' : ""}`;
        const run = `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}<w:t xml:space="preserve">${escape("field" in part ? "1" : part.text).replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">')}</w:t></w:r>`;
        paragraph += "field" in part ? `<w:fldSimple w:instr="${part.field}">${run}</w:fldSimple>` : run;
      }
    }
    if (paragraph) body += `<w:p>${paragraph}</w:p>`;
    metadata[`word/${kind}1.xml`] = `<?xml version="1.0" encoding="UTF-8"?><w:${tag} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:${tag}>`;
    metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", `<Override PartName="/word/${kind}1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`);
    const relationships = metadata["word/_rels/document.xml.rels"] ?? '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    metadata["word/_rels/document.xml.rels"] = relationships.replace("</Relationships>", `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}1.xml"/></Relationships>`);
    references += `<w:${kind}Reference xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" w:type="default" r:id="${kind}"/>`;
  }
  return references;
}
