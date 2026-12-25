import { docxNoteAnchorKind } from "./docx-note-style.js";
import { RetainedSpans } from "./retained-spans.js";
import { docxShading } from "./docx-shading.js";
import { docxCombineBrackets } from "./docx-combine-brackets.js";
import { docxRunBorder, noRunBorder, packRunBorder } from "./docx-run-border.js";
import { docxNoteHighlight, docxNoteHighlightColors } from "./docx-highlight.js";
import { docxRunColor } from "./docx-color.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXmlDocument, type RetainedXmlDocument, type RetainedXmlNode } from "@poe-code/office-xml";
import { yieldTurn } from "safe-bash-contracts/yield";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { docxRunSize, docxRunSpacing, docxRunScale, docxRunPosition } from "./docx-run-size.js";
import { docxRunUnderline, docxRunUnderlineColor, inheritRetainedDocxUnderline } from "./docx-underline.js";
import { docxRunStrike } from "./docx-strike.js";
import type { RetainedSofficeContext, SofficeSnapshot } from "./retained-input.js";

async function small(source: AsyncIterable<Uint8Array>): Promise<string> {
  let value = "";
  for await (const bytes of source) {
    if (value.length + bytes.length > 128) return "";
    value += new TextDecoder().decode(bytes);
  }
  return value;
}
async function word(document: RetainedXmlDocument, node: RetainedXmlNode, name: string): Promise<boolean> {
  if (await small(document.raw(node.localName)) !== name) return false;
  const namespace = await small(document.namespace(node));
  return namespace === "http://schemas.openxmlformats.org/wordprocessingml/2006/main" || namespace === "http://purl.oclc.org/ooxml/wordprocessingml/main";
}
async function child(document: RetainedXmlDocument, node: RetainedXmlNode | undefined, name: string): Promise<RetainedXmlNode | undefined> {
  if (node) for await (const candidate of document.children(node))
    if (candidate.kind === "element" && await word(document, candidate, name)) return candidate;
  return undefined;
}
async function attribute(document: RetainedXmlDocument, node: RetainedXmlNode, name: string): Promise<RetainedXmlNode | undefined> {
  for await (const candidate of document.attributes(node)) if (await word(document, candidate, name)) return candidate;
  return undefined;
}
async function enabled(document: RetainedXmlDocument, node: RetainedXmlNode): Promise<boolean> {
  const value = await attribute(document, node, "val");
  if (await word(document, node, "strike")) return docxRunStrike("strike", value ? await small(document.text(value)) : undefined) === true;
  if (!value) return true;
  const setting = await small(document.text(value));
  if (["true", "1", "on"].includes(setting)) return true;
  if (["false", "0", "off"].includes(setting)) return false;
  throw new Error("Invalid DOCX run property on/off value");
}

/** Index run flags, half-point size and color by source text position, using bounded backing storage. */
export async function retainDocxRunProperties(xml: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, context: RetainedSofficeContext, pdf = false, implicitPdfDefaults = false, tableBolds?: IntegerTable, tableColors?: IntegerTable, tableSizes?: IntegerTable, overrideTableStyleFontSize = false, tableItalics?: IntegerTable, tableStrikes?: IntegerTable, tableUnderlines?: IntegerTable, tableDoubleStrikes?: IntegerTable, tableShadows?: IntegerTable, tableSmallCaps?: IntegerTable, tableOutlines?: IntegerTable, tableVerticalAligns?: IntegerTable, tableCaps?: IntegerTable, tableSpacings?: IntegerTable, tableScales?: IntegerTable, tableHighlights?: IntegerTable, tableImprints?: IntegerTable, tableEmbosses?: IntegerTable, tableShadings?: IntegerTable, tableEmphases?: IntegerTable): Promise<{defaultAsianSize: number; noteLabelFonts: {footnote: {active: bigint; inheritedUnderline: bigint | undefined}; endnote: {active: bigint; inheritedUnderline: bigint | undefined}}; storyInheritedSizes: IntegerTable; characterStyles: IntegerTable; characterStyleColors: IntegerTable; characterStyleSizes: IntegerTable; characterStyleSizesCs: IntegerTable; characterStyleFonts: IntegerTable; characterStyleAsianFonts: IntegerTable; characterStyleComplexFonts: IntegerTable; characterStyleUnderlines: IntegerTable; characterStyleBolds: IntegerTable; characterStyleBoldsCs: IntegerTable; characterStyleItalics: IntegerTable; characterStyleItalicsCs: IntegerTable; characterStyleKernings: IntegerTable; characterStyleSpacings: IntegerTable; characterStyleScales: IntegerTable; characterStyleCombines: IntegerTable; characterStyleShadings: IntegerTable; characterStyleBorders: IntegerTable; characterStyleStrikes: IntegerTable; characterStyleHidden: IntegerTable; characterStyleCaps: IntegerTable; characterStyleImprints: IntegerTable; characterStyleEmbosses: IntegerTable; characterStyleShadows: IntegerTable; characterStyleEmphases: IntegerTable; characterStyleSmallCaps: IntegerTable; characterStyleOutlines: IntegerTable; characterStyleRotations: IntegerTable; characterStyleVerticalAligns: IntegerTable; characterStyleLanguages: IntegerTable; characterStyleLanguagesAsian: IntegerTable; characterStyleLanguagesComplex: IntegerTable; characterStyleDefinitions: SofficeSnapshot; positions: IntegerTable; rotations: IntegerTable; combineBrackets: IntegerTable; underlines: IntegerTable; runs: IntegerTable; paragraphStyles: IntegerTable; spacing: IntegerTable; shadows: IntegerTable; imprints: IntegerTable; emphasis: IntegerTable; shading: IntegerTable; borders: IntegerTable; doubleStrikes: IntegerTable; turkishCase: IntegerTable; languages: IntegerTable; languagesAsian: IntegerTable; languagesComplex: IntegerTable; sizesCs: IntegerTable; italicsCs: IntegerTable; boldsCs: IntegerTable} | undefined> {
  // Formatted exports need implicit kerning even when no run property is authored.
  let found = pdf;
  for (const source of [xml, styles]) {
    if (found) break;
    if (source) for await (const ignored of source.elements(0, source.count, ["rStyle", "caps", "smallCaps", "b", "i", "strike", "sz", "vanish", "vertAlign", "color", "shd", "u", ...(pdf ? ["rPrDefault", "position", "eastAsianLayout", "lang", "iCs", "bCs", "szCs", "dstrike", "bdr", "outline", "em", "kern", "highlight", "spacing", "w", "emboss", "shadow", "imprint"] : [])], true, true)) { found = true; break; }
  }
  if (!found) return undefined;
  const open = (source: OfficeXml) => openRetainedXmlDocument(source.xml.read({start: 0, length: source.xml.byteLength}), {
    signal: context.signal, workingStorage: {fs: context.fs, directory: context.cwd}
  });
  const document = await open(xml);
  let definitions: RetainedXmlDocument | undefined, failed = true;
  try {
    definitions = styles ? await open(styles) : undefined;
    const names = new SpanMap(storage, context.signal), runProperties = new IntegerTable(storage), paragraphStyles = new IntegerTable(storage), scopes = new IntegerTable(storage);
    const storyInheritedSizes = new IntegerTable(storage);
    const combineBrackets = new IntegerTable(storage), combineBracketScopes = new IntegerTable(storage);
    const underlines = new IntegerTable(storage), underlineScopes = new IntegerTable(storage);
    const boldsCs = new IntegerTable(storage), boldCsScopes = new IntegerTable(storage);
    const italicsCs = new IntegerTable(storage), italicCsScopes = new IntegerTable(storage);
    const sizesCs = new IntegerTable(storage), sizeCsScopes = new IntegerTable(storage);
    const positions = new IntegerTable(storage), positionScopes = new IntegerTable(storage);
    const spacing = new IntegerTable(storage), spacingScopes = new IntegerTable(storage);
    const imprints = new IntegerTable(storage), imprintScopes = new IntegerTable(storage);
    const shadows = new IntegerTable(storage), shadowScopes = new IntegerTable(storage);
    const emphasis = new IntegerTable(storage), emphasisScopes = new IntegerTable(storage);
    // Rotation is tri-state: 0 unspecified, 1 explicit horizontal, 2 vertical.
    const rotations = new IntegerTable(storage), rotationScopes = new IntegerTable(storage);
    const shading = new IntegerTable(storage), shadingScopes = new IntegerTable(storage);
    const borders = new IntegerTable(storage), borderScopes = new IntegerTable(storage);
    const languages = new IntegerTable(storage), languageScopes = new IntegerTable(storage);
    const languagesAsian = new IntegerTable(storage), languageAsianScopes = new IntegerTable(storage);
    const languagesComplex = new IntegerTable(storage), languageComplexScopes = new IntegerTable(storage);
    const language = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined, slot = "val") => {
      const property = pdf && await child(owner, properties, "lang");
      const value = property && await attribute(owner, property, slot);
      if (!value) return undefined;
      const bytes = new TextEncoder().encode(await small(owner.text(value)));
      if (!bytes.length || bytes.length > 128) return 0n;
      const position = storage.allocate(bytes.length + 1);
      await storage.write(position, Uint8Array.of(bytes.length));
      await storage.write(position + 1, bytes);
      return BigInt(position + 1);
    };
    const turkishCase = new IntegerTable(storage), turkishCaseScopes = new IntegerTable(storage);
    const turkish = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "lang");
      const value = property && await attribute(owner, property, "val");
      if (!value) return undefined;
      // Limit case tailoring to Turkish: the reference does not tailor Azerbaijani.
      return (await small(owner.text(value))).toLowerCase().split("-")[0] === "tr";
    };
    const tableBoldScopes = new IntegerTable(storage);
    const tableItalicScopes = new IntegerTable(storage);
    const tableSmallCapsScopes = new IntegerTable(storage);
    const tableCapsScopes = new IntegerTable(storage);
    const tableStrikeScopes = new IntegerTable(storage);
    const tableDoubleStrikeScopes = new IntegerTable(storage);
    const tableOutlineScopes = new IntegerTable(storage);
    const tableEmbossScopes = new IntegerTable(storage);
    const tableShadowScopes = new IntegerTable(storage);
    const tableImprintScopes = new IntegerTable(storage);
    const doubleStrikes = new IntegerTable(storage), doubleStrikeScopes = new IntegerTable(storage);
    const doubleStrike = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "dstrike");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      return docxRunStrike("dstrike", value ? await small(owner.text(value)) : undefined) === "double";
    };
    const runBorder = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "bdr");
      if (!property) return undefined;
      const values = [];
      for (const name of ["val", "sz", "color", "space"]) {
        const value = await attribute(owner, property, name);
        values.push(value ? await small(owner.text(value)) : undefined);
      }
      return values[0] === "none" || values[0] === "nil" ? noRunBorder : packRunBorder(docxRunBorder(values[0], values[1], values[2], values[3]));
    };
    const runShading = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = await child(owner, properties, "shd");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      const kind = value ? await small(owner.text(value)) : "clear";
      const fill = await attribute(owner, property, "fill");
      // Bare nil on a run resets to docDefaults, not the preceding style fill.
      if (kind === "nil" && !fill) return owner === definitions ? undefined : defaultShading ?? 0n;
      const color = await attribute(owner, property, "color");
      const paint = docxShading(kind, fill ? await small(owner.text(fill)) : undefined, color ? await small(owner.text(color)) : undefined, false, "run");
      return paint === undefined ? 0n : BigInt(parseInt(paint, 16) + 1);
    };
    const emphasisKind = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "em");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      return Math.max(0, ["none", "dot", "circle", "comma", "underDot"].indexOf(value ? await small(owner.text(value)) : ""));
    };
    const retain = async (source: AsyncIterable<Uint8Array>): Promise<SofficeSnapshot> => {
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of source) { context.signal.throwIfAborted(); await storage.append(bytes); size += bytes.length; }
      return {position, size};
    };
    const fontFamily = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined, script?: "eastAsia" | "cs") => {
      const fonts = await child(owner, properties, "rFonts");
      if (!fonts) return undefined;
      for (const slot of script ? [script] : ["ascii", "hAnsi"]) {
        // Theme ownership stays with the existing font resolver.
        if (await attribute(owner, fonts, slot === "cs" ? "cstheme" : slot + "Theme")) return "";
        const value = await attribute(owner, fonts, slot);
        if (value) {
          const family = await small(owner.text(value));
          return script ? family : family.trim();
        }
      }
      return undefined;
    };
    const size = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined, name = "sz") => {
      if (name === "szCs" && !pdf) return undefined;
      const property = await child(owner, properties, name);
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      return BigInt(docxRunSize(value ? await small(owner.text(value)) : "") * 2);
    };
    const baseline = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "position");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      return docxRunPosition(value ? await small(owner.text(value)) : "") || undefined;
    };
    const tracking = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "spacing");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      return docxRunSpacing(value ? await small(owner.text(value)) : "");
    };
    const brackets = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "eastAsianLayout");
      if (!property) return undefined;
      const value = await attribute(owner, property, "combineBrackets");
      // Rotation, compression and IDs alone do not author a combine item.
      if (!value && !await attribute(owner, property, "combine")) return undefined;
      // Zero is absent; one-based bracket kinds retain an authored combine reset.
      return BigInt(Math.max(0, Object.keys(docxCombineBrackets).indexOf(value ? await small(owner.text(value)) : "none")) + 1);
    };
    const combine = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "eastAsianLayout");
      if (!property) return undefined;
      const value = await attribute(owner, property, "combine");
      if (!value && !await attribute(owner, property, "combineBrackets")) return undefined;
      return value ? ["1", "true", "on"].includes(await small(owner.text(value))) : false;
    };
    const rotation = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "eastAsianLayout");
      if (!property) return undefined;
      const value = await attribute(owner, property, "vert");
      if (!value && !await attribute(owner, property, "vertCompress")) return undefined;
      return value && ["1", "true", "on"].includes(await small(owner.text(value))) ? 2n : 1n;
    };
    const horizontalScale = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "w");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      return BigInt(docxRunScale(value ? await small(owner.text(value)) : ""));
    };
    const kerning = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = pdf && await child(owner, properties, "kern");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val"), text = value ? await small(owner.text(value)) : "";
      const threshold = Number(text);
      if (!text.trim() || !Number.isInteger(threshold) || threshold < 0) throw new Error("Invalid DOCX kerning threshold");
      // Writer imports Word's threshold as automatic kerning, regardless of size.
      return threshold !== 0;
    };
    const underline = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = await child(owner, properties, "u");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      const kind = docxRunUnderline(value ? await small(owner.text(value)) : undefined);
      const paint = await attribute(owner, property, "color");
      const themed = !!(await attribute(owner, property, "themeColor") || await attribute(owner, property, "themeTint") || await attribute(owner, property, "themeShade"));
      const color = docxRunUnderlineColor(paint ? await small(owner.text(paint)) : undefined, themed, implicitPdfDefaults);
      return (!value ? 1n << 33n : kind === 0 ? 1n << 32n : 0n) | (kind === 3 ? 1n << 31n : 0n) | BigInt(kind) << 25n | (!paint && !themed ? 1n << 30n : color === undefined ? 0n : BigInt(parseInt(color, 16) + 1));
    };
    const verticalAlign = async (owner: RetainedXmlDocument, properties: RetainedXmlNode | undefined) => {
      const property = await child(owner, properties, "vertAlign");
      if (!property) return undefined;
      const value = await attribute(owner, property, "val");
      const alignment = value ? await small(owner.text(value)) : "";
      return alignment === "superscript" ? 1n : alignment === "subscript" ? 2n : alignment === "baseline" ? 3n : 0n;
    };
    // Low five bits hold flags, the next eleven hold half-point size, bit 16
    // holds automatic kerning, bits 17–41 hold RGB + 1 (0x1000001 means auto), bit 42 holds strike, bits 43–47
    // hold the highlight palette index + 1 (17 retains an explicit reset), bits 48–49 hold vertical alignment (3 is an explicit baseline reset),
    // Bit 50 holds hidden text, bit 51 holds character combination, and bits 52–61 hold horizontal scale percent. Underline kind and RGB + 1
    // share their own table (kind above the low 25 color bits).
    // Bits 62 and 63 hold outline and emboss, independent of size, spacing and scale.
    const paint = async (owner: RetainedXmlDocument, property: RetainedXmlNode, active: bigint) => {
      const value = await attribute(owner, property, "val");
      const themed = !!(await attribute(owner, property, "themeColor") || await attribute(owner, property, "themeTint") || await attribute(owner, property, "themeShade"));
      const text = value ? await small(owner.text(value)) : undefined;
      const color = docxRunColor(text, themed);
      return (active & ~(33554431n << 17n)) | ((text === "auto" ? 0x1000001n : color === undefined ? 0n : BigInt(parseInt(color, 16) + 1)) << 17n);
    };
    const highlight = async (owner: RetainedXmlDocument, property: RetainedXmlNode, active: bigint) => {
      const value = await attribute(owner, property, "val");
      const setting = value ? await small(owner.text(value)) : undefined;
      const color = docxNoteHighlight(setting);
      return (active & ~(31n << 43n)) | (BigInt(setting === "none" ? 17 : color === undefined ? 0 : Object.values(docxNoteHighlightColors).indexOf(color) + 1) << 43n);
    };
    let defaultRotation = 0n;
    let defaultBrackets = 0n;
    let defaultUnderline = 0n;
    // Writer initializes CTL independently of Western size (half-points).
    let defaultSizeCs = implicitPdfDefaults ? 24n : 0n;
    let defaultBoldCs = false;
    let defaultItalicCs = false;
    let defaultTurkish = false;
    let defaultLanguage = 0n, defaultLanguageAsian = 0n, defaultLanguageComplex = 0n;
    let defaultSpacing: number | undefined;
    let defaultDoubleStrike = false, defaultShadow = false, defaultImprint = false, defaultEmphasis = -1, defaultBorder = 0n;
    let defaultShading: bigint | undefined;
    let defaultAsianSize = 12;
    let defaults = pdf ? 65536n : 0n, defaultStyle: RetainedXmlNode | undefined, styleCount = 0;
    const anchorStyles: {footnote?: RetainedXmlNode; endnote?: RetainedXmlNode} = {};
    let footnoteStyle: RetainedXmlNode | undefined, endnoteStyle: RetainedXmlNode | undefined;
    if (definitions) {
      const documentDefaults = await child(definitions, definitions.root, "docDefaults");
      const runDefaults = await child(definitions, documentDefaults, "rPrDefault");
      const properties = await child(definitions, runDefaults, "rPr");
      defaultAsianSize = Number(await size(definitions, properties) ?? 24n) / 2;
      defaultBrackets = await brackets(definitions, properties) ?? 0n;
      defaultSizeCs = await size(definitions, properties, "szCs") ?? (implicitPdfDefaults ? (runDefaults ? 20n : 24n) : 0n);
      const boldCs = pdf && await child(definitions, properties, "bCs");
      defaultBoldCs = !!boldCs && await enabled(definitions, boldCs);
      const italicCs = pdf && await child(definitions, properties, "iCs");
      defaultItalicCs = !!italicCs && await enabled(definitions, italicCs);
      defaultTurkish = await turkish(definitions, properties) ?? false;
      defaultLanguage = await language(definitions, properties) ?? 0n;
      defaultLanguageAsian = await language(definitions, properties, "eastAsia") ?? 0n;
      defaultLanguageComplex = await language(definitions, properties, "bidi") ?? 0n;
      defaultDoubleStrike = await doubleStrike(definitions, properties) ?? false;
      defaultBorder = await runBorder(definitions, properties) ?? 0n;
      defaultShading = await runShading(definitions, properties);
      defaultSpacing = await tracking(definitions, properties);
      const shadow = pdf && await child(definitions, properties, "shadow");
      defaultShadow = !!shadow && await enabled(definitions, shadow);
      const imprint = pdf && await child(definitions, properties, "imprint");
      defaultImprint = !!imprint && await enabled(definitions, imprint);
      defaultEmphasis = await emphasisKind(definitions, properties) ?? -1;
      // Writer applies its 10pt Western default only when rPrDefault is present.
      defaults = (await size(definitions, properties) ?? (pdf && runDefaults ? 20n : 0n)) << 5n;
      for (const [name, bit] of [["caps", 1n], ["b", 2n], ["i", 4n], ["smallCaps", 16n], ["vanish", 1n << 50n], ["strike", 1n << 42n], ["outline", pdf ? 1n << 62n : 0n], ["emboss", pdf ? 1n << 63n : 0n]] as const) {
        const value = await child(definitions, properties, name);
        if (value && await enabled(definitions, value)) defaults |= bit;
      }
      if (await combine(definitions, properties)) defaults |= 1n << 51n;
      defaultRotation = await rotation(definitions, properties) ?? 0n;
      defaults |= (await horizontalScale(definitions, properties) ?? 0n) << 52n;
      defaults |= (await verticalAlign(definitions, properties) ?? 0n) << 48n;
      defaultUnderline = inheritRetainedDocxUnderline(await underline(definitions, properties), 0n);
      // Writer resets automatic kerning only when document run defaults are present.
      if (await kerning(definitions, properties) ?? (pdf && !runDefaults)) defaults |= 65536n;
      const color = await child(definitions, properties, "color");
      if (color) defaults = await paint(definitions, color, defaults);
      for await (const style of definitions.children(definitions.root)) {
        if (style.kind !== "element" || !await word(definitions, style, "style")) continue;
        const id = await attribute(definitions, style, "styleId");
        const type = await attribute(definitions, style, "type"), fallback = await attribute(definitions, style, "default");
        if (pdf && type && await small(definitions.text(type)) === "character") {
          const name = await child(definitions, style, "name");
          const value = name && await attribute(definitions, name, "val");
          // The pdf flag also enables editable properties; gate only actual PDF imports.
          if (implicitPdfDefaults) {
            // Long names are valid even when the bounded label helper cannot read them.
            let nonempty = false;
            if (value) for await (const bytes of definitions.text(value)) {
              if (bytes.length) { nonempty = true; break; }
            }
            if (!nonempty) continue;
          }
          const label = value && await small(definitions.text(value));
          const anchorKind = docxNoteAnchorKind(label);
          if (anchorKind) anchorStyles[anchorKind] = style;
          if (label === "footnote reference" || label === "Footnote Reference") footnoteStyle = style;
          if (label === "endnote reference" || label === "Endnote Reference") endnoteStyle = style;
        }
        if (id) { await names.set(await retain(definitions.text(id)), {position: definitions.reference(style), size: 0}); styleCount++; }
        if (type && fallback && await small(definitions.text(type)) === "paragraph" && ["true", "1", "on"].includes(await small(definitions.text(fallback)))) defaultStyle = style;
      }
    }
    let unnamedDefaultStyle: number | undefined;
    if (implicitPdfDefaults && definitions && defaultStyle) {
      const name = await child(definitions, defaultStyle, "name");
      const value = name && await attribute(definitions, name, "val");
      let nonempty = false;
      if (value) for await (const bytes of definitions.text(value)) {
        if (bytes.length) { nonempty = true; break; }
      }
      if (!nonempty) unnamedDefaultStyle = definitions.reference(defaultStyle);
    }
    const lookup = async (owner: RetainedXmlDocument, selector: RetainedXmlNode | undefined) => {
      const id = selector && await attribute(owner, selector, "val");
      const entry = id && await names.get(await retain(owner.text(id)));
      return entry && definitions ? definitions.node(entry.position) : undefined;
    };
    const characterStyles = new IntegerTable(storage), characterStyleColors = new IntegerTable(storage), characterStyleSizes = new IntegerTable(storage), characterStyleSizesCs = new IntegerTable(storage), characterStyleFonts = new IntegerTable(storage), characterStyleAsianFonts = new IntegerTable(storage), characterStyleComplexFonts = new IntegerTable(storage), characterStyleUnderlines = new IntegerTable(storage), characterStyleBolds = new IntegerTable(storage), characterStyleBoldsCs = new IntegerTable(storage), characterStyleItalics = new IntegerTable(storage), characterStyleItalicsCs = new IntegerTable(storage), characterStyleKernings = new IntegerTable(storage), characterStyleSpacings = new IntegerTable(storage), characterStyleScales = new IntegerTable(storage), characterStyleCombines = new IntegerTable(storage), characterStyleShadings = new IntegerTable(storage), characterStyleBorders = new IntegerTable(storage), characterStyleStrikes = new IntegerTable(storage), characterStyleHidden = new IntegerTable(storage), characterStyleCaps = new IntegerTable(storage), characterStyleImprints = new IntegerTable(storage), characterStyleEmbosses = new IntegerTable(storage), characterStyleShadows = new IntegerTable(storage), characterStyleEmphases = new IntegerTable(storage), characterStyleSmallCaps = new IntegerTable(storage), characterStyleOutlines = new IntegerTable(storage), characterStyleRotations = new IntegerTable(storage), characterStyleVerticalAligns = new IntegerTable(storage), characterStyleLanguages = new IntegerTable(storage), characterStyleLanguagesAsian = new IntegerTable(storage), characterStyleLanguagesComplex = new IntegerTable(storage), retainedCharacterStyles = new IntegerTable(storage);
    const characterStyleDefinitions = new RetainedSpans(storage, context.signal);
    const characterStyle = async (selected: RetainedXmlNode | undefined) => {
      let first = 0;
      for (let style = selected; style && definitions;) {
        await yieldTurn(context.signal);
        const type = await attribute(definitions, style, "type");
        if (!type || await small(definitions.text(type)) !== "character") break;
        const id = definitions.reference(style) + 1;
        first ||= id;
        if (await retainedCharacterStyles.get(BigInt(id))) break;
        await retainedCharacterStyles.set(BigInt(id), 1n);
        const label = await child(definitions, style, "name");
        const name = label && await attribute(definitions, label, "val") || await attribute(definitions, style, "styleId");
        const span = name ? await retain(definitions.text(name)) : {position: 0, size: 0};
        const parent = await lookup(definitions, await child(definitions, style, "basedOn"));
        const parentType = parent && await attribute(definitions, parent, "type");
        const validParent = parentType && await small(definitions.text(parentType)) === "character" ? parent : undefined;
        const properties = await child(definitions, style, "rPr");
        const color = await child(definitions, properties, "color");
        const rgb = color ? Number(await paint(definitions, color, 0n) >> 17n) : 0;
        const halfPoints = Number(await size(definitions, properties) ?? 0n);
        const font = new TextEncoder().encode(await fontFamily(definitions, properties) ?? "");
        const fontPosition = font.length ? await storage.append(font) : 0;
        const asianFont = new TextEncoder().encode(await fontFamily(definitions, properties, "eastAsia") ?? "");
        const asianFontPosition = asianFont.length ? await storage.append(asianFont) : 0;
        const complexFont = new TextEncoder().encode(await fontFamily(definitions, properties, "cs") ?? "");
        const complexFontPosition = complexFont.length ? await storage.append(complexFont) : 0;
        const bytes = new Uint8Array(154), view = new DataView(bytes.buffer);
        // The combine flag and brackets form one item, including authored resets.
        const authoredCombine = await combine(definitions, properties);
        bytes[136] = authoredCombine === undefined ? 0 : authoredCombine ? 2 : 1;
        bytes[137] = Number(await brackets(definitions, properties) ?? 0n);
        view.setUint16(134, Number(await size(definitions, properties, "szCs") ?? 0n));
        view.setBigUint64(126, await runBorder(definitions, properties) ?? 0n);
        view.setFloat64(102, Number(await language(definitions, properties) ?? 0n));
        view.setFloat64(138, Number(await language(definitions, properties, "eastAsia") ?? 0n));
        view.setFloat64(146, Number(await language(definitions, properties, "bidi") ?? 0n));
        const authoredStrike = await child(definitions, properties, "strike");
        const authoredDoubleStrike = await doubleStrike(definitions, properties);
        // 0 omitted, 1 off, 2 single, 3 double; dstrike owns the shared item.
        bytes[101] = authoredDoubleStrike !== undefined ? authoredDoubleStrike ? 3 : 1
          : authoredStrike ? await enabled(definitions, authoredStrike) ? 2 : 1 : 0;
        bytes[96] = Number(await verticalAlign(definitions, properties) ?? 0n);
        // Bits 5..6 retain character rotation: omitted, horizontal, vertical.
        bytes[96] |= Number(await rotation(definitions, properties) ?? 0n) << 5;
        // Bits 2..4 retain emphasis: zero omits, one resets, two..five mark.
        bytes[96] |= ((await emphasisKind(definitions, properties) ?? -1) + 1) << 2;
        // Zero is omission; one is transparent; higher values retain RGB + 2.
        view.setUint32(97, Number((await runShading(definitions, properties) ?? -1n) + 1n));
        const authoredHidden = await child(definitions, properties, "vanish");
        bytes[95] = authoredHidden ? await enabled(definitions, authoredHidden) ? 2 : 1 : 0;
        const authoredOutline = await child(definitions, properties, "outline");
        // Bits 4..5 distinguish omitted, disabled and enabled outline.
        if (authoredOutline) bytes[95] |= (await enabled(definitions, authoredOutline) ? 2 : 1) << 4;
        const authoredCaps = await child(definitions, properties, "caps");
        const authoredSmallCaps = await child(definitions, properties, "smallCaps");
        // Share the flags byte: visibility in bits 0..1, font variant in 2..3.
        // Either case tag replaces the shared case mode; uppercase wins ties.
        if (authoredCaps || authoredSmallCaps) bytes[95] |=
          (authoredSmallCaps && await enabled(definitions, authoredSmallCaps) && !(authoredCaps && await enabled(definitions, authoredCaps)) ? 2 : 1) << 2;
        // Bits 6..7 retain uppercase omission, reset and enabled independently.
        if (authoredCaps || authoredSmallCaps && validParent) bytes[95] |=
          (authoredCaps && await enabled(definitions, authoredCaps) ? 2 : 1) << 6;
        // Preserve omission separately from an authored false reset.
        const authoredKerning = await kerning(definitions, properties);
        bytes[87] = authoredKerning === undefined ? 0 : authoredKerning ? 2 : 1;
        // Kerning uses bits 0..1; shadow uses 2..3 for omission, off and on.
        const authoredShadow = await child(definitions, properties, "shadow");
        bytes[87] |= (authoredShadow ? await enabled(definitions, authoredShadow) ? 2 : 1 : 0) << 2;
        // Bits 4..5 retain embossed relief omission, off and on.
        const authoredEmboss = await child(definitions, properties, "emboss");
        bytes[87] |= (authoredEmboss ? await enabled(definitions, authoredEmboss) ? 2 : 1 : 0) << 4;
        // Imprint uses bits 6..7 for omission, off and on.
        const authoredImprint = await child(definitions, properties, "imprint");
        bytes[87] |= (authoredImprint ? await enabled(definitions, authoredImprint) ? 2 : 1 : 0) << 6;
        // Signed twips and presence are separate so authored zero stays a reset.
        const authoredSpacing = await tracking(definitions, properties);
        view.setInt32(88, authoredSpacing ?? 0);
        bytes[92] = authoredSpacing === undefined ? 0 : 1;
        // Scale is normalized to 1..600; zero retains omission.
        view.setUint16(93, Number(await horizontalScale(definitions, properties) ?? 0n));
        view.setFloat64(110, complexFontPosition);
        view.setFloat64(118, complexFont.length);
        view.setFloat64(71, asianFontPosition);
        view.setFloat64(79, asianFont.length);
        const authoredItalic = await child(definitions, properties, "i");
        bytes[66] = authoredItalic ? await enabled(definitions, authoredItalic) ? 2 : 1 : 0;
        // Bits 2..3 retain independent complex-script posture: omitted, normal, italic.
        const authoredItalicCs = await child(definitions, properties, "iCs");
        bytes[66] |= (authoredItalicCs ? await enabled(definitions, authoredItalicCs) ? 2 : 1 : 0) << 2;
        const authoredBold = await child(definitions, properties, "b");
        bytes[65] = authoredBold ? await enabled(definitions, authoredBold) ? 2 : 1 : 0;
        // Western weight uses bits 0..1; complex weight uses 2..3.
        const authoredBoldCs = await child(definitions, properties, "bCs");
        bytes[65] |= (authoredBoldCs ? await enabled(definitions, authoredBoldCs) ? 2 : 1 : 0) << 2;
        const authoredUnderline = await underline(definitions, properties);
        bytes[64] = authoredUnderline === undefined || authoredUnderline & (1n << 33n) ? 0 : Number((authoredUnderline >> 25n) & 31n) + 1;
        view.setUint32(67, Number((authoredUnderline ?? 0n) & ((1n << 25n) - 1n)));
        for (const [index, value] of [id, span.position, span.size, validParent ? definitions.reference(validParent) + 1 : 0, rgb, halfPoints, fontPosition, font.length].entries()) view.setFloat64(index * 8, value);
        await characterStyleDefinitions.add({position: await storage.append(bytes), size: bytes.length});
        style = validParent;
      }
      return first;
    };
    const inherit = async (style: RetainedXmlNode | undefined, active: bigint, paragraph = false, activeSpacing = defaultSpacing, activeShadow = defaultShadow, activeImprint = defaultImprint, activeEmphasis = defaultEmphasis, activeShading = defaultShading, activeBorder = defaultBorder, activeDoubleStrike = defaultDoubleStrike, activeTurkish = defaultTurkish, activeSizeCs = defaultSizeCs, activeItalicCs = defaultItalicCs, activeBoldCs = defaultBoldCs, activeUnderline = defaultUnderline, activeBrackets = defaultBrackets, activeRotation = defaultRotation, activeLanguage = defaultLanguage, activeLanguageAsian = defaultLanguageAsian, activeLanguageComplex = defaultLanguageComplex) => {
      let boldDefined = false, italicDefined = false, smallCapsDefined = false, capsDefined = false, strikeDefined = false, embossDefined = false, outlineDefined = false, shadowDefined = false, imprintDefined = false;
      let inheritedHidden: boolean | undefined;
      let inheritedPosition: number | undefined;
      let inheritedBrackets: bigint | undefined;
      let inheritedCase: bigint | undefined;
      let inheritedBoldCs: boolean | undefined;
      let inheritedItalicCs: boolean | undefined;
      let inheritedBold: boolean | undefined, inheritedItalic: boolean | undefined, inheritedOutline: boolean | undefined, inheritedShadow: boolean | undefined;
      let inheritedRelief: "emboss" | "imprint" | "none" | undefined;
      let inheritedCombine: boolean | undefined;
      let inheritedRotation: bigint | undefined;
      let inheritedSizeCs: bigint | undefined;
      let inheritedTurkish: boolean | undefined;
      let inheritedLanguage: bigint | undefined, inheritedLanguageAsian: bigint | undefined, inheritedLanguageComplex: bigint | undefined;
      let inheritedDoubleStrike: boolean | undefined;
      let inheritedStrike: boolean | "double" | undefined;
      let inheritedSingleStrike: boolean | undefined;
      let inheritedBorder: bigint | undefined;
      let inheritedShading: bigint | undefined;
      let inheritedEmphasis: number | undefined;
      let inheritedSpacing: number | undefined, inheritedScale: bigint | undefined;
      let inheritedFont: string | undefined, inheritedAsianFont: string | undefined, inheritedComplexFont: string | undefined;
      let inheritedSize: bigint | undefined, inheritedAlignment: bigint | undefined;
      let inheritedVerticalAlign = false;
      let inheritedUnderline: Awaited<ReturnType<typeof underline>>;
      let colored = false, highlighted = false, inheritedKerning: boolean | undefined;
      for (let visited = 0; style && definitions; visited++) {
        if (visited % 64 === 0) await yieldTurn(context.signal);
        if (visited >= styleCount) throw new Error("Invalid DOCX style inheritance cycle");
        const properties = await child(definitions, style, "rPr");
        inheritedFont ??= await fontFamily(definitions, properties);
        inheritedAsianFont ??= await fontFamily(definitions, properties, "eastAsia");
        inheritedComplexFont ??= await fontFamily(definitions, properties, "cs");
        if (paragraph) inheritedPosition ??= await baseline(definitions, properties);
        inheritedBrackets ??= await brackets(definitions, properties);
        inheritedCombine ??= await combine(definitions, properties);
        inheritedRotation ??= await rotation(definitions, properties);
        inheritedSizeCs ??= await size(definitions, properties, "szCs");
        const boldCs = pdf && await child(definitions, properties, "bCs");
        if (boldCs) inheritedBoldCs ??= await enabled(definitions, boldCs);
        if (boldCs && await enabled(definitions, boldCs)) activeBoldCs = !activeBoldCs;
        const italicCs = pdf && await child(definitions, properties, "iCs");
        if (italicCs) inheritedItalicCs ??= await enabled(definitions, italicCs);
        if (italicCs && await enabled(definitions, italicCs)) activeItalicCs = !activeItalicCs;
        inheritedTurkish ??= await turkish(definitions, properties);
        inheritedLanguage ??= await language(definitions, properties);
        inheritedLanguageAsian ??= await language(definitions, properties, "eastAsia");
        inheritedLanguageComplex ??= await language(definitions, properties, "bidi");
        const styleDoubleStrike = await doubleStrike(definitions, properties);
        if (pdf && inheritedStrike === undefined && styleDoubleStrike !== undefined)
          inheritedStrike = styleDoubleStrike ? "double" : false;
        inheritedBorder ??= await runBorder(definitions, properties);
        inheritedShading ??= await runShading(definitions, properties);
        const shadow = pdf && await child(definitions, properties, "shadow");
        if (shadow) shadowDefined = true;
        if (shadow) inheritedShadow ??= await enabled(definitions, shadow);
        const imprint = pdf && await child(definitions, properties, "imprint");
        if (imprint) imprintDefined = true;
        const emboss = pdf && await child(definitions, properties, "emboss");
        if (emboss) embossDefined = true;
        const imprintEnabled = imprint && await enabled(definitions, imprint);
        const embossEnabled = emboss && await enabled(definitions, emboss);
        if (inheritedRelief === undefined && (emboss || imprint))
          inheritedRelief = imprintEnabled ? "imprint" : embossEnabled ? "emboss" : "none";
        inheritedEmphasis ??= await emphasisKind(definitions, properties);
        inheritedScale ??= await horizontalScale(definitions, properties);
        inheritedSpacing ??= await tracking(definitions, properties);
        if (inheritedAlignment === undefined) {
          inheritedAlignment = await verticalAlign(definitions, properties);
          inheritedVerticalAlign = inheritedAlignment !== undefined;
        }
        if (inheritedAlignment === undefined) {
          // Character positions and positive paragraph positions import as
          // automatic script at this level, before weaker basedOn properties.
          const position = await baseline(definitions, properties);
          if (position !== undefined && (!paragraph || position > 0)) inheritedAlignment = position > 0 ? 1n : 2n;
        }
        if (inheritedSize === undefined) {
          const value = await size(definitions, properties);
          // Retain validation and other properties of the unnamed default style.
          if (definitions.reference(style) !== unnamedDefaultStyle) inheritedSize = value;
        }
        const parentUnderline = await underline(definitions, properties);
        if (parentUnderline !== undefined) inheritedUnderline = inheritRetainedDocxUnderline(inheritedUnderline, paragraph || inheritedUnderline === undefined ? parentUnderline : parentUnderline & ~((1n << 25n) - 1n | (1n << 30n)));
        inheritedKerning ??= await kerning(definitions, properties);
        // Word run properties in styles toggle the inherited value; direct
        // formatting below assigns it, including an explicit false reset.
        let caseMode: bigint | undefined;
        for (const [name, bit] of [["caps", 1n], ["b", 2n], ["i", 4n], ["smallCaps", 16n], ["vanish", 1n << 50n], ["strike", 1n << 42n], ["outline", pdf ? 1n << 62n : 0n]] as const) {
          const property = await child(definitions, properties, name);
          if (name === "b" && property) boldDefined = true;
          if (name === "i" && property) italicDefined = true;
          if (name === "smallCaps" && property) smallCapsDefined = true;
          if (name === "caps" && property) capsDefined = true;
          if (name === "strike" && property) strikeDefined = true;
          if (name === "outline" && property) outlineDefined = true;
          if (property) {
            const on = await enabled(definitions, property);
            if (name === "caps" || name === "smallCaps") {
              caseMode ??= 0n;
              if (on && caseMode !== 1n) caseMode = bit;
            } else if (name === "b") inheritedBold ??= on;
            else if (name === "i") inheritedItalic ??= on;
            else if (name === "vanish") inheritedHidden ??= on;
            else if (pdf && name === "outline") inheritedOutline ??= on;
            else if (pdf && name === "strike") {
              if (inheritedStrike === undefined) inheritedSingleStrike = on;
              inheritedStrike ??= on;
            }
            else if (on) active ^= bit;
          }
        }
        inheritedCase ??= caseMode;
        const color = !colored && await child(definitions, properties, "color");
        if (color) { active = await paint(definitions, color, active); colored = true; }
        // Writer ignores highlighting defined by character styles.
        const type = paragraph && await attribute(definitions, style, "type");
        const background = pdf && !highlighted && type && await small(definitions.text(type)) === "paragraph" && await child(definitions, properties, "highlight");
        if (background) { active = await highlight(definitions, background, active); highlighted = true; }
        style = await lookup(definitions, await child(definitions, style, "basedOn"));
      }
      // Resolve each chain before applying paragraph overrides and character toggles.
      if (paragraph && inheritedBold !== undefined) active = inheritedBold ? active | 2n : active & ~2n;
      else if (inheritedBold) active ^= 2n;
      else if (inheritedBold === false) active &= ~2n;
      if (paragraph && inheritedItalic !== undefined) active = inheritedItalic ? active | 4n : active & ~4n;
      else if (inheritedItalic) active ^= 4n;
      else if (inheritedItalic === false) active &= ~4n;
      if (paragraph && inheritedOutline !== undefined) active = inheritedOutline ? active | (1n << 62n) : active & ~(1n << 62n);
      else if (inheritedOutline) active ^= 1n << 62n;
      else if (inheritedOutline === false) active &= ~(1n << 62n);
      if (paragraph && inheritedShadow !== undefined) activeShadow = inheritedShadow;
      else if (inheritedShadow) activeShadow = !activeShadow;
      else if (inheritedShadow === false) activeShadow = false;
      if (paragraph && inheritedHidden !== undefined) active = inheritedHidden ? active | (1n << 50n) : active & ~(1n << 50n);
      else if (inheritedHidden) active ^= 1n << 50n;
      else if (inheritedHidden === false) active &= ~(1n << 50n);
      // The nearest authored strike mode wins within a chain, including resets.
      if (inheritedStrike !== undefined) {
        active = inheritedStrike === true && (paragraph || !(active & (1n << 42n))) ? active | (1n << 42n) : active & ~(1n << 42n);
        inheritedDoubleStrike = inheritedStrike === "double";
      }
      // The nearest case setting wins within a chain; only character layers toggle.
      if (inheritedCase !== undefined) active = (active & ~17n) | (paragraph ? inheritedCase : (active ^ inheritedCase) & inheritedCase);
      // The nearest relief mode wins within a chain; only character layers toggle.
      if (inheritedRelief !== undefined) {
        active = inheritedRelief === "emboss" && (paragraph || !(active & (1n << 63n))) ? active | (1n << 63n) : active & ~(1n << 63n);
        activeImprint = inheritedRelief === "imprint" && (paragraph || !activeImprint);
      }
      if (inheritedCombine !== undefined) active = inheritedCombine ? active | (1n << 51n) : active & ~(1n << 51n);
      activeRotation = inheritedRotation ?? activeRotation;
      if (inheritedScale !== undefined) active = (active & ~(1023n << 52n)) | (inheritedScale << 52n);
      if (inheritedAlignment !== undefined) active = (active & ~(3n << 48n)) | (inheritedAlignment << 48n);
      // Only paragraph/table properties merge paint; character items replace it.
      if (inheritedUnderline !== undefined) activeUnderline = inheritRetainedDocxUnderline(inheritedUnderline, paragraph ? activeUnderline : activeUnderline & ~((1n << 25n) - 1n | (1n << 30n)));
      if (inheritedKerning !== undefined) active = inheritedKerning ? active | 65536n : active & ~65536n;
      return {inheritedCombine, inheritedBoldCs, inheritedItalicCs, inheritedSizeCs, inheritedRelief, inheritedShadow, inheritedOutline, inheritedSingleStrike, inheritedCase, inheritedVerticalAlign, inheritedHidden, colored, inheritedScale, inheritedSpacing, inheritedKerning, inheritedFont, inheritedAsianFont, inheritedComplexFont, inheritedPosition, inheritedLanguage, activeLanguage: inheritedLanguage ?? activeLanguage, inheritedLanguageAsian, activeLanguageAsian: inheritedLanguageAsian ?? activeLanguageAsian, inheritedLanguageComplex, activeLanguageComplex: inheritedLanguageComplex ?? activeLanguageComplex, activeRotation, inheritedRotation, inheritedEmphasis, inheritedShading, inheritedDoubleStrike, inheritedUnderline, inheritedSize, boldDefined, italicDefined, smallCapsDefined, capsDefined, strikeDefined, embossDefined, outlineDefined, shadowDefined, imprintDefined, activeBrackets: inheritedBrackets ?? activeBrackets, activeUnderline, activeBoldCs, activeItalicCs, activeSizeCs: inheritedSizeCs ?? activeSizeCs, activeTurkish: inheritedTurkish ?? activeTurkish, active: inheritedSize === undefined ? active : (active & ~(2047n << 5n)) | (inheritedSize << 5n), activeSpacing: inheritedSpacing ?? activeSpacing, activeShadow, activeImprint, activeEmphasis: inheritedEmphasis ?? activeEmphasis, activeShading: inheritedShading ?? activeShading, inheritedBorder, activeBorder: inheritedBorder ?? activeBorder, activeDoubleStrike: inheritedDoubleStrike ?? activeDoubleStrike};
    };
    // Writer resets generated note-number underline, weight and posture, then applies its dedicated
    // character style by canonical name, independently of placeholder binding.
    const noteLabelFonts = {
      footnote: await inherit(footnoteStyle, 0n),
      endnote: await inherit(endnoteStyle, 0n)
    };
    const footnoteAnchorSize = definitions ? await size(definitions, await child(definitions, anchorStyles.footnote, "rPr")) : undefined;
    const endnoteAnchorSize = definitions ? await size(definitions, await child(definitions, anchorStyles.endnote, "rPr")) : undefined;
    const footnoteAnchorColor = definitions ? await child(definitions, await child(definitions, anchorStyles.footnote, "rPr"), "color") : undefined;
    const endnoteAnchorColor = definitions ? await child(definitions, await child(definitions, anchorStyles.endnote, "rPr"), "color") : undefined;
    const footnoteAnchorUnderline = definitions ? await underline(definitions, await child(definitions, anchorStyles.footnote, "rPr")) : undefined;
    const endnoteAnchorUnderline = definitions ? await underline(definitions, await child(definitions, anchorStyles.endnote, "rPr")) : undefined;
    const footnoteAnchorBold = definitions ? await child(definitions, await child(definitions, anchorStyles.footnote, "rPr"), "b") : undefined;
    const endnoteAnchorBold = definitions ? await child(definitions, await child(definitions, anchorStyles.endnote, "rPr"), "b") : undefined;
    const footnoteAnchorItalic = definitions ? await child(definitions, await child(definitions, anchorStyles.footnote, "rPr"), "i") : undefined;
    const endnoteAnchorItalic = definitions ? await child(definitions, await child(definitions, anchorStyles.endnote, "rPr"), "i") : undefined;
    const footnoteAnchorStrike = definitions ? await child(definitions, await child(definitions, anchorStyles.footnote, "rPr"), "strike") : undefined;
    const endnoteAnchorStrike = definitions ? await child(definitions, await child(definitions, anchorStyles.endnote, "rPr"), "strike") : undefined;
    // Source element names start after byte zero; reserve zero for the default paragraph font.
    await runProperties.set(0n, (await inherit(defaultStyle, defaults, true)).active);
    defaultAsianSize = Number(((await inherit(defaultStyle, BigInt(defaultAsianSize * 2) << 5n, true)).active >> 5n) & 2047n) / 2;
    const body = await word(document, document.root, "document");
    const story = await word(document, document.root, "hdr") || await word(document, document.root, "ftr");
    const note = pdf && (await word(document, document.root, "footnotes") || await word(document, document.root, "endnotes"));
    let count = 0;
    let explicitParagraphStyle = false;
    for await (const {node, depth} of document.nodes()) {
      context.signal.throwIfAborted();
      if (++count % 256 === 0) await yieldTurn(context.signal);
      if (node.kind !== "element") continue;
      let active = depth > 1 ? await scopes.get(BigInt(depth - 1)) ?? defaults : defaults;
      let activePosition = depth > 1 ? await positionScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let activeRotation = depth > 1 ? await rotationScopes.get(BigInt(depth - 1)) ?? defaultRotation : defaultRotation;
      let activeBrackets = depth > 1 ? await combineBracketScopes.get(BigInt(depth - 1)) ?? defaultBrackets : defaultBrackets;
      let activeUnderline = depth > 1 ? await underlineScopes.get(BigInt(depth - 1)) ?? defaultUnderline : defaultUnderline;
      let activeBoldCs = depth > 1 ? Boolean(await boldCsScopes.get(BigInt(depth - 1)) ?? BigInt(defaultBoldCs)) : defaultBoldCs;
      let activeItalicCs = depth > 1 ? Boolean(await italicCsScopes.get(BigInt(depth - 1)) ?? BigInt(defaultItalicCs)) : defaultItalicCs;
      let activeSizeCs = depth > 1 ? await sizeCsScopes.get(BigInt(depth - 1)) ?? defaultSizeCs : defaultSizeCs;
      let activeLanguage = depth > 1 ? await languageScopes.get(BigInt(depth - 1)) ?? defaultLanguage : defaultLanguage;
      let activeLanguageAsian = depth > 1 ? await languageAsianScopes.get(BigInt(depth - 1)) ?? defaultLanguageAsian : defaultLanguageAsian;
      let activeLanguageComplex = depth > 1 ? await languageComplexScopes.get(BigInt(depth - 1)) ?? defaultLanguageComplex : defaultLanguageComplex;
      let activeTurkish = depth > 1 ? Boolean(await turkishCaseScopes.get(BigInt(depth - 1)) ?? BigInt(defaultTurkish)) : defaultTurkish;
      let activeDoubleStrike = depth > 1 ? Boolean(await doubleStrikeScopes.get(BigInt(depth - 1)) ?? BigInt(defaultDoubleStrike)) : defaultDoubleStrike;
      let activeImprint = depth > 1 ? Boolean(await imprintScopes.get(BigInt(depth - 1)) ?? BigInt(defaultImprint)) : defaultImprint;
      let activeShadow = depth > 1 ? Boolean(await shadowScopes.get(BigInt(depth - 1)) ?? BigInt(defaultShadow)) : defaultShadow;
      const scopedSpacing = depth > 1 ? await spacingScopes.get(BigInt(depth - 1)) : undefined;
      let activeSpacing = scopedSpacing === undefined ? defaultSpacing : scopedSpacing === 4294967296n ? undefined : Number(scopedSpacing) - 2147483648;
      let activeBorder = depth > 1 ? await borderScopes.get(BigInt(depth - 1)) ?? defaultBorder : defaultBorder;
      const scopedShading = depth > 1 ? await shadingScopes.get(BigInt(depth - 1)) : undefined;
      let activeShading = scopedShading === undefined ? defaultShading : scopedShading ? scopedShading - 1n : undefined;
      let activeEmphasis = depth > 1 ? Number(await emphasisScopes.get(BigInt(depth - 1)) ?? BigInt(defaultEmphasis + 1)) - 1 : defaultEmphasis;
      let tableBold = depth > 1 ? await tableBoldScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableItalic = depth > 1 ? await tableItalicScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableSmallCap = depth > 1 ? await tableSmallCapsScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableCap = depth > 1 ? await tableCapsScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableShadow = depth > 1 ? await tableShadowScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableImprint = depth > 1 ? await tableImprintScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableStrike = depth > 1 ? await tableStrikeScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableDoubleStrike = depth > 1 ? await tableDoubleStrikeScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let inheritedDoubleStrike: boolean | undefined;
      let inheritedSize: bigint | undefined;
      let tableOutline = depth > 1 ? await tableOutlineScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let tableEmboss = depth > 1 ? await tableEmbossScopes.get(BigInt(depth - 1)) ?? 0n : 0n;
      let boldDefined = false, italicDefined = false, smallCapsDefined = false, capsDefined = false, strikeDefined = false, embossDefined = false, outlineDefined = false, shadowDefined = false, imprintDefined = false;
      if (await word(document, node, "p")) {
        const tableColor = await tableColors?.get(BigInt(node.name.start));
        const tableHighlight = pdf ? await tableHighlights?.get(BigInt(node.name.start)) : undefined;
        const tableVerticalAlign = pdf ? await tableVerticalAligns?.get(BigInt(node.name.start)) : undefined;
        let paragraphDefaults = tableColor === undefined ? defaults : (defaults & ~(33554431n << 17n)) | (tableColor << 17n);
        if (tableVerticalAlign !== undefined) paragraphDefaults = (paragraphDefaults & ~(3n << 48n)) | (tableVerticalAlign << 48n);
        if (tableHighlight !== undefined) paragraphDefaults = (paragraphDefaults & ~(31n << 43n)) | (tableHighlight << 43n);
        const tableScale = pdf ? await tableScales?.get(BigInt(node.name.start)) : undefined;
        if (tableScale !== undefined) paragraphDefaults = (paragraphDefaults & ~(1023n << 52n)) | (tableScale << 52n);
        const selector = await child(document, await child(document, node, "pPr"), "pStyle");
        const paragraphStyle = await lookup(document, selector) ?? defaultStyle;
        explicitParagraphStyle = Boolean(selector);
        const tableSpacing = pdf ? await tableSpacings?.get(BigInt(node.name.start)) : undefined;
        const inherited = await inherit(paragraphStyle, paragraphDefaults, true, tableSpacing === undefined ? defaultSpacing : Number(tableSpacing) - 2147483648);
        ({activeLanguage, activeLanguageAsian, activeLanguageComplex, activeRotation, boldDefined, italicDefined, smallCapsDefined, capsDefined, strikeDefined, embossDefined, outlineDefined, shadowDefined, imprintDefined, activeBrackets, activeUnderline, active, activeSpacing, activeShadow, activeImprint, activeEmphasis, activeShading, activeBorder, activeDoubleStrike, activeTurkish, activeSizeCs, activeItalicCs, activeBoldCs} = inherited);
        // Retain only downward paragraph-style offsets; positive and character
        // style escapement have different import semantics. Store the percentage.
        // Resolve against the paragraph font before runs override its size.
        const paragraphSize = Number((active >> 5n) & 2047n) / 2 || 11;
        activePosition = BigInt(Math.min(13999, Math.round(-Math.min(0, inherited.inheritedPosition ?? 0) * 50 / paragraphSize)));
        activeEmphasis = inherited.inheritedEmphasis ?? Number((pdf ? await tableEmphases?.get(BigInt(node.name.start)) : undefined) ?? BigInt(defaultEmphasis));
        activeShading = inherited.inheritedShading ?? (pdf ? await tableShadings?.get(BigInt(node.name.start)) : undefined) ?? defaultShading;
        tableDoubleStrike = !pdf || strikeDefined || inherited.inheritedDoubleStrike !== undefined ? 0n : await tableDoubleStrikes?.get(BigInt(node.name.start)) ?? 0n;
        activeUnderline = inheritRetainedDocxUnderline(inherited.inheritedUnderline, (pdf ? await tableUnderlines?.get(BigInt(node.name.start)) : undefined) ?? defaultUnderline);
        // Headless Writer retains the hidden paragraph's dotted paint when a run becomes visible.
        if (pdf && (active & (1n << 50n)) && inherited.inheritedUnderline === undefined)
          activeUnderline = BigInt(docxRunUnderline("dotted")) << 25n;
        const tableSize = pdf ? await tableSizes?.get(BigInt(node.name.start)) : undefined;
        // Match Writer's compatibility exception only for the default paragraph style.
        const isDefault = paragraphStyle && defaultStyle && definitions!.reference(paragraphStyle) === definitions!.reference(defaultStyle);
        if (tableSize !== undefined && (inherited.inheritedSize === undefined || isDefault && !overrideTableStyleFontSize && (inherited.inheritedSize === 22n || inherited.inheritedSize === 24n)))
          active = (active & ~(2047n << 5n)) | (tableSize << 5n);
        tableBold = boldDefined ? 0n : await tableBolds?.get(BigInt(node.name.start)) ?? 0n;
        tableItalic = italicDefined ? 0n : await tableItalics?.get(BigInt(node.name.start)) ?? 0n;
        tableSmallCap = smallCapsDefined || capsDefined ? 0n : await tableSmallCaps?.get(BigInt(node.name.start)) ?? 0n;
        tableCap = smallCapsDefined || capsDefined ? 0n : await tableCaps?.get(BigInt(node.name.start)) ?? 0n;
        tableShadow = !pdf || shadowDefined ? 0n : await tableShadows?.get(BigInt(node.name.start)) ?? 0n;
        tableImprint = !pdf || imprintDefined || embossDefined ? 0n : await tableImprints?.get(BigInt(node.name.start)) ?? 0n;
        tableStrike = strikeDefined || inherited.inheritedDoubleStrike !== undefined ? 0n : await tableStrikes?.get(BigInt(node.name.start)) ?? 0n;
        tableOutline = !pdf || outlineDefined ? 0n : await tableOutlines?.get(BigInt(node.name.start)) ?? 0n;
        tableEmboss = !pdf || embossDefined || imprintDefined ? 0n : await tableEmbosses?.get(BigInt(node.name.start)) ?? 0n;
        await paragraphStyles.set(BigInt(node.name.start), active);
        if (activeRotation) await rotations.set(BigInt(node.name.start), activeRotation);
        if (activeEmphasis >= 0) await emphasis.set(BigInt(node.name.start), BigInt(activeEmphasis));
        if (activeBorder) await borders.set(BigInt(node.name.start), activeBorder);
        if (tableShadow ? tableShadow === 2n : activeShadow) await shadows.set(BigInt(node.name.start), 1n);
        if (tableImprint ? tableImprint === 2n : activeImprint) await imprints.set(BigInt(node.name.start), 1n);
        if (activeShading !== undefined) await shading.set(BigInt(node.name.start), activeShading);
        if (activeBoldCs) await boldsCs.set(BigInt(node.name.start), 1n);
        if (activeItalicCs) await italicsCs.set(BigInt(node.name.start), 1n);
        if (activeSizeCs) await sizesCs.set(BigInt(node.name.start), activeSizeCs);
        if (activeTurkish) await turkishCase.set(BigInt(node.name.start), 1n);
        if (activeLanguage) await languages.set(BigInt(node.name.start), activeLanguage);
        if (activeLanguageAsian) await languagesAsian.set(BigInt(node.name.start), activeLanguageAsian);
        if (activeLanguageComplex) await languagesComplex.set(BigInt(node.name.start), activeLanguageComplex);
        if (tableDoubleStrike ? tableDoubleStrike === 2n : activeDoubleStrike) await doubleStrikes.set(BigInt(node.name.start), 1n);
        if (activeSpacing !== undefined) await spacing.set(BigInt(node.name.start), BigInt(activeSpacing + 2147483648));
        // Paragraph-mark formatting does not become the default for child runs.
        const markSize = await size(document, await child(document, await child(document, node, "pPr"), "rPr"));
        let paragraphFont = tableBold ? tableBold === 2n ? active | 2n : active & ~2n : active;
        if (tableItalic) paragraphFont = tableItalic === 2n ? paragraphFont | 4n : paragraphFont & ~4n;
        if (tableSmallCap) paragraphFont = tableSmallCap === 2n ? paragraphFont | 16n : paragraphFont & ~16n;
        if (tableCap) paragraphFont = tableCap === 2n ? paragraphFont | 1n : paragraphFont & ~1n;
        if (tableStrike) paragraphFont = tableStrike === 2n ? paragraphFont | (1n << 42n) : paragraphFont & ~(1n << 42n);
        if (tableOutline) paragraphFont = tableOutline === 2n ? paragraphFont | (1n << 62n) : paragraphFont & ~(1n << 62n);
        if (tableEmboss) paragraphFont = tableEmboss === 2n ? paragraphFont | (1n << 63n) : paragraphFont & ~(1n << 63n);
        await runProperties.set(BigInt(node.name.start), markSize === undefined ? paragraphFont : (paragraphFont & ~(2047n << 5n)) | (markSize << 5n));
      } else if (note && await word(document, node, "hyperlink")) {
        // Writer's Internet Link defaults belong below character styles and
        // direct run properties, so authored color and underline resets win.
        active = (active & ~(33554431n << 17n)) | (0x81n << 17n);
        activeUnderline = 1n << 25n;
      } else if (await word(document, node, "r")) {
        // Field anchors without an explicit paragraph style use document character
        // defaults, rather than the implicit Normal paragraph's character overrides.
        if (story && !explicitParagraphStyle && await child(document, node, "fldChar")) {
          ({activeLanguage, activeLanguageAsian, activeLanguageComplex, activeRotation, activeBrackets, activeUnderline, active, activeSpacing, activeShadow, activeImprint, activeEmphasis, activeShading, activeBorder, activeDoubleStrike, activeTurkish, activeSizeCs, activeItalicCs, activeBoldCs} = await inherit(undefined, defaults, true));
        }
        const properties = await child(document, node, "rPr");
        const selectedStyle = await lookup(document, await child(document, properties, "rStyle"));
        const namedStyle = await characterStyle(selectedStyle);
        let inheritedRotation: bigint | undefined;
        let inheritedCombine: boolean | undefined;
        let inheritedSizeCs: bigint | undefined;
        let inheritedLanguage: bigint | undefined, inheritedLanguageAsian: bigint | undefined, inheritedLanguageComplex: bigint | undefined;
        let inheritedBoldCs: boolean | undefined;
        let inheritedItalicCs: boolean | undefined;
        let inheritedSingleStrike: boolean | undefined;
        let inheritedOutline: boolean | undefined;
        let inheritedShadow: boolean | undefined;
        let inheritedVerticalAlign = false;
        let inheritedHidden: boolean | undefined;
        let inheritedCase: bigint | undefined;
        let inheritedShading: bigint | undefined;
        let inheritedBorder: bigint | undefined;
        let inheritedEmphasis: number | undefined;
        let colored = false, inheritedScale: bigint | undefined, inheritedSpacing: number | undefined, inheritedKerning: boolean | undefined, inheritedFont: string | undefined, inheritedAsianFont: string | undefined, inheritedComplexFont: string | undefined, inheritedUnderline: bigint | undefined;
        const paragraphEmboss = !!(active & (1n << 63n));
        let inheritedRelief: "emboss" | "imprint" | "none" | undefined;
        const paragraphShadow = activeShadow;
        const paragraphHidden = !!(active & (1n << 50n));
        const paragraphBold = !!(active & 2n), paragraphItalic = !!(active & 4n);
        // Only nonzero direct positions suppress the paragraph fallback.
        if (await baseline(document, properties) !== undefined) activePosition = 0n;
        ({inheritedCombine, inheritedBoldCs, inheritedRelief, activeLanguage, activeLanguageAsian, activeLanguageComplex, activeRotation, boldDefined, italicDefined, smallCapsDefined, capsDefined, strikeDefined, embossDefined, outlineDefined, shadowDefined, imprintDefined, activeBrackets, activeUnderline, active, activeSpacing, activeShadow, activeImprint, activeEmphasis, activeShading, activeBorder, activeDoubleStrike, activeTurkish, activeSizeCs, activeItalicCs, activeBoldCs, inheritedItalicCs, inheritedRotation, inheritedDoubleStrike, inheritedSingleStrike, inheritedSize, inheritedSizeCs, inheritedShadow, inheritedCase, inheritedVerticalAlign, inheritedHidden, inheritedShading, inheritedEmphasis, inheritedBorder, colored, inheritedScale, inheritedSpacing, inheritedKerning, inheritedFont, inheritedAsianFont, inheritedComplexFont, inheritedUnderline, inheritedOutline, inheritedLanguage, inheritedLanguageAsian, inheritedLanguageComplex} = await inherit(selectedStyle, active, false, activeSpacing, activeShadow, activeImprint, activeEmphasis, activeShading, activeBorder, activeDoubleStrike, activeTurkish, activeSizeCs, activeItalicCs, activeBoldCs, activeUnderline, activeBrackets, activeRotation, activeLanguage, activeLanguageAsian, activeLanguageComplex));
        if (!boldDefined && tableBold) active = tableBold === 2n ? active | 2n : active & ~2n;
        if (!italicDefined && tableItalic) active = tableItalic === 2n ? active | 4n : active & ~4n;
        // Either stronger case tag replaces both table case flags, including an explicit false.
        if ((tableSmallCap || tableCap) && !smallCapsDefined && !capsDefined
          && !await child(document, properties, "caps") && !await child(document, properties, "smallCaps")) {
          if (tableSmallCap) active = tableSmallCap === 2n ? active | 16n : active & ~16n;
          if (tableCap) active = tableCap === 2n ? active | 1n : active & ~1n;
        }
        if (!shadowDefined && tableShadow) activeShadow = tableShadow === 2n;
        if (!imprintDefined && !embossDefined && tableImprint) activeImprint = tableImprint === 2n;
        // Apply either table mode only when no stronger source defines the shared item.
        if ((tableStrike || tableDoubleStrike) && !strikeDefined && inheritedDoubleStrike === undefined
          && !await child(document, properties, "strike") && !(pdf && await child(document, properties, "dstrike"))) {
          if (tableStrike) active = tableStrike === 2n ? active | (1n << 42n) : active & ~(1n << 42n);
          if (tableDoubleStrike) activeDoubleStrike = tableDoubleStrike === 2n;
        }
        if (!outlineDefined && tableOutline) active = tableOutline === 2n ? active | (1n << 62n) : active & ~(1n << 62n);
        if (!embossDefined && !imprintDefined && tableEmboss) active = tableEmboss === 2n ? active | (1n << 63n) : active & ~(1n << 63n);
        const boldCs = pdf && await child(document, properties, "bCs");
        if (boldCs) activeBoldCs = await enabled(document, boldCs);
        const italicCs = pdf && await child(document, properties, "iCs");
        if (italicCs) activeItalicCs = await enabled(document, italicCs);
        const directSizeCs = await size(document, properties, "szCs");
        activeSizeCs = directSizeCs ?? activeSizeCs;
        activeTurkish = await turkish(document, properties) ?? activeTurkish;
        const directLanguage = await language(document, properties);
        activeLanguage = directLanguage ?? activeLanguage;
        const directLanguageAsian = await language(document, properties, "eastAsia");
        const directLanguageComplex = await language(document, properties, "bidi");
        activeLanguageAsian = directLanguageAsian ?? activeLanguageAsian;
        activeLanguageComplex = directLanguageComplex ?? activeLanguageComplex;
        const directDoubleStrike = await doubleStrike(document, properties);
        if (directDoubleStrike === false) active &= ~(1n << 42n);
        activeDoubleStrike = directDoubleStrike ?? (pdf && await child(document, properties, "strike") ? false : activeDoubleStrike);
        const directBorder = await runBorder(document, properties);
        activeBorder = directBorder ?? activeBorder;
        const directShading = await runShading(document, properties);
        activeShading = directShading ?? activeShading;
        const shadow = pdf && await child(document, properties, "shadow");
        if (shadow) activeShadow = await enabled(document, shadow);
        const imprint = pdf && await child(document, properties, "imprint");
        const emboss = pdf && await child(document, properties, "emboss");
        if (imprint || emboss) {
          activeImprint = !!imprint && await enabled(document, imprint);
          active = emboss && await enabled(document, emboss) ? active | (1n << 63n) : active & ~(1n << 63n);
        }
        const directEmphasis = await emphasisKind(document, properties);
        activeEmphasis = directEmphasis ?? activeEmphasis;
        const directSpacing = await tracking(document, properties);
        activeSpacing = directSpacing ?? activeSpacing;
        activeBrackets = await brackets(document, properties) ?? activeBrackets;
        const directCombine = await combine(document, properties);
        if (directCombine !== undefined) active = directCombine ? active | (1n << 51n) : active & ~(1n << 51n);
        const directRotation = await rotation(document, properties);
        activeRotation = directRotation ?? activeRotation;
        const directScale = await horizontalScale(document, properties);
        if (directScale !== undefined) active = (active & ~(1023n << 52n)) | (directScale << 52n);
        const directAlignment = await verticalAlign(document, properties);
        if (directAlignment !== undefined) active = (active & ~(3n << 48n)) | (directAlignment << 48n);
        const directKerning = await kerning(document, properties);
        if (directKerning !== undefined) active = directKerning ? active | 65536n : active & ~65536n;
        const directUnderline = await underline(document, properties);
        if (directUnderline !== undefined) activeUnderline = inheritRetainedDocxUnderline(directUnderline, activeUnderline & ~((1n << 25n) - 1n | (1n << 30n)));
        const directSize = await size(document, properties);
        if (story && directSize === undefined && inheritedSize === undefined) await storyInheritedSizes.set(BigInt(node.name.start), 1n);
        if (directSize !== undefined) active = (active & ~(2047n << 5n)) | (directSize << 5n);
        // Either direct case tag replaces both inherited flags, including false.
        const directCase = await child(document, properties, "caps") || await child(document, properties, "smallCaps");
        if (directCase) active &= ~17n;
        for (const [name, bit] of [["caps", 1n], ["b", 2n], ["i", 4n], ["smallCaps", 16n], ["vanish", 1n << 50n], ["strike", 1n << 42n], ["outline", pdf ? 1n << 62n : 0n]] as const) {
          const property = await child(document, properties, name);
          if (property) active = await enabled(document, property) ? active | bit : active & ~bit;
        }
        const color = await child(document, properties, "color");
        if (color) active = await paint(document, color, active);
        let fontPosition = 0;
        if (namedStyle && inheritedFont && await fontFamily(document, properties) === undefined) {
          const bytes = new TextEncoder().encode(inheritedFont);
          fontPosition = storage.allocate(bytes.length + 1);
          await storage.write(fontPosition, Uint8Array.of(bytes.length));
          await storage.write(fontPosition + 1, bytes);
        }
        let asianFontPosition = 0;
        if (namedStyle && inheritedAsianFont && await fontFamily(document, properties, "eastAsia") === undefined) {
          const bytes = new TextEncoder().encode(inheritedAsianFont);
          asianFontPosition = storage.allocate(bytes.length + 1);
          await storage.write(asianFontPosition, Uint8Array.of(bytes.length));
          await storage.write(asianFontPosition + 1, bytes);
        }
        let complexFontPosition = 0;
        if (namedStyle && inheritedComplexFont && await fontFamily(document, properties, "cs") === undefined) {
          const bytes = new TextEncoder().encode(inheritedComplexFont);
          complexFontPosition = storage.allocate(bytes.length + 1);
          await storage.write(complexFontPosition, Uint8Array.of(bytes.length));
          await storage.write(complexFontPosition + 1, bytes);
        }
        const directStrike = await child(document, properties, "strike");
        const directOutline = pdf && await child(document, properties, "outline");
        const directHidden = await child(document, properties, "vanish");
        const directItalic = await child(document, properties, "i");
        if (namedStyle) for await (const content of document.children(node)) {
        const directBold = await child(document, properties, "b");
          if (content.kind !== "element" || await word(document, content, "rPr")) continue;
          await characterStyles.set(BigInt(content.name.start), BigInt(namedStyle));
          if (body && inheritedLanguage && directLanguage === undefined) await characterStyleLanguages.set(BigInt(content.name.start), 1n);
          // Keep direct overrides and paragraph/chain toggles on the run.
          if (body && inheritedItalicCs !== undefined && !italicCs && activeItalicCs === inheritedItalicCs)
            await characterStyleItalicsCs.set(BigInt(content.name.start), 1n);
          if (body && inheritedBoldCs !== undefined && !boldCs && activeBoldCs === inheritedBoldCs)
            await characterStyleBoldsCs.set(BigInt(content.name.start), 1n);
          if (body && inheritedLanguageAsian && directLanguageAsian === undefined) await characterStyleLanguagesAsian.set(BigInt(content.name.start), 1n);
          if (body && inheritedLanguageComplex && directLanguageComplex === undefined) await characterStyleLanguagesComplex.set(BigInt(content.name.start), 1n);
          // Keep provenance, even when a direct override equals the style value.
          // A paragraph toggle keeps its resolved override, including false.
          if (body && (inheritedOutline !== undefined || directOutline)) await characterStyleOutlines.set(BigInt(content.name.start), !directOutline && !!(active & (1n << 62n)) === inheritedOutline ? 1n : 2n);
          // Paragraph toggles and double-strike overrides keep their resolved paint.
          if (body && !directStrike && directDoubleStrike === undefined &&
            (inheritedSingleStrike === undefined ? inheritedDoubleStrike !== undefined
              : !activeDoubleStrike && !!(active & (1n << 42n)) === inheritedSingleStrike))
            await characterStyleStrikes.set(BigInt(content.name.start), 1n);
          // A bold paragraph toggles the character value; retain that resolved override.
          if (boldDefined && !paragraphBold && !directBold) await characterStyleBolds.set(BigInt(content.name.start), 1n);
          if (body && (inheritedSpacing !== undefined || directSpacing !== undefined)) await characterStyleSpacings.set(BigInt(content.name.start), directSpacing === undefined ? 1n : 2n);
          // Either direct relief tag replaces imprint; retain paragraph toggles.
          if (body && (imprintDefined || imprint)) await characterStyleImprints.set(BigInt(content.name.start),
            !imprint && !emboss && activeImprint === (inheritedRelief === "imprint") ? 1n : 2n);
          // Relief shares one ODT property: either direct relief tag overrides emboss.
          if (body && (embossDefined || emboss)) await characterStyleEmbosses.set(BigInt(content.name.start),
            !emboss && !imprint && (!paragraphEmboss || !!(active & (1n << 63n))) ? 1n : 2n);
          // Paragraph shadow toggles a named on value; preserve the resolved reset.
          if (body && (shadowDefined || shadow)) await characterStyleShadows.set(BigInt(content.name.start),
            !shadow && !(paragraphShadow && inheritedShadow) ? 1n : 2n);
          if (body && inheritedEmphasis !== undefined && directEmphasis === undefined) await characterStyleEmphases.set(BigInt(content.name.start), 1n);
          if (body && (smallCapsDefined || capsDefined)) await characterStyleSmallCaps.set(BigInt(content.name.start), directCase ? 2n : 1n);
          // Preserve direct overrides and paragraph toggles of the shared case mode.
          // Either direct relief tag replaces imprint; retain paragraph toggles.
          if (body && (imprintDefined || imprint)) await characterStyleImprints.set(BigInt(content.name.start),
            !imprint && !emboss && activeImprint === (inheritedRelief === "imprint") ? 1n : 2n);
          if (body && inheritedCase !== undefined) await characterStyleCaps.set(BigInt(content.name.start),
            !directCase && (active & 1n) === (inheritedCase & 1n) ? 1n : 2n);
          // A hidden paragraph toggles an enabled character value; keep that resolved override.
          if (body && inheritedHidden !== undefined && !directHidden) await characterStyleHidden.set(BigInt(content.name.start), paragraphHidden && inheritedHidden ? 2n : 1n);
          if (body && inheritedRotation !== undefined && directRotation === undefined) await characterStyleRotations.set(BigInt(content.name.start), 1n);
          if (body && inheritedVerticalAlign && directAlignment === undefined) await characterStyleVerticalAligns.set(BigInt(content.name.start), 1n);
          if (body && inheritedBorder !== undefined && directBorder === undefined) await characterStyleBorders.set(BigInt(content.name.start), 1n);
          if (body && inheritedShading !== undefined && directShading === undefined) await characterStyleShadings.set(BigInt(content.name.start), 1n);
          if (body && inheritedCombine !== undefined && directCombine === undefined) await characterStyleCombines.set(BigInt(content.name.start), 1n);
          if (body && inheritedScale !== undefined && directScale === undefined) await characterStyleScales.set(BigInt(content.name.start), 1n);
          if (body && inheritedKerning !== undefined && directKerning === undefined) await characterStyleKernings.set(BigInt(content.name.start), 1n);
          if (italicDefined && !paragraphItalic && !directItalic) await characterStyleItalics.set(BigInt(content.name.start), 1n);
          if (fontPosition) await characterStyleFonts.set(BigInt(content.name.start), BigInt(fontPosition + 1));
          if (asianFontPosition) await characterStyleAsianFonts.set(BigInt(content.name.start), BigInt(asianFontPosition + 1));
          if (complexFontPosition) await characterStyleComplexFonts.set(BigInt(content.name.start), BigInt(complexFontPosition + 1));
          if (colored && !color) await characterStyleColors.set(BigInt(content.name.start), 1n);
          if (body && inheritedSizeCs !== undefined && directSizeCs === undefined) await characterStyleSizesCs.set(BigInt(content.name.start), 1n);
          if (inheritedSize !== undefined && directSize === undefined) await characterStyleSizes.set(BigInt(content.name.start), 1n);
          // 1 keeps the named value editable; 2 retains a direct override, including none.
          // Bits 0/1 retain kind ownership; bits 2/3 retain inherited paint/word mode.
          if (directUnderline !== undefined || inheritedUnderline !== undefined) await characterStyleUnderlines.set(BigInt(content.name.start), (directUnderline === undefined ? 1n : 2n) | (inheritedUnderline !== undefined && !(inheritedUnderline & (1n << 30n)) && (directUnderline === undefined || !!(directUnderline & (1n << 30n))) ? 4n : 0n) | (inheritedUnderline !== undefined && !!(inheritedUnderline & (1n << 31n)) && !(directUnderline !== undefined && (directUnderline & (1n << 31n))) ? 8n : 0n));
        }
        const background = pdf && await child(document, properties, "highlight");
        if (background) active = await highlight(document, background, active);
      } else if (await word(document, node, "drawing")) {
        if (activeSpacing !== undefined) await spacing.set(BigInt(node.name.start), BigInt(activeSpacing + 2147483648));
      } else if (await word(document, node, "t") || ["fldChar", "noBreakHyphen", "softHyphen", "tab", "br", "cr", "oMath", "oMathPara", "footnoteRef", "endnoteRef", "footnoteReference", "endnoteReference"].includes(await small(document.raw(node.localName)))) {
        const anchorColor = footnoteAnchorColor && await word(document, node, "footnoteReference") ? footnoteAnchorColor
          : endnoteAnchorColor && await word(document, node, "endnoteReference") ? endnoteAnchorColor : undefined;
        const anchorSize = footnoteAnchorSize !== undefined && await word(document, node, "footnoteReference") ? footnoteAnchorSize
          : endnoteAnchorSize !== undefined && await word(document, node, "endnoteReference") ? endnoteAnchorSize : undefined;
        let properties = anchorColor ? await paint(definitions!, anchorColor, active) : active;
        if (anchorSize !== undefined) properties = (properties & ~(2047n << 5n)) | (anchorSize << 5n);
        const anchorBold = footnoteAnchorBold && await word(document, node, "footnoteReference") ? footnoteAnchorBold
          : endnoteAnchorBold && await word(document, node, "endnoteReference") ? endnoteAnchorBold : undefined;
        if (anchorBold) properties = await enabled(definitions!, anchorBold) ? properties | 2n : properties & ~2n;
        const anchorItalic = footnoteAnchorItalic && await word(document, node, "footnoteReference") ? footnoteAnchorItalic
          : endnoteAnchorItalic && await word(document, node, "endnoteReference") ? endnoteAnchorItalic : undefined;
        if (anchorItalic) properties = await enabled(definitions!, anchorItalic) ? properties | 4n : properties & ~4n;
        const anchorStrike = footnoteAnchorStrike && await word(document, node, "footnoteReference") ? footnoteAnchorStrike
          : endnoteAnchorStrike && await word(document, node, "endnoteReference") ? endnoteAnchorStrike : undefined;
        if (anchorStrike) {
          properties = await enabled(definitions!, anchorStrike) ? properties | (1n << 42n) : properties & ~(1n << 42n);
          activeDoubleStrike = false;
        }
        await runProperties.set(BigInt(node.name.start), properties | 8n);
        if (activePosition) await positions.set(BigInt(node.name.start), activePosition);
        if (activeBrackets) await combineBrackets.set(BigInt(node.name.start), activeBrackets);
        // Apply dedicated explicit properties at the anchor, leaving neighboring run text alone.
        const anchorUnderline = footnoteAnchorUnderline !== undefined && await word(document, node, "footnoteReference") ? footnoteAnchorUnderline
          : endnoteAnchorUnderline !== undefined && await word(document, node, "endnoteReference") ? endnoteAnchorUnderline : undefined;
        if (anchorUnderline !== undefined) activeUnderline = inheritRetainedDocxUnderline(anchorUnderline, activeUnderline & ~((1n << 25n) - 1n | (1n << 30n)));
        if (activeUnderline) await underlines.set(BigInt(node.name.start), activeUnderline);
        if (activeBoldCs) await boldsCs.set(BigInt(node.name.start), 1n);
        if (activeItalicCs) await italicsCs.set(BigInt(node.name.start), 1n);
        if (activeSizeCs) await sizesCs.set(BigInt(node.name.start), activeSizeCs);
        if (activeTurkish) await turkishCase.set(BigInt(node.name.start), 1n);
        if (activeLanguage) await languages.set(BigInt(node.name.start), activeLanguage);
        if (activeLanguageAsian) await languagesAsian.set(BigInt(node.name.start), activeLanguageAsian);
        if (activeLanguageComplex) await languagesComplex.set(BigInt(node.name.start), activeLanguageComplex);
        if (activeDoubleStrike) await doubleStrikes.set(BigInt(node.name.start), 1n);
        if (activeBorder) await borders.set(BigInt(node.name.start), activeBorder);
        if (activeShading !== undefined) await shading.set(BigInt(node.name.start), activeShading);
        if (activeImprint) await imprints.set(BigInt(node.name.start), 1n);
        if (activeShadow) await shadows.set(BigInt(node.name.start), 1n);
        if (activeRotation) await rotations.set(BigInt(node.name.start), activeRotation);
        if (activeEmphasis >= 0) await emphasis.set(BigInt(node.name.start), BigInt(activeEmphasis));
        if (activeSpacing !== undefined) await spacing.set(BigInt(node.name.start), BigInt(activeSpacing + 2147483648));
      }
      await positionScopes.set(BigInt(depth), activePosition);
      await rotationScopes.set(BigInt(depth), activeRotation);
      await combineBracketScopes.set(BigInt(depth), activeBrackets);
      await underlineScopes.set(BigInt(depth), activeUnderline);
      await tableBoldScopes.set(BigInt(depth), tableBold);
      await tableItalicScopes.set(BigInt(depth), tableItalic);
      await tableSmallCapsScopes.set(BigInt(depth), tableSmallCap);
      await tableCapsScopes.set(BigInt(depth), tableCap);
      await tableStrikeScopes.set(BigInt(depth), tableStrike);
      await tableDoubleStrikeScopes.set(BigInt(depth), tableDoubleStrike);
      await tableOutlineScopes.set(BigInt(depth), tableOutline);
      await tableEmbossScopes.set(BigInt(depth), tableEmboss);
      await tableShadowScopes.set(BigInt(depth), tableShadow);
      await tableImprintScopes.set(BigInt(depth), tableImprint);
      await boldCsScopes.set(BigInt(depth), BigInt(activeBoldCs));
      await italicCsScopes.set(BigInt(depth), BigInt(activeItalicCs));
      await sizeCsScopes.set(BigInt(depth), activeSizeCs);
      await turkishCaseScopes.set(BigInt(depth), BigInt(activeTurkish));
      await languageScopes.set(BigInt(depth), activeLanguage);
      await languageAsianScopes.set(BigInt(depth), activeLanguageAsian);
      await languageComplexScopes.set(BigInt(depth), activeLanguageComplex);
      await doubleStrikeScopes.set(BigInt(depth), BigInt(activeDoubleStrike));
      await borderScopes.set(BigInt(depth), activeBorder);
      // Scope zero is absent; one preserves an explicit no-paint reset.
      await shadingScopes.set(BigInt(depth), activeShading === undefined ? 0n : activeShading + 1n);
      // Zero in the scope table means unspecified; explicit none remains emphasis 0.
      await emphasisScopes.set(BigInt(depth), BigInt(activeEmphasis + 1));
      await scopes.set(BigInt(depth), active);
      await imprintScopes.set(BigInt(depth), BigInt(activeImprint));
      await shadowScopes.set(BigInt(depth), BigInt(activeShadow));
      // Reserve the value above the full signed-32-bit encoding for an absent scope.
      await spacingScopes.set(BigInt(depth), activeSpacing === undefined ? 4294967296n : BigInt(activeSpacing + 2147483648));
    }
    const definitionsSpan = await characterStyleDefinitions.finish();
    failed = false;
    return {defaultAsianSize, noteLabelFonts, storyInheritedSizes, characterStyles, characterStyleColors, characterStyleSizes, characterStyleSizesCs, characterStyleFonts, characterStyleAsianFonts, characterStyleComplexFonts, characterStyleUnderlines, characterStyleBolds, characterStyleBoldsCs, characterStyleItalics, characterStyleItalicsCs, characterStyleKernings, characterStyleSpacings, characterStyleScales, characterStyleCombines, characterStyleStrikes, characterStyleShadings, characterStyleBorders, characterStyleHidden, characterStyleCaps, characterStyleImprints, characterStyleEmbosses, characterStyleShadows, characterStyleEmphases, characterStyleSmallCaps, characterStyleOutlines, characterStyleRotations, characterStyleVerticalAligns, characterStyleLanguages, characterStyleLanguagesAsian, characterStyleLanguagesComplex, characterStyleDefinitions: definitionsSpan, positions, rotations, combineBrackets, underlines, runs: runProperties, paragraphStyles, spacing, shadows, imprints, emphasis, shading, borders, doubleStrikes, turkishCase, languages, languagesAsian, languagesComplex, sizesCs, italicsCs, boldsCs};
  } finally {
    try { await definitions?.close().catch(error => { if (!failed) throw error; }); }
    finally { await document.close().catch(error => { if (!failed) throw error; }); }
  }
}
