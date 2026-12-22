import type {RtfTextStep} from "./rtf-text.js";

export function docxNotesPrefix(kind: "footnote" | "endnote"): string {
  return `<?xml version="1.0" encoding="UTF-8"?><w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`;
}

export function rtfDocxNote(step: Extract<RtfTextStep, {kind: "footnote-start" | "footnote-text" | "footnote-paragraph" | "footnote-end"}>, kind: "footnote" | "endnote"): string {
  if (step.kind === "footnote-start") return `<w:${kind} w:id="${step.id}"><w:p><w:r><w:${kind}Ref/></w:r><w:r><w:t xml:space="preserve">`;
  if (step.kind === "footnote-end") return `</w:t></w:r></w:p></w:${kind}>`;
  if (step.kind === "footnote-text") return step.value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">').replaceAll("\t", '</w:t><w:tab/><w:t xml:space="preserve">');
  return '</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">';
}

export function docxNotesMetadata(metadata: Record<string, string>, kind: "footnote" | "endnote"): void {
  metadata["[Content_Types].xml"] = metadata["[Content_Types].xml"]!.replace("</Types>", `<Override PartName="/word/${kind}s.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml"/></Types>`);
  metadata["word/_rels/document.xml.rels"] = (metadata["word/_rels/document.xml.rels"] ?? '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>')
    .replace("</Relationships>", `<Relationship Id="${kind}s" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`);
}
