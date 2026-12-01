import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { decodePng, renderDisplayListToSvg, type RgbaBitmap } from "./raster.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));

function groupPdf(options: { alpha?: number; blend?: string | undefined; inner?: string; backdrop?: string; isolated?: boolean; knockout?: boolean; mask?: boolean; nested?: boolean; clip?: string; save?: "normal" | "incremental" | "copy" } = {}) {
  const doc = PdfDocument.create();
  const page = doc.addPage([80, 80]);
  const form = cosStream(Uint8Array.from(options.inner ?? "/Normal gs 1 0 0 rg 0 0 30 40 re f 10 0 30 40 re f", ch => ch.charCodeAt(0)), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 40, 40]),
    Group: cosDict({ S: cosName("Transparency"), I: cosBool(options.isolated ?? false), K: cosBool(options.knockout ?? false) }),
    Resources: cosDict({ ExtGState: cosDict({
      Normal: cosDict({ ca: cosNumber(1), BM: cosName("Normal") }),
      Multiply: cosDict({ BM: cosName("Multiply") }),
      Half: cosDict({ ca: cosNumber(0.5) }),
      Invisible: cosDict({ ca: cosNumber(0) }),
    }) }),
  }) });
  const groupState = cosDict({ ca: cosNumber(options.alpha ?? 0.5), CA: cosNumber(0.5),
    ...(options.blend ? { BM: cosName(options.blend) } : {}),
  });
  if (options.mask) {
    const maskForm = cosStream(new TextEncoder().encode("0.5 g 0 0 40 40 re f"), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 40, 40]),
      Group: cosDict({ S: cosName("Transparency"), CS: cosName("DeviceRGB") }),
    }) });
    dictSet(groupState, "SMask", cosDict({ S: cosName("Luminosity"), G: doc.cos.allocateObject(maskForm) }));
  }
  let formRef = doc.cos.allocateObject(form);
  if (options.nested) {
    formRef = doc.cos.allocateObject(cosStream(new TextEncoder().encode("/Half gs /Child Do"), { dict: cosDict({
      Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([0, 0, 40, 40]),
      Group: cosDict({ S: cosName("Transparency"), I: cosBool(options.isolated ?? false), K: cosBool(options.knockout ?? false) }),
      Resources: cosDict({ XObject: cosDict({ Child: formRef }), ExtGState: cosDict({ Half: cosDict({ ca: cosNumber(0.5) }) }) }),
    }) }));
  }
  dictSet(page.pageDict, "Resources", cosDict({
    XObject: cosDict({ G: formRef }),
    ExtGState: cosDict({ Group: groupState, Half: cosDict({ ca: cosNumber(0.5) }) }),
  }));
  page.setRawContentStream(new TextEncoder().encode(`${options.backdrop ?? ""} ${options.clip ?? ""} /Group gs /G Do`));
  if (options.save === "copy") {
    const copy = PdfDocument.create();
    copy.copyPagesFrom(doc, [0]);
    return PdfDocument.load(copy.save()).getPage(0);
  }
  if (options.save) return PdfDocument.load(doc.save({ incremental: options.save === "incremental" })).getPage(0);
  return page;
}

function pixel(bitmap: RgbaBitmap, x: number, y: number) {
  const offset = ((bitmap.height - 1 - y) * bitmap.width + x) * 4;
  return Array.from(bitmap.data.subarray(offset, offset + 4));
}

describe("non-isolated transparency Forms", () => {
  it.each([false, true])("knocks out constant opacity independently of isolation (%s)", isolated => {
    const bitmap = groupPdf({ isolated, knockout: true, alpha: 1,
      inner: "1 0 0 rg 0 0 30 40 re f /Half gs 0 0 1 rg 10 0 30 40 re f",
    }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 5, 20)).toEqual([255, 0, 0, 255]);
    expect(pixel(bitmap, 20, 20)).toEqual([127, 127, 255, 255]);
    expect(pixel(bitmap, 35, 20)).toEqual(pixel(bitmap, 20, 20));
  });

  it("keeps a nested group's shape independent of child and group opacity", () => {
    const bitmap = groupPdf({ isolated: true, knockout: true, nested: true, alpha: 1,
      inner: "1 0 0 rg 0 0 30 40 re f /Half gs 0 0 1 rg 10 0 30 40 re f",
    }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([191, 191, 255, 255]);
  });

  it("blends knockout siblings against the initial backdrop", () => {
    const bitmap = groupPdf({ knockout: true, alpha: 1, backdrop: "0 1 0 rg 0 0 80 80 re f",
      inner: "1 0 0 rg 0 0 30 40 re f /Half gs /Multiply gs 0 0 1 rg 10 0 30 40 re f",
    }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([0, 128, 0, 255]);
    expect(pixel(bitmap, 35, 20)).toEqual(pixel(bitmap, 20, 20));
  });

  it("removes earlier paint even when the knockout object is transparent", () => {
    const bitmap = groupPdf({ isolated: true, knockout: true, alpha: 1,
      inner: "1 0 0 rg 0 0 30 40 re f /Invisible gs 0 0 1 rg 10 0 30 40 re f",
    }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([255, 255, 255, 255]);
    expect(pixel(bitmap, 5, 20)).toEqual([255, 0, 0, 255]);
  });

  it("uses raster composition for knockout SVG output", () => {
    const svg = renderDisplayListToSvg(groupPdf({ knockout: true }).evaluateDisplayList(), { scale: 1 });
    expect(svg).toContain("data:image/png;base64,");
  });

  it("applies outer opacity once despite overlapping children resetting their state", () => {
    const page = groupPdf();
    const bitmap = page.renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 5, 20)).toEqual([255, 127, 127, 255]);
    expect(pixel(bitmap, 20, 20)).toEqual([255, 127, 127, 255]);
    expect(pixel(bitmap, 60, 20)).toEqual([255, 255, 255, 255]);
  });

  it("applies the outer blend after children reset their blend mode", () => {
    const bitmap = groupPdf({ alpha: 1, blend: "Difference", backdrop: "0.2 0.4 0.6 rg 0 0 80 80 re f" }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([204, 102, 153, 255]);
  });

  it("keeps the viewer background outside the page's blending backdrop", () => {
    const page = groupPdf({ alpha: 1, blend: "Difference" });
    expect(pixel(page.renderToBitmap({ scale: 1 }), 20, 20)).toEqual([255, 0, 0, 255]);
    const bitmap = page.renderToBitmap({ scale: 1, background: { r: 0, g: 0, b: 1 } });
    expect(pixel(bitmap, 20, 20)).toEqual([255, 0, 0, 255]);
    expect(pixel(bitmap, 60, 20)).toEqual([0, 0, 255, 255]);
  });

  it("blends against the page before applying group opacity (Poppler reference)", () => {
    const bitmap = groupPdf({ inner: "/Multiply gs 0.5 g 0 0 40 40 re f", backdrop: "0.8 0.4 0.2 rg 0 0 80 80 re f" }).renderToBitmap({ scale: 1 });
    // Poppler 26.08 at 72 dpi: [152, 76, 37]. Allow byte-rounding differences.
    [152, 76, 37, 255].forEach((channel, i) => expect(Math.abs(pixel(bitmap, 20, 20)[i]! - channel)).toBeLessThanOrEqual(2));
  });

  it("keeps explicitly isolated groups independent of the page backdrop", () => {
    const bitmap = groupPdf({ isolated: true, inner: "/Multiply gs 0.5 g 0 0 40 40 re f", backdrop: "0.8 0.4 0.2 rg 0 0 80 80 re f" }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([166, 115, 90, 255]);
  });

  it("composites group opacity over a partially transparent backdrop", () => {
    const bitmap = groupPdf({ inner: "/Half gs /Multiply gs 0.5 g 0 0 40 40 re f", backdrop: "q /Half gs 0.8 0.4 0.2 rg 0 0 80 80 re f Q" }).renderToBitmap({ scale: 1, transparent: true });
    const actual = pixel(bitmap, 20, 20);
    // Backdrop removal: group alpha .5, outer alpha .5, backdrop alpha .5.
    [168, 97, 61, 160].forEach((channel, i) => expect(Math.abs(actual[i]! - channel)).toBeLessThanOrEqual(1));
    expect(pixel(bitmap, 60, 20)).toEqual([204, 102, 51, 128]);
  });

  it.each([
    ["nested opacity", { nested: true, inner: "/Multiply gs 0.5 g 0 0 40 40 re f" }, [179, 89, 45, 255]],
    ["outer mask", { mask: true, inner: "/Multiply gs 0.5 g 0 0 40 40 re f" }, [179, 89, 45, 255]],
    ["overlapping half-opacity paints", { inner: "/Half gs /Multiply gs 0.5 g 0 0 30 40 re f 10 0 30 40 re f" }, [159, 80, 40, 255]],
    ["stroke", { inner: "/Multiply gs 0.5 G 20 w 0 20 m 40 20 l S" }, [153, 77, 39, 255]],
    ["inline image", { inner: "/Multiply gs 40 0 0 40 0 0 cm BI /W 1 /H 1 /CS /RGB /BPC 8 ID \x80\x80\x80 EI" }, [153, 77, 39, 255]],
  ] as const)("preserves the backdrop through %s", (_label, options, expected) => {
    const bitmap = groupPdf({ ...options, backdrop: "0.8 0.4 0.2 rg 0 0 80 80 re f" }).renderToBitmap({ scale: 1 });
    expected.forEach((channel, i) => expect(Math.abs(pixel(bitmap, 20, 20)[i]! - channel)).toBeLessThanOrEqual(2));
  });

  it("does not composite untouched backdrop pixels a second time", () => {
    const bitmap = groupPdf({ inner: "/Multiply gs 0.5 g 0 0 10 10 re f", backdrop: "q /Half gs 0.8 0.4 0.2 rg 0 0 80 80 re f Q" }).renderToBitmap({ scale: 1, transparent: true });
    expect(pixel(bitmap, 20, 20)).toEqual([204, 102, 51, 128]);
  });

  it.each(["normal", "incremental", "copy"] as const)("preserves non-isolated blending through %s save", save => {
    const page = groupPdf({ save, inner: "/Multiply gs 0.5 g 0 0 40 40 re f", backdrop: "0.8 0.4 0.2 rg 0 0 80 80 re f" });
    const expected = [153, 77, 39, 255];
    expected.forEach((channel, i) => expect(Math.abs(pixel(page.renderToBitmap({ scale: 1 }), 20, 20)[i]! - channel)).toBeLessThanOrEqual(1));
  });

  it("retains non-isolated colors in SVG output", () => {
    const page = groupPdf({ inner: "/Multiply gs 0.5 g 0 0 40 40 re f", backdrop: "0.8 0.4 0.2 rg 0 0 80 80 re f" });
    const svg = renderDisplayListToSvg(page.evaluateDisplayList(), { scale: 1 });
    const href = svg.match(/href="data:image\/png;base64,([^"]+)"/);
    expect(href).not.toBeNull();
    const bitmap = decodePng(new Uint8Array(Buffer.from(href![1]!, "base64")));
    [153, 77, 39, 255].forEach((channel, i) => expect(Math.abs(pixel(bitmap, 20, 20)[i]! - channel)).toBeLessThanOrEqual(1));
  });

  it("preserves transparency outside the group on an empty backdrop", () => {
    const bitmap = groupPdf().renderToBitmap({ scale: 1, transparent: true });
    expect(pixel(bitmap, 20, 20)).toEqual([255, 0, 0, 128]);
    expect(pixel(bitmap, 60, 20)).toEqual([0, 0, 0, 0]);
  });

  it.each([false, true])("composites nested group opacity once (isolated %s)", isolated => {
    const bitmap = groupPdf({ isolated, nested: true }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([255, 191, 191, 255]);
  });

  it("applies an outer mask and clip to the finished group", () => {
    const bitmap = groupPdf({ mask: true, clip: "0 0 25 80 re W n" }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([255, 191, 191, 255]);
    expect(pixel(bitmap, 30, 20)).toEqual([255, 255, 255, 255]);
  });

  it.each([undefined, "Normal", "Compatible"])("retains inherited stroke alpha with blend mode %s", blend => {
    const page = groupPdf({ alpha: 1, blend, inner: "1 0 0 RG 10 w 0 20 m 40 20 l S" });
    expect(pixel(page.renderToBitmap({ scale: 1 }), 20, 20)).toEqual([255, 128, 128, 255]);
  });

  it("keeps group contents as vectors and isolates the SVG page from its background", () => {
    const svg = renderDisplayListToSvg(groupPdf().evaluateDisplayList(), { scale: 1 });
    expect(svg).toContain('<g opacity="0.5" style="isolation:isolate">');
    expect(svg).toContain("<path");
    expect(svg).not.toContain("<image");
    expect(svg.indexOf('<rect')).toBeLessThan(svg.indexOf('<g style="isolation:isolate">'));
  });

  it.each([undefined, "Normal", "Compatible"])("blends ordinary groups directly with outer mode %s", blend => {
    const bitmap = groupPdf({ alpha: 1, blend, inner: "/Multiply gs 0.5 g 0 0 40 40 re f", backdrop: "0.8 0.4 0.2 rg 0 0 80 80 re f" }).renderToBitmap({ scale: 1 });
    expect(pixel(bitmap, 20, 20)).toEqual([102, 51, 26, 255]);
  });

  it("preserves color-managed overlap in the Illustrator transparency_group fixture", () => {
    const doc = PdfDocument.load(new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-transparency_group.pdf", import.meta.url))));
    const page = doc.getPage(0);
    const bitmap = page.renderToBitmap({ scale: 150 / page.getSize().width });
    // Poppler 24.02 with color management: -r 13.5 -png -singlefile.
    expect(bitmap.width).toBe(150);
    expect(bitmap.height).toBe(113);
    for (const [x, y, rgb] of [
      [75, 45, [17, 33, 35]], [80, 50, [32, 13, 55]],
      [90, 65, [223, 99, 127]], [35, 40, [230, 164, 35]],
    ] as const) {
      const actual = pixel(bitmap, x, bitmap.height - 1 - y);
      rgb.forEach((channel, i) => expect(Math.abs(actual[i]! - channel)).toBeLessThanOrEqual(2));
    }
  });

  it("retains the multiply highlights in PDF.js's unchanged bug1873345 fixture", () => {
    const doc = PdfDocument.load(new Uint8Array(readFileSync(new URL("../fixtures/pdfjs-bug1873345.pdf", import.meta.url))));
    const page = doc.getPage(0);
    const bitmap = page.renderToBitmap({ scale: 150 / page.getSize().height });
    expect(pixel(bitmap, 50, bitmap.height - 1 - 50)).toEqual([255, 223, 208, 255]);
    expect(pixel(bitmap, 50, bitmap.height - 1 - 75)).toEqual([255, 207, 185, 255]);
  });
});
