import { cosDict, cosName, decodePdfString, dictGet, type PdfCosDict, type PdfCosNode } from "../ast.js";
import { tokenizeCos } from "../cos/lexer.js";

const ACROFORM_FONT_ALIAS_MAP: Record<string, string> = {
  Helv: "Helvetica",
  HeBo: "Helvetica-Bold",
  HeOb: "Helvetica-Oblique",
  HeBI: "Helvetica-BoldOblique",
  Cour: "Courier",
  CoBo: "Courier-Bold",
  CoOb: "Courier-Oblique",
  CoBI: "Courier-BoldOblique",
  TiRo: "Times-Roman",
  TiBo: "Times-Bold",
  TiIt: "Times-Italic",
  TiBI: "Times-BoldItalic",
  Symb: "Symbol",
  ZaDb: "ZapfDingbats",
};

export function parseDefaultAppearanceString(
  daStr: string,
  boxHeight: number
): { baseFont: string; fontName: string; fontSize: number; automatic: boolean; colorOp?: string | undefined } {
  let baseFont = "Helvetica";
  let fontName = "Helv";
  let fontSize = 11;
  let automatic = false;
  let colorOp: string | undefined;
  const tokens = tokenizeCos(new TextEncoder().encode(daStr));
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.kind === "keyword") {
      if (tok.value === "Tf" && i >= 2) {
        const nameTok = tokens[i - 2]!;
        const sizeTok = tokens[i - 1]!;
        if (nameTok.kind === "name") {
          fontName = nameTok.decoded;
          baseFont = ACROFORM_FONT_ALIAS_MAP[nameTok.decoded] ?? (Object.values(ACROFORM_FONT_ALIAS_MAP).includes(nameTok.decoded) ? nameTok.decoded : "Helvetica");
        }
        if (sizeTok.kind === "number") {
          automatic = sizeTok.value === 0;
          fontSize =
            sizeTok.value > 0
              ? sizeTok.value
              : Math.max(6, Math.min(18, Math.floor(boxHeight * 0.65)));
        }
      } else if ((tok.value === "g" || tok.value === "G") && i >= 1) {
        const c0 = tokens[i - 1]!;
        if (c0.kind === "number") {
          colorOp = `${c0.value} ${tok.value}`;
        }
      } else if ((tok.value === "rg" || tok.value === "RG") && i >= 3) {
        const c0 = tokens[i - 3]!;
        const c1 = tokens[i - 2]!;
        const c2 = tokens[i - 1]!;
        if (c0.kind === "number" && c1.kind === "number" && c2.kind === "number") {
          colorOp = `${c0.value} ${c1.value} ${c2.value} ${tok.value}`;
        }
      } else if ((tok.value === "k" || tok.value === "K") && i >= 4) {
        const c0 = tokens[i - 4]!;
        const c1 = tokens[i - 3]!;
        const c2 = tokens[i - 2]!;
        const c3 = tokens[i - 1]!;
        if (
          c0.kind === "number" &&
          c1.kind === "number" &&
          c2.kind === "number" &&
          c3.kind === "number"
        ) {
          colorOp = `${c0.value} ${c1.value} ${c2.value} ${c3.value} ${tok.value}`;
        }
      }
    }
  }
  return { baseFont, fontName, fontSize, automatic, colorOp };
}

type Resolve<T> = Generator<PdfCosNode | undefined, T, PdfCosNode | undefined>;

export function* inherited(field: PdfCosDict, key: string): Resolve<PdfCosNode | undefined> {
  let node: PdfCosNode | undefined = field;
  const visited = new Set<number | PdfCosDict>();
  while (node) {
    const identity = node.kind === "ref" ? node.objectNumber : node.kind === "dict" ? node : undefined;
    if (identity === undefined || visited.has(identity)) break;
    visited.add(identity);
    const dict = yield node;
    if (dict?.kind !== "dict") break;
    const value = dictGet(dict, key);
    if (value !== undefined) return yield value;
    node = dictGet(dict, "Parent");
  }
}

/** Select the appearance font before encoding and measuring its text. */
export function* defaultAppearanceSteps(widget: PdfCosDict, field: PdfCosDict, form: PdfCosDict, height: number, replacementFont?: string): Resolve<ReturnType<typeof parseDefaultAppearanceString> & { font: PdfCosNode }> {
  const appearance = (yield* inherited(widget, "DA")) ?? (yield* inherited(field, "DA")) ?? (yield dictGet(form, "DA"));
  const da = parseDefaultAppearanceString(appearance?.kind === "string" ? decodePdfString(appearance) : "", height);
  if (replacementFont) {
    const baseFont = replacementFont.startsWith("/") ? replacementFont.slice(1) : replacementFont;
    return { ...da, baseFont, font: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(baseFont), Encoding: cosName("WinAnsiEncoding") }) };
  }
  const resources = (yield* inherited(widget, "DR")) ?? (yield* inherited(field, "DR")) ?? (yield dictGet(form, "DR"));
  const fonts = yield resources?.kind === "dict" ? dictGet(resources, "Font") : undefined;
  const candidate = fonts?.kind === "dict" ? dictGet(fonts, da.fontName) : undefined;
  const resolved = yield candidate;
  const font = resolved?.kind === "dict" ? candidate! : cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(da.baseFont), Encoding: cosName("WinAnsiEncoding") });
  return { ...da, font };
}
