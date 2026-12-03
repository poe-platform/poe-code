import type { XlsxHtmlColumns } from "./xlsx-html-columns.js";
import { xlsxHtmlDigitWidth } from "./xlsx-html-columns.js";
import { xlsxHtmlMerge } from "./xlsx-html-merges.js";
import { xlsxHtmlFont, xlsxHtmlFontColor, xlsxHtmlFill, xlsxHtmlAlignment, xlsxHtmlBorder } from "./xlsx-html-font.js";
import { decodeXlsxString } from "@poe-code/spreadsheet-engine/codecs/xlsx-strings";
import { calculateMissingXlsxFormulas } from "./xlsx-formulas.js";
import type { CellValue, Range } from "@poe-code/spreadsheet-engine";
import { yieldTurn } from "safe-bash-contracts/yield";
import { resolvePath } from "@poe-code/safe-fs/core";
import { xlsxDisplayText } from "./xlsx-dates.js";
import { RetainedSpans } from "./retained-spans.js";
import type { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { createZipCodec } from "@poe-code/office-package/zip";
import { openRetainedXmlDocument, resolveOfficeResources, type RetainedXmlDocument, type RetainedXmlNode } from "@poe-code/office-xml";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";


async function shortText(source: AsyncIterable<Uint8Array>): Promise<string> {
  const decoder = new TextDecoder(); let text = "", size = 0;
  for await (const bytes of source) {
    size += bytes.length;
    if (size > 16) return "";
    text += decoder.decode(bytes, { stream: true });
  }
  return text + decoder.decode();
}

async function elementName(xml: RetainedXmlDocument, node: RetainedXmlNode, relationships = false): Promise<string> {
  if (node.kind !== "element") return "";
  // Keep namespace-free legacy inputs; qualified names must belong to the part's schema.
  let namespace = "";
  for await (const bytes of xml.namespace(node)) {
    if (namespace.length + bytes.length > 128) return "";
    namespace += new TextDecoder().decode(bytes);
  }
  if (namespace && !(relationships ? ["http://schemas.openxmlformats.org/package/2006/relationships"]
    : ["http://schemas.openxmlformats.org/spreadsheetml/2006/main", "http://purl.oclc.org/ooxml/spreadsheetml/main"]).includes(namespace)) return "";
  return shortText(xml.raw(node.localName));
}

/** XLSX cat keeps shared strings, cells and output spans in caller-owned storage. */
export async function retainXlsxText(storage: PagedStorage, source: SofficeSnapshot, context: RetainedSofficeContext, document?: RetainedOfficeBlocks, displayFormats: boolean | "standard" = false, exportFormulas = false, sheetNames?: string[], contentExtent = false, htmlLinks?: Map<string, string>[], htmlFonts?: { properties: IntegerTable; sizes: IntegerTable; families: IntegerTable; names: IntegerTable; borders: IntegerTable; borderText: IntegerTable }[], htmlHiddenRows?: IntegerTable[], htmlMerges?: Range[][], htmlRowHeights?: Map<number, number>[], htmlColumns?: XlsxHtmlColumns[]): Promise<SofficeSnapshot> {
  const { signal } = context, codec = createZipCodec(), limits = resolveOfficeResources({ archiveLimits: { chunkSize: 16384 } }).archiveLimits;
  let shared: SofficeSnapshot | undefined;
  let stylesXml: SofficeSnapshot | undefined, workbookXml: SofficeSnapshot | undefined, relationshipsXml: SofficeSnapshot | undefined;
  const worksheets = new Map<string, SofficeSnapshot>();
  const sheetRelationships = new Map<string, SofficeSnapshot>();
  const vmlDrawings = new Map<string, SofficeSnapshot>();
  const formulaEntries = new Map<string, SofficeSnapshot>();
  await codec.readZipArchive({ size: source.size, read: (offset, maximum) => storage.read(source.position + offset, Math.min(16384, maximum, source.size - offset)) }, limits, signal, {
    storage, async onEntry(entry) {
      const formulaEntry = entry.name.endsWith(".xml") || entry.name.endsWith(".rels");
      const linkEntry = htmlLinks && entry.name.startsWith("xl/worksheets/") && entry.name.endsWith(".rels");
      const vmlEntry = htmlLinks && entry.name.endsWith(".vml");
      const selected = vmlEntry || linkEntry || formulaEntry || displayFormats && entry.name === "xl/styles.xml";
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of codec.decodeZipEntry(entry, limits, signal)) {
        signal.throwIfAborted(); if (selected) { await storage.append(bytes); size += bytes.length; }
      }
      if (linkEntry) sheetRelationships.set(entry.name, { position, size });
      if (vmlEntry) vmlDrawings.set(entry.name, { position, size });
      if (formulaEntry) formulaEntries.set(entry.name, { position, size });
      if (entry.name.startsWith("xl/worksheets/") && entry.name.endsWith(".xml")) worksheets.set(entry.name, { position, size });
      if (entry.name === "xl/_rels/workbook.xml.rels") relationshipsXml = { position, size };
      if (entry.name === "xl/styles.xml") stylesXml = { position, size };
      if (entry.name === "xl/workbook.xml") workbookXml = { position, size };
      if (entry.name === "xl/sharedStrings.xml") shared = { position, size };
    }
  });
  const strings = new IntegerTable(storage); let stringCount = 0;
  const open = async (snapshot: SofficeSnapshot) => openRetainedXmlDocument((async function* () {
    for (let offset = 0; offset < snapshot.size; offset += 16384) {
      signal.throwIfAborted(); yield new Uint8Array(await storage.read(snapshot.position + offset, Math.min(16384, snapshot.size - offset)));
    }
  })(), { signal, workingStorage: { fs: context.fs, directory: context.cwd } });
  const parse = async (snapshot: SofficeSnapshot, run: (xml: RetainedXmlDocument) => Promise<void>) => {
    const xml = await open(snapshot); let failed = true;
    try { await run(xml); failed = false; }
    finally { await xml.close().catch(error => { if (!failed) throw error; }); }
  };
  const retain = async (source: AsyncIterable<Uint8Array>): Promise<SofficeSnapshot> => {
    const position = storage.allocate(0); let size = 0;
    for await (const bytes of source) {
      signal.throwIfAborted(); await storage.append(bytes); size += bytes.length;
    }
    return { position, size };
  };
  const attributeText = async (xml: RetainedXmlDocument, node: RetainedXmlNode) => {
    let text = "";
    const decoder = new TextDecoder();
    for await (const bytes of xml.text(node)) {
      signal.throwIfAborted(); text += decoder.decode(bytes, { stream: true });
    }
    return text + decoder.decode();
  };
  const formats = new IntegerTable(storage), styles = new IntegerTable(storage);
  const fonts = new IntegerTable(storage), parentFonts = new IntegerTable(storage), cellFonts = new IntegerTable(storage);
  const fontNames = new IntegerTable(storage), cellFamilies = new IntegerTable(storage);
  const fontSizes = new IntegerTable(storage), cellFontSizes = new IntegerTable(storage);
  const parentAlignments = new IntegerTable(storage);
  const fills = new IntegerTable(storage), parentFills = new IntegerTable(storage);
  const visibleFills = new IntegerTable(storage), visibleBorders = new IntegerTable(storage);
  const parentBorders = new IntegerTable(storage), visibleStyles = new IntegerTable(storage);
  const borderText = new IntegerTable(storage), cellBorders = new IntegerTable(storage);
  const colors = ["FFFFFF", "000000", "000000", "000000", "000000", "000000", "000000", "000000", "000000", "000000", "000000", "000000"];
  const theme = formulaEntries.get("xl/theme/theme1.xml");
  if (htmlFonts && theme) await parse(theme, async xml => {
    for await (const node of xml.elements(xml.root)) {
      const index = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"].indexOf(await shortText(xml.raw(node.localName)));
      if (index < 0) continue;
      for await (const color of xml.children(node)) {
        const key = await shortText(xml.raw(color.localName)) === "sysClr" ? "lastClr" : "val";
        for await (const attribute of xml.attributes(color)) if (await shortText(xml.raw(attribute.localName)) === key)
          colors[index] = await shortText(xml.text(attribute));
      }
    }
  });
  let digitWidth = 7;
  if (htmlFonts && stylesXml) await parse(stylesXml, async xml => {
    const attr = async (node: RetainedXmlNode, wanted: string) => {
      for await (const attribute of xml.attributes(node)) if (await shortText(xml.raw(attribute.localName)) === wanted)
        return shortText(xml.text(attribute));
      return undefined;
    };
    let normalXf = 0, normalFont = 0;
    for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === "cellStyle" && await attr(node, "builtinId") === "0") {
      normalXf = Number(await attr(node, "xfId") ?? 0); break;
    }
    for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === "cellStyleXfs") {
      let index = 0;
      for await (const xf of xml.children(node)) if (await elementName(xml, xf) === "xf") {
        if (index++ === normalXf) { normalFont = Number(await attr(xf, "fontId") ?? 0); break; }
      }
      break;
    }
    const palette: (string | undefined)[] = [];
    for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === "indexedColors") {
      for await (const color of xml.children(node)) if (await elementName(xml, color) === "rgbColor") {
        palette.push(await attr(color, "rgb"));
        if (palette.length === 64) break;
      }
      break;
    }
    // Resolve fonts, fills and borders before XFs, independent of part element order.
    for (const section of ["fonts", "fills", "borders", "cellStyleXfs", "cellXfs"]) {
      for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === section) {
        let index = 0n;
        for await (const child of xml.children(node)) {
          if (await elementName(xml, child) !== (section === "fonts" ? "font" : section === "fills" ? "fill" : section === "borders" ? "border" : "xf")) continue;
          if (section === "fonts") {
            let bold: string | undefined, rgb: string | undefined, italic: string | undefined, underline: string | undefined, strike: string | undefined, size: string | undefined, family: string | undefined;
            for await (const property of xml.children(child)) {
              const name = await elementName(xml, property);
              if (name === "b") bold = await attr(property, "val") ?? "1";
              if (name === "i") italic = await attr(property, "val") ?? "1";
              if (name === "u") underline = await attr(property, "val") ?? "single";
              if (name === "strike") strike = await attr(property, "val") ?? "1";
              if (name === "sz") size = await attr(property, "val");
              if (name === "name") for await (const attribute of xml.attributes(property)) {
                if (await shortText(xml.raw(attribute.localName)) !== "val") continue;
                family = await attributeText(xml, attribute);
                const value = await retain(xml.text(attribute));
                await fontNames.set(index * 2n, BigInt(value.position));
                await fontNames.set(index * 2n + 1n, BigInt(value.size));
              }
              if (name === "color") rgb = xlsxHtmlFontColor(await attr(property, "rgb"), await attr(property, "indexed"),
                await attr(property, "theme"), await attr(property, "tint"), colors, palette);
            }
            const font = xlsxHtmlFont(bold, rgb, italic, underline, strike, size);
            if (Number(index) === normalFont) digitWidth = xlsxHtmlDigitWidth(family, size, bold, italic);
            await fonts.set(index, BigInt.asUintN(64, font));
            if (font >> 64n) await fontSizes.set(index, font >> 64n);
            index++;
          } else if (section === "fills") {
            let fill = 0n;
            for await (const pattern of xml.children(child)) {
              const name = await elementName(xml, pattern);
              if (name === "gradientFill" || (name === "patternFill" && ![undefined, "none"].includes(await attr(pattern, "patternType"))))
                await visibleFills.set(index, 1n);
              if (name === "patternFill") for await (const color of xml.children(pattern)) if (await elementName(xml, color) === "fgColor")
                fill = xlsxHtmlFill(await attr(pattern, "patternType"), await attr(color, "rgb"), await attr(color, "indexed"), palette);
            }
            await fills.set(index++, fill);
          } else if (section === "borders") {
            const edges = new Map<string, string>();
            for await (const side of xml.children(child)) {
              const name = await elementName(xml, side), style = await attr(side, "style");
              if (![undefined, "none"].includes(style)) await visibleBorders.set(index, 1n);
              if (!["top", "bottom", "left", "right"].includes(name)) continue;
              let rgb: string | undefined, indexed: string | undefined, theme: string | undefined, amount: string | undefined;
              for await (const color of xml.children(side)) if (await elementName(xml, color) === "color") {
                rgb = await attr(color, "rgb"); indexed = await attr(color, "indexed");
                theme = await attr(color, "theme"); amount = await attr(color, "tint");
              }
              edges.set(name, xlsxHtmlBorder(name, style, rgb, indexed, theme, amount, colors, palette));
            }
            const bytes = new TextEncoder().encode(["top", "bottom", "left", "right"].map(side => edges.get(side)).filter(Boolean).join(";"));
            await borderText.set(index * 2n, BigInt(await storage.append(bytes)));
            await borderText.set(index * 2n + 1n, BigInt(bytes.length));
            index++;
          } else {
            const fontId = await attr(child, "fontId"), parentId = Number(await attr(child, "xfId") ?? 0);
            const inherited = Number.isSafeInteger(parentId) && parentId >= 0 ? await parentFonts.get(BigInt(parentId)) ?? 0n : 0n;
            const inheritedFill = Number.isSafeInteger(parentId) && parentId >= 0 ? await parentFills.get(BigInt(parentId)) ?? 0n : 0n;
            const fillId = Number(await attr(child, "fillId") ?? inheritedFill);
            const inheritedBorder = Number.isSafeInteger(parentId) && parentId >= 0 ? await parentBorders.get(BigInt(parentId)) ?? 0n : 0n;
            const borderId = Number(await attr(child, "borderId") ?? inheritedBorder);
            let alignment = Number.isSafeInteger(parentId) && parentId >= 0 ? await parentAlignments.get(BigInt(parentId)) ?? 0n : 0n;
            for await (const property of xml.children(child)) if (await elementName(xml, property) === "alignment")
              alignment = xlsxHtmlAlignment(await attr(property, "horizontal"));
            const id = fontId === undefined ? Number(inherited) : Number(fontId);
            if (section === "cellStyleXfs") {
              await parentAlignments.set(index, alignment);
              if (Number.isSafeInteger(id) && id >= 0) await parentFonts.set(index, BigInt(id));
              if (Number.isSafeInteger(fillId) && fillId >= 0) await parentFills.set(index, BigInt(fillId));
              if (Number.isSafeInteger(borderId) && borderId >= 0) await parentBorders.set(index, BigInt(borderId));
            } else {
              const font = Number.isSafeInteger(id) && id >= 0 ? await fonts.get(BigInt(id)) ?? 0n : 0n;
              const fill = Number.isSafeInteger(fillId) && fillId >= 0 ? await fills.get(BigInt(fillId)) ?? 0n : 0n;
              await cellFonts.set(index, font | fill | alignment);
              if (Number.isSafeInteger(borderId) && borderId >= 0) await cellBorders.set(index, BigInt(borderId) + 1n);
              if (Number.isSafeInteger(id) && id >= 0) await cellFamilies.set(index, BigInt(id) + 1n);
              const size = Number.isSafeInteger(id) && id >= 0 ? await fontSizes.get(BigInt(id)) : undefined;
              if (size) await cellFontSizes.set(index, size);
              const visibleFill = Number.isSafeInteger(fillId) && fillId >= 0 ? await visibleFills.get(BigInt(fillId)) ?? 0n : 0n;
              const visibleBorder = Number.isSafeInteger(borderId) && borderId >= 0 ? await visibleBorders.get(BigInt(borderId)) ?? 0n : 0n;
              await visibleStyles.set(index, visibleFill | visibleBorder);
            }
            index++;
          }
        }
      }
    }
  });
  let date1904 = false;
  if (displayFormats && workbookXml) await parse(workbookXml, async xml => {
    for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === "workbookPr")
      for await (const attribute of xml.attributes(node)) if (await shortText(xml.raw(attribute.localName)) === "date1904")
        date1904 = ["1", "true", "on"].includes(await shortText(xml.text(attribute)));
  });
  if (displayFormats && stylesXml) await parse(stylesXml, async xml => {
    let count = 0;
    for await (const node of xml.elements(xml.root)) {
      const name = await elementName(xml, node);
      if (name === "numFmt") {
        let id = NaN, value: SofficeSnapshot | undefined;
        for await (const attribute of xml.attributes(node)) {
          const name = await shortText(xml.raw(attribute.localName));
          if (name === "numFmtId") id = Number(await shortText(xml.text(attribute)));
          else if (name === "formatCode") value = await retain(xml.text(attribute));
        }
        if (value && Number.isSafeInteger(id) && id >= 0) {
          await formats.set(BigInt(id) * 2n, BigInt(value.position));
          await formats.set(BigInt(id) * 2n + 1n, BigInt(value.size));
        }
      } else if (name === "cellXfs") {
        for await (const child of xml.children(node)) if (await elementName(xml, child) === "xf") {
          let id = 0;
          for await (const attribute of xml.attributes(child)) if (await shortText(xml.raw(attribute.localName)) === "numFmtId")
            id = Number(await shortText(xml.text(attribute)));
          if (Number.isSafeInteger(id) && id >= 0) await styles.set(BigInt(count), BigInt(id));
          count++;
        }
      }
    }
  });
  if (shared) await parse(shared, async xml => {
    const spans = new RetainedSpans(storage, signal);
    for await (const node of xml.elements(xml.root)) {
      if (await elementName(xml, node) !== "si") continue;
      const first = spans.count;
      for await (const child of xml.elements(node)) if (await elementName(xml, child) === "t") await spans.add(await retain(xml.text(child)));
      const value = await decodeString(storage, await spans.finish(first), signal);
      await strings.set(BigInt(stringCount * 2), BigInt(value.position)); await strings.set(BigInt(stringCount * 2 + 1), BigInt(value.size)); stringCount++;
    }
  });
  let hasPivots = false;
  const selectedSheets: { name: string; source: SofficeSnapshot }[] = [];
  if (workbookXml && relationshipsXml) {
    const targets = new Map<string, string>();
    await parse(relationshipsXml, async xml => {
      for await (const node of xml.elements(xml.root)) if (await elementName(xml, node, true) === "Relationship") {
        let id = "", target = "";
        for await (const attribute of xml.attributes(node)) {
          const name = await shortText(xml.raw(attribute.localName));
          if (name === "Id") id = await attributeText(xml, attribute);
          if (name === "Target") target = await attributeText(xml, attribute);
          if (name === "Type" && (await attributeText(xml, attribute)).endsWith("/pivotCacheDefinition")) hasPivots = true;
        }
        targets.set(id, resolvePath("/xl", target).slice(1));
      }
    });
    await parse(workbookXml, async xml => {
      for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === "sheet") {
        let name = "", id = "", state = "";
        for await (const attribute of xml.attributes(node)) {
          const key = await shortText(xml.raw(attribute.localName));
          if (key === "name") name = await attributeText(xml, attribute);
          if (key === "id") id = await attributeText(xml, attribute);
          if (key === "state") state = await attributeText(xml, attribute);
        }
        if (htmlLinks && (state === "hidden" || state === "veryHidden")) continue;
        const path = targets.get(id) ?? "";
        const source = worksheets.get(path) ?? formulaEntries.get(path);
        if (!source) throw new Error(`Missing worksheet: ${name}`);
        selectedSheets.push({ name, source });
        if (!sheetNames) break;
      }
    });
  } else {
    for (const [index, source] of Array.from(worksheets.values()).entries()) {
      selectedSheets.push({ name: `Sheet${index + 1}`, source });
      if (!sheetNames) break;
    }
  }
  const empty = { position: 0, size: 0 };
  const output = new RetainedSpans(storage, signal, !document), tab = { position: await storage.append(Uint8Array.of(9)), size: 1 }, newline = { position: await storage.append(Uint8Array.of(10)), size: 1 };
  let formulaXml: Map<string, string> | undefined;
  for (const [index, selected] of selectedSheets.entries()) {
    const sheetFonts = htmlFonts ? { properties: new IntegerTable(storage), sizes: new IntegerTable(storage), families: new IntegerTable(storage), names: fontNames, borders: new IntegerTable(storage), borderText } : undefined;
    if (sheetFonts) htmlFonts!.push(sheetFonts);
    const hiddenRows = htmlHiddenRows ? new IntegerTable(storage) : undefined;
    if (hiddenRows) htmlHiddenRows!.push(hiddenRows);
    const rowHeights = htmlRowHeights ? new Map<number, number>() : undefined;
    if (rowHeights) htmlRowHeights!.push(rowHeights);
    const columns: XlsxHtmlColumns = { ranges: [], digitWidth };
    htmlColumns?.push(columns);
    const merges: Range[] = [];
    htmlMerges?.push(merges);
    if (htmlLinks) {
      const links = new Map<string, string>();
      htmlLinks.push(links);
      const path = [...worksheets].find(([, source]) => source === selected.source)?.[0];
      const slash = path?.lastIndexOf("/") ?? -1;
      const relationships = path && sheetRelationships.get(`${path.slice(0, slash)}/_rels/${path.slice(slash + 1)}.rels`);
      const targets = new Map<string, string>();
      const legacyTargets = new Map<string, string>();
      if (relationships) await parse(relationships, async xml => {
        for await (const node of xml.elements(xml.root)) if (await elementName(xml, node, true) === "Relationship") {
          const attributes: Record<string, string> = {};
          for await (const attribute of xml.attributes(node))
            attributes[await shortText(xml.raw(attribute.localName))] = await attributeText(xml, attribute);
          if (attributes.Type?.endsWith("/hyperlink") && attributes.Id && attributes.Target)
            targets.set(attributes.Id, attributes.Target);
          if (attributes.Type === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/vmlDrawing"
            && attributes.TargetMode !== "External" && attributes.Id && attributes.Target)
            legacyTargets.set(attributes.Id, resolvePath(`/${path!.slice(0, slash)}`, attributes.Target).slice(1));
        }
      });
      await parse(selected.source, async xml => {
        for await (const node of xml.elements(xml.root)) {
          const name = await elementName(xml, node);
          if (name === "sheetFormatPr" && rowHeights) {
            for await (const attribute of xml.attributes(node)) if (await shortText(xml.raw(attribute.localName)) === "defaultRowHeight") {
              const height = Number(await attributeText(xml, attribute));
              if (Number.isFinite(height) && height >= 0) rowHeights.set(-1, height); // Sheet default; row indices start at zero.
            }
          }
          if (htmlColumns && (name === "sheetFormatPr" || name === "col")) {
            const attributes: Record<string, string> = {};
            for await (const attribute of xml.attributes(node))
              attributes[await shortText(xml.raw(attribute.localName))] = await attributeText(xml, attribute);
            if (name === "sheetFormatPr") columns.defaultWidth = Number(attributes.defaultColWidth);
            else columns.ranges.push({ min: Number(attributes.min), max: Number(attributes.max), width: Number(attributes.width) });
          }
          if (name === "drawing")
            throw new Error("Unsupported worksheet drawing: HTML export would lose embedded charts or images");
          if (name === "legacyDrawing") {
            for await (const attribute of xml.attributes(node)) {
              if (await shortText(xml.raw(attribute.localName)) !== "id") continue;
              const target = legacyTargets.get(await attributeText(xml, attribute));
              const drawing = target && (vmlDrawings.get(target) ?? formulaEntries.get(target));
              if (!drawing) continue;
              await parse(drawing, async vml => {
                for await (const control of vml.elements(vml.root)) {
                  if (await shortText(vml.raw(control.localName)) !== "ClientData") continue;
                  let namespace = "";
                  for await (const bytes of vml.namespace(control)) namespace += new TextDecoder().decode(bytes);
                  if (namespace !== "urn:schemas-microsoft-com:office:excel") continue;
                  for await (const property of vml.attributes(control))
                    if (await shortText(vml.raw(property.localName)) === "ObjectType" && await attributeText(vml, property) !== "Note")
                      throw new Error("Unsupported XLSX legacy form control: HTML export would lose the control or caption");
                }
              });
            }
          }
          if (name === "mergeCell" && htmlMerges) {
            for await (const attribute of xml.attributes(node)) if (await shortText(xml.raw(attribute.localName)) === "ref")
              merges.push(xlsxHtmlMerge(await attributeText(xml, attribute)));
          }
          if (name !== "hyperlink") continue;
          const attributes: Record<string, string> = {};
          for await (const attribute of xml.attributes(node))
            attributes[await shortText(xml.raw(attribute.localName))] = await attributeText(xml, attribute);
          const target = attributes.id ? targets.get(attributes.id) : "";
          if (target !== undefined && attributes.ref && (target || attributes.location))
            links.set(attributes.ref, target + (attributes.location ? `#${attributes.location}` : ""));
        }
      });
    }
    await parse(selected.source, async xml => {
      if (sheetNames && await elementName(xml, xml.root) !== "worksheet")
        throw new Error("Unsupported non-worksheet sheet: export would lose workbook tabs, including chart sheets");
      let calculated = new Map<string, CellValue>();
      let hasFormulas = false;
      if (!exportFormulas) {
        for await (const node of xml.elements(xml.root)) if (await elementName(xml, node) === "f") { hasFormulas = true; break; }
      }
      if (hasFormulas || hasPivots && !exportFormulas) {
        if (!formulaXml) {
          formulaXml = new Map();
          for (const [name, snapshot] of formulaEntries) {
            const decoder = new TextDecoder(); let text = "";
            for (let offset = 0; offset < snapshot.size; offset += 16384) {
              signal.throwIfAborted();
              text += decoder.decode(await storage.read(snapshot.position + offset, Math.min(16384, snapshot.size - offset)), { stream: true });
            }
            formulaXml.set(name, text + decoder.decode());
          }
        }
        const path = [...formulaEntries].find(([, source]) => source.position === selected.source.position)![0];
        const calculation = calculateMissingXlsxFormulas(formulaXml, path, signal);
        let step = calculation.next();
        while (!step.done) { await yieldTurn(signal); step = calculation.next(); }
        calculated = step.value;
      }
      if (index) await document?.addPageBreak();
      sheetNames?.push(selected.name);
      document?.beginTable();
      const equals = exportFormulas ? { position: await storage.append(Uint8Array.of(61)), size: 1 } : undefined;
      let rows = 0, contentRows = 0;
      for await (const row of xml.elements(xml.root)) {
        if (await elementName(xml, row) !== "row") continue;
        let number = rows + 1;
        let hidden = false;
        let height = NaN;
        for await (const attribute of xml.attributes(row)) {
          const name = await shortText(xml.raw(attribute.localName));
          if (name === "ht" && rowHeights) height = Number(await attributeText(xml, attribute));
          if (name === "hidden" && hiddenRows) {
            const value = await shortText(xml.text(attribute));
            hidden = value === "1" || value === "true";
          } else if (name === "r") {
            const value = Number(await shortText(xml.text(attribute)));
            if (Number.isSafeInteger(value) && value > 0 && value <= 1048576) number = value;
          }
        }
        while (rows < number - 1) {
          signal.throwIfAborted();
          if (rows++) await output.add(newline);
          await document?.cell(empty, false, false); await document?.endRow();
        }
        if (rows++) await output.add(newline);
        if (rowHeights && Number.isFinite(height) && height >= 0) rowHeights.set(rows - 1, height);
        if (hidden) await hiddenRows!.set(BigInt(rows - 1), 1n);
        let columns = 0, contentColumns = 0;
        for await (const cell of xml.children(row)) {
          if (await elementName(xml, cell) !== "c") continue;
          let style = 0;
          let type = "", typed = false, column: number | undefined;
          for await (const attribute of xml.attributes(cell)) {
            const name = await shortText(xml.raw(attribute.localName));
            if (name === "s") style = Number(await shortText(xml.text(attribute)));
            if (name === "t" && !typed) { type = await shortText(xml.text(attribute)); typed = !!type; }
            else if (name.toLowerCase() === "r" && column === undefined) column = await columnIndex(xml.text(attribute));
          }
          let hasFormula = false;
          let value: SofficeSnapshot | undefined, inline: SofficeSnapshot | undefined, formula: SofficeSnapshot | undefined;
          for await (const child of xml.elements(cell)) {
            const name = await elementName(xml, child);
            if (name === "v" && !value) {
              let attributes = false;
              for await (const attribute of xml.attributes(child)) { void attribute; attributes = true; break; }
              if (!attributes) value = await retain(xml.text(child));
            } else if (name === "t" && !inline) inline = await retain(xml.text(child));
            else if (name === "f") {
              hasFormula = true;
              if (exportFormulas) formula = await retain(xml.text(child));
            }
          }
          while (column !== undefined && columns < column) { if (columns++) await output.add(tab); await document?.cell(empty, false, false); signal.throwIfAborted(); }
          if (columns++) await output.add(tab);
          if (formula?.size && equals) {
            const spans = new RetainedSpans(storage, signal);
            await spans.add(equals); await spans.add(formula);
            value = await spans.finish();
            type = "str";
          } else if (type === "inlineStr" || type === "str") {
            const text = type === "inlineStr" ? inline : value;
            value = text ? await decodeString(storage, text, signal) : undefined;
          } else if (type === "s" && value) {
            const index = await sharedIndex(storage, value, signal);
            value = Number.isSafeInteger(index) && index >= 0 && index < stringCount ? { position: Number(await strings.get(BigInt(index * 2))), size: Number(await strings.get(BigInt(index * 2 + 1))) } : undefined;
          }
          const result = calculated.get(`${rows - 1}:${columns - 1}`);
          if (result) {
            type = result.kind === "string" ? "str" : result.kind === "boolean" ? "b" : result.kind === "error" ? "e" : "n";
            const bytes = new TextEncoder().encode(result.kind === "blank" ? "" : String(result.kind === "boolean" ? Number(result.value) : result.value));
            value = { position: await storage.append(bytes), size: bytes.length };
          }
          if (sheetFonts && Number.isSafeInteger(style) && style >= 0) {
            const key = (BigInt(rows - 1) << 32n) + BigInt(columns - 1);
            await sheetFonts.properties.set(key, (await cellFonts.get(BigInt(style)) ?? 0n) | (["", "n", "e"].includes(type) && value?.size ? 1n << 57n : 0n));
            await sheetFonts.borders.set(key, await cellBorders.get(BigInt(style)) ?? 0n);
            await sheetFonts.families.set(key, await cellFamilies.get(BigInt(style)) ?? 0n);
            const size = await cellFontSizes.get(BigInt(style));
            if (size) await sheetFonts.sizes.set(key, size);
          }
          if (hasFormula || (value?.size ?? 0) > 0) contentColumns = columns;
          if (htmlFonts && Number.isSafeInteger(style) && style >= 0 && await visibleStyles.get(BigInt(style))) contentColumns = columns;
          if (displayFormats && value && (type === "" || type === "n") && value.size <= 64 && Number.isSafeInteger(style) && style >= 0) {
            const id = await styles.get(BigInt(style)) ?? 0n, size = Number(await formats.get(id * 2n + 1n) ?? 0n);
            let format: string | number = Number(id);
            if (size) {
              const position = Number(await formats.get(id * 2n)), decoder = new TextDecoder();
              format = "";
              for (let offset = 0; offset < size; offset += 16384) {
                signal.throwIfAborted();
                format += decoder.decode(await storage.read(position + offset, Math.min(16384, size - offset)), { stream: true });
              }
              format += decoder.decode();
            }
            const raw = new TextDecoder().decode(await storage.read(value.position, value.size));
            const text = xlsxDisplayText(raw, format, date1904, displayFormats !== "standard");
            if (text !== raw) { const bytes = new TextEncoder().encode(text); value = { position: await storage.append(bytes), size: bytes.length }; }
          }
          if (type === "b" && value && value.size <= 5) {
            const raw = new TextDecoder().decode(await storage.read(value.position, value.size));
            const bytes = new TextEncoder().encode(raw === "1" || raw === "true" ? "TRUE" : "FALSE");
            value = { position: await storage.append(bytes), size: bytes.length };
          }
          if (value) await output.add(value);
          await document?.cell(value ?? empty, false, ["s", "inlineStr", "str"].includes(type));
        }
        if (!columns) await document?.cell(empty, false, false);
        await document?.endRow(contentExtent ? Math.max(1, contentColumns) : undefined);
        if (contentColumns) contentRows = rows;
      }
      for (const merge of merges) contentRows = Math.max(contentRows, Math.min(rows, merge.endRow + 1));
      await document?.endTable(true, contentExtent || htmlFonts ? contentRows : undefined);
    });
  }
  if (!selectedSheets.length) { document?.beginTable(); await document?.endTable(true); }
  return output.finish();
}

async function columnIndex(source: AsyncIterable<Uint8Array>): Promise<number | undefined> {
  let column = 0, digits = 0, letters = 0;
  for await (const bytes of source) for (const byte of bytes) {
    const upper = byte >= 97 && byte <= 122 ? byte - 32 : byte;
    if (upper >= 65 && upper <= 90 && !digits) { column = column * 26 + upper - 64; letters++; }
    else if (byte >= 48 && byte <= 57 && letters) digits++;
    else return undefined;
  }
  if (!letters || !digits) return undefined;
  if (!Number.isSafeInteger(column)) throw new RangeError("Column index exceeds safe storage addressing");
  return column - 1;
}

async function sharedIndex(storage: PagedStorage, source: SofficeSnapshot, signal: AbortSignal): Promise<number> {
  let value = 0, sign = 1, started = false, digits = false;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  for (let offset = 0; offset < source.size; offset += 16384) {
    signal.throwIfAborted();
    for (const character of decoder.decode(await storage.read(source.position + offset, Math.min(16384, source.size - offset)), { stream: true })) {
      if (!started && !character.trim()) continue;
      if (!started && (character === "+" || character === "-")) { started = true; sign = character === "-" ? -1 : 1; continue; }
      started = true;
      if (character < "0" || character > "9") return digits ? sign * value : NaN;
      digits = true; value = value * 10 + Number(character);
    }
  }
  return digits ? sign * value : NaN;
}

/** Decode after XML entities, keeping escapes and surrogate pairs intact across pages. */
async function decodeString(storage: PagedStorage, source: SofficeSnapshot, signal: AbortSignal): Promise<SofficeSnapshot> {
  const position = storage.allocate(0), decoder = new TextDecoder("utf-8", { ignoreBOM: true }), encoder = new TextEncoder();
  let pending = "", decoded = "", size = 0;
  for (let offset = 0; offset < source.size; offset += 16384) {
    signal.throwIfAborted();
    pending += decoder.decode(await storage.read(source.position + offset, Math.min(16384, source.size - offset)), { stream: true });
    let end = 0;
    while (end < pending.length - 7) {
      end += pending[end] === "_" && decodeXlsxString(pending.slice(end, end + 7)).length === 1 ? 7 : 1;
    }
    decoded += decodeXlsxString(pending.slice(0, end));
    pending = pending.slice(end);
    decoded = decoded.replaceAll("\r\n", "\n");
    // Keep the final character for a possible surrogate pair or CRLF.
    const tail = decoded.length > 1 && decoded.charCodeAt(decoded.length - 1) >= 0xdc00 && decoded.charCodeAt(decoded.length - 1) <= 0xdfff ? 2 : 1;
    const bytes = encoder.encode(decoded.slice(0, -tail));
    await storage.append(bytes); size += bytes.length;
    decoded = decoded.slice(-tail);
  }
  const bytes = encoder.encode((decoded + decodeXlsxString(pending + decoder.decode())).replaceAll("\r\n", "\n"));
  await storage.append(bytes); size += bytes.length;
  return { position, size };
}
