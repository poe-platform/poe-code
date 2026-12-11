import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtColors } from "./retained-odt-colors.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";

export interface OdtDocxRuns { readonly fonts: IntegerTable; readonly colors: IntegerTable }

/** Resolve run properties once; scope stacks and text offsets stay in caller storage. */
export async function retainOdtDocxRuns(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<OdtDocxRuns | undefined> {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const font = await retainOdtFonts(content, definitions, storage, signal);
  const paint = await retainOdtColors(content, definitions, storage, signal);
  const colors = new IntegerTable(storage);
  const formats = new IntegerTable(storage), scopes = new IntegerTable(storage);
  let format = 0n, depth = 0, hasRuns = false;
  // Low bits: bold, italic, explicit upright. Remaining bits: size in DOCX half-points.
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at);
    if (token.kind === "start-name") {
      const first = at, name = await content.name(token.range);
      while (++at < content.count && (await content.token(at)).kind !== "start-end") { /* Opening attributes. */ }
      if (at === content.count) break;
      if ((await content.token(at)).empty) continue;
      await scopes.set(BigInt(depth++), format);
      if (name === "p" || name === "h" || name === "span") {
        const element = {name: token.range, first, open: at, end: at, body: {start: 0, length: 0}};
        const resolved = await font(element, name === "span" ? "text" : "paragraph", name === "span" ? {bold: Boolean(format & 1n), size: format >> 3n ? Number(format >> 3n) / 2 : undefined, italic: format & 2n ? true : format & 4n ? false : undefined} : undefined);
        const size = resolved.size === undefined ? 0n : BigInt(Math.max(1, Math.round(resolved.size * 2)));
        format = (size << 3n) | (resolved.bold ? 1n : 0n) | (resolved.italic === undefined ? 0n : resolved.italic ? 2n : 4n);
      }
    } else if (token.kind === "end-name" && depth) format = await scopes.get(BigInt(--depth)) ?? 0n;
    else if (token.kind === "text") {
      const color = await paint.get(BigInt(at));
      if (color) { await colors.set(BigInt(token.range.start), color); hasRuns = true; }
      if (format) { await formats.set(BigInt(token.range.start), format); hasRuns = true; }
    }
  }
  return hasRuns ? {fonts: formats, colors} : undefined;
}
