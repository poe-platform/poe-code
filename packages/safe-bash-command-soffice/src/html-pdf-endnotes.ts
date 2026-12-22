import type {DocBlock} from "./html.js";

/** Retain the separate note story for the existing endnote paragraph renderer. */
export function htmlPdfEndnote(blocks: readonly DocBlock[], label: string): DocBlock[] {
  // Writer's Endnote page style has 2cm margins, independent of its HTML body page.
  const pageSize = {width: 612, height: 792,
    margins: {left: 1134 / 20, right: 1134 / 20, top: 1134 / 20, bottom: 1134 / 20, header: 0, footer: 0}};
  return (blocks.length ? blocks : [{kind: "paragraph", text: ""} as DocBlock]).map((block, index) => {
    const prefix = index === 0 ? label : "";
    return {...block, pageSize, endnoteSeparator: 0,
      text: prefix + (block.text ?? ""),
      styles: [
        ...(prefix ? [{start: 0, end: prefix.length, bold: false, italic: false, size: 12, fontFamily: "Times-Roman" as const, noteLabel: true}] : []),
        ...(block.styles ?? []).map(style => ({...style, start: style.start + prefix.length, end: style.end + prefix.length}))
      ]};
  });
}
