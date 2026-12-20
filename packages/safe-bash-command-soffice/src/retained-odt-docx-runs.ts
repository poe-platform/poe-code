import { odtDocxHeading } from "./retained-odt-docx-headings.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { SofficeSnapshot } from "./retained-input.js";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtColors } from "./retained-odt-colors.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";

export interface OdtDocxRuns { readonly fonts: IntegerTable; readonly colors: IntegerTable; readonly families: IntegerTable }

/** Resolve run properties once; scope stacks and text offsets stay in caller storage. */
export async function retainOdtDocxRuns(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<OdtDocxRuns | undefined> {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const font = await retainOdtFonts(content, definitions, storage, signal);
  const paint = await retainOdtColors(content, definitions, storage, signal);
  const colors = new IntegerTable(storage), families = new IntegerTable(storage);
  let face: SofficeSnapshot | undefined, headingFace: SofficeSnapshot | undefined;
  const formats = new IntegerTable(storage), scopes = new IntegerTable(storage);
  let format = 0n, depth = 0, hasRuns = false;
  // Low bits: bold, italic, explicit upright; alignment: 8 super, 16 baseline, 24 sub.
  // Underline: 32 single, 64 explicit none; strike: 128 single, 256 explicit none.
  // Remaining bits: size in DOCX half-points.
  for (let at = 0; at < content.count; at++) {
    const token = await content.token(at), name = token.kind === "start-name" ? await content.name(token.range) : "";
    // Counted spaces inherit the current run even without adjacent lexical text.
    if (token.kind === "text" || token.kind === "start-name" && name === "s") {
      if (face) {
        await families.set(BigInt(token.range.start * 2), BigInt(face.position));
        await families.set(BigInt(token.range.start * 2 + 1), BigInt(face.size));
        hasRuns = true;
      }
      const color = await paint.get(BigInt(at));
      if (color) { await colors.set(BigInt(token.range.start), color); hasRuns = true; }
      if (format) { await formats.set(BigInt(token.range.start), format); hasRuns = true; }
    }
    if (token.kind === "start-name") {
      const first = at;
      while (++at < content.count && (await content.token(at)).kind !== "start-end") { /* Opening attributes. */ }
      if (at === content.count) break;
      const empty = (await content.token(at)).empty;
      if (!empty) {
        await scopes.set(BigInt(depth * 3), format);
        await scopes.set(BigInt(depth * 3 + 1), BigInt(face?.position ?? 0));
        await scopes.set(BigInt(depth++ * 3 + 2), BigInt(face?.size ?? 0));
      }
      const previousFormat = format, previousFace = face;
      if (name === "p" || name === "h" || name === "span" || name === "a") {
        const element = {name: token.range, first, open: at, end: at, body: {start: 0, length: 0}};
        const heading = name === "h" ? await odtDocxHeading(content, element) : undefined;
        if (heading && !headingFace) {
          const bytes = new TextEncoder().encode("Liberation Sans");
          headingFace = {position: await storage.append(bytes), size: bytes.length};
        }
        const resolved = await font(element, (name === "span" || name === "a") ? "text" : "paragraph", (name === "span" || name === "a") ? {face, strike: format & 128n ? true : format & 256n ? false : undefined, underline: name === "a" ? true : format & 32n ? true : format & 64n ? false : undefined, bold: Boolean(format & 1n), size: format >> 9n ? Number(format >> 9n) / 2 : undefined, textPosition: (format & 24n) === 24n ? {offset: -101, scale: 58} : format & 8n ? {offset: 101, scale: 58} : format & 16n ? {offset: 0, scale: 100} : undefined, italic: format & 2n ? true : format & 4n ? false : undefined} : heading ? {...heading, face: headingFace} : undefined);
        face = resolved.face;
        const size = resolved.size === undefined ? 0n : BigInt(Math.max(1, Math.round(resolved.size * 2)));
        format = (size << 9n) | (resolved.strike === true ? 128n : resolved.strike === false ? 256n : 0n) | (resolved.underline === true || resolved.underline === 1 ? 32n : resolved.underline === false ? 64n : 0n) | (resolved.bold ? 1n : 0n) | (resolved.italic === undefined ? 0n : resolved.italic ? 2n : 4n) |
          (resolved.textPosition?.offset === -101 && resolved.textPosition.scale === 58 ? 24n : resolved.textPosition?.offset === 101 && resolved.textPosition.scale === 58 ? 8n : resolved.textPosition?.offset === 0 ? 16n : 0n);
        if (name === "p" || name === "h") {
          if (face) {
            await families.set(BigInt(token.range.start * 2), BigInt(face.position));
            await families.set(BigInt(token.range.start * 2 + 1), BigInt(face.size));
            hasRuns = true;
          }
          if (format) { await formats.set(BigInt(token.range.start), format); hasRuns = true; }
        }
      }
      if (empty) { format = previousFormat; face = previousFace; }
    } else if (token.kind === "end-name" && depth) {
      format = await scopes.get(BigInt(--depth * 3)) ?? 0n;
      const size = Number(await scopes.get(BigInt(depth * 3 + 2)) ?? 0n);
      face = size ? {position: Number(await scopes.get(BigInt(depth * 3 + 1))), size} : undefined;
    }
  }
  return hasRuns ? {fonts: formats, colors, families} : undefined;
}
