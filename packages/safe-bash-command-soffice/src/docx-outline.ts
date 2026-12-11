import type { XmlElement } from "@poe-code/safe-fs/xml";

/** Synchronous counterpart of retained Word outline-level resolution. */
export function docxOutline(root: XmlElement | undefined) {
  const child = (node: XmlElement | undefined, name: string) => node?.children.find(entry => entry.localName === name);
  const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(entry => entry.localName === name && entry.namespace !== "http://www.w3.org/2000/xmlns/")?.value;
  const property = (node: XmlElement | undefined) => {
    const raw = attribute(child(child(node, "pPr"), "outlineLvl"), "val"), level = Number(raw);
    return raw !== undefined && raw.trim() !== "" && Number.isInteger(level) && level >= 0 && level <= 9 ? level : undefined;
  };
  const namedLevel = (name: string | undefined) => {
    const normalized = name?.toLowerCase().split(" ").join("");
    if (normalized?.length === 8 && normalized.startsWith("heading")) {
      const level = Number(normalized[7]);
      if (level >= 1 && level <= 9) return level - 1;
    }
    return undefined;
  };
  const definitions = new Map<string, XmlElement>();
  let defaultStyle: XmlElement | undefined;
  for (const style of root?.children ?? []) {
    if (style.localName !== "style" || attribute(style, "type") && attribute(style, "type") !== "paragraph") continue;
    const id = attribute(style, "styleId");
    if (id === undefined) continue;
    definitions.set(id, style);
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) defaultStyle = style;
  }
  return (paragraph: XmlElement): number | undefined => {
    let level = property(paragraph);
    const id = attribute(child(child(paragraph, "pPr"), "pStyle"), "val");
    let fallback = namedLevel(id), style = definitions.get(id ?? "") ?? defaultStyle;
    for (let visited = 0; style && level === undefined; visited++) {
      if (visited >= definitions.size) throw new Error("Invalid DOCX style inheritance cycle");
      level = property(style);
      fallback ??= namedLevel(attribute(style, "styleId")) ?? namedLevel(attribute(child(style, "name"), "val"));
      style = definitions.get(attribute(child(style, "basedOn"), "val") ?? "");
    }
    level ??= fallback;
    return level !== undefined && level < 9 ? level + 1 : undefined;
  };
}
