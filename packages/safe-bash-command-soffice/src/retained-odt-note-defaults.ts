import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Writer shares automatic paragraph attribute sets, including their last applied parent.
 * A set also used by a body paragraph can therefore lose the Footnote hanging indent.
 * See SwContentNode::SetAttr(RES_AUTO_STYLE), sw/source/core/docnode/node.cxx,
 * LibreOffice/core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
 */
export async function retainOdtNoteDefaults(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const names = new SpanMap(storage, signal), identities = new SpanMap(storage, signal);
  const parents = new IntegerTable(storage);
  let count = 0;
  for (const owner of [styles, content]) if (owner) {
    for await (const automatic of owner.elements(0, owner.count, ["automatic-styles"])) {
      for await (const style of owner.elements(automatic.open + 1, automatic.end, ["style"], true)) {
        const family = await owner.attribute(style, "family");
        if (!family) continue;
        const familyText = await retainXmlText(storage, owner.xml.value(family, true), signal, false);
        if (familyText.size !== 9 || new TextDecoder().decode(await storage.read(familyText.position, familyText.size)) !== "paragraph") continue;
        const name = await owner.attribute(style, "name");
        if (!name) continue;
        const values: string[] = [];
        let bytes = 0;
        const parent = await owner.attribute(style, "parent-style-name");
        const value = async (range: {start: number; length: number}) => {
          bytes += range.length;
          if (bytes > 65536) throw new Error("Unsupported ODT automatic paragraph style: properties too large");
          const span = await retainXmlText(storage, owner.xml.value(range, true), signal, false);
          return new TextDecoder().decode(await storage.read(span.position, span.size));
        };
        if (parent) values.push(JSON.stringify(["parent", await value(parent)]));
        for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties", "text-properties"], true)) {
          const kind = await owner.name(properties.name);
          let attribute = "";
          for (let at = properties.first + 1; at < properties.open; at++) {
            const token = await owner.token(at);
            if (token.kind === "attribute-name") { bytes += token.range.length; attribute = await owner.name(token.range); }
            else if (token.kind === "attribute-value") values.push(JSON.stringify([kind, attribute, await value(token.range)]));
          }
        }
        const encoded = new TextEncoder().encode(JSON.stringify(values.sort()));
        const signature = {position: await storage.append(encoded), size: encoded.length};
        let identity = await identities.get(signature);
        if (!identity) { identity = {position: count++, size: 0}; await identities.set(signature, identity); }
        await names.set(await retainXmlText(storage, owner.xml.value(name, true), signal, false), identity);
      }
    }
  }
  let noteDepth = 0;
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at);
    if (token.kind !== "start-name" && token.kind !== "end-name") continue;
    const name = await content.name(token.range);
    if (name === "note") {
      if (token.kind === "end-name") noteDepth--;
      else for await (const note of content.elements(at, content.count, ["note"], true, true)) {
        if (!(await content.token(note.open)).empty) noteDepth++;
        break;
      }
    }
    if (token.kind !== "start-name" || name !== "p" && name !== "h") continue;
    for await (const paragraph of content.elements(at, content.count, [name], true)) {
      const style = await content.attribute(paragraph, "style-name");
      const identity = style && await names.get(await retainXmlText(storage, content.xml.value(style, true), signal, false));
      if (identity) {
        const previous = await parents.get(BigInt(identity.position));
        // Paragraph attributes are applied at the closing tag, after nested notes.
        if (previous === undefined || Number(previous / 2n) <= paragraph.end)
          await parents.set(BigInt(identity.position), BigInt(paragraph.end * 2 + (noteDepth ? 1 : 0)));
      }
      break;
    }
  }
  return async (name: {position: number; size: number}) => {
    const identity = await names.get(name);
    return identity ? (await parents.get(BigInt(identity.position)) ?? 1n) % 2n === 1n : false;
  };
}
