import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { trackAnonymousFiles } from "../../testing/fuse.js";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

function stencil({ size = 4, background = "0 1 0", alpha = 1, solid = false, interpolate = false, matrix = "", pattern = false, inline = false, inverted = false } = {}) {
  const document = PdfDocument.create(), page = document.addPage([size, size]);
  const mask = cosStream(new Uint8Array(8).fill(solid ? 0 : inverted ? 0xaa : 0x55), { dict: cosDict({
    Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(8), Height: cosNumber(8),
    ImageMask: cosBool(true), BitsPerComponent: cosNumber(1), Interpolate: cosBool(interpolate),
    Decode: cosArray((inverted ? [1, 0] : [0, 1]).map(value => cosNumber(value))),
  }) });
  dictSet(page.pageDict, "Resources", cosDict({
    XObject: cosDict({ M: document.cos.allocateObject(mask) }),
    ExtGState: cosDict({ G: cosDict({ ca: cosNumber(alpha) }) }),
    Pattern: cosDict({ P: cosDict({ Type: cosName("Pattern"), PatternType: cosNumber(2),
      Shading: cosDict({ ShadingType: cosNumber(2), ColorSpace: cosName("DeviceRGB"),
        Coords: cosArray([0, 0, size, 0].map(value => cosNumber(value))), Extend: cosArray([cosBool(true), cosBool(true)]),
        Function: cosDict({ FunctionType: cosNumber(2), Domain: cosArray([0, 1].map(value => cosNumber(value))),
          C0: cosArray([1, 0, 0].map(value => cosNumber(value))), C1: cosArray([0.5, 0, 0].map(value => cosNumber(value))), N: cosNumber(1) }),
      }),
    }) }),
  }));
  const image = inline ? `BI /W 8 /H 8 /IM true /BPC 1 ID ${"U".repeat(8)} EI` : "/M Do";
  page.setRawContentStream(new TextEncoder().encode(`${background} rg 0 0 ${size} ${size} re f /G gs ${pattern ? "/Pattern cs /P scn" : "1 0 0 rg"} ${matrix || `${size} 0 0 ${size} 0 0`} cm ${image}`));
  return document;
}

async function retainedPixels(document: PdfDocument, splashImageSampling: boolean) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", document.save());
  const live = trackAnonymousFiles(fs), source = await PdfFileSource.open(fs, "/input.pdf");
  const storage = { fs, directory: "/scratch" }, retained = await PdfRetainedDocument.open(source, storage);
  const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    const page = (await retained.pages().next()).value!;
    const preview = await renderRetainedPagePixels(page, storage, { scale: 1, splashImageSampling, imageStorage: backing, tileSize: 8 });
    const chunks = []; for await (const chunk of preview.pixels) chunks.push(chunk);
    return new Uint8Array(Buffer.concat(chunks));
  } finally {
    await backing.close(); await retained.close(); await source.close();
    expect(live.size).toBe(0);
  }
}

// Recorded Poppler result: every row is opaque paint, half coverage, clear,
// half coverage. RGB is paint; only coverage is resampled.
it.each([
  ["0 1 0", [255, 0, 0, 255, 127, 128, 0, 255, 0, 255, 0, 255, 127, 128, 0, 255]],
  ["0 0 0", [255, 0, 0, 255, 127, 0, 0, 255, 0, 0, 0, 255, 127, 0, 0, 255]],
  ["1 1 1", [255, 0, 0, 255, 255, 128, 128, 255, 255, 255, 255, 255, 255, 128, 128, 255]],
] as const)("matches native stencil shrink on %s", async (background, row) => {
  const document = stencil({ background }), expected = Uint8Array.from([...row, ...row, ...row, ...row]);
  expect(document.getPage(0).renderToBitmap({ scale: 1, splashImageSampling: true }).data).toEqual(expected);
  expect(await retainedPixels(document, true)).toEqual(expected);
});

it.each([
  { size: 8 }, { size: 16 }, { size: 64 }, { matrix: "3.5 0 0 3.5 0.25 0.25" },
  { matrix: "0 4 -4 0 4 0" }, { solid: true }, { alpha: 0.5 }, { interpolate: true },
  { inline: true }, { inverted: true }, { pattern: true, alpha: 0.5 },
])("keeps red stencil paint free of blue with %j", async options => {
  const document = stencil(options);
  const buffered = document.getPage(0).renderToBitmap({ scale: 1, splashImageSampling: true }).data;
  expect(buffered.some((value, i) => i % 4 === 0 && value > 0)).toBe(true);
  expect(buffered.filter((_, i) => i % 4 === 2).every(value => value === 0)).toBe(true);
  expect(await retainedPixels(document, true)).toEqual(buffered);
  if (options.solid) expect(buffered).toEqual(Uint8Array.from({ length: 64 }, (_, i) => i % 4 === 0 || i % 4 === 3 ? 255 : 0));
  if (options.alpha === 0.5 && !options.pattern) expect([...buffered.slice(0, 16)]).toEqual([128, 127, 0, 255, 64, 191, 0, 255, 0, 255, 0, 255, 64, 191, 0, 255]);
});

it("preserves default premultiplied stencil rendering", async () => {
  const document = stencil(), expected = Uint8Array.from({ length: 64 }, (_, i) => [128, 128, 0, 255][i % 4]!);
  expect(document.getPage(0).renderToBitmap({ scale: 1 }).data).toEqual(expected);
  expect(await retainedPixels(document, false)).toEqual(expected);
});
