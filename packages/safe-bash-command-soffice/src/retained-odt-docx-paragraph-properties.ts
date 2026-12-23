import { retainOdtCellFills } from "./retained-odt-cell-fills.js";
import { odtDocxHeading } from "./retained-odt-docx-headings.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { retainOdtTabs } from "./retained-odt-tabs.js";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtParagraphProperties } from "./retained-odt-paragraph-properties.js";
import { retainOdtSpacing, odtExportLineSpacing } from "./retained-odt-spacing.js";
import { retainOdtFonts } from "./retained-odt-fonts.js";

/** Keep resolved paragraph properties indexed by token offset in caller storage. */
export async function retainOdtDocxParagraphProperties(xml: RetainedXml, styles: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal, tabsRelativeToIndent = true) {
  const content = new OfficeXml(xml, storage, signal), definitions = styles ? new OfficeXml(styles, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const cellFills = await retainOdtCellFills(content, definitions, storage, signal);
  const properties = await retainOdtParagraphProperties(content, definitions, storage, signal);
  const spacing = await retainOdtSpacing(content, definitions, storage, signal);
  const fonts = await retainOdtFonts(content, definitions, storage, signal);
  const tabs = await retainOdtTabs(content, definitions, storage, signal);
  const borderPositions = new IntegerTable(storage), borderSizes = new IntegerTable(storage);
  const tabPositions = new IntegerTable(storage), tabSizes = new IntegerTable(storage);
  const textAlignment = new IntegerTable(storage), alignment = new IntegerTable(storage), breaks = new IntegerTable(storage), backgrounds = new IntegerTable(storage);
  const hyphenation = new IntegerTable(storage);
  const ordinary = new IntegerTable(storage), snapToGrid = new IntegerTable(storage);
  for await (const paragraph of content.elements(0, content.count, ["p", "h", "table", "list"], true)) {
    if (await content.name(paragraph.name) === "p") await ordinary.set(BigInt(paragraph.name.start), 1n);
  }
  const keepNext = new IntegerTable(storage), keepLines = new IntegerTable(storage), widowControl = new IntegerTable(storage), left = new IntegerTable(storage), right = new IntegerTable(storage);
  const before = new IntegerTable(storage), after = new IntegerTable(storage), firstLine = new IntegerTable(storage), line = new IntegerTable(storage);
  for await (const paragraph of content.elements(0, content.count, ["p", "h"], true, true)) {
    const {hyphenate, alignment: value, textAlignment: vertical, snapToGrid: snap, box, background, breakBefore, breakAfter, indent, keepNext: keep, keepLines: together, widowControl: widow} = await properties(paragraph);
    let borders = "";
    for (const edge of ["top", "left", "bottom", "right"] as const) {
      const border = box.borders[edge];
      if (border === undefined) continue;
      borders += border ? `<w:${edge} w:val="${border.style ?? "single"}" w:sz="${Math.round(border.width * 8)}" w:space="${Math.round(box.padding[edge] ?? 0)}" w:color="${border.color.toUpperCase()}"/>` : `<w:${edge} w:val="nil"/>`;
    }
    if (borders) {
      const bytes = new TextEncoder().encode(`<w:pBdr>${borders}</w:pBdr>`);
      await borderPositions.set(BigInt(paragraph.name.start), BigInt(await storage.append(bytes)));
      await borderSizes.set(BigInt(paragraph.name.start), BigInt(bytes.length));
    }
    if (background !== undefined) await backgrounds.set(BigInt(paragraph.name.start), BigInt(`0x${background}`) + 1n);
    // IntegerTable is unsigned; retain the sign in the low bit.
    for (const [table, value] of [[left, indent.left], [right, indent.right], [firstLine, indent.firstLine]] as const) {
      const twips = BigInt(Math.round(value * 20));
      await table.set(BigInt(paragraph.name.start), twips < 0n ? -twips * 2n - 1n : twips * 2n);
    }
    await hyphenation.set(BigInt(paragraph.name.start), hyphenate ? 1n : 0n);
    await snapToGrid.set(BigInt(paragraph.name.start), snap ? 1n : 0n);
    await textAlignment.set(BigInt(paragraph.name.start), vertical);
    await alignment.set(BigInt(paragraph.name.start), value === "center" ? 1n : value === "right" ? 2n : value === "both" ? 3n : value === "distribute" ? 4n : 0n);
    await breaks.set(BigInt(paragraph.name.start), (breakBefore ? 1n : 0n) | (breakAfter ? 2n : 0n));
    const stops = await tabs.stops(paragraph, undefined, false, tabsRelativeToIndent ? indent.left : 0);
    if (stops.length) {
      const bytes = new TextEncoder().encode(`<w:tabs>${stops.map(stop => `<w:tab w:val="${stop.alignment}" w:pos="${Math.round(stop.position * 20)}"${stop.leader ? ` w:leader="${stop.leader}"` : ""}/>`).join("")}</w:tabs>`);
      await tabPositions.set(BigInt(paragraph.name.start), BigInt(await storage.append(bytes)));
      await tabSizes.set(BigInt(paragraph.name.start), BigInt(bytes.length));
    }
    const heading = await odtDocxHeading(content, paragraph);
    if (heading || keep !== undefined) await keepNext.set(BigInt(paragraph.name.start), heading || keep ? 1n : 0n);
    if (together !== undefined) await keepLines.set(BigInt(paragraph.name.start), together ? 1n : 0n);
    if (widow !== undefined) await widowControl.set(BigInt(paragraph.name.start), widow ? 1n : 0n);
    const resolvedSpacing = await spacing(paragraph);
    const margins = heading ?? resolvedSpacing;
    const font = resolvedSpacing.lineSpacing?.rule === "leading" ? await fonts(paragraph, "paragraph") : undefined;
    const sourceFontFamily = font?.face ? new TextDecoder().decode(await storage.read(font.face.position, font.face.size)) : undefined;
    const lineSpacing = odtExportLineSpacing(resolvedSpacing.lineSpacing, font ? {...font, sourceFontFamily} : undefined);
    if (lineSpacing) {
      // Keep the spacing rule in the low two bits of the unsigned table value.
      const value = lineSpacing.line;
      await line.set(BigInt(paragraph.name.start), BigInt(value) * 4n + (lineSpacing.rule === "atLeast" ? 2n : lineSpacing.rule === "exact" ? 1n : 0n));
    }
    if (margins.before !== undefined) await before.set(BigInt(paragraph.name.start), BigInt(Math.round(margins.before * 20)));
    if (margins.after !== undefined) await after.set(BigInt(paragraph.name.start), BigInt(Math.round(margins.after * 20)));
  }
  return {hyphenation, cellFills, ordinary, snapToGrid, textAlignment, alignment, breaks, backgrounds, before, after, line, left, right, firstLine, keepNext, keepLines, widowControl, tabPositions, tabSizes, borderPositions, borderSizes, defaultTabDistance: tabs.defaultDistance};
}
