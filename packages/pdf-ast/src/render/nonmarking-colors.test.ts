import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { expect, it, vi } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
const backdrop = ".8 .6 .2 rg 0 0 64 48 re f ";

function fixture(content: string, family = "Separation", names = ["None"]) {
  const document = PdfDocument.create(), page = document.addPage([64, 48]);
  const tint = cosDict({ FunctionType: cosNumber(2), Domain: numbers(names.flatMap(() => [0, 1])),
    C0: numbers([.2, .4, .8]), C1: numbers([.2, .4, .8]), N: cosNumber(1) });
  const colorants = names.map(name => document.cos.allocateObject(cosName(name)));
  const space = cosArray([cosName(family), family === "Separation" ? colorants[0]! : document.cos.allocateObject(cosArray(colorants)),
    cosName("DeviceRGB"), document.cos.allocateObject(tint)]);
  dictSet(page.pageDict, "Resources", cosDict({
    ColorSpace: cosDict({ C: document.cos.allocateObject(space) }),
    Font: cosDict({ F: cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }) }),
    ExtGState: cosDict({ Half: cosDict({ ca: cosNumber(.5), CA: cosNumber(.5) }) }),
  }));
  page.setRawContentStream(backdrop + content);
  return { document, page, space };
}

async function retainedPixels(document: PdfDocument) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", document.save());
  const source = await PdfFileSource.open(fs, "/input"), storage = { fs, directory: "/scratch" };
  const retained = await PdfRetainedDocument.open(source, storage);
  const imageStorage = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  try {
    const page = (await retained.pages().next()).value!;
    const image = await renderRetainedPagePixels(page, storage, { scale: 1, tileSize: 16, imageStorage });
    const chunks = []; for await (const chunk of image.pixels) chunks.push(chunk);
    return new Uint8Array(Buffer.concat(chunks));
  } finally {
    await imageStorage.close(); await retained.close(); await source.close();
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
}

// ISO 32000-1 8.6.6.4/5: None never paints. These RGB values match the
// recorded Poppler oracle, including the half-alpha red clipping control.
for (const family of ["Separation", "DeviceN"]) {
  it.each([
    "/C cs 1 scn 8 8 48 32 re f",
    "/C CS 1 SCN 8 w 8 24 m 56 24 l S",
    "/C cs 1 scn /C CS 1 SCN 8 8 48 32 re B",
    "/C cs 1 scn BT /F 30 Tf 8 10 Td (NONE) Tj ET",
    "/C CS 1 SCN BT 1 Tr /F 30 Tf 8 10 Td (NONE) Tj ET",
    "/C cs 1 scn /C CS 1 SCN BT 2 Tr /F 30 Tf 8 10 Td (NONE) Tj ET",
    "/C cs 8 8 48 32 re f", // selecting the space already selects a nonmarking color
  ])(`${family} None preserves every backdrop pixel: %s`, async content => {
    const { document, page } = fixture(content, family);
    const expected = fixture("").page.renderToBitmap({ scale: 1 }).data;
    expect([...expected.slice(0, 4)]).toEqual([204, 153, 51, 255]);
    expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
    expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
  });
}

it.each([
  ["Separation", ["Spot"], true],
  ["Separation", ["none"], true],
  ["DeviceN", ["None", "None"], false],
  ["DeviceN", ["None", "Spot"], true],
  ["DeviceN", ["Spot"], true],
] as const)("checks all colorant names in %s %j", async (family, names, paints) => {
  const { document, page } = fixture(`/C cs ${names.map(() => 1).join(" ")} scn 0 0 64 48 re f`, family, [...names]);
  const expected = paints ? [51, 102, 204, 255] : [204, 153, 51, 255];
  expect([...page.renderToBitmap({ scale: 1 }).data.slice(0, 4)]).toEqual(expected);
  expect([...(await retainedPixels(document)).slice(0, 4)]).toEqual(expected);
});

it("keeps path clipping and transparency while consuming the nonmarking path", async () => {
  const { document, page } = fixture("/C cs 1 scn 8 8 48 32 re W f /Half gs 1 0 0 rg f 0 0 64 48 re f");
  for (const data of [page.renderToBitmap({ scale: 1 }).data, await retainedPixels(document)]) {
    expect([...data.slice(0, 4)]).toEqual([204, 153, 51, 255]);
    const pixel = data.slice((24 * 64 + 32) * 4, (24 * 64 + 32) * 4 + 4);
    // Poppler truncates the half-alpha result; our rasterizer rounds it.
    [229, 76, 25, 255].forEach((value, channel) => expect(Math.abs(pixel[channel]! - value)).toBeLessThanOrEqual(1));
  }
});

it.each([4, 5, 6])("keeps text clipping for nonmarking text mode %i", async mode => {
  const content = `/C cs 1 scn /C CS 1 SCN BT ${mode} Tr /F 30 Tf 8 10 Td (H) Tj ET /Half gs 1 0 0 rg 0 0 64 48 re f`;
  const { document, page } = fixture(content);
  const expected = fixture(content.replace(`${mode} Tr`, "7 Tr")).page.renderToBitmap({ scale: 1 }).data;
  expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
  expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
});

it("restores both nonmarking colors across q/Q and advances invisible text", async () => {
  const content = "/C cs 1 scn /C CS 1 SCN q 0 1 0 rg 0 1 0 RG 2 2 4 4 re B Q 8 8 48 32 re B " +
    "BT /F 20 Tf 4 20 Td (H) Tj 1 0 0 rg (H) Tj ET";
  const { document, page } = fixture(content);
  const reference = fixture("0 1 0 rg 0 1 0 RG 2 2 4 4 re B BT /F 20 Tf 4 20 Td 3 Tr (H) Tj 0 Tr 1 0 0 rg (H) Tj ET");
  const expected = reference.page.renderToBitmap({ scale: 1 }).data;
  expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
  expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
});

it.each([
  ["/C cs 1 scn 0 1 0 RG 8 8 48 32 re B", "0 1 0 RG 8 8 48 32 re S"],
  ["/C CS 1 SCN 0 1 0 rg 8 8 48 32 re B", "0 1 0 rg 8 8 48 32 re f"],
  ["/C cs 1 scn 0 1 0 RG BT 2 Tr /F 30 Tf 8 10 Td (H) Tj ET", "0 1 0 RG BT 1 Tr /F 30 Tf 8 10 Td (H) Tj ET"],
  ["/C CS 1 SCN 0 1 0 rg BT 2 Tr /F 30 Tf 8 10 Td (H) Tj ET", "0 1 0 rg BT /F 30 Tf 8 10 Td (H) Tj ET"],
  ["q /C cs 1 scn Q 8 8 48 32 re f", "8 8 48 32 re f"],
  ["q /C CS 1 SCN Q 8 8 48 32 re S", "8 8 48 32 re S"],
])("suppresses only the selected paint and restores the surrounding state: %s", async (content, control) => {
  const { document, page } = fixture(content);
  const expected = fixture(control).page.renderToBitmap({ scale: 1 }).data;
  expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
  expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
});

it.each([".5 g", ".5 G", "0 1 0 rg", "0 1 0 RG", "0 1 0 0 k", "0 1 0 0 K", "/DeviceRGB cs 0 1 0 scn", "/DeviceRGB CS 0 1 0 SCN"])("resumes paint after %s", async color => {
  const content = `${color} 8 8 48 32 re B`;
  const { document, page } = fixture(`/C cs 1 scn /C CS 1 SCN ${content}`);
  const stroke = color.endsWith("G") || color.endsWith("K") || color.endsWith("SCN");
  const expected = fixture(`${color} 8 8 48 32 re ${stroke ? "S" : "f"}`).page.renderToBitmap({ scale: 1 }).data;
  expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
  expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
});

it("suppresses substitute text when the requested font resource is missing", async () => {
  const { document, page } = fixture("/C cs 1 scn BT /Missing 30 Tf 8 10 Td (NONE) Tj ET");
  const expected = fixture("").page.renderToBitmap({ scale: 1 }).data;
  expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
  expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
});

it.each([0, 4])("does not decode a nonmarking Type %i tint function", async type => {
  const { document, page, space } = fixture("/C cs 1 scn 8 8 48 32 re f");
  const tint = cosStream(cosDict({ FunctionType: cosNumber(type), Domain: numbers([0, 1]),
    Range: numbers([0, 1, 0, 1, 0, 1]), ...(type === 0 ? { Size: numbers([2]), BitsPerSample: cosNumber(8) } : {}) }),
  type === 0 ? new Uint8Array([255, 255, 255, 51, 102, 204]) : new TextEncoder().encode("{ pop .2 .4 .8 }"));
  space.items[3] = document.cos.allocateObject(tint);
  const decode = vi.spyOn(document.cos, "decodeStream");
  try {
    const expected = fixture("").page.renderToBitmap({ scale: 1 }).data;
    expect(Buffer.compare(page.renderToBitmap({ scale: 1 }).data, expected)).toBe(0);
    expect(decode.mock.calls.some(([stream]) => stream === tint)).toBe(false);
    expect(Buffer.compare(await retainedPixels(document), expected)).toBe(0);
  } finally { decode.mockRestore(); }
});
