import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import {OfficeXml, SpanMap, type OfficeElement} from "./retained-office-xml.js";
import {retainXmlText} from "./retained-xml-text.js";

export const odtDocxRubyAlignments = ["center", "left", "right", "distributeSpace", "distributeLetter"] as const;

/** Ruby style names and inheritance stay in the caller's bounded storage. */
export async function retainOdtDocxRuby(content: OfficeXml, definitions: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<IntegerTable | undefined> {
  const styles = new SpanMap(storage, signal), alignments = new IntegerTable(storage);
  let count = 0, found = false;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 32) return "";
    let text = "";
    for await (const bytes of owner.xml.value(range, true)) text += new TextDecoder().decode(bytes);
    return text;
  };
  for (const owner of [definitions, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style"], true)) {
      if (await value(owner, style, "family") !== "ruby") continue;
      const name = await key(owner, style, "name");
      if (name) {
        await styles.set(name, {position: style.first + (owner === definitions ? content.count : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  for await (const ruby of content.elements(0, content.count, ["ruby"], true)) {
    let name = await key(content, ruby, "style-name"), alignment = -1;
    for (let visited = 0; name && alignment < 0; visited++) {
      signal.throwIfAborted();
      const record = await styles.get(name);
      if (!record) break;
      if (visited >= count) throw new Error("Invalid ODT ruby style inheritance cycle");
      const owner = record.position >= content.count ? definitions! : content;
      const first = record.position - (owner === definitions ? content.count : 0);
      name = undefined;
      for await (const style of owner.elements(first, first + record.size, ["style"], true)) {
        for await (const properties of owner.elements(style.open + 1, style.end, ["ruby-properties"], true)) {
          const align = await value(owner, properties, "ruby-align");
          alignment = ["center", "left", "right", "distribute-space", "distribute-letter"].indexOf(align);
        }
        if (alignment < 0) name = await key(owner, style, "parent-style-name");
      }
    }
    await alignments.set(BigInt(ruby.name.start), BigInt(Math.max(0, alignment)));
    found = true;
  }
  return found ? alignments : undefined;
}
