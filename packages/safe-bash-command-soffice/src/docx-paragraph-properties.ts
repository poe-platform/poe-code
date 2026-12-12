import type { XmlElement } from "@poe-code/safe-fs/xml";

/** Resolve paragraph alignment, indentation, spacing and paragraph/section page breaks in one style walk. */
export function docxParagraphProperties(root: XmlElement | undefined, document: XmlElement) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
  const property = (node: XmlElement | undefined): boolean | undefined => {
    const before = child(child(node, "pPr"), "pageBreakBefore");
    return before ? [undefined, "1", "true", "on"].includes(attribute(before, "val")) : undefined;
  };
  const justification = (node: XmlElement | undefined) => {
    const element = child(child(node, "pPr"), "jc");
    return element ? attribute(element, "val") ?? "" : undefined;
  };
  const indentation = (node: XmlElement | undefined) => {
    const element = child(child(node, "pPr"), "ind");
    return [attribute(element, "left"), attribute(element, "firstLine"), attribute(element, "hanging"), attribute(element, "end") ?? attribute(element, "right")];
  };
  const spacing = (node: XmlElement | undefined) => {
    const element = child(child(node, "pPr"), "spacing");
    const values = ["before", "after", "line", "lineRule"].map(name => attribute(element, name));
    // An explicit auto rule without a value resets inherited spacing to single.
    if (values[3] === "auto") values[2] ??= "240";
    return values;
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
  const defaultAlignment = justification(child(child(root, "docDefaults"), "pPrDefault"));
  const defaultIndent = indentation(child(child(root, "docDefaults"), "pPrDefault"));
  const defaultSpacing = spacing(child(child(root, "docDefaults"), "pPrDefault"));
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
  return (paragraph: XmlElement): {pageBreakBefore: boolean; alignment: "center" | "right" | "both" | undefined; indent: (string | undefined)[] | undefined; spacing: (string | undefined)[]} => {
    let enabled = property(paragraph);
    let alignment = justification(paragraph);
    const indent = indentation(paragraph);
    const spaces = spacing(paragraph);
    let style = definitions.get(attribute(child(child(paragraph, "pPr"), "pStyle"), "val") ?? "") ?? defaultStyle;
    for (let visited = 0; style; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      enabled ??= property(style);
      alignment ??= justification(style);
      const inherited = indentation(style);
      for (let index = 0; index < indent.length; index++) indent[index] ??= inherited[index];
      const inheritedSpacing = spacing(style);
      for (let index = 0; index < spaces.length; index++) spaces[index] ??= inheritedSpacing[index];
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    alignment ??= defaultAlignment;
    for (let index = 0; index < indent.length; index++) indent[index] ??= defaultIndent[index];
    for (let index = 0; index < spaces.length; index++) spaces[index] ??= defaultSpacing[index];
    return {
      spacing: spaces,
      pageBreakBefore: sectionBreaks.has(paragraph) || (paragraph.localName === "p" && (enabled ?? defaults ?? false)),
      indent: indent.some(value => value !== undefined) ? indent : undefined,
      alignment: alignment === "center" || alignment === "right" || alignment === "both" ? alignment : undefined
    };
  };
}
