import { OfficeError } from "./errors.js";
import { measureText } from "./font-metrics.js";
import type { TextFitOptions } from "./text-fitting.js";
import { readFrameFormatting } from "./text-frames.js";
import type { XmlElement, XmlPart } from "./xml.js";

function unsupported(message: string): never {
  throw new OfficeError("unsupported-edit", message, "validate-intent");
}
function attr(node: XmlElement | undefined, key: string): string | undefined {
  return node?.attributes.find((a) => !a.name.namespace && a.name.localName === key)?.value;
}
function child(node: XmlElement | undefined, key: string): XmlElement | undefined {
  return node?.children.find(
    (n) => n.name.namespace === node.name.namespace && n.name.localName === key
  );
}
function number(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value) || value < min || value > max)
    throw new OfficeError("invalid-xml", "Invalid text layout property.", "parse");
  return value;
}
function numbering(scheme: string, value: number): string {
  let label = String(value);
  if (scheme.startsWith("alpha")) {
    label = "";
    for (let n = value; n > 0; n = Math.floor((n - 1) / 26))
      label = String.fromCharCode(97 + ((n - 1) % 26)) + label;
  } else if (scheme.startsWith("roman")) {
    label = "";
    let n = value;
    for (const [unit, token] of [
      [1000, "m"],
      [900, "cm"],
      [500, "d"],
      [400, "cd"],
      [100, "c"],
      [90, "xc"],
      [50, "l"],
      [40, "xl"],
      [10, "x"],
      [9, "ix"],
      [5, "v"],
      [4, "iv"],
      [1, "i"]
    ] as const) {
      label += token.repeat(Math.floor(n / unit));
      n %= unit;
    }
  } else if (!scheme.startsWith("arabic")) {
    unsupported(
      "Text fitting requires metrics for a supported Arabic, alphabetic or Roman list label."
    );
  }
  if (scheme.startsWith("arabicDb")) {
    label = [...label].map((c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).join("");
    return scheme === "arabicDbPeriod" ? `${label}．` : label;
  }
  if (scheme.includes("Uc")) label = label.toUpperCase();
  if (scheme.endsWith("ParenBoth")) return `(${label})`;
  if (scheme.endsWith("ParenR")) return `${label})`;
  if (scheme.endsWith("Period")) return `${label}.`;
  if (scheme === "arabicPlain") return label;
  return unsupported("Unsupported text fitting numbering scheme.");
}
interface Glyph {
  text: string;
  advance: number;
  spacing: number;
  baseline: number;
}
interface Token {
  kind: "word" | "space" | "tab" | "break";
  glyphs: Glyph[];
}

/** Scalar layout in the frame's own coordinate system; never consults host fonts. */
export function fitFormattedText(
  xml: XmlPart,
  options: TextFitOptions,
  width: number,
  height: number
): number | null {
  const ns = xml.root.name.namespace.includes("purl.oclc.org")
    ? "http://purl.oclc.org/ooxml/drawingml/main"
    : "http://schemas.openxmlformats.org/drawingml/2006/main";
  const body = xml.root.children.find(
    (n) => n.name.namespace === ns && n.name.localName === "bodyPr"
  );
  const list = xml.root.children.find(
    (n) => n.name.namespace === ns && n.name.localName === "lstStyle"
  );
  const formatting = readFrameFormatting(xml.root);
  const columns = formatting.columns ?? 1;
  const gap = number(attr(body, "spcCol"), 0, 0, 2147483647) / 12700;
  const vertical = formatting.verticalText ?? "horz";
  const stacked = !["horz", "vert", "vert270"].includes(vertical);
  let angle = formatting.rotation ?? 0;
  if (vertical !== "horz") angle += vertical === "vert270" ? 270 : 90;
  // Fit an inscribed rectangle for oblique rotation. Quarter turns are exact.
  angle = ((angle % 360) + 360) % 360;
  if ((angle >= 45 && angle < 135) || (angle >= 225 && angle < 315)) {
    [width, height] = [height, width];
    angle -= 90;
  }
  const radians = (angle * Math.PI) / 180;
  const cosine = Math.abs(Math.cos(radians)),
    sine = Math.abs(Math.sin(radians));
  if (sine > 1e-12 && width && height) {
    const scale = Math.min(
      width / (width * cosine + height * sine),
      height / (width * sine + height * cosine)
    );
    width *= scale;
    height *= scale;
  }
  const columnWidth = (width - gap * (columns - 1)) / columns;
  if (columnWidth < 0) return null;
  const identity = {
    family: options.fontFamily ?? "Calibri",
    bold: options.bold ?? false,
    italic: options.italic ?? false
  };
  const measurement = {
    ...identity,
    fontSize: 1,
    width: 1000000000,
    wrap: false,
    preserveSpaces: true,
    preserveBreaks: true
  };
  const lineHeight = measureText(options.metrics, "\n", measurement).height / 2;
  let crossLineHeight = lineHeight;
  const advances = new Map<string, number>();
  const advance = (text: string) => {
    let value = advances.get(text);
    if (value === undefined) {
      value = measureText(options.metrics, text, measurement).lines[0]?.width ?? 0;
      advances.set(text, value);
    }
    if (stacked) crossLineHeight = Math.max(crossLineHeight, value);
    return stacked ? Math.max(1, value) : value;
  };
  const counters = new Map<number, { scheme: string; value: number }>();
  const paragraphs = xml.root.children
    .filter((n) => n.name.namespace === ns && n.name.localName === "p")
    .map((p) => {
      const direct = child(p, "pPr");
      const level = number(attr(direct, "lvl"), 0, 0, 8);
      const properties = [direct, child(list, `lvl${level + 1}pPr`), child(list, "defPPr")];
      const property = (key: string) =>
        properties.map((n) => attr(n, key)).find((v) => v !== undefined);
      const element = (key: string) =>
        properties.map((n) => child(n, key)).find((n) => n !== undefined);
      const left = number(property("marL"), 0, 0, 51206400) / 12700;
      const right = number(property("marR"), 0, 0, 51206400) / 12700;
      const indent = number(property("indent"), 0, -51206400, 51206400) / 12700;
      const defaultTab = number(property("defTabSz"), 914400, 1, 51206400) / 12700;
      const tabs =
        element("tabLst")
          ?.children.filter((n) => n.name.namespace === ns && n.name.localName === "tab")
          .map((n) => ({
            position: number(attr(n, "pos"), 0, 0, 51206400) / 12700,
            alignment: attr(n, "algn") ?? "l"
          }))
          .sort((a, b) => a.position - b.position) ?? [];
      if (tabs.some((t) => !["l", "ctr", "r", "dec"].includes(t.alignment)))
        unsupported("Unsupported text fitting tab alignment.");
      const spacing = (key: string, size: number) => {
        const node = element(key);
        const points = child(node, "spcPts"),
          percent = child(node, "spcPct");
        if (points) return number(attr(points, "val"), 0, 0, 20116800) / 100;
        const raw = attr(percent, "val");
        const multiple = raw?.endsWith("%")
          ? number(raw.slice(0, -1), 0, 0, 13200) / 100
          : number(raw, key === "lnSpc" ? 100000 : 0, 0, 13200000) / 100000;
        return multiple * lineHeight * size;
      };
      const tokens: Token[] = [];
      for (const run of p.children) {
        if (run.name.namespace !== ns) continue;
        if (run.name.localName === "br") {
          tokens.push({ kind: "break", glyphs: [] });
          continue;
        }
        if (!["r", "fld"].includes(run.name.localName)) continue;
        const runProperties = child(run, "rPr");
        const runValue = (key: string) =>
          attr(runProperties, key) ??
          properties.map((n) => attr(child(n, "defRPr"), key)).find((v) => v !== undefined);
        const capitalization = runValue("cap");
        if (![undefined, "none", "all", "small"].includes(capitalization))
          unsupported("Unsupported text fitting capitalization.");
        const tracking = number(runValue("spc"), 0, -400000, 400000) / 100;
        const baseline = number(runValue("baseline"), 0, -100000, 100000) / 100000;
        const storedText = run.children
          .filter((n) => n.name.namespace === ns && n.name.localName === "t")
          .map((n) => xml.text(n) ?? "")
          .join("");
        // Metrics do not describe small-cap substitutions. Full-size capitals give
        // a conservative bound without guessing a font-specific reduction.
        const text =
          capitalization === "all" || capitalization === "small"
            ? storedText.toUpperCase()
            : storedText;
        for (const c of text) {
          const kind =
            c === "\t" ? "tab" : c === "\v" || c === "\n" ? "break" : c === " " ? "space" : "word";
          let token = tokens.at(-1);
          if (!token || token.kind !== kind || kind === "tab" || kind === "break" || stacked) {
            token = { kind, glyphs: [] };
            tokens.push(token);
          }
          if (kind === "word" || kind === "space")
            token.glyphs.push({ text: c, advance: advance(c), spacing: tracking, baseline });
        }
      }
      const bullet = properties.flatMap(
        (n) =>
          n?.children.filter(
            (c) =>
              c.name.namespace === ns &&
              ["buNone", "buChar", "buAutoNum", "buBlip"].includes(c.name.localName)
          ) ?? []
      )[0];
      let label = "";
      if (bullet?.name.localName === "buBlip")
        unsupported("Picture bullets require image metrics for text fitting.");
      if (bullet?.name.localName === "buChar") label = attr(bullet, "char") ?? "";
      if (bullet?.name.localName === "buAutoNum") {
        const scheme = attr(bullet, "type") ?? "arabicPeriod";
        const previous = counters.get(level);
        const value = number(
          attr(bullet, "startAt"),
          previous?.scheme === scheme ? previous.value + 1 : 1,
          1,
          32767
        );
        if (!Number.isInteger(value)) unsupported("Invalid text fitting list number.");
        counters.set(level, { scheme, value });
        label = numbering(scheme, value);
      } else counters.delete(level);
      for (const key of counters.keys()) if (key > level) counters.delete(key);
      if (
        label &&
        attr(element("buFont"), "typeface") !== undefined &&
        attr(element("buFont"), "typeface") !== identity.family
      )
        unsupported("Bullet font does not match the supplied metrics.");
      const bulletAdvance = [...label].reduce((sum, c) => sum + advance(c), 0);
      const bulletPoints = attr(element("buSzPts"), "val");
      const bulletPercent = attr(element("buSzPct"), "val");
      const bulletSize = (size: number) =>
        bulletPoints === undefined
          ? (size * number(bulletPercent, 100000, 25000, 400000)) / 100000
          : number(bulletPoints, 0, 100, 400000) / 100;
      return { left, right, indent, defaultTab, tabs, spacing, tokens, bulletAdvance, bulletSize };
    });
  const fits = (size: number): boolean => {
    let column = 0,
      usedHeight = 0;
    const emit = (height: number): boolean => {
      if (height > 0 && usedHeight + height > heightLimit + 1e-9) {
        column++;
        usedHeight = 0;
      }
      usedHeight += height;
      return column < columns && usedHeight <= heightLimit + 1e-9;
    };
    const heightLimit = height;
    for (const p of paragraphs) {
      const { tokens } = p;
      const before = p.spacing("spcBef", size),
        after = p.spacing("spcAft", size);
      let first = true,
        lineHasText = false,
        lastSpacing = 0,
        rise = 0,
        fall = 0;
      let x = p.left + p.indent;
      const bulletWidth = p.bulletAdvance * p.bulletSize(size);
      if (bulletWidth) x = Math.max(p.left, x + bulletWidth);
      if (x < 0 || x > columnWidth - p.right) return false;
      let pending: Glyph[] = [];
      const tokenWidth = (glyphs: readonly Glyph[], previousSpacing: number) => {
        let width = 0,
          previous = previousSpacing;
        for (const glyph of glyphs) {
          width += Math.max(0, glyph.advance * size + previous);
          previous = glyph.spacing;
        }
        return width;
      };
      const add = (glyphs: readonly Glyph[]) => {
        x += tokenWidth(glyphs, lastSpacing);
        for (const glyph of glyphs) {
          rise = Math.max(rise, glyph.baseline * size);
          fall = Math.max(fall, -glyph.baseline * size);
        }
        if (glyphs.length) {
          lastSpacing = glyphs.at(-1)!.spacing;
          lineHasText = true;
        }
      };
      const flush = (last: boolean): boolean => {
        if (x > columnWidth - p.right + 1e-9) return false;
        const occupied =
          lineHasText || tokens.length > 0 || paragraphs.length > 1 || bulletWidth > 0;
        const natural = Math.max(
          crossLineHeight * size + rise + fall,
          first && bulletWidth ? crossLineHeight * p.bulletSize(size) : 0
        );
        const line = occupied
          ? options.lineSpacing === undefined
            ? p.spacing("lnSpc", size) + natural - lineHeight * size
            : natural * options.lineSpacing
          : 0;
        if (!emit(line + (first ? before : 0) + (last ? after : 0))) return false;
        first = false;
        x = p.left;
        lastSpacing = 0;
        rise = 0;
        fall = 0;
        lineHasText = false;
        return true;
      };
      for (const [index, token] of tokens.entries()) {
        if (token.kind === "space") {
          pending.push(...token.glyphs);
          continue;
        }
        if (token.kind === "break") {
          add(pending);
          pending = [];
          if (!flush(false)) return false;
          continue;
        }
        if (token.kind === "tab") {
          add(pending);
          pending = [];
          const tab = p.tabs.find((t) => t.position > x + 1e-9);
          const stop = tab?.position ?? (Math.floor(x / p.defaultTab) + 1) * p.defaultTab;
          let following = 0,
            decimal = 0,
            foundDecimal = false,
            previous = 0;
          for (
            let i = index + 1;
            i < tokens.length && !["tab", "break"].includes(tokens[i]!.kind);
            i++
          )
            for (const glyph of tokens[i]!.glyphs) {
              if (glyph.text === ".") foundDecimal = true;
              const width = Math.max(0, glyph.advance * size + previous);
              following += width;
              if (!foundDecimal) decimal += width;
              previous = glyph.spacing;
            }
          const offset =
            tab?.alignment === "r"
              ? following
              : tab?.alignment === "ctr"
                ? following / 2
                : tab?.alignment === "dec"
                  ? decimal
                  : 0;
          x = Math.max(x, stop - offset);
          lastSpacing = 0;
          lineHasText = true;
          continue;
        }
        const pendingWidth = tokenWidth(pending, lastSpacing);
        const wordWidth = tokenWidth(token.glyphs, pending.at(-1)?.spacing ?? lastSpacing);
        if (
          options.wrap !== false &&
          lineHasText &&
          x + pendingWidth + wordWidth > columnWidth - p.right + 1e-9
        ) {
          pending = [];
          if (!flush(false)) return false;
        }
        add(pending);
        pending = [];
        add(token.glyphs);
        if (x > columnWidth - p.right + 1e-9) return false;
      }
      add(pending);
      if (!flush(true)) return false;
    }
    return true;
  };
  let lower = options.minSize ?? 1,
    upper = options.maxSize ?? 18,
    best: number | null = null;
  while (lower <= upper) {
    const size = Math.floor((lower + upper) / 2);
    if (fits(size)) {
      best = size;
      lower = size + 1;
    } else upper = size - 1;
  }
  return best;
}
