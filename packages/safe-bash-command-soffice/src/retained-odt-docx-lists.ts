import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtLists } from "./retained-odt-lists.js";
import type { OdtDocxParts } from "./retained-odt-docx-parts.js";

/** Resolve editable list references by paragraph offset in caller storage. */
export async function retainOdtDocxLists(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal, parts: OdtDocxParts): Promise<IntegerTable> {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const walk = await retainOdtLists(content, definitions, storage, signal), paragraphs = new IntegerTable(storage);
  for await (const paragraph of walk(0, content.count)) {
    if ((!paragraph.list?.bullet && !paragraph.list?.numbering) || !["p", "h"].includes(await content.name(paragraph.name))) continue;
    const id = await parts.list(paragraph.list);
    await paragraphs.set(BigInt(paragraph.name.start), BigInt(id * 9 + (paragraph.list.bullet?.level ?? 0)));
  }
  return paragraphs;
}
