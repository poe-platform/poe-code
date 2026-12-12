import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOfficeDev 24.8.8.0.0 WASM, @matbee/libreoffice-converter 2.7.2
// (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0). The unequal-image cases
// assert image flow only: their other cell/paragraph spacing is separate behavior.
const cases: {name: string; html: string; text: string; following?: number;
  images: {bbox: number[]; width: number; height: number}[]}[] = JSON.parse(
  readFileSync(new URL("./fixtures/html-image-wrap-space.json", import.meta.url), "utf8"));
const near = (actual: number, expected: number, tolerance = 0.11) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} != ${expected}`);

async function convert(html: string, route: "sync" | "command") {
  const input = new TextEncoder().encode(html), original = input.slice();
  const files = new Map([["/doc.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.html"];
  try {
    await writeFuseFile(fs, "/doc.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(route === "sync" ? files.get("/doc.html") : await readFuseFile(fs, "/doc.html"), original);
    assert.deepEqual(route === "sync" ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/"))
      .map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/doc.html", "/doc.pdf"]);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

for (const route of ["sync", "command"] as const) for (const expected of cases) {
  it(`retains HTML image wrap space metrics: ${expected.name} (${route})`, async () => {
    const {images, glyphs} = await convert(expected.html, route);
    const source = parseHtmlBlocks(expected.html, true)[0]!.cellStyles![0]![0]!.filter(style => style.image);
    assert.equal(images.length, expected.images.length);
    for (const [index, image] of images.entries()) {
      const reference = expected.images[index]!;
      assert.deepEqual([image.width, image.height], [reference.width, reference.height]);
      assert.deepEqual(image.decodedRgba, decodePngImage(source[index]!.image!.bytes).data);
      assert.deepEqual(image.matrix.slice(0, 4), [source[index]!.image!.width, 0, 0, source[index]!.image!.height]);
      const bbox = [image.matrix[4], 792 - image.matrix[5] - image.matrix[3], image.matrix[4] + image.matrix[0], 792 - image.matrix[5]];
      for (const [axis, value] of bbox.entries()) near(value, reference.bbox[axis]!);
    }
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.text);
    if (expected.following !== undefined) near(792 - glyphs.find(glyph => glyph.unicode === "F")!.baselineY, expected.following);
  });
}

for (const route of ["sync", "command"] as const) {
  it(`wraps only below the two-image width threshold (${route})`, async () => {
    const base = cases.find(value => value.name === "html-image-space-font-arial-12-spaces-50")!;
    for (const width of [84, 85]) {
      const {images, glyphs} = await convert(base.html.replace('width="50"', `width="${width}"`), route);
      assert.equal(images.length, 3);
      const top = (index: number) => 792 - images[index]!.matrix[5] - images[index]!.matrix[3];
      near(top(1) - top(0), width === 84 ? 32.55 : 0, 0.001);
      near(top(2) - top(0), width === 84 ? 65.1 : 32.55, 0.001);
      near(images[2]!.matrix[4], images[0]!.matrix[4], 0.001);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), (width === 84 ? "" : " ") + "Following");
    }
  });

  for (const [css, ascent, descent] of [
    ["font-family:Arial;font-size:18pt", 16.9, 3.8],
    ["font-family:Courier New;font-size:18pt", 15, 5.4],
    ["font-family:Times New Roman;font-size:18pt;font-weight:bold;font-style:italic", 16.6, 3.9],
    ["font-family:Arial;font-size:36pt", 33.8, 7.6]
  ] as const) it(`retains authored break-space metrics (${css}, ${route})`, async () => {
    const base = cases.find(value => value.name === "html-image-space-font-arial-12-spaces-50")!;
    // This WASM importer ignores whitespace-only span font overrides. Honor the
    // authored supported font instead; metrics are from the bundled font faces.
    const html = base.html.replaceAll("> <img", `><span style="${css}"> </span><img`);
    const {images, glyphs} = await convert(html, route);
    assert.equal(images.length, 3);
    const bottom = (index: number) => 792 - images[index]!.matrix[5];
    near(bottom(0), 28.35 + Math.max(30, ascent), 0.001);
    near(bottom(1) - bottom(0), Math.max(30, ascent) + descent, 0.001);
    near(bottom(2) - bottom(1), 30 + descent, 0.001);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Following");
    for (const image of images) near(image.matrix[4], images[0]!.matrix[4], 0.001);
  });
}

for (const mode of ["cancel", "input budget", "output budget"] as const) {
  it(`keeps wrapped-image command output atomic on ${mode}`, async () => {
    const input = new TextEncoder().encode(cases[0]!.html), previous = Uint8Array.of(1, 2, 3);
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled");
    try {
      await writeFuseFile(fs, "/doc.html", input); await writeFuseFile(fs, "/doc.pdf", previous);
      const filesystem = new Proxy(fs, {get(target, key) {
        if (key === "read" && mode === "cancel") return async (...args: Parameters<typeof fs.read>) => {
          const bytes = await target.read(...args); controller.abort(failure); return bytes;
        };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }});
      const command = createSofficeCommand({limits: mode === "input budget" ? {maxInputBytes: 10}
        : mode === "output budget" ? {maxOutputBytes: 1024} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(["--convert-to", "pdf", "/doc.html"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
        error => mode === "cancel" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/doc.html"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.html", "doc.pdf"]);
    } finally {await fs.destroy();}
  });
}
