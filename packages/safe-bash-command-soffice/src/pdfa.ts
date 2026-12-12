import { cosArray, cosDict, cosName, cosNumber, cosStream, cosString, createStandard14FontDict, decodeFlate, dictGet, dictSet, embedTrueTypeFontInCos, parseTrueTypeFont, resolvePageFonts, STANDARD_14_FONTS, type ParsedCosDocument, type PdfCosDict, type PdfDocument, type PdfMetadataInfo, type Standard14FontName, type ParsedTrueTypeFont } from "@poe-code/pdf-ast";
import { pdfaFontData } from "./pdfa-font-data.js";
import { pdfaProfile } from "./pdfa-profile.js";
import { pdfaCjkData } from "./pdfa-cjk-data.js";
import { flattenPdfa, pdfaDictionary } from "./pdfa-flatten.js";

let cjkFont: ParsedTrueTypeFont | undefined;

/** Preserve the writer's Adobe-Japan1 CIDs and UTF-16 CMap with embedded glyphs. */
export function pdfaCjkFont(cos: ParsedCosDocument, dictionary: PdfCosDict): PdfCosDict {
  cjkFont ??= parseTrueTypeFont(decodeFlate(Uint8Array.from(atob(pdfaCjkData), char => char.charCodeAt(0))));
  const resolved = resolvePageFonts(cos, cosDict({Font: cosDict({CJK: dictionary})})).get("CJK")!;
  const mapping = resolved.cidUnicode!;
  const embedded = cos.resolveDict(embedTrueTypeFontInCos(cos, cjkFont))!;
  const descendant = cos.resolveDict(cos.resolveArray(dictGet(embedded, "DescendantFonts"))!.items[0])!;
  const gids = new Uint8Array(mapping.length * 2), view = new DataView(gids.buffer);
  const widths = [];
  for (let cid = 0; cid < mapping.length; cid++) {
    const cp = mapping[cid]?.codePointAt(0) ?? 0;
    view.setUint16(cid * 2, cjkFont.getGlyphId(cp));
    widths.push(cosNumber(cjkFont.getAdvanceWidth1000(cp)));
  }
  dictSet(descendant, "CIDSystemInfo", cosDict({Registry: cosString("Adobe"), Ordering: cosString("Japan1"), Supplement: cosNumber(6)}));
  dictSet(descendant, "CIDToGIDMap", cos.allocateObject(cosStream(gids, {compress: true})));
  const groups = [];
  for (let cid = 0; cid < widths.length; cid += 256) groups.push(cosNumber(cid), cosArray(widths.slice(cid, cid + 256)));
  dictSet(descendant, "W", cosArray(groups));
  const cidInfo = cosDict({Registry: cosString("Adobe"), Ordering: cosString("Japan1"), Supplement: cosNumber(6)});
  let cmap = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> def\n/CMapName /DocumentJapanese def\n/CMapType 1 def\n/WMode 0 def\n";
  for (const [index, ranges] of resolved.encodingCMap!.codespaceRanges.entries()) for (let at = 0; at < ranges.length; at += 2) {
    cmap += `1 begincodespacerange\n<${ranges[at]!.toString(16).padStart((index + 1) * 2, "0")}> <${ranges[at + 1]!.toString(16).padStart((index + 1) * 2, "0")}>\nendcodespacerange\n`;
  }
  // The predefined UTF-16 CMap uses range lookups rather than an enumerable map.
  for (let cp = 0x3000; cp <= 0x2fa1f; cp++) {
    const text = String.fromCodePoint(cp), code = text.length === 1 ? cp : text.charCodeAt(0) * 65536 + text.charCodeAt(1);
    const cid = resolved.encodingCMap!.lookup(code);
    if (cid !== undefined) cmap += `1 begincidchar\n<${code.toString(16).padStart(code <= 65535 ? 4 : 8, "0")}> ${cid}\nendcidchar\n`;
  }
  cmap += "endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n";
  const encoding = cos.allocateObject(cosStream(new TextEncoder().encode(cmap), {dict: cosDict({Type: cosName("CMap"), CMapName: cosName("DocumentJapanese"), CIDSystemInfo: cidInfo}), compress: true}));
  return cosDict({Type: cosName("Font"), Subtype: cosName("Type0"), BaseFont: cosName(cjkFont.postScriptName),
    Encoding: encoding, ToUnicode: dictGet(dictionary, "ToUnicode"), DescendantFonts: dictGet(embedded, "DescendantFonts")});
}

export function pdfaPart(filterOptions?: string): 1 | 2 | 3 | undefined {
  try {
    const option = JSON.parse(filterOptions ?? "{}").SelectPdfVersion;
    const value = option && typeof option === "object" ? option.value : option;
    if (value === 1 || value === "1") return 1;
    if (value === 2 || value === "2") return 2;
    if (value === 3 || value === "3") return 3;
  } catch { /* Ignore invalid FilterData, matching ordinary PDF export. */ }
}

/** Embed the same CFF outlines and advances used by ordinary Standard 14 text. */
export function pdfaStandardFont(cos: ParsedCosDocument, name: Standard14FontName): PdfCosDict {
  const data = pdfaFontData[name], metrics = STANDARD_14_FONTS[name];
  const program = cos.allocateObject(cosStream(Uint8Array.from(atob(data.data), char => char.charCodeAt(0)), {
    dict: cosDict({Subtype: cosName("Type1C")}), compress: true
  }));
  const descriptor = cos.allocateObject(cosDict({Type: cosName("FontDescriptor"), FontName: cosName(data.name),
    Flags: cosNumber(name === "Symbol" || name === "ZapfDingbats" ? 4 : 32),
    FontBBox: cosArray([-1000, -1000, 3000, 3000].map(value => cosNumber(value))), ItalicAngle: cosNumber(name.includes("Italic") || name.includes("Oblique") ? -12 : 0),
    Ascent: cosNumber(metrics.ascender), Descent: cosNumber(metrics.descender), CapHeight: cosNumber(metrics.capHeight),
    StemV: cosNumber(80), FontFile3: program}));
  const font = createStandard14FontDict(name);
  dictSet(font, "BaseFont", cosName(data.name));
  dictSet(font, "FontDescriptor", descriptor);
  dictSet(font, "FirstChar", cosNumber(0));
  dictSet(font, "LastChar", cosNumber(255));
  dictSet(font, "Widths", cosArray(Array.from({length: 256}, (_, code) => cosNumber(metrics.widthsByCode[code] ?? metrics.defaultWidth))));
  return font;
}

export function pdfaMetadata(cos: ParsedCosDocument, info: PdfMetadataInfo, part: 1 | 2 | 3) {
  const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
  const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<pdfaid:part>${part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>
${info.title === undefined ? "" : `<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escape(info.title)}</rdf:li></rdf:Alt></dc:title>`}
${info.author === undefined ? "" : `<dc:creator><rdf:Seq><rdf:li>${escape(info.author)}</rdf:li></rdf:Seq></dc:creator>`}
${info.subject === undefined ? "" : `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${escape(info.subject)}</rdf:li></rdf:Alt></dc:description>`}
${info.creator === undefined ? "" : `<xmp:CreatorTool>${escape(info.creator)}</xmp:CreatorTool>`}
${info.producer === undefined ? "" : `<pdf:Producer>${escape(info.producer)}</pdf:Producer>`}
${info.keywords === undefined ? "" : `<pdf:Keywords>${escape(info.keywords)}</pdf:Keywords>`}
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
  const metadata = cos.allocateObject(cosStream(new TextEncoder().encode(xmp), {dict: cosDict({Type: cosName("Metadata"), Subtype: cosName("XML")})}));
  const profile = cos.allocateObject(cosStream(Uint8Array.from(atob(pdfaProfile), char => char.charCodeAt(0)), {dict: cosDict({N: cosNumber(3)}), compress: true}));
  const intent = cos.allocateObject(cosDict({Type: cosName("OutputIntent"), S: cosName("GTS_PDFA1"),
    OutputConditionIdentifier: cosString("sRGB"), Info: cosString("sRGB IEC61966-2.1"), DestOutputProfile: profile}));
  const id = cosString(crypto.getRandomValues(new Uint8Array(16)));
  cos.idArray = cosArray([id, id]);
  return {Metadata: metadata, OutputIntents: cosArray([intent])};
}

export function writePdfa(pdf: PdfDocument, part: 1 | 2 | 3): void {
  const cos = pdf.cos;
  if (part === 1) flattenPdfa(pdf);
  // Snapshot: allocating font programs while walking the live map would revisit them.
  for (const object of [...cos.objects.values()]) {
    pdfaDictionary(object.value);
    if (object.value.kind !== "dict") continue;
    const subtype = dictGet(object.value, "Subtype"), name = dictGet(object.value, "BaseFont");
    if (subtype?.kind === "name" && subtype.decoded === "Type1" && name?.kind === "name" && Object.hasOwn(pdfaFontData, name.decoded)) {
      cos.setObject(object.objectNumber, pdfaStandardFont(cos, name.decoded as Standard14FontName));
    }
    if (subtype?.kind === "name" && subtype.decoded === "Type0" && name?.kind === "name" && name.decoded === "HeiseiMin-W3") {
      cos.setObject(object.objectNumber, pdfaCjkFont(cos, object.value));
    }
  }
  const catalog = cos.resolveDict(cos.rootRef)!;
  for (const [key, value] of Object.entries(pdfaMetadata(cos, pdf.getMetadata(), part))) dictSet(catalog, key, value);
  pdf.setVersion(part === 1 ? "1.4" : "1.7");
}
