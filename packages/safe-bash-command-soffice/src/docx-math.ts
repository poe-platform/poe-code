import { cosDict, cosName, PdfDocument, resolvePageFonts, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { docxMathSymbolFont } from "./docx-math-font.js";
import { docxEmbeddedFont, docxPdfFont } from "./docx-pdf-font.js";
import { docxFontName } from "./docx-run-font.js";
import { docxRunSize } from "./docx-run-size.js";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import { docxFontAscent, docxFontHeight, docxFontInkAscent, docxParagraphAscent, docxMathTextBounds, docxMathNumeralLayout } from "./docx-font-height.js";

// LibreOffice SmFormat defaults: 12pt serif, resolved to bundled Liberation outlines.
export const docxMathSize = 12;
export const docxMathFont = "Times New Roman";

interface MathElement {
  localName: string;
  namespace?: string;
  text: string;
  children: readonly MathElement[];
  attributes: readonly { localName: string; namespace?: string; value: string }[];
}

const wordNamespaces = ["http://schemas.openxmlformats.org/wordprocessingml/2006/main", "http://purl.oclc.org/ooxml/wordprocessingml/main"];
const mathNamespaces = ["http://schemas.openxmlformats.org/officeDocument/2006/math", "http://purl.oclc.org/ooxml/officeDocument/math"];

/** Coordinates are in ems, relative to the equation baseline and its independent base size. */
export interface DocxMathBox {
  width: number;
  ascent: number;
  descent: number;
  display: boolean;
  /** Text alignment bounds differ from the full ascent/descent rectangle. */
  alignTop?: number;
  alignBottom?: number;
  runs: { text: string; italic: boolean; symbol?: boolean; actualText?: string; boundsText?: string; x: number; y: number; size: number; scaleX?: number }[];
  bars: { x: number; y: number; width: number; rise?: number; thickness?: number; border?: number }[];
}

let mathFonts: ReturnType<typeof resolvePageFonts> | undefined;

/** Painted bounds, including nested ornaments, rather than font line boxes. */
function mathInk(box: DocxMathBox) {
  mathFonts ??= resolvePageFonts(PdfDocument.create().cos, cosDict({Font: cosDict(Object.fromEntries(
    ["Times-Roman", "Times-Italic"].map(name => [name, cosDict({Subtype: cosName("Type1"), BaseFont: cosName(name)})])
  ))}));
  let left = Infinity, right = -Infinity, top = -Infinity;
  for (const run of box.runs) {
    let x = run.x;
    for (const character of run.text) {
      const font = run.symbol ? docxMathSymbolFont() : docxPdfFont(character, false, run.italic, docxMathFont);
      const outline = typeof font === "string"
        ? mathFonts.get(docxFontName(docxMathFont, false, run.italic))!.standardOutlines!.getGlyphOutline(character.codePointAt(0)!)
        : font.getGlyphOutline(character.codePointAt(0)!);
      for (const point of outline) if ("x" in point) {
        left = Math.min(left, x + point.x * run.size * (run.scaleX ?? 1));
        right = Math.max(right, x + point.x * run.size * (run.scaleX ?? 1));
        top = Math.max(top, run.y + point.y * run.size);
      }
      x += (typeof font === "string" ? measureStandard14TextWidth(character, docxFontName(docxMathFont, false, run.italic), run.size)
        : font.measureTextWidth(character, run.size)) * (run.scaleX ?? 1);
    }
  }
  for (const bar of box.bars) {
    left = Math.min(left, bar.x); right = Math.max(right, bar.x + bar.width);
    top = Math.max(top, bar.y + Math.max(0, bar.rise ?? 0) + (bar.thickness ?? 0.045) / 2);
  }
  return Number.isFinite(left) ? {left, right, top} : {left: 0, right: box.width, top: box.ascent};
}

/** Italic rectangles include glyph bearings and nested ornaments. */
function mathBounds(box: DocxMathBox) {
  if (!box.runs.length) return {left: 0, right: box.width};
  let left = Infinity, right = -Infinity;
  for (const run of box.runs) {
    if (run.boundsText === "") continue;
    const ink = run.symbol || run.scaleX !== undefined ? mathInk({...box, runs: [run], bars: []}) : undefined;
    const text = ink ?? docxMathTextBounds(run.boundsText ?? run.text, run.size * docxMathSize, run.italic);
    left = Math.min(left, ink ? ink.left : run.x + text.left / docxMathSize);
    right = Math.max(right, ink ? ink.right : run.x + text.right / docxMathSize);
  }
  for (const bar of box.bars) {
    left = Math.min(left, bar.x - (bar.border ?? 0));
    right = Math.max(right, bar.x + bar.width + (bar.border ?? 0));
  }
  return {left, right};
}

/** AS_CHARACTER formulas are centered in the surrounding text's ascent/descent. */
export function docxMathRise(math: DocxMathBox, ascent: number, descent: number): number {
  return (ascent - descent - (math.ascent - math.descent) * docxMathSize) / 2;
}

function unsupported(detail: string): never { throw new Error(`Unsupported DOCX equation: ${detail}`); }

/** A small explicit OMML profile. Never infer meaning by concatenating unknown nodes. */
export function docxMathBox(root: MathElement): DocxMathBox {
  let nodes = 0, characters = 0;
  const pending = [{node: root, depth: 0}];
  while (pending.length) {
    const {node, depth} = pending.pop()!;
    if (++nodes + pending.length + node.children.length > 256 || depth > 16 || (characters += node.text.length) > 4096) unsupported("exceeds the 256-node, 16-level or 4096-character profile");
    if (node.localName !== "t" && node.text.trim()) unsupported(`text outside a run in ${node.localName}`);
    for (const child of node.children) pending.push({node: child, depth: depth + 1});
  }
  // The shared run context carries the right bound relative to the inline cursor.
  const visit = (node: MathElement, size: number, normal = false, context: {operand: boolean; right?: number; plus?: number} = {operand: false}): DocxMathBox => {
    const box: DocxMathBox = {width: 0, ascent: 0, descent: 0, runs: [], bars: [], display: node.localName === "oMathPara"};
    const place = (child: DocxMathBox, x: number, y: number) => {
      box.runs.push(...child.runs.map(run => ({...run, x: run.x + x, y: run.y + y})));
      box.bars.push(...child.bars.map(bar => ({...bar, x: bar.x + x, y: bar.y + y})));
      box.width = Math.max(box.width, x + child.width);
      box.ascent = Math.max(box.ascent, y + child.ascent);
      box.descent = Math.max(box.descent, child.descent - y);
      box.alignTop = Math.max(box.alignTop ?? -Infinity, y + (child.alignTop ?? child.ascent));
      box.alignBottom = Math.min(box.alignBottom ?? Infinity, y + (child.alignBottom ?? -child.descent));
    };
    const alignPlusOperand = (left: number) => {
      if (context.plus === undefined) return;
      box.width += (context.right ?? 0) + context.plus - left;
      delete context.plus;
    };
    const sequence = (children: readonly MathElement[]) => {
      let previous: DocxMathBox | undefined;
      for (const child of children) {
        const followsOperand = context.operand;
        const part = visit(child, size, normal, context);
        const first = part.runs[0];
        const structured = !["r", "t", "box", "oMath", "oMathPara", "e", "sup", "sub", "num", "den", "deg", "lim"].includes(child.localName);
        // Separate OMML operands retain SmExpressionNode's horizontal distance
        // (1.2pt at 12pt). Text fragments within a run remain one lexical token;
        // operators already supply their own binary/unary spacing.
        if (node.localName !== "r" && box.width && followsOperand && first &&
            !first.symbol && !"+-=−)]},;*/<>≤≥≠×÷".includes(first.text[0]!) && first.text[0]!.trim()) {
          // Separate text operands align their italic rectangles, including
          // upright literal runs. Keep shaped advances when they are wider
          // than the ink, and leave structured operand placement unchanged.
          if (previous && !structured)
            box.width += Math.max(0, mathBounds(previous).right - previous.width) - mathBounds(part).left;
          box.width += size * 0.1;
        }
        const bounds = structured ? mathBounds(part) : undefined;
        if (bounds) alignPlusOperand(bounds.left);
        place(part, box.width, 0);
        if (bounds) context.right = Math.round(bounds.right * docxMathSize * 20) / (docxMathSize * 20) - part.width;
        // Runs share lexical context; structured operands have their own inner
        // expressions but count as one operand in the enclosing expression.
        if (structured && part.width) context.operand = true;
        previous = structured ? undefined : part;
      }
    };
    if (node.localName === "t") {
      if (node.children.length || node.text.includes("\n") || node.text.includes("\t")) unsupported("non-text math run");
      const characters = Array.from(node.text);
      for (let index = 0; index < characters.length; index++) {
        const character = characters[index]!;
        if (character >= "0" && character <= "9") {
          let text = character;
          let decimal = false;
          while (index + 1 < characters.length) {
            const next = characters[index + 1]!;
            if (next >= "0" && next <= "9") text += characters[++index];
            else if (!decimal && (next === "." || next === ",") &&
                characters[index + 2]! >= "0" && characters[index + 2]! <= "9") {
              decimal = true;
              text += characters[++index];
            } else break;
          }
          const layout = docxMathNumeralLayout(text, size);
          const bounds = docxMathTextBounds(text, size * docxMathSize, false);
          alignPlusOperand(bounds.left / docxMathSize);
          if (layout.width === measureStandard14TextWidth(text, docxFontName(docxMathFont), size)) {
            box.runs.push({text, italic: false, x: box.width, y: 0, size});
          } else {
            // Layout measures the whole shaped token. PDF drawing positions its
            // glyphs separately, including DrawStretchText's last-origin shift.
            for (let digit = 0; digit < text.length; digit++) box.runs.push({
              text: text[digit]!, boundsText: digit === 0 ? text : "", italic: false, x: box.width + layout.origins[digit]!, y: 0, size
            });
          }
          box.width += layout.width;
          context.right = Math.round(bounds.right * 20) / (docxMathSize * 20) - layout.width;
          context.operand = true;
          continue;
        }
        const symbol = !normal && "+-=−/".includes(character);
        const italic = !normal && character.toUpperCase() !== character.toLowerCase();
        if (symbol) {
          const rightGap = size * (character === "/" ? 1.07 : character === "+" ? 0.8 : 0.42) / 12;
          if (character === "+" && context.operand) {
            // SmBinHorNode aligns italic rectangles, with 10% of the operator
            // advance between them. OpenSymbol permits positive left bearings;
            // text operands clamp theirs to zero. Include the 5% font border
            // and inclusive 1/100-mm right edge before rounding to PDF twips.
            const outline = docxMathSymbolFont().getGlyphOutline(character.codePointAt(0)!);
            const xs = outline.flatMap(point => "x" in point ? [point.x * size] : []);
            const twips = docxMathSize * 20;
            const left = Math.floor((Math.min(...xs) - size / 20) * twips) / twips;
            const right = Math.ceil((Math.max(...xs) + size / 20 + 72 / 2540 / docxMathSize) * twips) / twips;
            const width = docxMathSymbolFont().measureTextWidth(character, size);
            const distance = Math.floor(width * twips / 10) / twips;
            box.width += (context.right ?? 0) + distance - left;
            box.runs.push({text: character, italic: false, symbol: true, x: box.width, y: 0, size});
            box.width += width + rightGap;
            context.right = right - width - rightGap;
            context.plus = distance;
            context.operand = false;
            continue;
          }
          // Retain unary signs and the existing equal/minus/division profile.
          const left = size * (character === "/" ? 0.9 : 0.3) / 12;
          if (context.operand) box.width += left;
          box.runs.push({text: character, italic: false, symbol: true, x: box.width, y: 0, size});
          box.width += docxMathSymbolFont().measureTextWidth(character, size) + rightGap;
          context.operand = false;
          context.right = 0;
          delete context.plus;
        } else {
          const bounds = docxMathTextBounds(character, size * docxMathSize, italic);
          alignPlusOperand(bounds.left / docxMathSize);
          const right = box.width + bounds.right / docxMathSize;
          const previous = box.runs.at(-1);
          if (previous?.italic === italic && !previous.symbol) previous.text += character;
          else box.runs.push({text: character, italic, x: box.width, y: 0, size});
          box.width += measureStandard14TextWidth(character, docxFontName(docxMathFont, false, italic), size);
          context.right = Math.round(right * docxMathSize * 20) / (docxMathSize * 20) - box.width;
          if (character.trim()) context.operand = normal || !"([{,;*/<>≤≥≠×÷".includes(character);
        }
      }
      box.alignTop = size * 0.75;
      box.alignBottom = 0;
      box.ascent = size * docxFontAscent(docxMathSize, false, false, docxMathFont) / docxMathSize;
      box.descent = size * (docxFontHeight(docxMathSize, false, false, docxMathFont) - docxParagraphAscent(docxMathSize, false, false, docxMathFont)) / docxMathSize;
    } else if (node.localName === "oMathPara") {
      const properties = node.children[0]?.localName === "oMathParaPr" ? node.children[0] : undefined;
      if (properties) {
        if (!mathNamespaces.includes(properties.namespace ?? "") || properties.children.length > 1)
          unsupported("math paragraph properties");
        for (const setting of properties.children) {
          const value = setting.attributes.find(attribute => attribute.localName === "val" && mathNamespaces.includes(attribute.namespace ?? ""));
          if (setting.localName !== "jc" || !mathNamespaces.includes(setting.namespace ?? "") || setting.children.length || value?.value !== "center")
            unsupported("math paragraph justification");
        }
      }
      const equations = properties ? node.children.slice(1) : node.children;
      if (!equations.length || equations.some(child => child.localName !== "oMath")) unsupported("math paragraph content");
      // Display equations already use the centered layout in both PDF renderers.
      sequence(equations);
    } else if (["oMath", "e", "sup", "sub", "num", "den", "deg", "lim"].includes(node.localName)) {
      sequence(node.children);
    } else if (node.localName === "r") {
      for (const child of node.children) {
        if (child.localName === "t") continue;
        if (child.localName !== "rPr") unsupported("math run properties or content");
        if (wordNamespaces.includes(child.namespace ?? "")) {
          for (const property of child.children) {
            const value = property.attributes.find(attribute => attribute.localName === "val" && wordNamespaces.includes(attribute.namespace ?? ""));
            if (property.localName !== "sz" || !wordNamespaces.includes(property.namespace ?? "") || property.children.length || !value)
              unsupported("Word math run properties");
            // Writer consumes Word's run size but retains SmFormat's 12pt math.
            docxRunSize(value.value);
          }
          continue;
        }
        for (const property of child.children) {
          const value = property.attributes.find(attribute => attribute.localName === "val")?.value ?? "1";
          // The pinned LibreOffice WASM accepts these styles with the default variable face.
          if (property.localName === "sty" && !property.children.length && ["p", "i", "b", "bi"].includes(value)) continue;
          if (!["nor", "lit"].includes(property.localName) || property.children.length ||
              !["0", "1", "false", "true", "off", "on"].includes(value)) unsupported("math run properties or content");
          normal ||= ["1", "true", "on"].includes(value);
        }
      }
      sequence(node.children.filter(child => child.localName === "t"));
    } else if (node.localName === "box") {
      const properties = node.children[0]?.localName === "boxPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      if (properties?.children.length || children.length !== 1 || children[0]?.localName !== "e") unsupported("box properties or operand");
      // LibreOffice preserves the operand without adding a border or spacing.
      return visit(children[0], size, normal, context);
    } else if (node.localName === "limLow") {
      const properties = node.children[0]?.localName === "limLowPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      const [operand, limit] = children;
      if (properties?.children.length || children.length !== 2 || operand?.localName !== "e" ||
          limit?.localName !== "lim") unsupported("limLow properties or operands");
      const base = visit(operand, size, normal);
      const lower = visit(limit, size * 0.6, normal);
      const width = Math.max(base.width, lower.width);
      place(base, (width - base.width) / 2, 0);
      // WASM uses a 60% centered script, 9pt below a 12pt base. Larger
      // operands extend the descent to keep their full layout boxes clear.
      place(lower, (width - lower.width) / 2, -Math.max(size * 0.75, base.descent + lower.ascent));
    } else if (node.localName === "func") {
      const properties = node.children[0]?.localName === "funcPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      const [name, argument] = children;
      if (properties?.children.length || children.length !== 2 || name?.localName !== "fName" ||
          !name.children.length || argument?.localName !== "e") unsupported("func properties or operands");
      // Function names are upright; the argument retains its own math styling.
      for (const child of name.children) place(visit(child, size, true), box.width, 0);
      // SmExpressionNode's default 5% horizontal distance is scaled by three.
      place(visit(argument, size, normal), box.width + size * 0.15, 0);
    } else if (node.localName === "d") {
      const children = [...node.children];
      const properties = children[0]?.localName === "dPr" ? children.shift() : undefined;
      for (const property of properties?.children ?? []) {
        const value = property.attributes.find(attribute => attribute.localName === "val")?.value;
        if (property.children.length || !(property.localName === "begChr" && value === "(" ||
            property.localName === "endChr" && value === ")" ||
            property.localName === "grow" && [undefined, "1", "true", "on"].includes(value))) unsupported("d properties");
      }
      if (children.length !== 1 || children[0]?.localName !== "e") unsupported("d operands");
      const operand = visit(children[0], size, normal);
      // Scale the outline to the operand's math bounds, not another font line
      // box. Keep width independent of height (SmBraceNode::Arrange), so tall
      // operands do not turn parentheses into oversized, heavy punctuation.
      const font = docxEmbeddedFont("Regular", docxMathFont);
      const outline = font.getGlyphOutline(0x28).filter(point => "y" in point);
      const bottom = Math.min(...outline.map(point => point.y)), top = Math.max(...outline.map(point => point.y));
      const height = operand.ascent + operand.descent + size * 0.02;
      const bracketSize = height / (top - bottom);
      const width = Math.min(height * 0.15, size * 0.375);
      const y = (operand.ascent - operand.descent) / 2 - bracketSize * (top + bottom) / 2;
      const bracket = (text: string): DocxMathBox => ({
        width, ascent: bracketSize * top + size * 0.05, descent: -bracketSize * bottom + size * 0.05,
        display: false, bars: [],
        // Reserve side bearings around the narrow mathematical bracket stroke.
        runs: [{text, italic: false, x: width * 0.125, y: 0, size: bracketSize, scaleX: width * 0.75 / (bracketSize * 0.333)}]
      });
      place(bracket("("), 0, y);
      place(operand, box.width + size * 0.075, 0);
      place(bracket(")"), box.width + size * 0.075, y);
    } else if (node.localName === "groupChr") {
      const [properties, operand] = node.children;
      if (node.children.length !== 2 || properties?.localName !== "groupChrPr" ||
          operand?.localName !== "e") unsupported("groupChr properties or operand");
      const settings = new Map<string, string>();
      for (const property of properties.children) {
        const value = property.attributes.find(attribute => attribute.localName === "val")?.value;
        if (property.children.length || settings.has(property.localName) ||
            !(property.localName === "chr" && value === "⏟" || property.localName === "pos" && value === "bot")) unsupported("groupChr properties");
        settings.set(property.localName, value!);
      }
      if (settings.get("chr") !== "⏟" || settings.get("pos") !== "bot") unsupported("groupChr character or position");
      place(visit(operand, size, normal), 0, 0);
      // The bounded stroke profile keeps the WASM brace shallow while its
      // shoulders stretch with the operand. Nested operands retain their descent.
      const inset = size / 16, width = Math.max(size / 8, box.width - 2 * inset);
      const top = -Math.max(box.descent + size * 0.08, size * 3.55 / 12);
      const height = size * 3.54 / 12, thickness = size / 30;
      const points = [[0, 0], [0.01, 0.25], [0.035, 0.45], [0.075, 0.57], [0.13, 0.6],
        [0.4, 0.6], [0.44, 0.64], [0.475, 0.77], [0.5, 1],
        [0.525, 0.77], [0.56, 0.64], [0.6, 0.6], [0.87, 0.6],
        [0.925, 0.57], [0.965, 0.45], [0.99, 0.25], [1, 0]] as const;
      for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i - 1]!, [nextX, nextY] = points[i]!;
        box.bars.push({x: inset + x * width, y: top - y * height,
          width: (nextX - x) * width, rise: (y - nextY) * height, thickness});
      }
      box.width = Math.max(box.width, width + 2 * inset);
      box.descent = -top + height + thickness / 2 + size / 20;
      const last = box.runs.at(-1);
      if (last) last.actualText = (last.actualText ?? last.text) + "⏟";
    } else if (node.localName === "borderBox") {
      const properties = node.children[0]?.localName === "borderBoxPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      const strike = properties?.children[0];
      const value = strike?.attributes.find(attribute => attribute.localName === "val")?.value ?? "1";
      if (children.length !== 1 || children[0]?.localName !== "e" ||
          properties && properties.children.length > 1 ||
          strike && (strike.localName !== "strikeH" || strike.children.length ||
            !["0", "1", "false", "true", "off", "on"].includes(value))) unsupported("borderBox properties or operand");
      place(visit(children[0], size, normal), 0, 0);
      if (strike && ["1", "true", "on"].includes(value)) {
        // WASM overstrike: 1/30-em rule, 1/20-em side bearings and
        // a math axis 3.524pt above the baseline at the default 12pt size.
        const border = size / 20;
        box.bars.push({x: border, y: size * 3.524 / 12,
          width: Math.max(0, box.width - 2 * border), thickness: size / 30});
      }
    } else if (node.localName === "bar") {
      const [properties, operand] = node.children;
      const position = properties?.children[0];
      if (node.children.length !== 2 || properties?.localName !== "barPr" || properties.children.length !== 1 ||
          position?.localName !== "pos" || position.children.length ||
          position.attributes.find(attr => attr.localName === "val")?.value !== "top" ||
          operand?.localName !== "e") unsupported("bar properties or operand");
      place(visit(operand, size), 0, 0);
      // SmRectangleNode uses a 1/30-em rule with 1/20-em borders.
      // AttributeHi follows the operand ink, including any nested rules,
      // rather than the font ascent (which reserves room for taller glyphs).
      const thickness = size / 30, border = size / 20;
      const inkTop = Math.max(0,
        ...box.runs.filter(run => run.symbol).flatMap(run => docxMathSymbolFont().getGlyphOutline(run.text.codePointAt(0)!)
          .flatMap(point => "y" in point ? [run.y + point.y * run.size] : [])),
        ...box.runs.filter(run => !run.symbol).map(run => run.y + docxFontInkAscent(run.text, run.size, run.italic, docxMathFont)),
        ...box.bars.map(bar => bar.y + Math.max(0, bar.rise ?? 0) + (bar.thickness ?? 0.045) / 2));
      const top = inkTop + 2 * border + thickness / 2;
      // SmAttributeNode stretches and centers the rule on the operand's
      // italic rectangle, including bearings and nested ornaments.
      const bounds = mathBounds(box);
      box.bars.push({x: bounds.left + border, y: top,
        width: Math.max(0, bounds.right - bounds.left - 2 * border), thickness});
      box.ascent = Math.max(box.ascent, top + thickness / 2 + border);
    } else if (node.localName === "acc") {
      const [properties, operand] = node.children;
      const accent = properties?.children[0];
      if (node.children.length !== 2 || properties?.localName !== "accPr" || properties.children.length !== 1 ||
          accent?.localName !== "chr" || accent.children.length ||
          accent.attributes.find(attribute => attribute.localName === "val")?.value !== "\u0302" ||
          operand?.localName !== "e") unsupported("acc properties or operand");
      const base = visit(operand, size, normal);
      const ink = mathInk(base), inset = size / 16;
      place(base, inset, 0);
      // A spacing circumflex has the shallow ornament shape; a caret is too tall.
      // WASM keeps about 1.34pt ink clearance and a 2.26pt hat at the 12pt base
      // size. Stretch only its width, leaving the accent distinct in ActualText.
      const outline = docxEmbeddedFont("Regular", docxMathFont).getGlyphOutline(0x2c6).filter(point => "x" in point);
      const left = Math.min(...outline.map(point => point.x)), right = Math.max(...outline.map(point => point.x));
      const bottom = Math.min(...outline.map(point => point.y)), top = Math.max(...outline.map(point => point.y));
      const hatSize = size * 2.26 / (12 * (top - bottom));
      const width = Math.max(size * 0.34, base.width - size * 0.16);
      const y = ink.top + size * 1.34 / 12 - hatSize * bottom;
      box.runs.push({text: "ˆ", actualText: "\u0302", italic: false, size: hatSize,
        scaleX: width / (hatSize * (right - left)), x: inset + (ink.left + ink.right - width) / 2 - width * left / (right - left), y});
      box.width = base.width + 2 * inset;
      // Ornament ink and its top clearance extend the occupied box; the font's
      // full ascent would spuriously lower even a simple accented x's baseline.
      box.ascent = Math.max(base.ascent, y + hatSize * top + size * 1.6 / 12);
    } else if (node.localName === "eqArr") {
      const properties = node.children[0]?.localName === "eqArrPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      if (properties?.children.length || !children.length || children.some(child => child.localName !== "e")) unsupported("eqArr properties or rows");
      const rows = children.map(child => visit(child, size, normal));
      const bounds = rows.map(mathBounds);
      const width = Math.max(...bounds.map(row => row.right - row.left)), gap = size * 0.05;
      const height = rows.reduce((sum, row) => sum + row.ascent + row.descent, 0) + gap * (rows.length - 1);
      // Center the stack on the math axis; each row reserves its full bounds.
      let top = height / 2 + size * 0.3;
      for (const [index, row] of rows.entries()) {
        const baseline = top - row.ascent;
        const ink = bounds[index]!;
        place(row, (width - ink.left - ink.right) / 2, baseline);
        top = baseline - row.descent - gap;
      }
      box.width = width;
    } else if (node.localName === "m") {
      const properties = node.children[0]?.localName === "mPr" ? node.children[0] : undefined;
      const rows = properties ? node.children.slice(1) : node.children;
      const columns = rows[0]?.children.length ?? 0;
      if (properties?.children.length) unsupported("matrix properties");
      if (!rows.length || !columns || rows.some(row => row.localName !== "mr" ||
          row.children.length !== columns || row.children.some(cell => cell.localName !== "e"))) unsupported("matrix rows or cells");
      const cells = rows.map(row => row.children.map(cell => visit(cell, size, normal)));
      // SmMatrixNode sizes and centers columns by italic rectangles: advance
      // boxes expanded by ink bearings, including nested ornaments.
      const bounds = cells.map(row => row.map(mathBounds));
      const widths = Array.from({length: columns}, (_, column) => Math.max(...bounds.map(row => row[column]!.right - row[column]!.left)));
      const ascents = cells.map(row => Math.max(...row.map(cell => cell.ascent)));
      const descents = cells.map(row => Math.max(...row.map(cell => cell.descent)));
      // SmMatrixNode uses three ems times SmFormat's 30% column / 3% row distances.
      const columnGap = size * 0.9, rowGap = size * 0.09;
      const height = ascents.reduce((sum, ascent, row) => sum + ascent + descents[row]!, 0) + rowGap * (rows.length - 1);
      let top = height / 2 + size * 0.3;
      for (const [rowIndex, row] of cells.entries()) {
        const baseline = top - ascents[rowIndex]!;
        let x = 0;
        for (const [column, cell] of row.entries()) {
          const ink = bounds[rowIndex]![column]!;
          place(cell, x + (widths[column]! - ink.left - ink.right) / 2, baseline);
          x += widths[column]! + columnGap;
        }
        top = baseline - descents[rowIndex]! - rowGap;
      }
      box.width = widths.reduce((sum, width) => sum + width, 0) + columnGap * (columns - 1);
    } else if (node.localName === "limUpp") {
      const children = [...node.children];
      const properties = children[0]?.localName === "limUppPr" ? children.shift() : undefined;
      if (properties?.children.length) unsupported("limUpp properties");
      if (children.length !== 2 || children[0]?.localName !== "e" || children[1]?.localName !== "lim") unsupported("limUpp operands");
      const base = visit(children[0], size, normal), limit = visit(children[1], size * 0.6, normal);
      const width = Math.max(base.width, limit.width);
      place(base, (width - base.width) / 2, 0);
      // WASM's centered upper script is 60% size, 12.3pt above a 12pt base.
      // Taller operands extend the column upward instead of overlapping the limit.
      place(limit, (width - limit.width) / 2, Math.max(size * 1.025, base.ascent + limit.descent + size * 0.005));
      box.width = width;
    } else if (node.localName === "nary") {
      const properties = node.children[0]?.localName === "naryPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      const [lower, upper, operand] = children;
      if (children.length !== 3 || lower?.localName !== "sub" ||
          upper?.localName !== "sup" || operand?.localName !== "e") unsupported("nary properties or operands");
      const settings = new Map<string, string>();
      for (const property of properties?.children ?? []) {
        const value = property.attributes.find(attribute => attribute.localName === "val")?.value ?? "1";
        if (property.children.length || settings.has(property.localName) ||
            !(property.localName === "chr" && ["∑", "∏", "∐", "∫", "∬", "∭", "∰", "∯", "∮"].includes(value) || property.localName === "limLoc" && ["undOvr", "subSup"].includes(value) ||
              ["subHide", "supHide", "grow"].includes(property.localName) && ["0", "1", "false", "true", "off", "on"].includes(value))) unsupported("nary properties");
        settings.set(property.localName, value);
      }
      // WASM ignores nary grow; it does not change operator or limit sizing.
      // OMML defaults to an integral when the character is omitted.
      const operator = settings.get("chr") ?? "∫";
      const sub = ["1", "true", "on"].includes(settings.get("subHide") ?? "0") ? undefined : visit(lower, size * 0.6);
      const sup = ["1", "true", "on"].includes(settings.get("supHide") ?? "0") ? undefined : visit(upper, size * 0.6);
      const body = visit(operand, size), font = docxMathSymbolFont();
      // Match the WASM operator and limit proportions at the independent 12pt size.
      const symbolSize = size * 17.5 / 12, symbolY = -size * 1.6 / 12;
      // SmMathSymbolNode occupies its glyph rectangle plus SmFace's 1/20-em
      // border, rather than the font-wide ascender/descender. The operator gap
      // is SmFormat's 20% of the base size, measured from the right ink border.
      const outline = font.getGlyphOutline(operator.codePointAt(0)!).filter(point => "x" in point);
      const border = symbolSize / 20;
      const symbolWidth = Math.max(...outline.map(point => point.x)) * symbolSize + border;
      const width = Math.max(symbolWidth, sub?.width ?? 0, sup?.width ?? 0);
      // Integral limits center on its advance rectangle; the operand still
      // follows the ink border. Hidden limits leave the operator at the origin.
      const integral = ["∫", "∬", "∭", "∰", "∯", "∮"].includes(operator);
      const limitWidth = integral ? Math.max(width, font.measureTextWidth(operator, symbolSize)) : width;
      const symbolX = integral ? Math.max(0, (width - font.measureTextWidth(operator, symbolSize)) / 2) : (width - symbolWidth) / 2;
      place({width: symbolWidth, ascent: Math.max(...outline.map(point => point.y)) * symbolSize + border,
        descent: -Math.min(...outline.map(point => point.y)) * symbolSize + border,
        display: false, runs: [{text: operator, italic: false, symbol: true, x: 0, y: 0, size: symbolSize}], bars: []}, symbolX, symbolY);
      // The integral's taller ink needs wider vertical limit spacing.
      if (sub) place(sub, (limitWidth - sub.width) / 2, -Math.max(size * (integral ? 11.45 : 10.65) / 12, sub.ascent + size * 0.35));
      if (sup) place(sup, (limitWidth - sup.width) / 2, Math.max(size * (integral ? 14.7 : 13.85) / 12, sup.descent + size));
      place(body, width + size * 0.2, 0);
    } else if (node.localName === "rad") {
      const properties = node.children[0]?.localName === "radPr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      const [degree, operand] = children, hidden = properties?.children[0];
      const hideValue = hidden?.attributes.find(attr => attr.localName === "val")?.value ?? (hidden ? "1" : "0");
      const hideDegree = ["1", "true", "on"].includes(hideValue);
      if (children.length !== 2 || properties && properties.children.length > 1 ||
          hidden && (hidden.localName !== "degHide" || hidden.children.length) ||
          !["0", "1", "false", "true", "off", "on"].includes(hideValue) ||
          degree?.localName !== "deg" || operand?.localName !== "e" ||
          (hideDegree ? degree.children.length !== 0 : degree.children.length === 0)) unsupported("rad properties or operands");
      const radicand = visit(operand, size), index = hideDegree ? undefined : visit(degree, size * 0.6);
      const font = docxMathSymbolFont();
      const outline = font.getGlyphOutline(0x221a).filter(point => "x" in point);
      const left = Math.min(...outline.map(point => point.x)), right = Math.max(...outline.map(point => point.x));
      const bottom = Math.min(...outline.map(point => point.y)), top = Math.max(...outline.map(point => point.y));
      const border = size / 20, thickness = size / 30;
      // SmRootSymbolNode adds 10% to the operand height, then AdaptToY
      // corrects against the glyph rectangle including its frozen font border.
      const height = (radicand.ascent + radicand.descent / 2) * 1.1;
      const symbolSize = height * height / ((top - bottom) * height + 2 * border);
      const symbolWidth = (right - left) * size + 2 * border;
      const bounds = mathBounds(radicand);
      const degreeX = index ? Math.min(symbolWidth * 0.3, symbolWidth * 0.7 - index.width - border) : 0;
      const offset = Math.max(0, -degreeX);
      const x = offset + border - left * size;
      const y = -radicand.descent / 2 + border - bottom * symbolSize;
      const glyphTop = y + top * symbolSize;
      // Preserve the established degree clearance, including tall operands.
      if (index) place(index, offset + degreeX, radicand.ascent - index.ascent + size * 0.1894);
      box.runs.push({text: "√", italic: false, symbol: true, x, y, size: symbolSize, scaleX: size / symbolSize});
      place(radicand, offset + symbolWidth - bounds.left, 0);
      const barX = x + font.measureTextWidth("√", size);
      box.bars.push({x: barX, y: glyphTop - thickness / 2,
        width: bounds.right - bounds.left + border, thickness});
      box.width = Math.max(box.width, barX + bounds.right - bounds.left + border);
      box.ascent = Math.max(box.ascent, glyphTop + border);
    } else if (node.localName === "sPre") {
      const properties = node.children[0]?.localName === "sPrePr" ? node.children[0] : undefined;
      const children = properties ? node.children.slice(1) : node.children;
      const [lower, upper, operand] = children;
      if (properties?.children.length || children.length !== 3 || lower?.localName !== "sub" ||
          upper?.localName !== "sup" || operand?.localName !== "e") unsupported("sPre properties or operands");
      // Left and right indices share Writer's base-size/3 shrinking threshold.
      const scriptSize = size > 1 / 3 ? size * 0.6 : size;
      const base = visit(operand, size, normal), sub = visit(lower, scriptSize, normal), sup = visit(upper, scriptSize, normal);
      // Select glyph heights on the same 720-DPI PDF device as right scripts,
      // after recursive scaling so rounded sizes never become scale inputs.
      for (const script of [sub, sup]) for (const run of script.runs)
        run.size = Math.round(run.size * docxMathSize * 10) / (docxMathSize * 10);
      const subBounds = mathBounds(sub), supBounds = mathBounds(sup);
      const edge = Math.max(subBounds.right - subBounds.left, supBounds.right - supBounds.left);
      // SmRect::AlignTo(Left) joins each script's italic right edge to
      // the base's italic left edge, including nested fraction borders.
      place(base, edge - mathBounds(base).left, 0);
      const top = base.alignTop ?? base.ascent, bottom = base.alignBottom ?? -base.descent;
      // SmSubSupNode bottom-aligns lower scripts to the complete base, then
      // keeps their full top below the body's 40% separation line.
      const lowerY = Math.min(bottom - (sub.alignBottom ?? -sub.descent) - size * 0.2,
        bottom + (top - bottom) * 0.4 - sub.ascent);
      // Preserve the lower baseline's PDF twip rounding, including scalar bases.
      place(sub, edge - subBounds.right, Math.round(lowerY * docxMathSize * 20) / (docxMathSize * 20));
      // SmSubSupNode top-aligns upper scripts, then keeps their complete
      // rectangle above the body's 40% delimiter, including nested fractions.
      place(sup, edge - supBounds.right, Math.max(top - (sup.alignTop ?? sup.ascent) + size * 0.2,
        bottom + (top - bottom) * 0.4 + sup.descent));
    } else if (["sSup", "sSub", "sSubSup", "f"].includes(node.localName)) {
      const fraction = node.localName === "f";
      let fractionType = "bar", fractionControl = false;
      const names = fraction ? ["num", "den"] : node.localName === "sSup" ? ["e", "sup"] : node.localName === "sSub" ? ["e", "sub"] : ["e", "sub", "sup"];
      const children = node.children.filter(child => child.localName !== node.localName + "Pr");
      for (const property of node.children.filter(child => child.localName === node.localName + "Pr")) {
        for (const setting of property.children) {
          if (fraction && setting.localName === "ctrlPr") {
            const run = setting.children[0], fontSize = run?.children[0];
            if (fractionControl || setting.attributes.length || setting.children.length > 1 ||
                run && (run.localName !== "rPr" || run.attributes.length || run.children.length > 1)) unsupported("f control properties");
            if (fontSize) {
              const value = fontSize.attributes[0]?.value ?? "";
              if (fontSize.localName !== "sz" || fontSize.children.length || fontSize.attributes.length !== 1 ||
                  fontSize.attributes[0]?.localName !== "val" || !value ||
                  !Array.from(value).every(character => character >= "0" && character <= "9") ||
                  !Number.isSafeInteger(Number(value)) || Number(value) <= 0) unsupported("f control font size");
            }
            // LibreOffice consumes Word control formatting without scaling the equation.
            fractionControl = true;
            continue;
          }
          const value = setting.attributes.find(attr => attr.localName === "val")?.value;
          if (!(fraction && setting.localName === "type" && (value === "bar" || value === "lin" || value === "noBar") && !setting.children.length)) unsupported(`${node.localName} properties`);
          fractionType = value;
        }
      }
      if (children.length !== names.length || names.some((name, index) => children[index]?.localName !== name)) unsupported(`invalid ${node.localName} operands`);
      if (fraction && fractionType === "lin") {
        // Linear fractions keep full-size operands and a searchable slash on
        // one baseline, using the ordinary division operator's glyph and gaps.
        place(visit(children[0]!, size, normal), 0, 0);
        place(visit({localName: "t", text: "/", children: [], attributes: []}, size, false, {operand: true}), box.width, 0);
        place(visit(children[1]!, size, normal), box.width, 0);
      } else if (fraction) {
        // LibreOffice's ordinary stacks keep full-size operands at every depth.
        // SmBinVerNode aligns complete operand boxes to SmRectangleNode, whose
        // height includes the 5% stroke and a 5% font border on each side.
        // Numerator/denominator distances are zero; noBar uses a 0.05-em gap.
        const noBar = fractionType === "noBar";
        const numerator = visit(children[0]!, size), denominator = visit(children[1]!, size);
        const numBounds = noBar ? {left: 0, right: numerator.width} : mathBounds(numerator);
        const denBounds = noBar ? {left: 0, right: denominator.width} : mathBounds(denominator);
        // SmBinVerNode centers italic rectangles and extends each end by 10%.
        const width = Math.max(numBounds.right - numBounds.left, denBounds.right - denBounds.left) + (noBar ? 0 : size * 0.2);
        // SmRect's middle alignment is 121/422 em above a text baseline.
        const axis = size * (noBar ? 0.3 : 121 / 422);
        const gap = size * (noBar ? 0.025 : (0.05 + 2 * 0.05) / 2);
        place(numerator, (width - numBounds.left - numBounds.right) / 2, axis + gap + numerator.descent);
        place(denominator, (width - denBounds.left - denBounds.right) / 2, axis - gap - denominator.ascent);
        box.width = width;
        if (!noBar) {
          // SmDrawingVisitor removes the font border when painting the rule;
          // nested fractions still reserve the rectangle's complete width.
          const border = size / 20;
          // DIS_STROKEWIDTH is 5% of the local font size, including scripts.
          box.bars.push({x: border, y: axis, width: width - 2 * border, border, thickness: size * 0.05});
        }
      } else {
        const base = visit(children[0]!, size), baseBounds = mathBounds(base);
        place(base, 0, 0);
        for (const child of children.slice(1)) {
          // Writer's index size is 60%; stop shrinking once the parent is
          // at or below one third of the equation's normalized base size.
          const script = visit(child, size > 1 / 3 ? size * 0.6 : size);
          // PDFWriterImpl::drawLayout exports the selected integer pixel font
          // height. Its PDF1 reference device is 720 DPI (0.1pt per pixel).
          // Quantize emitted script glyphs after recursive layout so PDF
          // rounding does not feed back into the 60% scale or stopping test.
          for (const run of script.runs) run.size = Math.round(run.size * docxMathSize * 10) / (docxMathSize * 10);
          // SmSubSupNode aligns the script's text top to the body's text
          // top, raises it by 20% of the body font, then keeps its complete
          // rectangle above the 40% separation line. Tall fractions therefore
          // move by their bounds; nested scripts retain their body's alignment.
          const top = base.alignTop ?? base.ascent, bottom = base.alignBottom ?? -base.descent;
          const y = child.localName === "sup"
            ? Math.max(top - (script.alignTop ?? script.ascent) + size * 0.2, bottom + (top - bottom) * 0.4 + script.descent)
            // Lower scripts align bottom lines, then keep their full top below the same delimiter.
            : Math.min(bottom - (script.alignBottom ?? -script.descent) - size * 0.2, bottom + (top - bottom) * 0.4 - script.ascent);
          // SmRect::AlignTo(Right) joins the operands' italic rectangles.
          // mathBounds already includes the inclusive right edge and borders,
          // including nested fraction rules and the script's negative bearing.
          place(script, baseBounds.right - mathBounds(script).left, y);
        }
        box.alignTop = base.alignTop ?? base.ascent;
        box.alignBottom = base.alignBottom ?? -base.descent;
      }
    } else unsupported(node.localName);
    return box;
  };
  const box = visit(root, 1), bounds = mathBounds(box);
  // Reserve the outer italic rectangle once, after arranging all operands.
  // Translate negative bearings with every ornament; retain internal spacing.
  const left = Math.min(0, bounds.left);
  for (const run of box.runs) run.x -= left;
  for (const bar of box.bars) bar.x -= left;
  box.width = Math.max(box.width, bounds.right) - left;
  return box;
}

/** Read only one bounded equation from the retained token index. */
export async function retainedDocxMath(xml: OfficeXml, element: OfficeElement): Promise<DocxMathBox> {
  if (element.body.length > 32768 || element.end - element.first > 4096) unsupported("equation XML exceeds the bounded profile");
  const stack: (MathElement & {first: number; children: MathElement[]; attributes: {localName: string; namespace?: string; value: string}[]})[] = [];
  // Resolve only property names. Walk the retained index backwards through
  // ancestor scopes, skipping closed siblings without retaining their content.
  const shortValue = async (range: {start: number; length: number}, attribute = false) => {
    if (range.length > 128) return "";
    let value = "";
    const decoder = new TextDecoder();
    for await (const bytes of xml.xml.value(range, attribute)) value += decoder.decode(bytes, {stream: true});
    return value + decoder.decode();
  };
  const namespace = async (first: number, nameIndex = first) => {
    const name = await shortValue((await xml.token(nameIndex)).range);
    if (!name) return "";
    const colon = name.indexOf(":");
    if (colon < 0 && nameIndex !== first) return "";
    const declaration = colon < 0 ? "xmlns" : `xmlns:${name.slice(0, colon)}`;
    let end = first + 1, depth = 0;
    while (end <= element.end && (await xml.token(end)).kind !== "start-end") end++;
    for (let index = end - 1; index >= 0; index--) {
      const token = await xml.token(index);
      if (token.kind === "end-name" || token.kind === "start-end" && token.empty) depth++;
      else if (token.kind === "start-name" && depth) depth--;
      else if (!depth && token.kind === "attribute-name" && await shortValue(token.range) === declaration)
        return shortValue((await xml.token(index + 1)).range, true);
    }
    return "";
  };
  let root: MathElement | undefined, attribute = "", attributeNamespace = "", bytes = 0;
  for (let index = element.first; index <= element.end; index++) {
    const token = await xml.token(index);
    if ((bytes += token.range.length) > 32768) unsupported("equation XML exceeds the bounded profile");
    if (token.kind === "start-name") {
      if (stack.length >= 17) unsupported("equation nesting exceeds 16 levels");
      const localName = await xml.name(token.range);
      const node = {localName, first: index, namespace: ["rPr", "sz", "oMathParaPr", "jc"].includes(localName) ? await namespace(index) : "",
        children: [] as MathElement[], text: "", attributes: [] as {localName: string; namespace?: string; value: string}[]};
      stack.at(-1)?.children.push(node); root ??= node; stack.push(node);
    } else if (token.kind === "attribute-name") {
      attribute = await xml.name(token.range);
      attributeNamespace = ["sz", "jc"].includes(stack.at(-1)?.localName ?? "") ? await namespace(stack.at(-1)!.first, index) : "";
    }
    else if (token.kind === "attribute-value" || token.kind === "text" || token.kind === "cdata") {
      let value = "";
      const decoder = new TextDecoder();
      for await (const bytes of xml.xml.value(token.range, token.kind === "attribute-value")) value += decoder.decode(bytes, {stream: true});
      value += decoder.decode();
      if (token.kind === "attribute-value") stack.at(-1)?.attributes.push({localName: attribute, namespace: attributeNamespace, value});
      else if (stack.length) stack.at(-1)!.text += value;
    } else if (token.kind === "end-name" || token.kind === "start-end" && token.empty) stack.pop();
  }
  if (!root) unsupported("missing equation");
  return docxMathBox(root);
}
