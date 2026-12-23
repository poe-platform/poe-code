import type {XmlElement} from "@poe-code/safe-fs/xml";
function* elements(root: XmlElement, ...names: string[]): Generator<XmlElement> {
  const pending = [root];
  while (pending.length) {
    const node = pending.pop()!;
    if (names.includes(node.localName)) yield node;
    else pending.push(...[...node.children].reverse());
  }
}

/** Index named paragraph styles independently of outline levels. */
export function docxStyleReferences(root: XmlElement, styles: XmlElement | undefined) {
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  const names = new Map<string, string>();
  let defaultStyle: string | undefined;
  if (styles) for (const style of elements(styles, "style")) {
    if (attribute(style, "type") !== "paragraph") continue;
    const id = attribute(style, "styleId"), name = style.children.find(child => child.localName === "name");
    if (!id || !name) continue;
    const value = attribute(name, "val");
    if (value !== undefined) names.set(id.toLowerCase(), value.toLowerCase());
    if (["1", "true", "on"].includes(attribute(style, "default") ?? "")) defaultStyle = id;
  }
  const positions = new Map<XmlElement, number>(), matches = new Map<string, {position: number; text: string}[]>();
  for (const paragraph of elements(root, "p")) {
    const position = positions.size;
    positions.set(paragraph, position);
    const properties = paragraph.children.find(child => child.localName === "pPr"), style = properties?.children.find(child => child.localName === "pStyle");
    const id = style ? attribute(style, "val") : defaultStyle, name = id && names.get(id.toLowerCase());
    if (name === undefined) continue;
    let text = "";
    for (const run of elements(paragraph, "t", "tab", "br", "cr", "noBreakHyphen", "softHyphen"))
      text += run.localName === "t" ? run.text : run.localName === "tab" ? "\t" : run.localName === "noBreakHyphen" ? "‑" : run.localName === "softHyphen" ? "\u00ad" : "\n";
    const values = matches.get(name) ?? [];
    values.push({position, text}); matches.set(name, values);
  }
  return (paragraph: XmlElement, style: string): string => {
    const values = matches.get(style.toLowerCase()), position = positions.get(paragraph);
    if (!values?.length || position === undefined) return "Error: Reference source not found";
    let low = 0, high = values.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (values[middle]!.position <= position) low = middle + 1;
      else high = middle;
    }
    return values[Math.max(0, low - 1)]!.text;
  };
}
