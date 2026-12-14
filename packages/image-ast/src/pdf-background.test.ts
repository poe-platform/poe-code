import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, cosNumber, dictSet } from "@poe-code/pdf-ast";
import sharp, { decodeImage } from "./index.js";
import fixture from "./pdf-background-fixture.json";

const input = new Uint8Array(Buffer.from(fixture.pdf, "base64"));
const pixel = (image: ReturnType<typeof decodeImage>, x: number, y: number) => Array.from(image.data.subarray((y * image.width + x) * 4, (y * image.width + x + 1) * 4));

for (const mode of ["buffered", "retained"] as const) {
  it(`selects PDF input backgrounds through the public API (${mode})`, async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pdf", input);
    for (const [pdfBackground, corner] of [
      [undefined, [255, 255, 255, 255]], ["none", [0, 0, 0, 0]],
      ["blue", [0, 0, 255, 255]], ["white", [255, 255, 255, 255]],
      ["#0000ff80", [0, 0, 255, 128]]
    ] as const) {
      const options = { density: 96, ...(pdfBackground === undefined ? {} : { pdfBackground }) };
      const pipeline = mode === "buffered" ? sharp(input, options) : sharp("/in.pdf", { ...options, filesystem: fs });
      const bytes = mode === "buffered" ? await pipeline.png().toBuffer() : (await pipeline.png().toFile("/out.png"), await readFuseFile(fs, "/out.png"));
      const image = decodeImage(bytes);
      expect([image.width, image.height]).toEqual([80, 60]);
      expect(pixel(image, 0, 0)).toEqual(corner);
      expect(pixel(image, 20, 20)).toEqual([255, 0, 0, 255]);
    }
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(mode === "buffered" ? ["in.pdf"] : ["in.pdf", "out.png"]);
  });

  it(`preserves partial coverage against recorded MuPDF pixels (${mode})`, async () => {
    const bytes = new Uint8Array(Buffer.from(fixture.partial.pdf, "base64")), fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/in.pdf", bytes);
    for (const pdfBackground of ["none", "blue", "white", "#0000ff80"]) {
      const pipeline = mode === "buffered" ? sharp(bytes, { pdfBackground }) : sharp("/in.pdf", { pdfBackground, filesystem: fs });
      const output = mode === "buffered" ? await pipeline.png().toBuffer() : (await pipeline.png().toFile("/out.png"), await readFuseFile(fs, "/out.png"));
      const image = decodeImage(output);
      const bg = pdfBackground === "none" ? [0, 0, 0, 0] : pdfBackground === "white" ? [255, 255, 255, 255] : [0, 0, 255, pdfBackground === "blue" ? 255 : 128];
      for (const [x, y, rgba] of fixture.partial.pixels as [number, number, number[]][]) {
        const a = rgba[3]! / 255, behind = (1 - a) * bg[3]! / 255, alpha = a + behind;
        const expected = [0, 1, 2].map(c => alpha ? Math.round((rgba[c]! * a + bg[c]! * behind) / alpha) : 0).concat(Math.round(alpha * 255));
        const actual = pixel(image, x, y);
        // MuPDF's coverage quantization differs by at most eight byte levels at the half-pixel edge.
        actual.forEach((value, c) => expect(Math.abs(value - expected[c]!)).toBeLessThanOrEqual(8));
      }
    }
  });
}

it.each(["pixels", "memory", "cancel"])("preserves output and clears transparent PDF scratch on %s failure", async failure => {
  const fs = createMemoryFuseFileSystem(failure === "memory" ? { maxRetainedBytes: input.length + 128 } : {});
  onTestFinished(() => fs.destroy());
  const sentinel = new Uint8Array([7, 8, 9]);
  await writeFuseFile(fs, "/in.pdf", input);
  await writeFuseFile(fs, "/out.png", sentinel);
  const controller = new AbortController(), reason = new Error("cancel PDF rasterization");
  let reads = 0;
  const filesystem = new Proxy(fs, { get(target, key) {
    if (key === "read" && failure === "cancel") return async (...args: Parameters<NonNullable<typeof fs.read>>) => {
      const result = await fs.read!(...args);
      if (++reads === 4) controller.abort(reason);
      return result;
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await expect(sharp("/in.pdf", { filesystem, pdfBackground: "none", density: 96, signal: controller.signal,
    ...(failure === "pixels" ? { limitInputPixels: 4799 } : {}) }).png().toFile("/out.png")).rejects.toThrow();
  if (failure === "cancel") expect(reads).toBeGreaterThanOrEqual(4);
  expect(await readFuseFile(fs, "/out.png")).toEqual(sentinel);
  expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf", "out.png"]);
});

it("retains rotation, UserUnit, and unequal density with transparent PDF input", async () => {
  const document = PdfDocument.create(), page = document.addPage([12, 8]);
  page.setRotation(90);
  dictSet(page.pageDict, "UserUnit", cosNumber(2));
  page.setRawContentStream("1 0 0 rg 2 2 8 4 re f");
  const bytes = document.save(), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.pdf", bytes);
  const options = { pdfBackground: "none", density: 72, densityY: 144 };
  const buffered = decodeImage(bytes, options);
  await sharp("/in.pdf", { ...options, filesystem: fs }).png().toFile("/out.png");
  const retained = decodeImage(await readFuseFile(fs, "/out.png"));
  expect([buffered.width, buffered.height]).toEqual([16, 48]);
  expect([retained.width, retained.height]).toEqual([16, 48]);
  expect(retained.data).toEqual(buffered.data);
  expect(pixel(buffered, 0, 0)).toEqual([0, 0, 0, 0]);
  expect(pixel(buffered, 8, 24)).toEqual([255, 0, 0, 255]);
});
