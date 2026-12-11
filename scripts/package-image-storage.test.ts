import path from "node:path";
import {createContext, runInContext} from "node:vm";
import {build} from "esbuild";
import ts from "typescript";
import {expect, it, onTestFinished} from "vitest";
import {readFileSync} from "node:fs";

const packageRoot = path.resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(path.join(packageRoot, "package.json"), "utf8"));
import {wasmVmFixture} from "./wasm-vm.fixture.js";

it("accepts canonical public filesystem types through the published image API", () => {
  const filename = path.join(packageRoot, "script-storage-consumer.mts");
  const source = 'import sharp from "poe-code/safe-bash/sharp"; import type {FuseFileSystem} from "@poe-platform/safe-fs/contracts"; declare const filesystem: FuseFileSystem; sharp("/in.png", {filesystem}).png().toFile("/out.png");';
  const compilerOptions: ts.CompilerOptions = {strict: true, noEmit: true, types: [], target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, customConditions: ["workerd"]};
  const host = ts.createCompilerHost(compilerOptions);
  const read = host.readFile, exists = host.fileExists;
  host.readFile = file => file === filename ? source : read(file);
  host.fileExists = file => file === filename || exists(file);
  const program = ts.createProgram([filename], compilerOptions, host);
  expect(ts.getPreEmitDiagnostics(program).map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))).toEqual([]);
  expect(program.getSourceFiles().some(file => file.fileName.includes("/packages/") && !file.fileName.includes("/node_modules/") && file.fileName.includes("/src/"))).toBe(false);
});

it("runs caller-backed image storage from the portable package without host capabilities", async () => {
  expect(manifest.exports["./safe-bash/sharp"]).toEqual(manifest.exports["./safe-bash/image-ast"]);
  const wasm = wasmVmFixture();
  const result = await build({bundle: true, write: false, metafile: true, platform: "browser", conditions: ["workerd"], format: "cjs", plugins: [wasm.plugin],
    stdin: {resolveDir: packageRoot, contents: 'export {default as sharp, resampleStoredImage} from "poe-code/safe-bash/sharp"; export {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-platform/safe-fs/core";'}});
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  expect(Object.keys(result.metafile!.inputs).some(file => file.startsWith("node:") || file.includes("/packages/") && !file.includes("/node_modules/") && file.includes("/src/"))).toBe(false);
  const module = {exports: {} as {sharp: typeof import("poe-code/safe-bash/sharp").default; resampleStoredImage: typeof import("poe-code/safe-bash/sharp").resampleStoredImage} & Pick<typeof import("@poe-platform/safe-fs/core"), "createMemoryFuseFileSystem" | "readFuseFile" | "writeFuseFile">};
  runInContext(result.outputFiles[0]!.text, createContext({module, exports: module.exports, Uint8Array, ArrayBuffer, TextEncoder, TextDecoder, AbortSignal, AbortController, structuredClone, ReadableStream, WritableStream, TransformStream, queueMicrotask, setTimeout, clearTimeout, crypto: globalThis.crypto, wasmModules: wasm.wasmModules},
    {codeGeneration: {strings: false, wasm: false}}));
  const {sharp, createMemoryFuseFileSystem, readFuseFile, writeFuseFile, resampleStoredImage} = module.exports;
  const pixels = new Uint8Array(4096);
  pixels.set([255, 0, 0, 255]);
  let end = 4;
  const storage = {
    allocate(length: number) {const position = end; end += length; return position;},
    async read(position: number, length: number) {return pixels.subarray(position, position + length);},
    async write(position: number, bytes: Uint8Array) {pixels.set(bytes, position);}
  };
  const resized = await resampleStoredImage({width: 1, height: 1, position: 0, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false}, storage, {width: 3, height: 2}, new AbortController().signal);
  expect([...pixels.subarray(resized.position, resized.position + 24)]).toEqual(Array.from({length: 6}, () => [255, 0, 0, 255]).flat());
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = await sharp({create: {width: 7, height: 3, channels: 4, background: "red"}}).png().toBuffer();
  await writeFuseFile(fs, "/input.png", input);
  // Independent Python bz2 fixture: 7 × 3 opaque red pixels in a MIFF packet.
  const miff = new Uint8Array(Buffer.from("69643d496d6167654d616769636b2076657273696f6e3d312e300a636c6173733d446972656374436c61737320636f6c6f72733d30206d617474653d547275650a636f6c756d6e733d3720726f77733d332064657074683d380a636f6c6f7273706163653d735247420a636f6d7072657373696f6e3d425a69700a0c0a3a1a0000002c425a6839314159265359724a04ce00001f4000c0000000a00030804d464b2592c97177245385090724a04ce0", "hex"));
  expect([...await sharp(miff).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [255, 0, 0, 255]).flat());
  const guarded = new Proxy(fs, {get(target, key) {
    if (key === "readFile" || key === "writeFile") return () => {throw new Error("whole-file fallback forbidden");};
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  expect(await sharp("/input.png", {filesystem: guarded}).png().toFile("/output.png")).toMatchObject({width: 7, height: 3, format: "png"});
  expect(await sharp("/input.png", {filesystem: guarded}).flip().rotate(90).flop().png().toFile("/rotated.png")).toMatchObject({width: 3, height: 7, format: "png"});
  expect([...await sharp(await readFuseFile(fs, "/rotated.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [255, 0, 0, 255]).flat());
  expect(await sharp("/input.png", {filesystem: guarded}).resize(3, 5, {fit: "contain"}).rotate(90).toFile("/resized")).toMatchObject({width: 3, height: 5, format: "png"});
  const resizedPixels = await sharp(await readFuseFile(fs, "/resized")).raw().toBuffer();
  const expectedResized = await sharp(input).resize(3, 5, {fit: "contain"}).rotate(90).raw().toBuffer();
  expect([...resizedPixels]).toEqual([...expectedResized]);
  expect(await sharp("/input.png", {filesystem: guarded}).rotate(37).affine([1, 0.2, 0.1, 1], {interpolator: "bicubic"}).toFile("/affine.png")).toMatchObject({format: "png"});
  expect(await sharp("/input.png", {filesystem: guarded}).boolean("/input.png", "eor").toFile("/boolean.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect(await sharp("/input.png", {filesystem: guarded}).composite([{input: "/input.png", blend: "difference", tile: true}]).toFile("/composite.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect([...await sharp(await readFuseFile(fs, "/composite.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 0, 0, 255]).flat());
  await writeFuseFile(fs, "/raw", Uint8Array.of(0, 255, 0, 255));
  expect(await sharp("/input.png", {filesystem: guarded}).boolean("/raw", "or", {raw: {width: 1, height: 1, channels: 4}}).composite([{input: {create: {width: 1, height: 1, channels: 4, background: "blue"}}, tile: true}]).toFile("/resources.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect([...await sharp(await readFuseFile(fs, "/resources.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 255, 255, 255]).flat());
  expect(await sharp("/input.png", {filesystem: guarded}).toFormat("ppm").toFile("/output.ppm")).toMatchObject({format: "ppm", width: 7, height: 3, channels: 3});
  expect(await sharp("/output.ppm", {filesystem: guarded}).composite([{input: "/output.ppm", blend: "difference"}]).png().toFile("/netpbm.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect([...await sharp(await readFuseFile(fs, "/netpbm.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 0, 0, 255]).flat());
  expect(await sharp("/input.png", {filesystem: guarded}).toFormat("bmp").toFile("/output.bmp")).toMatchObject({format: "bmp", width: 7, height: 3, channels: 3});
  expect(await sharp("/output.bmp", {filesystem: guarded}).composite([{input: "/output.bmp", blend: "difference"}]).png().toFile("/bitmap.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect([...await sharp(await readFuseFile(fs, "/bitmap.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 0, 0, 255]).flat());
  expect(await sharp("/input.png", {filesystem: guarded}).gif().toFile("/output.gif")).toMatchObject({format: "gif", width: 7, height: 3, channels: 4});
  expect([...await sharp(await readFuseFile(fs, "/output.gif")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [255, 0, 0, 255]).flat());
  expect(await sharp("/output.gif", {filesystem: guarded}).composite([{input: "/output.gif", blend: "difference"}]).png().toFile("/gif.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect([...await sharp(await readFuseFile(fs, "/gif.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 0, 0, 255]).flat());
  await sharp("/input.png", {filesystem: guarded}).gif({pageHeight: 1, delay: [10, 20, 30], loop: 2}).toFile("/animated.gif");
  expect(await sharp("/animated.gif", {filesystem: guarded, animated: true}).gif().toFile("/replayed.gif")).toMatchObject({format: "gif", pages: 3, pageHeight: 1});
  expect([...await readFuseFile(fs, "/replayed.gif")]).toEqual([...await sharp(await readFuseFile(fs, "/animated.gif"), {animated: true}).gif().toBuffer()]);
  expect(await sharp("/input.png", {filesystem: guarded}).jpeg({quality: 85}).toFile("/output.jpeg")).toMatchObject({format: "jpeg", width: 7, height: 3, channels: 3});
  expect([...await readFuseFile(fs, "/output.jpeg")]).toEqual([...await sharp(await readFuseFile(fs, "/input.png")).jpeg({quality: 85}).toBuffer()]);
  expect(await sharp("/input.png", {filesystem: guarded}).tiff({compression: "lzw"}).toFile("/output.tiff")).toMatchObject({format: "tiff", width: 7, height: 3, channels: 4});
  expect([...await sharp(await readFuseFile(fs, "/output.tiff")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [255, 0, 0, 255]).flat());
  expect(await sharp("/output.tiff", {filesystem: guarded}).composite([{input: "/output.tiff", blend: "difference"}]).png().toFile("/tiff.png")).toMatchObject({format: "png", width: 7, height: 3});
  expect([...await sharp(await readFuseFile(fs, "/tiff.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 0, 0, 255]).flat());
  expect(await sharp("/input.png", {filesystem: guarded}).removeAlpha().grayscale().joinChannel(["/input.png", "/input.png"]).toFile("/joined.png")).toMatchObject({format: "png", channels: 3});
  expect(await sharp("/input.png", {filesystem: guarded}).extend({top: 3, bottom: 3, left: 3, right: 3, background: "white"}).median(3).trim({lineArt: true}).toFile("/canvas.png")).toMatchObject({format: "png", width: 13, height: 9, trimOffsetLeft: 0, trimOffsetTop: 0});
  expect(await sharp("/input.png", {filesystem: guarded}).gamma(2.2).resize(3, 2).convolve({width: 3, height: 3, kernel: [1, 2, 1, 2, 4, 2, 1, 2, 1]}).dilate(2).erode(2).blur({sigma: 1.5, precision: "float"}).sharpen({sigma: 1.5}).clahe({width: 5, height: 3, maxSlope: 2}).toFile("/filtered.png")).toMatchObject({width: 3, height: 2, format: "png", premultiplied: true});
  // A 15-pixel flat CLAHE window clipped at 2 maps zero to floor(255 * 2 / 15).
  expect([...await sharp(await readFuseFile(fs, "/filtered.png")).raw().toBuffer()]).toEqual(Array.from({length: 6}, () => [255, 34, 34, 255]).flat());
  expect(await sharp("/input.png", {filesystem: guarded}).negate({alpha:false}).normalize().png().toFile("/negative.png")).toMatchObject({width: 7, height: 3, format: "png"});
  expect([...await sharp(await readFuseFile(fs, "/negative.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [0, 255, 255, 255]).flat());
  expect([...await sharp(await readFuseFile(fs, "/output.png")).raw().toBuffer()]).toEqual(Array.from({length: 21}, () => [255, 0, 0, 255]).flat());
});
