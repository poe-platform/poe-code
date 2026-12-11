import type { XmlElement } from "@poe-code/safe-fs/xml";

/** DOCX page dimensions are twips; PDF's default user space is points. */
export function docxPageDimension(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  value = value.trim();
  if (!value || [...value].some(character => character < "0" || character > "9")) throw new Error("Invalid DOCX page dimension");
  const points = Number(value) / 20;
  if (!Number.isFinite(points) || points <= 0 || points > 14400) throw new Error("Invalid DOCX page dimension");
  return points;
}

/** Section properties follow their content; walk backwards to resolve each block. */
export function docxPageSizes(document: XmlElement) {
  const sizes = new Map<XmlElement, {width: number; height: number}>(), pending = [document];
  let size = {width: 612, height: 792};
  while (pending.length) {
    const block = pending.pop()!;
    const section = block.localName === "sectPr" ? block : block.localName === "p"
      ? block.children.find(child => child.localName === "pPr")?.children.find(child => child.localName === "sectPr") : undefined;
    if (section) {
      const setting = section.children.find(child => child.localName === "pgSz");
      const attribute = (name: string) => setting?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
      size = {width: docxPageDimension(attribute("w"), 612), height: docxPageDimension(attribute("h"), 792)};
    }
    if (block.localName === "p") sizes.set(block, size);
    else if (block.localName !== "sectPr") {
      if (block.localName === "tbl") sizes.set(block, size);
      pending.push(...block.children);
    }
  }
  return sizes;
}
