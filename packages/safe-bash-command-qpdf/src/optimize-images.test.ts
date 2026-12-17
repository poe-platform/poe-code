import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, PdfMemoryBudget, cosArray, decodeStreamObject, cosDict, cosName, cosNumber, cosStream, dictGet, dictSet, type PdfCosStream } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

function fixture(width = 129, height = 129, inline = false, compress = false, colorSpace = "DeviceRGB", flat = false) {
  const doc = PdfDocument.create(), page = doc.addPage();
  const components = colorSpace === "DeviceGray" ? 1 : colorSpace === "DeviceCMYK" ? 4 : 3;
  const pixels = Uint8Array.from({ length: width * height * components }, (_, i) => flat ? [40, 90, 160, 210][i % components]! : Math.floor(i / components) % 251);
  if (inline) {
    const prefix = new TextEncoder().encode(`q BI /W ${width} /H ${height} /BPC 8 /CS /RGB ID `), suffix = new TextEncoder().encode("\nEI Q");
    const bytes = new Uint8Array(prefix.length + pixels.length + suffix.length);
    bytes.set(prefix); bytes.set(pixels, prefix.length); bytes.set(suffix, prefix.length + pixels.length);
    dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(bytes)));
  } else {
    const image = doc.cos.allocateObject(cosStream(pixels, { compress, dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Image"), Width: cosNumber(width), Height: cosNumber(height), BitsPerComponent: cosNumber(8), ColorSpace: cosName(colorSpace) }) }));
    dictSet(page.dict, "Resources", cosDict({ XObject: cosDict({ Im: image }) }));
    dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("q /Im Do Q"))));
  }
  return doc.save();
}
function images(doc: PdfDocument): PdfCosStream[] {
  return [...doc.cos.objects.values()].flatMap(({ value }) => value.kind === "stream" && dictGet(value.dict, "Subtype")?.kind === "name" && (dictGet(value.dict, "Subtype") as { decoded: string }).decoded === "Image" ? [value] : []);
}
function jpeg(doc: PdfDocument) { return images(doc).filter(image => { const f = dictGet(image.dict, "Filter"); return f?.kind === "name" && f.decoded === "DCTDecode"; }); }
async function run(route: string, source: Uint8Array, flags: string[]) {
  const args = ["in.pdf", ...flags, "out.pdf"], output = flags.includes("--split-pages") ? "out-1.pdf" : "out.pdf";
  if (route === "command") {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", source);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), source);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      return PdfDocument.load(await readFuseFile(fs, `/${output}`));
    } finally { await fs.destroy(); }
  }
  const files = new Map([["in.pdf", source]]);
  const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
  assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, "");
  assert.deepEqual(files.get("in.pdf"), source);
  return PdfDocument.load(files.get(output)!);
}
// qpdf 11.9.1 QPDFJob::ImageOptimizer: 8-bit device colors, strict dimension
// thresholds, and JPEG only when its encoded payload is smaller.
for (const route of ["sync", "async", "command"]) {
  it(`${route}: optimizes eligible images and preserves an existing JPEG`, async () => {
    const input = fixture();
    for (const flags of [[], ["--split-pages"], ["--object-streams=generate"]]) {
      const output = await run(route, input, ["--optimize-images", ...flags]);
      assert.equal(jpeg(output).length, 1);
      assert.ok(jpeg(output)[0]!.rawBytes.length < images(PdfDocument.load(input))[0]!.rawBytes.length);
      assert.equal(output.getPageCount(), 1);
      const again = await run(route, output.save(), ["--optimize-images"]);
      assert.deepEqual(jpeg(again)[0]!.rawBytes, jpeg(output)[0]!.rawBytes);
    }
  });
  it(`${route}: optimizes unused image resources inside nested Forms`, async () => {
    const source = PdfDocument.load(fixture()), page = source.getPages()[0]!;
    const form = source.cos.allocateObject(cosStream(new TextEncoder().encode("q Q"), { dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 129, 129].map(n => cosNumber(n))), Resources: page.getResourcesDict() }) }));
    dictSet(page.dict, "Resources", cosDict({ XObject: cosDict({ Form: form }) }));
    dictSet(page.dict, "Contents", source.cos.allocateObject(cosStream(new TextEncoder().encode("q Q"))));
    assert.equal(jpeg(await run(route, source.save(), ["--optimize-images"])).length, 1);
  });
  it(`${route}: honors each image minimum and keeps images that cannot shrink`, async () => {
    for (const flag of ["--oi-min-width=129", "--oi-min-height=129", "--oi-min-area=16641"]) assert.equal(jpeg(await run(route, fixture(), ["--optimize-images", flag])).length, 0);
    const flags = ["--optimize-images", "--oi-min-width=0", "--oi-min-height=0", "--oi-min-area=0"];
    assert.equal(jpeg(await run(route, fixture(64, 64), flags)).length, 1);
    assert.equal(jpeg(await run(route, fixture(1, 1), flags)).length, 0);
    assert.equal(jpeg(await run(route, fixture(128, 129), ["--optimize-images"])).length, 0);
  });
  it(`${route}: externalizes inline images unless told to keep them`, async () => {
    const input = fixture(129, 129, true);
    assert.equal(jpeg(await run(route, input, ["--optimize-images"])).length, 1);
    const kept = await run(route, input, ["--optimize-images", "--keep-inline-images"]);
    assert.equal(images(kept).length, 0);
    assert.ok(new TextDecoder().decode(kept.getPages()[0]!.getRawContentStream()).includes("BI"));
  });
  it(`${route}: preserves device color samples and skips unsuitable or already smaller images`, async () => {
    for (const color of ["DeviceGray", "DeviceRGB", "DeviceCMYK"]) {
      const input = fixture(129, 129, false, false, color, true), source = PdfDocument.load(input);
      const output = await run(route, input, ["--optimize-images"]), image = jpeg(output)[0]!;
      assert.ok(image, color);
      const space = dictGet(image.dict, "ColorSpace"); assert.equal(space?.kind === "name" ? space.decoded : undefined, color);
      const decoded = decodeStreamObject(image, Infinity, undefined, false, undefined, true), expected = source.cos.decodeStream(images(source)[0]!);
      assert.equal(decoded.length, expected.length);
      for (let i = 0; i < decoded.length; i++) assert.ok(Math.abs(decoded[i]! - expected[i]!) <= 4, color);
    }
    const tiny = fixture(129, 129, false, true, "DeviceGray", true);
    assert.equal(jpeg(await run(route, tiny, ["--optimize-images"])).length, 0);
    for (const [key, value] of [["BitsPerComponent", cosNumber(16)], ["ColorSpace", cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(0)])]] as const) {
      const source = PdfDocument.load(fixture()); dictSet(images(source)[0]!.dict, key, value);
      assert.equal(jpeg(await run(route, source.save(), ["--optimize-images"])).length, 0);
    }
  });
  it(`${route}: applies compression strength and requires recompress for existing Flate`, async () => {
    const input = fixture();
    const low = images(await run(route, input, ["--compression-level=1"]))[0]!;
    const high = images(await run(route, input, ["--compression-level=9"]))[0]!;
    assert.ok(high.rawBytes.length < low.rawBytes.length);
    assert.deepEqual(PdfDocument.create().cos.decodeStream(high), PdfDocument.create().cos.decodeStream(low));
    const compressed = fixture(129, 129, false, true), original = images(PdfDocument.load(compressed))[0]!;
    assert.deepEqual(images(await run(route, compressed, ["--compression-level=1"]))[0]!.rawBytes, original.rawBytes);
    assert.notDeepEqual(images(await run(route, compressed, ["--compression-level=1", "--recompress-flate"]))[0]!.rawBytes, original.rawBytes);
  });
}
it("rejects invalid tuning values without publishing output", async () => {
  for (const flag of ["--compression-level=10", "--compression-level=-2", "--compression-level=no", "--oi-min-width=-1", "--oi-min-height=NaN", "--oi-min-area="]) {
    const files = new Map([["in.pdf", fixture()], ["out.pdf", new TextEncoder().encode("KEEP")]]), before = new Map(files);
    const result = await runQpdfCli(["in.pdf", flag, "out.pdf"], files);
    assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); assert.ok(result.stderr.includes("qpdf:")); assert.deepEqual(files, before);
  }
});

for (const mode of ["memory", "output", "cancel"] as const) it(`command: ${mode} failure preserves input, output, and scratch during image optimization`, async () => {
  const input = fixture(), seed = new TextEncoder().encode("KEEP"), controller = new AbortController(), fs = createMemoryFuseFileSystem(), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  try {
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input); await writeFuseFile(fs, "/out.pdf", seed);
    const guarded = new Proxy(fs, { get(owner, key) {
      if (key === "write") return async (...args: Parameters<NonNullable<typeof fs.write>>) => { if (mode === "cancel") controller.abort(new Error("optimization cancelled")); return fs.write!(...args); };
      const value = Reflect.get(owner, key); return typeof value === "function" ? value.bind(owner) : value;
    } });
    const carrier = createCommandArguments(["in.pdf", "--optimize-images", "out.pdf"]);
    await assert.rejects(async () => createQpdfCommand({ limits: mode === "memory" ? { maxMemoryBytes: 1024 } : mode === "output" ? { maxOutputBytes: 100 } : {} }).execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: controller.signal, memoryBudget,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } }), /memory|limit|cancel/i);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseFile(fs, "/out.pdf"), seed);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); assert.equal(memoryBudget.liveBytes, 0);
  } finally { await fs.destroy(); }
});
for (const route of ["sync", "async"]) it(`${route}: memory failure preserves outputs and releases the parent allowance`, async () => {
  const files = new Map([["in.pdf", fixture()], ["out.pdf", new TextEncoder().encode("KEEP")]]), before = new Map(files), memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024);
  const args = ["in.pdf", "--optimize-images", "out.pdf"], options = { limits: { maxMemoryBytes: 1024 }, memoryBudget };
  if (route === "sync") assert.throws(() => runQpdfCliSync(args, files, options), /memory|limit/i);
  else await assert.rejects(runQpdfCli(args, files, undefined, undefined, options), /memory|limit/i);
  assert.deepEqual(files, before); assert.equal(memoryBudget.liveBytes, 0);
});
it("async: cancellation between compressed split outputs preserves all destinations", async context => {
  const source = PdfDocument.load(fixture()); source.addPage();
  const seed = new TextEncoder().encode("KEEP"), files = new Map([["in.pdf", source.save()], ["out-1.pdf", seed], ["out-2.pdf", seed]]), before = new Map(files), controller = new AbortController();
  const set = Map.prototype.set;
  context.mock.method(Map.prototype, "set", function(this: Map<unknown, unknown>, name: unknown, value: unknown) {
    if (name === "out-1.pdf" && value !== seed) controller.abort(new Error("cancel compressed split"));
    return set.call(this, name, value);
  });
  await assert.rejects(runQpdfCli(["in.pdf", "--compression-level=9", "--split-pages", "out.pdf"], files, undefined, controller.signal), /cancel compressed split/);
  assert.deepEqual(new Map(files), before);
});
