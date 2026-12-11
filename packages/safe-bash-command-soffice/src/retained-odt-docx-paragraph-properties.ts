import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtParagraphProperties } from "./retained-odt-paragraph-properties.js";

/** Keep resolved alignment and page breaks indexed by paragraph token offset in caller storage. */
export async function retainOdtDocxParagraphProperties(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const properties = await retainOdtParagraphProperties(content, definitions, storage, signal);
  const alignment = new IntegerTable(storage), breaks = new IntegerTable(storage);
  for await (const paragraph of content.elements(0, content.count, ["p", "h"], true)) {
    const {alignment: value, breakBefore} = await properties(paragraph);
    await alignment.set(BigInt(paragraph.name.start), value === "center" ? 1n : value === "right" ? 2n : 0n);
    await breaks.set(BigInt(paragraph.name.start), breakBefore ? 1n : 0n);
  }
  return {alignment, breaks};
}
