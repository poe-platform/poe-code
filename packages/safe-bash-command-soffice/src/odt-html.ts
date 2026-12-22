import {formatNoteCounter} from "./docx-footnotes.js";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import type {DocBlock} from "./html.js";

/** The synchronous HTML route uses the same ordered note spans as DOCX. */
export function odtHtmlBlocks(source: string): DocBlock[] | undefined {
  const blocks: DocBlock[] = [];
  const numbers = {footnote: 0, endnote: 0};
  const inline = (element: XmlElement, inNote = false): {text: string; styles: NonNullable<DocBlock["styles"]>} => {
    let text = "";
    const styles: NonNullable<DocBlock["styles"]> = [];
    const visit = (node: XmlElement) => {
      if (node.localName === "note") {
        if (inNote) throw new Error("Unsupported nested ODT note");
        const kind = node.attributes.find(attr => attr.localName === "note-class")?.value;
        if (kind === "footnote" || kind === "endnote") {
          const current = ++numbers[kind], label = formatNoteCounter(current, kind === "endnote" ? "lowerRoman" : "decimal");
          const body = node.children.find(child => child.localName === "note-body");
          const paragraphs = body ? [...body.children].filter(child => child.localName === "p" || child.localName === "h").map(child => inline(child, true).text) : [];
          styles.push({start: text.length, end: text.length + label.length, bold: false, italic: false, htmlNote: {kind, number: current, paragraphs: paragraphs.length ? paragraphs : [""]}});
          text += label;
          return;
        }
      }
      if (node.localName === "s") {
        const count = Number(node.attributes.find(attr => attr.localName === "c")?.value ?? 1);
        if (!Number.isSafeInteger(count) || count < 1 || count > 16384) throw new Error("ODF space count exceeds limit");
        text += " ".repeat(count);
      } else if (node.localName === "tab") text += "\t";
      else if (node.localName === "line-break") text += "\n";
      else for (const part of node.content) {
        if (part.kind === "element") visit(part);
        else if (part.kind === "text" || part.kind === "cdata") text += part.text;
      }
    };
    visit(element);
    return {text, styles};
  };
  const visit = (element: XmlElement) => {
    if (element.localName === "p" || element.localName === "h") {
      blocks.push({kind: element.localName === "h" ? "heading" : "paragraph", ...inline(element)});
    } else if (element.localName === "table") {
      const rows: string[][] = [], cellStyles: NonNullable<DocBlock["cellStyles"]> = [];
      const row = (node: XmlElement) => {
        if (node.localName === "table-row") {
          const cells = node.children.filter(child => child.localName === "table-cell").map(child => inline(child));
          rows.push(cells.map(cell => cell.text)); cellStyles.push(cells.map(cell => cell.styles));
        } else for (const child of node.children) row(child);
      };
      row(element);
      blocks.push({kind: "table", rows, cellStyles});
    } else for (const child of element.children) visit(child);
  };
  visit(parseXml(source));
  return numbers.footnote || numbers.endnote ? blocks : undefined;
}
