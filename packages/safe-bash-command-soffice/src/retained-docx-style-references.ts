import {IntegerTable, type PagedStorage} from "@poe-code/safe-fs/storage";
import type {XmlRange} from "@poe-code/office-xml";
import {DocxBodyFields, docxStyleReferenceInstruction} from "./docx-body-fields.js";
import {OfficeXml, SpanMap} from "./retained-office-xml.js";
import {retainLower} from "./retained-lower.js";
import type {SofficeSnapshot} from "./retained-input.js";

/** Body STYLEREF searches preceding paragraphs first, then following paragraphs. */
export async function retainDocxStyleReferences(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<IntegerTable> {
  const names = new SpanMap(storage, signal), first = new SpanMap(storage, signal), previous = new SpanMap(storage, signal);
  const values = new IntegerTable(storage), pending = new IntegerTable(storage);
  const encoder = new TextEncoder();
  const literal = async (text: string): Promise<SofficeSnapshot> => {
    const bytes = encoder.encode(text);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  const small = async (owner: OfficeXml, range: XmlRange | undefined, attribute = true) => {
    if (!range || range.length > 1536) return "";
    const decoder = new TextDecoder(); let result = "";
    for await (const bytes of owner.xml.value(range, attribute)) result += decoder.decode(bytes, {stream: true});
    return result + decoder.decode();
  };
  const key = (owner: OfficeXml, range: XmlRange) => retainLower(storage, owner.xml.value(range, true), signal);
  let defaultStyle: SofficeSnapshot | undefined;
  if (styles) for await (const style of styles.elements(0, styles.count, ["style"])) {
    if (await small(styles, await styles.attribute(style, "type")) !== "paragraph") continue;
    const id = await styles.attribute(style, "styleId");
    if (!id) continue;
    const styleId = await key(styles, id);
    for await (const name of styles.elements(style.open + 1, style.end, ["name"], true)) {
      const value = await styles.attribute(name, "val");
      if (value) await names.set(styleId, await key(styles, value));
    }
    if (["1", "true", "on"].includes(await small(styles, await styles.attribute(style, "default")))) defaultStyle = styleId;
  }
  let count = 0;
  for await (const paragraph of xml.elements(0, xml.count, ["p"])) {
    signal.throwIfAborted();
    let styleId = defaultStyle;
    for await (const properties of xml.elements(paragraph.open + 1, paragraph.end, ["pPr"]))
      for await (const style of xml.elements(properties.open + 1, properties.end, ["pStyle"], true)) {
        const id = await xml.attribute(style, "val");
        if (id) styleId = await key(xml, id);
      }
    const name = styleId && await names.get(styleId);
    if (name) {
      const position = storage.allocate(0); let size = 0;
      for await (const run of xml.elements(paragraph.open + 1, paragraph.end, ["t", "tab", "br", "cr", "noBreakHyphen", "softHyphen"], true)) {
        const kind = await xml.name(run.name);
        if (kind === "t") {
          for await (const bytes of xml.xml.value(run.body)) {signal.throwIfAborted(); await storage.append(bytes); size += bytes.length;}
        } else {
          const bytes = encoder.encode(kind === "tab" ? "\t" : kind === "noBreakHyphen" ? "‑" : kind === "softHyphen" ? "\u00ad" : "\n");
          await storage.append(bytes); size += bytes.length;
        }
      }
      const text = {position, size};
      if (!await first.get(name)) await first.set(name, text);
      await previous.set(name, text);
    }
    const fields = new DocxBodyFields();
    for await (const run of xml.elements(paragraph.open + 1, paragraph.end, ["fldSimple", "fldChar", "instrText"], true)) {
      const kind = await xml.name(run.name);
      if (kind === "instrText") {fields.addInstruction(await small(xml, run.body, false)); continue;}
      let style: string | undefined, id = run.first;
      if (kind === "fldSimple") style = docxStyleReferenceInstruction(await small(xml, await xml.attribute(run, "instr")));
      else {
        const marker = await small(xml, await xml.attribute(run, "fldCharType"));
        fields.marker(marker, run.first);
        if (marker === "separate" && fields.document?.name === "style-ref") {style = fields.document.style; id = fields.document.id;}
      }
      if (style === undefined) continue;
      const target = await literal(style.toLowerCase()), found = await previous.get(target);
      if (found) {
        await values.set(BigInt(id * 2), BigInt(found.position));
        await values.set(BigInt(id * 2 + 1), BigInt(found.size));
      } else {
        for (const [offset, value] of [id, target.position, target.size].entries()) await pending.set(BigInt(count * 3 + offset), BigInt(value));
        count++;
      }
    }
  }
  const missing = count ? await literal("Error: Reference source not found") : undefined;
  for (let index = 0; index < count; index++) {
    signal.throwIfAborted();
    const id = (await pending.get(BigInt(index * 3)))!;
    const target = {position: Number(await pending.get(BigInt(index * 3 + 1))), size: Number(await pending.get(BigInt(index * 3 + 2)))};
    const found = await first.get(target) ?? missing!;
    await values.set(id * 2n, BigInt(found.position));
    await values.set(id * 2n + 1n, BigInt(found.size));
  }
  return values;
}
