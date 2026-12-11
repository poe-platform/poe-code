import type { XmlElement } from "@poe-code/safe-fs/xml";

/** Synchronous counterpart of retained paragraph and section page-break resolution. */
export function docxPageBreaks(root: XmlElement | undefined, document: XmlElement) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
  const property = (node: XmlElement | undefined): boolean | undefined => {
    const before = child(child(node, "pPr"), "pageBreakBefore");
    return before ? [undefined, "1", "true", "on"].includes(attribute(before, "val")) : undefined;
  };
  const definitions = new Map<string, XmlElement>();
  let defaultStyle: XmlElement | undefined;
  for (const style of root?.children ?? []) {
    if (style.localName !== "style" || attribute(style, "type") !== "paragraph") continue;
    const id = attribute(style, "styleId");
    if (id === undefined) continue;
    definitions.set(id, style);
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) defaultStyle = style;
  }
  const defaults = property(child(child(root, "docDefaults"), "pPrDefault"));
  const sectionBreaks = new Set<XmlElement>(), pending = [document];
  let sectionStart: XmlElement | undefined, afterSection = false;
  while (pending.length) {
    const block = pending.pop()!;
    if (!["p", "tbl", "sectPr"].includes(block.localName)) { pending.push(...[...block.children].reverse()); continue; }
    if (afterSection && block.localName !== "sectPr") { sectionStart = block; afterSection = false; }
    const section = block.localName === "sectPr" ? block : block.localName === "p" ? child(child(block, "pPr"), "sectPr") : undefined;
    if (!section) continue;
    const type = attribute(child(section, "type"), "val");
    if (sectionStart && (type === undefined || type === "nextPage")) sectionBreaks.add(sectionStart);
    sectionStart = undefined; afterSection = true;
  }
  return (paragraph: XmlElement): boolean => {
    let enabled = property(paragraph);
    let style = definitions.get(attribute(child(child(paragraph, "pPr"), "pStyle"), "val") ?? "") ?? defaultStyle;
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      enabled ??= property(style);
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    return sectionBreaks.has(paragraph) || (paragraph.localName === "p" && (enabled ?? defaults ?? false));
  };
}
