import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedRtfText } from "./retained-rtf.js";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const input = new Uint8Array(await readFile(new URL("./fixtures/rtf-import-image.rtf", import.meta.url)));
const source = new TextDecoder().decode(input), encode = (text: string) => new TextEncoder().encode(text);
const payloadStart = source.indexOf("89504e47"), payloadEnd = source.indexOf("}", payloadStart);
const payload = source.slice(payloadStart, payloadEnd);
const previous = encode("existing PDF");
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.rtf"];

for (const route of ["command", "file", "async", "sync"] as const) {
  async function convert(bytes = input) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.rtf", bytes); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(chunk: Uint8Array) { stderr += new TextDecoder().decode(chunk); }}};
    const files = new Map([["/input.rtf", bytes], ["/input.pdf", previous]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), bytes);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    assert.deepEqual(files.get("/input.rtf"), bytes);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {result, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  it(`retains PNG pixels, goal rectangle and Before-image-After order (${route})`, async () => {
    const {result, stderr, output} = await convert();
    assert.equal(result.exitCode, 0, stderr);
    const page = PdfDocument.load(output).getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    // Recorded actual LibreOffice WASM 24.8.8.0.0 output, converter 2.7.2.
    const rgb = image.decodedRgba!.filter((_, index) => index % 4 !== 3);
    assert.equal(createHash("sha256").update(rgb).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");
    assert.equal(image.decodedRgba!.length, 80 * 40 * 4);
    const [width, , , height, x, y] = image.matrix;
    assert.equal(width, 80); assert.equal(Math.abs(height), 40); assert.equal(x, 72);
    assert.ok(Math.abs(page.height - y - height - 85.75) < 0.1, `image top: ${page.height - y - height}`);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    assert.ok(display.glyphs[0]!.baselineY > y + height);
    assert.ok(display.glyphs[6]!.baselineY < y);
  });

  it(`keeps cropping through inline placement (${route})`, async () => {
    const inline = source.replace("Before\\par", "Before ").replace("}\\par After", "} After");
    const control = await convert(encode(inline));
    const cropped = await convert(encode(inline.replace("\\pichgoal800", "\\pichgoal800\\piccropl400")));
    assert.equal(control.result.exitCode, 0, control.stderr);
    assert.equal(cropped.result.exitCode, 0, cropped.stderr);
    const before = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
    const page = PdfDocument.load(cropped.output).getPage(0), after = page.evaluateDisplayList();
    assert.deepEqual(after.glyphs.map(g => [g.unicode, g.matrix]), before.glyphs.map(g => [g.unicode, g.matrix]));
    const frame = before.images[0]!, image = after.images[0]!;
    assert.ok(Math.abs(image.matrix[0] - 120) < 0.01);
    // The authored clip stays put while bitmap paint moves up one twip.
    const bottom = frame.matrix[5] - 1 / 20;
    assert.deepEqual(image.clipRect, [frame.matrix[4], bottom, frame.matrix[4] + 80, bottom + 40]);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    const offset = (Math.floor(page.height - frame.matrix[5] - 30) * raster.width + Math.floor(frame.matrix[4] + 30)) * 4;
    assert.deepEqual([...raster.data.slice(offset, offset + 3)], [0, 255, 0]);
  });

  // Recorded LibreOffice WASM 24.8.8.0.0: each one-sided crop moves
  // the quadrant boundary from the middle to one quarter of the same frame.
  if (route !== "file") for (const [controls, horizontal, vertical] of [
    ["", 112, 106],
    ["\\piccropl400", 92, 106],
    ["\\piccropr400", 132, 106],
    ["\\piccropt200", 112, 96],
    ["\\piccropb200", 112, 116],
    ["\\piccropl200\\piccropr200\\piccropt100\\piccropb100", 112, 106]
  ] as const) it(`paints cropped quadrants inside the unchanged frame ${controls || "control"} (${route})`, async () => {
    const {result, stderr, output} = await convert(encode(source.replace("\\pichgoal800", "\\pichgoal800" + controls)));
    assert.equal(result.exitCode, 0, stderr);
    const page = PdfDocument.load(output).getPage(0), display = page.evaluateDisplayList();
    const image = display.images[0]!;
    assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, index) => index % 4 !== 3)).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    assert.ok(Math.abs(page.height - display.glyphs[6]!.baselineY - 137.05) < 0.1);
    const raster = decodePngImage(page.renderToPng({scale: 1}));
    for (const y of [90, 100, 110, 120]) for (const x of [80, 100, 120, 140]) {
      const offset = (y * raster.width + x) * 4;
      const expected = y < vertical ? (x < horizontal ? [255, 0, 0] : [0, 255, 0]) : (x < horizontal ? [0, 0, 255] : [255, 255, 0]);
      assert.deepEqual([...raster.data.slice(offset, offset + 3)], expected, `pixel ${x},${y}`);
    }
    for (const [x, y] of [[70, 100], [154, 100], [110, 84], [110, 128]]) {
      const offset = (y! * raster.width + x!) * 4;
      assert.deepEqual([...raster.data.slice(offset, offset + 3)], [255, 255, 255], `outside frame ${x},${y}`);
    }
    if (controls) {
      assert.ok(image.clipRect);
      assert.equal(image.clipRect[0], 72); assert.equal(image.clipRect[2], 152);
      assert.ok(Math.abs(image.clipRect[3] - image.clipRect[1] - 40) < 0.01);
    }
  });

  if (route !== "file") for (const [name, bytes, width, height] of [
    ["split hexadecimal byte", encode(source.slice(0, payloadStart) + payload[0] + " ".repeat(4095) + payload.slice(1) + source.slice(payloadEnd)), 80, 40],
    ["authored size over pixel hints", encode(source.replace("\\picw80", "\\picw999").replace("\\picwgoal1600", "\\picwgoal3200").replace("\\pichgoal800", "\\pichgoal400")), 160, 20],
    ["PNG dimensions without goals", encode(source.replace("\\picwgoal1600\\pichgoal800", "")), 60, 30],
    ["half-size goals", encode(source.replace("\\picwgoal1600\\pichgoal800", "\\picwgoal800\\pichgoal400")), 40, 20],
    ["half-size percentages", encode(source.replace("\\pichgoal800", "\\pichgoal800\\picscalex50\\picscaley50")), 40, 20],
    ["X percentage", encode(source.replace("\\pichgoal800", "\\pichgoal800\\picscalex50\\picscaley100")), 40, 40],
    ["Y percentage", encode(source.replace("\\pichgoal800", "\\pichgoal800\\picscalex100\\picscaley200")), 80, 80],
    ["default Y percentage", encode(source.replace("\\pichgoal800", "\\pichgoal800\\picscalex50")), 40, 40],
    ["default X percentage", encode(source.replace("\\pichgoal800", "\\pichgoal800\\picscaley200")), 80, 80],
    ["percentages before goals", encode(source.replace("\\picwgoal1600", "\\picscalex50\\picscaley50\\picwgoal1600")), 40, 20],
    ["percentages without goals", encode(source.replace("\\picwgoal1600\\pichgoal800", "\\picscalex50\\picscaley200")), 30, 60],
    ["nested picture metadata", encode(source.replace("89504e47", "{\\*\\blipuid 1234}89504e47")), 80, 40],
    ["binary PNG", new Uint8Array(Buffer.concat([Buffer.from(source.slice(0, payloadStart) + `\\bin${payload.length / 2} `), Buffer.from(payload, "hex"), Buffer.from(source.slice(payloadEnd))])), 80, 40]
  ] as const) it(`retains ${name} (${route})`, async () => {
    const {result, stderr, output} = await convert(bytes);
    assert.equal(result.exitCode, 0, stderr);
    const page = PdfDocument.load(output).getPage(0), display = page.evaluateDisplayList(), image = display.images[0]!;
    assert.ok(image);
    assert.equal(image.matrix[0], width); assert.equal(Math.abs(image.matrix[3]), height);
    assert.equal(image.matrix[4], 72);
    assert.ok(Math.abs(page.height - image.matrix[5] - image.matrix[3] - 85.75) < 0.1);
    assert.equal(image.decodedRgba!.length, 80 * 40 * 4);
    // Recorded WASM baselines: 117.05, 137.05 and 177.05 pt for heights 20, 40 and 80.
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    assert.ok(Math.abs(page.height - display.glyphs[6]!.baselineY - (97.05 + height)) < 0.1);
    assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, index) => index % 4 !== 3)).digest("hex"), "0c1137f9b39d2e51597206946cd094e83843c54df16d058828a6e3112ced5df5");
  });

  for (const [name, text] of [
    ["nonhex payload", source.replace("89504e47", "zz504e47")],
    ["odd hex payload", source.replace("89504e47", "89504e4")],
    ["truncated PNG", source.slice(0, source.indexOf("89504e47") + 64) + "}\\par After}"],
    ["missing PNG end", source.slice(0, payloadEnd - 24) + source.slice(payloadEnd)],
    ["invalid goal", source.replace("\\picwgoal1600", "\\picwgoal-1")],
    ["zero X percentage", source.replace("\\pichgoal800", "\\pichgoal800\\picscalex0")],
    ["negative Y percentage", source.replace("\\pichgoal800", "\\pichgoal800\\picscaley-50")],
    ["missing crop", source.replace("\\pichgoal800", "\\pichgoal800\\piccropl")],
    ["empty crop rectangle", source.replace("\\pichgoal800", "\\pichgoal800\\piccropl1200")],
    ["missing percentage", source.replace("\\pichgoal800", "\\pichgoal800\\picscalex")],
    ["unclosed picture", source.slice(0, source.indexOf("}\\par After"))]
  ]) it(`rejects ${name} without replacing output (${route})`, async () => {
    const {result, stderr} = await convert(encode(text!));
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(["png", "picture", "image"].some(word => stderr.toLowerCase().includes(word)), stderr);
  });

  it(`preserves the supplied text/page-break control (${route})`, async () => {
    const body = new Uint8Array(await readFile(new URL("./fixtures/rtf-import-body.rtf", import.meta.url)));
    const {result, output, stderr} = await convert(body);
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 2);
    for (const [index, text] of ["First page", "Second page"].entries()) {
      assert.equal(pdf.getPage(index).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""), text);
      assert.equal(pdf.getPage(index).evaluateDisplayList().images.length, 0);
    }
  });
}

for (const failure of ["output limit", "cancel parsing", "cancel publication"] as const) it(`keeps picture source and stale output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel PNG conversion");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(args, {
    filesystem: {...fs, async publish(...values) { controller.abort(reason); return fs.publish!(...values); }},
    inputBudget: {check() { if (failure === "cancel parsing") setTimeout(() => controller.abort(reason), 0); }},
    signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "output limit" ? error instanceof Error && error.message === "Output byte limit exceeded" : error === reason);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
});

it("keeps pictures out of cat text and input snapshots separate", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  await writeFuseFile(fs, "/other.rtf", encode("{\\rtf1 Other}"));
  let text = "";
  const result = await runSofficeFileCli(["--cat", "/input.rtf", "/other.rtf", "/input.rtf"], {filesystem: fs,
    stdout: {async write(bytes) {text += new TextDecoder().decode(bytes);}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0); assert.equal(text, "Before\nAfter\nOther\nBefore\nAfter\n");
});

for (const failure of [undefined, "write", "cancel"] as const) it(`retains PNG bytes through bounded caller storage (${failure ?? "eviction"})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("PNG backing failure");
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal}, 1);
  const bytes = encode(source.slice(0, payloadStart) + payload[0] + " ".repeat(65535) + payload.slice(1) + source.slice(payloadEnd));
  const position = storage.allocate(bytes.length);
  await storage.write(position, bytes);
  let maximumRead = 0, maximumWrite = 0, imageWrites = 0;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (offset: number, length: number) => {
      maximumRead = Math.max(maximumRead, length); return target.read(offset, length);
    };
    if (key === "write") return async (offset: number, chunk: Uint8Array) => {
      maximumWrite = Math.max(maximumWrite, chunk.length);
      if (chunk[0] === 137 && chunk[1] === 80) {
        imageWrites++;
        if (failure === "write") throw reason;
        if (failure === "cancel") controller.abort(reason);
      }
      return target.write(offset, chunk);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const rtf = new RetainedRtfText(backing, controller.signal);
    if (failure) await assert.rejects(rtf.retain(position, bytes.length), error => error === reason);
    else {
      const snapshot = await rtf.retain(position, bytes.length), image = await rtf.image(snapshot, 1);
      assert.ok(image);
      assert.deepEqual(new Uint8Array(await storage.read(image.position, image.size)), new Uint8Array(Buffer.from(payload, "hex")));
    }
    assert.equal(imageWrites, 1);
    assert.ok(maximumRead <= 4096); assert.ok(maximumWrite <= 4096);
  } finally { await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const run of [runSofficeCli, runSofficeCliSync]) it("preserves byte SDK cat text around pictures", async () => {
  const result = await run(["--cat", "/input.rtf"], new Map([["/input.rtf", input]]));
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "Before\nAfter\n");
});
