import { streamingFixture } from "../fixtures/streaming-filesystem.js";
import { expect, it } from "vitest";
import { Volume } from "memfs";
import { createDocxInspectionCommandEngine } from "../../src/inspection-command.js";
import { insertDocumentImage } from "safe-bash-docx-engine/image-insertion";
import { inspectDocumentImages } from "safe-bash-docx-engine/images";
import { paragraph, textContext, textFixture } from "../engine-fixtures/fixtures/text.js";
import { rasterPng, rasterGif, rasterJpeg, rasterBmp, rasterTiff } from "../engine-fixtures/fixtures/raster.js";
import { svgPairFixture, staticSvg, svgBinary } from "../engine-fixtures/fixtures/svg-image.js";
import { executeImageReplacementCommand } from "../../src/image-replacement-command.js";
import { validateDocxInvocation } from "../../src/command.js";
import type { DocxInspectionCommandRequest } from "../../src/inspection-command.js";

async function embeddedFixture() {
  const volume = Volume.fromJSON({ "/out": "" });
  await insertDocumentImage(await textFixture(paragraph("Harbor")), { operation: "images.add", options: { paragraph: 1, file: { kind: "bytes", base64: Buffer.from(rasterPng()).toString("base64") }, output: "-" } }, { ...textContext, encoding: { order: "input", compression: "store" }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } } });
  return new Uint8Array(volume.readFileSync("/out") as Buffer);
}
it.each([["PNG", rasterPng(), "image/png"], ["JPG", rasterJpeg(), "image/jpeg"], ["GIF", rasterGif(), "image/gif"], ["BMP", rasterBmp(), "image/bmp"], ["TIFF", rasterTiff(), "image/tiff"]] as const)("runs the SDK-backed %s replacement with streamed media and one binary publication", async (suffix, media, mime) => {
  const input = await embeddedFixture(), path = `/Map.${suffix}`, volume = Volume.fromJSON({ "/input.docx": Buffer.from(input), [path]: Buffer.from(media), "/out": "" });
  let diagnostics = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({ args: ["images", "replace", "input.docx", "--image", "1", "--file", path.slice(1), "--output", "-"].map(value => new TextEncoder().encode(value)), cwd: "/", signal: textContext.signal,
    filesystem: streamingFixture((path) => { return { async *[Symbol.asyncIterator]() { yield new Uint8Array(volume.readFileSync(path) as Buffer); } }; }),
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } } });
  expect(result.exitCode, diagnostics).toBe(0);
  expect((await inspectDocumentImages(new Uint8Array(volume.readFileSync("/out") as Buffer), { operation: "images.get", image: 1 }, textContext)).item?.details.mime).toBe(mime);
  expect(volume.readFileSync("/input.docx")).toEqual(Buffer.from(input));
});
it("refuses an exhausted media budget before replacement reads", async () => {
  const input = await embeddedFixture(); let imageReads = 0, output = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({ args: ["images", "replace", "-", "--image", "1", "--file", "/Map.PNG", "--dry-run", "--json", "--limit", "embeddedMediaBytes=1"].map(value => new TextEncoder().encode(value)), cwd: "/", signal: textContext.signal,
    filesystem: streamingFixture(async function* () { imageReads++; yield rasterPng(); }), stdin: { async *[Symbol.asyncIterator]() { yield input; } }, stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
  expect(result.exitCode).not.toBe(0); expect(imageReads).toBe(0);
  expect(JSON.parse(output)).toMatchObject({ ok: false, errors: [{ code: "limit-exceeded" }] });
});
it("refuses SVG replacement without a supplied fallback before acquisition", async () => {
  const input = await svgPairFixture(), reads: string[] = []; let output = "";
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({ args: ["images", "replace", "input.docx", "--image", "1", "--file", "replacement.svg", "--dry-run", "--json"].map(value => new TextEncoder().encode(value)), cwd: "/work", signal: textContext.signal,
    filesystem: streamingFixture((path) => { reads.push(path); return { async *[Symbol.asyncIterator]() { yield input; } }; }), stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(1); expect(JSON.parse(output).errors[0].code).toBe("unsupported-edit"); expect(reads).toEqual(["/work/input.docx"]);
});

it.each(["paths", "file-stdin", "fallback-stdin"])("replaces a native SVG pair through the command with %s", async mode => {
  const input = await svgPairFixture(), volume = Volume.fromJSON({ "/work/input.docx": Buffer.from(input), "/work/new.svg": Buffer.from(staticSvg), "/work/new.gif": Buffer.from(rasterGif()), "/out": "" });
  let diagnostics = "", stdinReads = 0;
  const result = await createDocxInspectionCommandEngine({ limits: textContext.limits }).execute({
    args: ["images", "replace", "input.docx", "--image", "1", "--file", mode === "file-stdin" ? "-" : "new.svg", "--fallback", mode === "fallback-stdin" ? "-" : "new.gif", "--output", "-"].map(value => new TextEncoder().encode(value)),
    cwd: "/work", signal: textContext.signal,
    filesystem: streamingFixture(async function* (path) { yield new Uint8Array(volume.readFileSync(path) as Buffer); }),
    stdin: { async *[Symbol.asyncIterator]() { stdinReads++; yield mode === "file-stdin" ? staticSvg : rasterGif(); } },
    stdout: { async write(bytes) { volume.appendFileSync("/out", bytes); } }, stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } }
  });
  expect(result.exitCode, diagnostics).toBe(0);
  expect(stdinReads).toBe(mode === "paths" ? 0 : 1);
  const item = (await inspectDocumentImages(new Uint8Array(volume.readFileSync("/out") as Buffer), { operation: "images.get", image: 1 }, textContext)).item;
  expect(item?.details.mime).toBe("image/gif"); expect(item?.details.alternateParts).toHaveLength(1);
  expect(volume.readFileSync("/work/input.docx")).toEqual(Buffer.from(input));
});

it("keeps an SDK fallback VFS dash literal during replacement", async () => {
  const paths: string[] = [], volume = Volume.fromJSON({ "/out": "" }); let stdinReads = 0;
  const invocation = validateDocxInvocation({ operation: "images.replace", inputs: ["input.docx"], options: {
    image: 1, file: svgBinary(), fallback: { kind: "vfs", path: "-", capability: "command" }, output: "-"
  } });
  const result = await executeImageReplacementCommand(invocation, await svgPairFixture(), undefined, {
    cwd: "/work", signal: textContext.signal,
    filesystem: streamingFixture(async function* (path) { paths.push(path); yield rasterGif(); }),
    stdin: { async *[Symbol.asyncIterator]() { stdinReads++; yield rasterGif(); } },
    stdout: { async write(bytes: Uint8Array) { volume.appendFileSync("/out", bytes); } }
  } as unknown as DocxInspectionCommandRequest, textContext);
  expect(result).toHaveLength(0); expect(paths).toEqual(["/work/-"]); expect(stdinReads).toBe(0);
  expect((await inspectDocumentImages(new Uint8Array(volume.readFileSync("/out") as Buffer), { operation: "images.get", image: 1 }, textContext)).item?.details.mime).toBe("image/gif");
});
