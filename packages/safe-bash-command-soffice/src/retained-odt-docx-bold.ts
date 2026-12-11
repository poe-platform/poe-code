import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";

/** Resolve run weight once; both the scope stack and text offsets stay in caller storage. */
export async function retainOdtDocxBold(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<IntegerTable | undefined> {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const font = await retainOdtFonts(content, definitions, storage, signal);
  const weights = new IntegerTable(storage), scopes = new IntegerTable(storage);
  let bold = false, depth = 0, hasBold = false;
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at);
    if (token.kind === "start-name") {
      const first = at, name = await content.name(token.range);
      while (++at < content.count && (await content.token(at)).kind !== "start-end") { /* Opening attributes. */ }
      if (at === content.count) break;
      if ((await content.token(at)).empty) continue;
      await scopes.set(BigInt(depth++), BigInt(Number(bold)));
      if (name === "p" || name === "h" || name === "span") {
        const element = {name: token.range, first, open: at, end: at, body: {start: 0, length: 0}};
        bold = (await font(element, name === "span" ? "text" : "paragraph", name === "span" ? {bold, size: undefined, italic: undefined} : undefined)).bold ?? false;
      }
    } else if (token.kind === "end-name" && depth) bold = await scopes.get(BigInt(--depth)) === 1n;
    else if (token.kind === "text" && bold) { await weights.set(BigInt(token.range.start), 1n); hasBold = true; }
  }
  return hasBold ? weights : undefined;
}
