import { escapeHtmlText } from "./html-escape.js";

/** Writer imports these paired anchors as editable notes of the named kind. */
export function htmlNoteAnchor(kind: "footnote" | "endnote", number: number, label: string, symbol = false): string {
  const prefix = `sd${kind}`, id = `${prefix}${number}`, text = escapeHtmlText(label);
  return symbol
    ? `<a class="${prefix}sym" name="${id}sym" href="#${id}anc">${text}</a>`
    : `<a class="${prefix}anc" name="${id}anc" href="#${id}sym"><sup>${text}</sup></a>`;
}
