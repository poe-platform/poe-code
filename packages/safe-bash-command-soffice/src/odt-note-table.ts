import type {OfficeElement, OfficeXml} from "./retained-office-xml.js";

/** Writer stores note tables in an automatic-height inline frame. A paragraph
 * containing only that frame can use the normal table layout directly. */
export async function odtNoteTable(xml: OfficeXml, paragraph: OfficeElement): Promise<OfficeElement | undefined> {
  if (await xml.name(paragraph.name) !== "p") return;
  let parent = paragraph;
  for (const name of ["frame", "text-box", "table"]) {
    let child: OfficeElement | undefined;
    for (let index = parent.open + 1; index < parent.end; index++) {
      const token = await xml.token(index);
      if (token.kind === "text") {
        for await (const bytes of xml.xml.value(token.range, false))
          if (bytes.some(byte => ![9, 10, 13, 32].includes(byte))) return;
      } else if (token.kind === "start-name") {
        if (child || await xml.name(token.range) !== name) return;
        child = (await xml.elements(index, parent.end, [name], true).next()).value;
        if (!child) return;
        index = child.end;
      }
    }
    if (!child) return;
    if (name === "frame") {
      const anchor = await xml.attribute(child, "anchor-type");
      if (!anchor || anchor.length > 16 || await xml.attribute(child, "height")) return;
      let value = "";
      for await (const bytes of xml.xml.value(anchor, true)) value += new TextDecoder().decode(bytes);
      if (value !== "as-char") return;
    }
    parent = child;
  }
  return parent;
}
