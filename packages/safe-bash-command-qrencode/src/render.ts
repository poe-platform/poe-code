import type { QrSymbol } from "./encoder.js";

export const outputTypes = [
  "PNG",
  "PNG32",
  "SVG",
  "EPS",
  "XPM",
  "ASCII",
  "ASCIIi",
  "UTF8",
  "UTF8i",
  "ANSI",
  "ANSI256",
  "ANSIUTF8",
  "ANSIUTF8i",
  "ANSI256UTF8"
] as const;
export interface RenderOptions {
  readonly type: (typeof outputTypes)[number];
  readonly size: number;
  readonly margin: number;
  readonly dpi: number;
  readonly inline: boolean;
  readonly rle: boolean;
  readonly svgPath: boolean;
  readonly foreground: readonly number[];
  readonly background: readonly number[];
}
export async function renderQr(
  symbol: QrSymbol,
  options: RenderOptions,
  maxMemoryBytes: number,
  reserve?: (bytes: number) => void,
  checkBudget?: () => void
): Promise<Uint8Array> {
  const { type, size, margin, dpi, foreground: fg, background: bg } = options;
  const n = symbol.modules.length,
    width = n + 2 * margin,
    pixels = width * size;
  const raster = type === "PNG" || type === "PNG32",
    vector = type === "SVG" || type === "EPS";
  const estimate = raster
    ? pixels * pixels * 24 + 1_048_576
    : type === "XPM"
      ? (pixels + 4) * pixels * 6 + 4096
      : vector
        ? n * n * 240 + 4096
        : width * width * 48 + 4096;
  if (
    ((raster || vector || type === "XPM") && (!Number.isSafeInteger(pixels) || pixels > 0x7fffffff)) ||
    !Number.isSafeInteger(estimate) ||
    estimate > maxMemoryBytes
  )
    throw new Error("QR output exceeds memory budget");
  reserve?.(estimate);
  const dark = (x: number, y: number): boolean => symbol.modules[y - margin]?.[x - margin] ?? false;
  if (raster) {
    const { encodeBitmapPng, encodeImage } = await import("@poe-code/image-ast/portable");
    const ppm = Math.floor(dpi * 5000 / 127);
    if (type === "PNG") {
      const stride = Math.ceil(pixels / 8);
      const bitmap = new Uint8Array(stride * pixels).fill(0xff);
      for (let y = 0; y < pixels; y++) {
        checkBudget?.();
        for (let x = 0; x < pixels; x++) {
          if (dark(Math.floor(x / size), Math.floor(y / size))) {
            const i = y * stride + (x >>> 3);
            bitmap[i] = bitmap[i]! & ~(0x80 >>> (x & 7));
          }
        }
      }
      return encodeBitmapPng(pixels, pixels, bitmap, fg, bg, ppm);
    }
    const data = new Uint8Array(pixels * pixels * 4);
    for (let y = 0; y < pixels; y++) {
      checkBudget?.();
      for (let x = 0; x < pixels; x++)
        data.set(dark(Math.floor(x / size), Math.floor(y / size)) ? fg : bg, (y * pixels + x) * 4);
    }
    return encodeImage(
      {
        width: pixels,
        height: pixels,
        data,
        format: "png",
        space: "srgb",
        channels: 4,
        depth: "uchar",
        density: dpi,
        // Preserve qrencode's truncated pixels per metre without a DPI round trip.
        resolution: { x: ppm, y: ppm, unit: "meter" },
        hasAlpha: true
      },
      { format: "png" }
    ).data;
  }
  let text = "";
  if (type === "XPM") {
    const hex = (color: readonly number[]): string =>
      color.slice(0, 3).map(value => value.toString(16).padStart(2, "0")).join("");
    text = `/* XPM */\nstatic const char *const qrcode_xpm[] = {\n/* width height ncolors chars_per_pixel */\n"${pixels} ${pixels} 2 1",\n/* colors */\n"F c #${hex(fg)}",\n"B c #${hex(bg)}",\n/* pixels */\n`;
    for (let y = 0; y < width; y++) {
      checkBudget?.();
      let row = "";
      for (let x = 0; x < width; x++) row += (dark(x, y) ? "F" : "B").repeat(size);
      for (let repeat = 0; repeat < size; repeat++) {
        // qrencode 4.1.1 closes each bottom-margin row starting at size - 1,
        // and emits no closing brace when the margin is zero.
        const close = y >= width - margin && (y - width + margin) * size + repeat >= size - 1;
        text += `"${row}"${close ? "};" : ","}\n`;
      }
    }
  } else if (type === "SVG") {
    const color = (c: readonly number[]): string =>
      "#" + c.slice(0, 3).map(value => value.toString(16).padStart(2, "0")).join("");
    const opacity = (c: readonly number[]): string => Math.fround(c[3]! / 255).toFixed(6);
    // qrencode evaluates both the scale and physical length in float precision.
    const length = Math.fround(pixels / Math.fround(dpi * (100 / 2.54) / 100)).toFixed(2);
    if (!options.inline) text = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
    text += `<!-- Created with qrencode 4.1.1 (https://fukuchi.org/works/qrencode/index.html) -->\n<svg width="${length}cm" height="${length}cm" viewBox="0 0 ${width} ${width}" preserveAspectRatio="none" version="1.1" xmlns="http://www.w3.org/2000/svg">\n\t<g id="QRcode">\n`;
    text += `\t\t<rect x="0" y="0" width="${width}" height="${width}" fill="${color(bg)}"${bg[3] === 255 ? "" : ` fill-opacity="${opacity(bg)}"`}/>\n`;
    if (options.svgPath)
      text += `\t\t<path style="stroke:${color(fg)}${fg[3] === 255 ? "" : `;stroke-opacity:${opacity(fg)}`}" transform="translate(${margin},${margin}.5)" d="`;
    else text += `\t\t<g id="Pattern" transform="translate(${margin},${margin})">\n`;
    for (let y = 0; y < n; y++) {
      checkBudget?.();
      for (let x = 0; x < n; x++) {
        if (!symbol.modules[y]![x]) continue;
        const start = x;
        if (options.rle) while (x + 1 < n && symbol.modules[y]![x + 1]) x++;
        const run = x - start + 1;
        text += options.svgPath
          ? `M${start},${y}h${run}`
          : `\t\t\t<rect x="${start}" y="${y}" width="${run}" height="1" fill="${color(fg)}"${fg[3] === 255 ? "" : ` fill-opacity="${opacity(fg)}"`}/>\n`;
      }
    }
    text += options.svgPath ? '"/>\n' : "\t\t</g>\n";
    text += "\t</g>\n</svg>\n";
  } else if (type === "EPS") {
    const rgb = (c: readonly number[]): string =>
      c
        .slice(0, 3)
        .map((v) => v / 255)
        .join(" ");
    text = `%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 ${pixels} ${pixels}\n%%EndComments\n${rgb(bg)} setrgbcolor\n0 0 ${pixels} ${pixels} rectfill\n${rgb(fg)} setrgbcolor\n`;
    for (let y = 0; y < n; y++) {
      checkBudget?.();
      for (let x = 0; x < n; x++)
        if (symbol.modules[y]![x])
          text += `${(x + margin) * size} ${(width - y - margin - 1) * size} ${size} ${size} rectfill\n`;
    }
    text += "showpage\n%%EOF\n";
  } else if (type === "ASCII" || type === "ASCIIi") {
    const quiet = (type === "ASCIIi" ? "##" : "  ").repeat(margin);
    for (let y = 0; y < width; y++) {
      checkBudget?.();
      text += quiet;
      for (let x = margin; x < width - margin; x++) text += dark(x, y) !== (type === "ASCIIi") ? "##" : "  ";
      text += quiet + "\n";
    }
  } else if (type === "ANSI" || type === "ANSI256") {
    const white = type === "ANSI" ? "\x1b[47m" : "\x1b[48;5;231m",
      black = type === "ANSI" ? "\x1b[40m" : "\x1b[48;5;16m";
    const quiet = "  ".repeat(margin);
    for (let y = 0; y < width; y++) {
      checkBudget?.();
      text += white + quiet;
      let previous = false;
      for (let x = margin; x < width - margin; x++) {
        const value = dark(x, y);
        if (value !== previous) text += value ? black : white;
        previous = value;
        text += "  ";
      }
      if (previous) text += white;
      text += quiet + "\x1b[0m\n";
    }
  } else {
    const inverted = type === "UTF8i" || type === "ANSIUTF8i";
    const colors = type === "ANSI256UTF8" ? "\x1b[38;5;231m\x1b[48;5;16m"
      : type.startsWith("ANSI") ? "\x1b[40;37;1m" : "";
    const quiet = (inverted ? " " : "█").repeat(margin);
    // The vertical quiet zone uses whole terminal rows, each two modules high.
    for (let y = margin % 2; y < width; y += 2) {
      checkBudget?.();
      text += colors + quiet;
      for (let x = margin; x < width - margin; x++) {
        const top = dark(x, y) !== inverted,
          bottom = dark(x, y + 1) !== inverted;
        text += ["█", "▄", "▀", " "][Number(top) + 2 * Number(bottom)];
      }
      text += quiet;
      if (colors) text += "\x1b[0m";
      text += "\n";
    }
  }
  return new TextEncoder().encode(text);
}
