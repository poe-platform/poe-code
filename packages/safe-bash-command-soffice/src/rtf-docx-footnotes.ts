import type {RtfTextStep} from "./rtf-text.js";

export const footnotesPrefix = '<?xml version="1.0" encoding="UTF-8"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">';

export function rtfDocxFootnote(step: Extract<RtfTextStep, {kind: "footnote-start" | "footnote-text" | "footnote-paragraph" | "footnote-end"}>): string {
  if (step.kind === "footnote-start") return `<w:footnote w:id="${step.id}"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve">`;
  if (step.kind === "footnote-end") return "</w:t></w:r></w:p></w:footnote>";
  if (step.kind === "footnote-paragraph") return '</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">';
  return step.value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">');
}

export function docxFootnotesMetadata(metadata: Record<string, string>): void {
  metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>');
  metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>')
    .replace("</Relationships>", '<Relationship Id="footnotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>');
}
