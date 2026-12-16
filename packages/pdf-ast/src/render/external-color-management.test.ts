import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";
import { cosArray, cosBool, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet } from "../ast.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { encodeRetainedPng } from "./retained-png.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

function embeddedProfile(file: string) {
  const doc = PdfDocument.load(readFileSync(new URL(`../fixtures/${file}`, import.meta.url)));
  const stream = [...doc.cos.objects.values()].map(object => object.value).find(node => node.kind === "stream" && dictGet(node.dict, "N"));
  if (stream?.kind !== "stream") throw new Error("Missing profile fixture");
  return doc.cos.decodeStream(stream);
}
const rgb = embeddedProfile("pdfjs-transparency_group.pdf");
const cmyk = embeddedProfile("libreoffice-pattern-fill.pdf");

// A minimal D50 gray matrix/TRC profile with a linear tone response.
const gray = new Uint8Array(160);
const view = new DataView(gray.buffer);
for (const [offset, value] of [[0, 160], [16, 0x47524159], [20, 0x58595a20], [36, 0x61637370], [128, 1], [132, 0x6b545243], [136, 144], [140, 16], [144, 0x63757276]]) view.setUint32(offset!, value!);

for (const retained of [false, true]) {
  async function render(doc: PdfDocument, options: Parameters<typeof renderRetainedPagePixels>[2]) {
    if (!retained) {
      return doc.getPage(0).renderToBitmap({ scale: 1, ...options }).data;
    }
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", doc.save());
    const storage = { fs, directory: "/scratch" };
    const source = await PdfFileSource.open(fs, "/input.pdf"), document = await PdfRetainedDocument.open(source, storage);
    try {
      const page = (await document.pages().next()).value!;
      const image = await renderRetainedPagePixels(page, storage, { scale: 1, tileSize: 2, ...options });
      const result = new Uint8Array(image.width * image.height * 4); let at = 0;
      for await (const chunk of image.pixels) { result.set(chunk, at); at += chunk.length; }
      return result;
    } finally {
      await document.close(); await source.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  }

  it.each([
    { name: "DeviceGray", profile: { gray }, components: [.5], expected: [188, 188, 188] },
    { name: "DeviceCMYK", profile: { cmyk }, components: [.2, .7, .9, .1], expected: [185, 97, 51] },
    { name: "DeviceRGB", profile: { rgb }, components: [.8, .6, .2], expected: [221, 154, 34] },
  ])(`converts external $name vector, image and shading colors (retained=${retained})`, async ({ name, profile, components, expected }) => {
    for (const paint of ["vector", "image", "shading"]) {
      const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
      const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
      dictSet(page.pageDict, "Resources", cosDict({
        XObject: cosDict({ Im: doc.cos.allocateObject(cosStream(cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(1), Height: cosNumber(1), BitsPerComponent: cosNumber(8), ColorSpace: cosName(name) }), new Uint8Array(components.map(value => Math.round(value * 255))))) }),
        Shading: cosDict({ Sh: cosDict({ ShadingType: cosNumber(2), ColorSpace: cosName(name), Coords: numbers([0, 0, 2, 0]), Extend: cosArray([cosBool(true), cosBool(true)]),
          Function: cosDict({ FunctionType: cosNumber(2), Domain: numbers([0, 1]), C0: numbers(components), C1: numbers(components), N: cosNumber(1) }) }) }),
      }));
      page.setRawContentStream(paint === "vector" ? `/${name} cs ${components.join(" ")} sc 0 0 2 2 re f` : paint === "image" ? "2 0 0 2 0 0 cm /Im Do" : "/Sh sh");
      const data = await render(doc, { colorProfiles: profile });
      expected.forEach((value, index) => expect(Math.abs(data[index]! - value), `${paint}: ${data.slice(0, 4)}`).toBeLessThanOrEqual(2));
    }
  });

  it(`respects OPM 0, separate stroke state and q/Q (retained=${retained})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
    dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({
      OP: cosDict({ OP: cosBool(true), op: cosBool(false), OPM: cosNumber(1) }),
      Zero: cosDict({ OP: cosBool(true), op: cosBool(true), OPM: cosNumber(0) }),
    }) }));
    for (const content of [
      "1 0 0 0 k 0 0 2 2 re f /Zero gs 0 1 0 0 k 0 0 2 2 re f",
      "1 0 0 0 k 0 0 2 2 re f /OP gs 0 1 0 0 k 0 0 2 2 re f",
      "q /OP gs Q 1 0 0 0 k 0 0 2 2 re f 0 1 0 0 K 2 w 0 1 m 2 1 l S",
    ]) {
      page.setRawContentStream(content);
      const actual = await render(doc, { overprint: true });
      page.setRawContentStream("0 1 0 0 k 0 0 2 2 re f");
      expect(actual).toEqual(await render(doc, { overprint: true }));
    }
    page.setRawContentStream("1 0 0 0 k 0 0 2 2 re f /OP gs 0 1 0 0 K 2 w 0 1 m 2 1 l S");
    const actual = await render(doc, { overprint: true });
    page.setRawContentStream("1 1 0 0 k 0 0 2 2 re f");
    expect(actual).toEqual(await render(doc, { overprint: true }));
  });
}

it("accounts for ICC metadata in PNG output and memory limits before reading pixels", async () => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
  for (const maxMemoryBytes of [1, Infinity]) {
    const memoryBudget = new PdfMemoryBudget(maxMemoryBytes);
    let read = false;
    async function* input() { read = true; yield new Uint8Array([0, 0, 0, 255]); }
    const output = encodeRetainedPng(1, 1, input(), { fs, directory: "/scratch", memoryBudget }, { iccProfile: rgb, maxOutputBytes: 57 });
    await expect(output.next()).rejects.toMatchObject({ code: "E_LIMIT" });
    expect(read).toBe(false); expect(memoryBudget.liveBytes).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  }
});

it("leaves transparent pixels untouched when OPM 1 paints no ink", () => {
  const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
  dictSet(page.pageDict, "Resources", cosDict({ ExtGState: cosDict({ OP: cosDict({ op: cosBool(true), OPM: cosNumber(1) }) }) }));
  page.setRawContentStream("/OP gs 0 0 0 0 k 0 0 2 2 re f");
  expect(page.renderToBitmap({ scale: 1, transparent: true, overprint: true }).data).toEqual(new Uint8Array(16));
});
