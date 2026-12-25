import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { decodePngImage } from "@poe-code/image-ast";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { RetainedRtfText } from "./retained-rtf.js";

const source = await readFile(new URL("./fixtures/rtf-import-jpeg.rtf", import.meta.url), "utf8");
const encode = (text: string) => new TextEncoder().encode(text);
const payloadStart = source.indexOf("ffd8"), payloadEnd = source.indexOf("}", payloadStart);
const jpeg = Buffer.from(source.slice(payloadStart, payloadEnd), "hex");
const picture = source.slice(source.indexOf("{\\pict"), payloadEnd + 1);
const inputFor = (body: string) => encode(source.slice(0, source.indexOf("Before")) + body + "}");
const previous = encode("previous output");
// Decode the imported source through the same PDF renderer as the output.
// This checks content preservation without comparing different JPEG decoders.
const imageDocument = PdfDocument.create(), imagePage = imageDocument.addPage();
imagePage.drawImage(imageDocument.embedJpg(jpeg), {x: 0, y: 0, width: 24, height: 24});
const jpegPixels = imagePage.evaluateDisplayList().images[0]!.decodedRgba!;
// LibreOffice WASM 2.7.2: original JPEG decoded by MuPDF, then encoded as PNG.
const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000020000000200802000000fc18eda30000005f49444154789cedcdc111c2301443c1279b700833196883ee29cf76f2451370d336b02a765868212c30aa0e7728180837a6981ca79faec77bfb8cb90d8e8bd7299902e88b32bec95d6030d02e341b7f962041820409122448902041825ff902fa6d20382db92c100000000049454e44ae426082", "hex");
const samples = [
  {name: "plain", body: "Before After", count: 0},
  {name: "inline", body: `Before ${picture} After`, count: 1},
  {name: "paragraph", body: String.raw`Before\par ${picture}\par After`, count: 1},
  {name: "double", body: `Before ${picture}${picture} After`, count: 2}
];

async function convert(input: Uint8Array, route: "async" | "sync" | "file" | "command", format = "pdf") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), path = `/input.${format}`;
  const files = new Map([["/input.rtf", input], [path, previous]]);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, path, previous);
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  // Exact imported-pixel guards require lossless export; default quality is
  // covered separately by pdf-image-quality-default.test.ts.
  const conversion = format === "pdf" ? 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}' : format;
  const args = ["--headless", "--convert-to", conversion, "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : route === "sync" ? runSofficeCliSync(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  const output = route === "async" || route === "sync" ? files.get(path)! : await readFuseFile(fs, path);
  assert.deepEqual(files.get("/input.rtf"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), new Uint8Array(original));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), "input.rtf"].sort());
  if (result.exitCode) assert.deepEqual(output, previous);
  return {result, output, stderr: "stderr" in result ? result.stderr : stderr};
}

for (const route of ["async", "file"] as const) {
  for (const sample of samples) for (const encoding of ["jpeg", "png"] as const) it(`retains RTF ${encoding} image content and placement (${route}, ${sample.name})`, async () => {
    const body = encoding === "jpeg" ? sample.body : sample.body.replaceAll("jpegblip", "pngblip").replaceAll(jpeg.toString("hex"), png.toString("hex"));
    const {result, output, stderr} = await convert(inputFor(body), route);
    assert.equal(result.exitCode, 0, stderr);
    const page = PdfDocument.load(output).getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.images.length, sample.count);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.name === "paragraph" ? "BeforeAfter" : sample.count ? "Before  After" : "Before After");
    for (const [index, image] of display.images.entries()) {
      assert.equal(image.width, 32); assert.equal(image.height, 32);
      assert.equal(image.matrix[0], 24); assert.equal(Math.abs(image.matrix[3]), 24);
      const x = sample.name === "paragraph" ? 72 : 107.65 + index * 24;
      const top = sample.name === "paragraph" ? 85.75 : 71.95;
      assert.ok(Math.abs(image.matrix[4] - x) < 0.1);
      assert.ok(Math.abs(page.height - image.matrix[5] - image.matrix[3] - top) < 0.1);
      assert.deepEqual(image.decodedRgba, encoding === "jpeg" ? jpegPixels : decodePngImage(png).data);
    }
  });

  for (const [name, input, width, height] of [
    ["binary", Buffer.concat([Buffer.from(source.slice(0, payloadStart) + `\\bin${jpeg.length} `), jpeg, Buffer.from(source.slice(payloadEnd))]), 24, 24],
    ["natural size ignores pixel hints", encode(source.replace("\\picw32", "\\picw999").replace("\\picwgoal480\\pichgoal480", "")), 24, 24],
    ["authored goals", encode(source.replace("\\picwgoal480\\pichgoal480", "\\picwgoal960\\pichgoal240")), 48, 12],
    ["authored goals and scale", encode(source.replace("\\picwgoal480\\pichgoal480", "\\picwgoal960\\pichgoal240\\picscalex50\\picscaley200")), 24, 24],
    ["split hexadecimal byte", encode(source.slice(0, payloadStart + 1) + " ".repeat(4095) + source.slice(payloadStart + 1)), 24, 24]
  ] as const) it(`imports JPEG ${name} (${route})`, async () => {
    const {result, output, stderr} = await convert(input, route);
    assert.equal(result.exitCode, 0, stderr);
    const images = PdfDocument.load(output).getPage(0).evaluateDisplayList().images;
    assert.equal(images.length, 1);
    assert.equal(images[0]!.matrix[0], width); assert.equal(Math.abs(images[0]!.matrix[3]), height);
    assert.deepEqual(images[0]!.decodedRgba, jpegPixels);
  });

  for (const [name, input] of [
    ["invalid hex", source.replace("ffd8", "zzd8")],
    ["odd hex", source.slice(0, payloadEnd - 1) + source.slice(payloadEnd)],
    ["invalid signature", source.replace("ffd8", "00d8")],
    ["truncated JPEG", source.slice(0, payloadStart + 80) + source.slice(payloadEnd)],
    ["unclosed picture", source.slice(0, payloadEnd)],
    ["invalid binary length", source.slice(0, payloadStart) + "\\bin999999 " + source.slice(payloadEnd)]
  ]) it(`rejects JPEG ${name} atomically (${route})`, async () => {
    const {result, stderr} = await convert(encode(input!), route);
    assert.equal(result.exitCode, 1, stderr);
  });

  it(`embeds imported JPEG with its actual HTML media type (${route})`, async () => {
    const {result, output, stderr} = await convert(encode(source), route, "html");
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(new TextDecoder().decode(output).includes(`data:image/jpeg;base64,${jpeg.toString("base64")}`));
  });
}

for (const route of ["sync", "command"] as const) it(`imports adjacent JPEG pictures (${route})`, async () => {
  const {result, output, stderr} = await convert(inputFor(samples[3]!.body), route);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().images.length, 2);
});

for (const failure of [undefined, "write", "cancel"] as const) it(`retains JPEG through bounded backing (${failure ?? "eviction"})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("JPEG backing failure");
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal}, 1);
  // APP padding moves the JPEG frame beyond the first storage page.
  const padded = Buffer.concat([jpeg.subarray(0, 2), Buffer.from([255, 239, 32, 2]), Buffer.alloc(8192), jpeg.subarray(2)]);
  const input = inputFor(String.raw`Before\par ${picture.replace(jpeg.toString("hex"), padded.toString("hex"))}\par After`);
  const position = storage.allocate(input.length); await storage.write(position, input);
  let maximumRead = 0, maximumWrite = 0;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return async (offset: number, length: number) => { maximumRead = Math.max(maximumRead, length); return target.read(offset, length); };
    if (key === "write") return async (offset: number, bytes: Uint8Array) => {
      maximumWrite = Math.max(maximumWrite, bytes.length);
      if (bytes[0] === 255 && bytes[1] === 216) {
        if (failure === "write") throw reason;
        if (failure === "cancel") controller.abort(reason);
      }
      return target.write(offset, bytes);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const rtf = new RetainedRtfText(backing, controller.signal);
    if (failure) await assert.rejects(rtf.retain(position, input.length), error => error === reason);
    else {
      const snapshot = await rtf.retain(position, input.length), image = await rtf.image(snapshot, 1);
      assert.ok(image); assert.equal(image.width, 24); assert.equal(image.height, 24);
      assert.deepEqual(await storage.read(image.position, image.size), new Uint8Array(padded));
    }
    assert.ok(maximumRead <= 4096); assert.ok(maximumWrite <= 4096);
  } finally { await storage.close(); }
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps JPEG PDF output atomic and releases resources on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), input = encode(source);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  const scratch = new Set<unknown>();
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof target.release>) => {scratch.delete(args[1]); return target.release(...args);};
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
      const bytes = (async function* () {
        for await (const chunk of chunks) {
          if (mode === "write") throw failure;
          if (mode === "cancel") controller.abort(failure);
          yield chunk;
        }
      })();
      return target.publish!(parent, name, bytes, options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
});
