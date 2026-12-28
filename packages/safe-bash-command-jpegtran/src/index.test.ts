import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createJpegtranCommand, type JpegtranCommandsOptions } from "./index.js";
import grayscaleSampling from "./fixtures/grayscale-sampling.json" with { type: "json" };
import smallTrim from "./fixtures/small-trim.json" with { type: "json" };
import smallAxes from "./fixtures/small-axes.json" with { type: "json" };
import sequentialScans from "./fixtures/sequential-scans.json" with { type: "json" };
import colors from "./fixtures/color-interpretation.json" with { type: "json" };

const source = readFileSync(new URL("./fixtures/partial-mcu-oriented.jpg", import.meta.url));
async function run(args: string[], options: JpegtranCommandsOptions = {}, input: Uint8Array = source, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.jpg", input);
  await writeFuseFile(fs, "/output.jpg", new Uint8Array([1, 2, 3]));
  const values = createCommandArguments(args);
  let stderr = "", stdout = "";
  const result = await Promise.resolve(createJpegtranCommand(options).execute({
    command: "jpegtran", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal,
    stdout: { async write(b) { stdout += new TextDecoder().decode(b); } },
    stderr: { async write(b) { stderr += new TextDecoder().decode(b); } },
  })).catch((error: unknown) => ({ exitCode: -1, error }));
  return { ...result, stderr, stdout, output: await readFuseFile(fs, "/output.jpg") };
}
const args = ["-copy", "all", "-rotate", "90", "-trim", "-outfile", "/output.jpg", "/input.jpg"];
for (const entry of smallAxes) for (const transform of ["90", "180", "horizontal"] as const) {
  for (const copy of ["all", "none"] as const) for (const perfect of [false, true]) {
    test(`small axes: ${entry.name} ${transform} ${copy} ${perfect ? "perfect" : "trim"}`, async () => {
      const expected = entry.outputs[transform];
      const result = await run(["-copy", copy, transform === "horizontal" ? "-flip" : "-rotate", transform, perfect ? "-perfect" : "-trim", "-outfile", "/output.jpg", "/input.jpg"], {}, Buffer.from(entry.input, "base64"));
      assert.equal(result.stdout, "");
      if (perfect && !expected.perfect) {
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /Transformation is not perfect/);
        assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
        return;
      }
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const reference = new Uint8Array(Buffer.from(expected[copy], "base64"));
      assert.deepEqual(metadata(result.output).map(bytes => Buffer.from(bytes).toString("base64")).sort(), metadata(reference).map(bytes => Buffer.from(bytes).toString("base64")).sort());
      assert.deepEqual(await sharp(result.output).raw().toBuffer({ resolveWithObject: true }), await sharp(reference).raw().toBuffer({ resolveWithObject: true }));
    });
  }
}
test("copy modes preserve decoded colors across transforms and color spaces", async () => {
  for (const entry of colors) for (const transform of ["90", "180", "horizontal"] as const) {
    for (const copy of ["none", "all"]) {
      const input = Buffer.from(entry.input, "base64");
      const result = await run(["-copy", copy, transform === "horizontal" ? "-flip" : "-rotate", transform, "-perfect", "-outfile", "/output.jpg", "/input.jpg"], {}, input);
      const label = `${entry.name} ${transform} ${copy}`;
      assert.equal(result.exitCode, 0, `${label}: ${result.stderr}`);
      assert.equal(result.stderr, "");
      const { data, info } = await sharp(result.output).pipelineColourspace(entry.colorSpace).toColourspace(entry.colorSpace).raw().toBuffer({ resolveWithObject: true });
      const expected = entry.outputs[transform];
      assert.deepEqual([info.width, info.height], [expected.width, expected.height], label);
      assert.equal(createHash("sha256").update(data).digest("hex"), expected.sha256, label);
      assert.deepEqual([...data.subarray(0, info.channels)], expected.firstPixel, label);
      if (copy === "all") assert.deepEqual(metadata(result.output), metadata(new Uint8Array(input)), label);
    }
  }
});
test("nonunit grayscale sampling rotates through the command and retains all metadata", async () => {
  const gray = Buffer.from(grayscaleSampling[0]!.input, "base64");
  const input = Buffer.concat([gray.subarray(0, 2), ...metadata(new Uint8Array(source)), gray.subarray(2)]);
  const result = await run(args.map(arg => arg === "-trim" ? "-perfect" : arg), {}, input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(metadata(result.output), metadata(new Uint8Array(input)));
});
test("grayscale sampling keeps resource limits and cancellation atomic", async () => {
  const input = Buffer.from(grayscaleSampling[0]!.input, "base64");
  for (const [key, value] of Object.entries({maxInputBytes: input.length - 1, maxCoefficientBytes: 2047, maxOutputBytes: 500, maxBlocks: 15})) {
    const result = await run(args, { limits: { [key]: value } }, input);
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const checkpoint of [1, 2]) {
    const controller = new AbortController();
    const reason = new Error("cancel grayscale rotation");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++turns === checkpoint) controller.abort(reason); });
    const result = await run(args, {}, input, controller.signal);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("small-image trim succeeds and retains all metadata", async () => {
  const small = Buffer.from(smallTrim[0]!.input, "base64");
  const input = Buffer.concat([small.subarray(0, 2), ...metadata(new Uint8Array(source)), small.subarray(2)]);
  const result = await run(args, {}, input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(metadata(result.output), metadata(new Uint8Array(input)));
});
test("small-image failures and cancellation preserve the destination", async () => {
  const input = Buffer.from(smallTrim[0]!.input, "base64");
  for (const key of ["maxInputBytes", "maxCoefficientBytes", "maxOutputBytes", "maxBlocks"] as const) {
    const result = await run(args, { limits: { [key]: 1 } }, input);
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const [argv, bytes] of [
    [args.map(arg => arg === "-trim" ? "-perfect" : arg), input],
    [args, input.subarray(0, -2)],
    [args, input.subarray(0, -20)],
  ] as const) {
    const result = await run([...argv], {}, bytes);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const checkpoint of [1, 2]) {
    const controller = new AbortController();
    const reason = new Error("cancel small-image rotation");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++turns === checkpoint) controller.abort(reason); });
    const result = await run(args, {}, input, controller.signal);
    assert.equal(result.exitCode, -1);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
const horizontal = args.map(arg => arg === "-rotate" ? "-flip" : arg === "90" ? "horizontal" : arg);
test("horizontal flip succeeds and preserves every metadata segment", async () => {
  const result = await run(horizontal);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(metadata(result.output), metadata(new Uint8Array(source)));
});
test("horizontal failures preserve an existing destination", async () => {
  for (const key of ["maxInputBytes", "maxCoefficientBytes", "maxOutputBytes", "maxBlocks"] as const) {
    const result = await run(horizontal, { limits: { [key]: 1 } });
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const [argv, input] of [
    [horizontal.map(arg => arg === "-trim" ? "-perfect" : arg), source],
    [horizontal, source.subarray(0, -2)],
    [horizontal.map(arg => arg === "horizontal" ? "vertical" : arg), source],
    [[...horizontal, "-rotate", "90"], source],
    [[...horizontal, "-flip", "horizontal"], source],
  ] as const) {
    const result = await run([...argv], {}, input);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("horizontal cancellation during decoding and encoding preserves the destination", async () => {
  // 33 * 22 source MCUs: twelve decode checkpoints, then encode.
  for (const checkpoint of [1, 13, 14]) {
    const controller = new AbortController();
    const reason = new Error("cancel horizontal flip");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++turns === checkpoint) controller.abort(reason); });
    const result = await run(horizontal, {}, source, controller.signal);
    assert.equal(result.exitCode, -1);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("rotates the partial MCU fixture and preserves metadata segments", async () => {
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output[0], 255);
  assert.ok(Buffer.from(result.output).includes(Buffer.from("Artist KEEP")));
});
test("perfect, malformed input and unsupported transforms leave the destination intact", async () => {
  for (const [argv, bytes] of [[args.map(a => a === "-trim" ? "-perfect" : a), source], [args, source.subarray(0, 400)], [args, source.subarray(0, source.length - 2)], [args.map(a => a === "90" ? "270" : a), source]] as const) {
    const result = await run([...argv], {}, bytes);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("resource limits reject before output replacement", async () => {
  for (const key of ["maxInputBytes", "maxCoefficientBytes", "maxOutputBytes", "maxBlocks"] as const) {
    const result = await run(args, { limits: { [key]: 1 } });
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("help and version", async () => {
  assert.match((await run(["-help"])).stdout, /-perfect/);
  assert.match((await run(["-version"])).stdout, /jpegtran/);
});

test("cancellation before read and during coefficient work preserves the destination", async () => {
  for (const during of [false, true]) {
    const controller = new AbortController();
    const reason = new Error("cancel jpegtran");
    if (during) registerYieldCheckpoint(controller.signal, () => controller.abort(reason));
    else controller.abort(reason);
    const result = await run(args, {}, source, controller.signal);
    assert.equal(result.exitCode, -1);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
function metadata(bytes: Uint8Array) {
  const segments: Uint8Array[] = [];
  let p = 2;
  while (bytes[p + 1] !== 0xda) {
    const marker = bytes[p + 1]!, length = bytes[p + 2]! * 256 + bytes[p + 3]!;
    if (marker >= 0xe0 && marker <= 0xef || marker === 0xfe) segments.push(bytes.slice(p, p + length + 2));
    p += length + 2;
  }
  return segments;
}
test("copy all preserves full ICC, EXIF Artist, Orientation and embedded thumbnail byte for byte", async () => {
  const result = await run(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(metadata(result.output), metadata(new Uint8Array(source)));
});

const copyNone = args.map(arg => arg === "all" ? "none" : arg);
const jfif = new Uint8Array([255, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
test("copy none removes JFIF density, thumbnails and unrelated APP0 data", async () => {
  const original = Buffer.from(colors[0]!.input, "base64");
  const thumbnail = [255, 0xe0, 0, 19, 74, 70, 73, 70, 0, 1, 2, 1, 0, 72, 0, 72, 1, 1, 77, 88, 99];
  const unrelated = [255, 0xe0, 0, 7, 74, 70, 88, 88, 0];
  const offset = original.indexOf(jfif);
  assert.ok(offset > 0);
  const input = Buffer.concat([original.subarray(0, offset), Buffer.from(thumbnail), Buffer.from(unrelated), original.subarray(offset + jfif.length)]);
  const result = await run(copyNone, {}, input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(metadata(result.output), [jfif]);
  const all = await run(args, {}, input);
  assert.equal(all.exitCode, 0, all.stderr);
  assert.deepEqual(metadata(all.output), metadata(new Uint8Array(input)));
  const limited = await run(copyNone, { limits: { maxOutputBytes: result.output.length - 1 } }, input);
  assert.equal(limited.exitCode, 1);
  assert.match(limited.stderr, /maxOutputBytes/);
  assert.deepEqual(limited.output, new Uint8Array([1, 2, 3]));
});
test("copy none strips optional APP/COM metadata without changing the encoded coefficients", async () => {
  const comment = new Uint8Array([255, 0xfe, 0, 6, 75, 69, 69, 80]);
  const input = Buffer.concat([source.subarray(0, -2), comment, source.subarray(-2)]);
  for (const [bytes, argv] of [
    [input, copyNone],
    [readFileSync(new URL("./fixtures/copy-none.jpg", import.meta.url)), copyNone.map(arg => arg === "-trim" ? "-perfect" : arg)],
  ] as const) {
    const all = await run(argv.map(arg => arg === "none" ? "all" : arg), {}, bytes);
    const result = await run([...argv], {}, bytes);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(all.exitCode, 0, all.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    const retained = metadata(all.output);
    assert.ok(retained.length > 0);
    assert.deepEqual(metadata(result.output), [jfif]);
    const end = 2 + retained.reduce((size, segment) => size + segment.length, 0);
    assert.deepEqual(result.output, new Uint8Array([...all.output.subarray(0, 2), ...jfif, ...all.output.subarray(end)]));
  }
});
test("copy none keeps limits and malformed input failures atomic", async () => {
  for (const key of ["maxInputBytes", "maxCoefficientBytes", "maxOutputBytes", "maxBlocks"] as const) {
    const result = await run(copyNone, { limits: { [key]: 1 } });
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const [argv, input] of [
    [copyNone, source.subarray(0, -2)],
    [copyNone.map(arg => arg === "-trim" ? "-perfect" : arg), source],
  ] as const) {
    const result = await run([...argv], {}, input);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("copy none retains Adobe color interpretation while dropping optional APP/COM data", async () => {
  const cmyk = readFileSync(new URL("./fixtures/copy-none-cmyk.jpg", import.meta.url));
  const input = Buffer.concat([cmyk.subarray(0, 2), ...metadata(new Uint8Array(source)), cmyk.subarray(2)]);
  const result = await run(copyNone.map(arg => arg === "-trim" ? "-perfect" : arg), {}, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const reference = readFileSync(new URL("./fixtures/copy-none-cmyk-reference.jpg", import.meta.url));
  assert.deepEqual(metadata(result.output), [jfif, ...metadata(new Uint8Array(reference))]);
});
test("copy none cancellation during decoding and encoding preserves the destination", async () => {
  // The partial fixture has 33 * 22 MCUs: twelve decode checkpoints, then encode.
  for (const checkpoint of [1, 13]) {
    const controller = new AbortController();
    const reason = new Error("cancel copy none");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++turns === checkpoint) controller.abort(reason); });
    const result = await run(copyNone, {}, source, controller.signal);
    assert.equal(result.exitCode, -1);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("unsupported and duplicate copy policies leave the destination intact", async () => {
  for (const argv of [args.map(arg => arg === "all" ? "comments" : arg), [...copyNone, "-copy", "all"]]) {
    const result = await run(argv);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});

const halfTurn = args.map(a => a === "90" ? "180" : a);
const complete = readFileSync(new URL("./fixtures/complete-mcu.jpg", import.meta.url));
test("180-degree perfect rotation succeeds and copies every metadata segment", async () => {
  const result = await run(halfTurn.map(a => a === "-trim" ? "-perfect" : a), {}, complete);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(metadata(result.output), metadata(new Uint8Array(complete)));
});
test("180-degree failures leave the destination intact", async () => {
  for (const key of ["maxInputBytes", "maxCoefficientBytes", "maxOutputBytes", "maxBlocks"] as const) {
    const result = await run(halfTurn, { limits: { [key]: 1 } });
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const input of [source, complete.subarray(0, complete.length - 2)]) {
    const result = await run(halfTurn.map(a => a === "-trim" ? "-perfect" : a), {}, input);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("180-degree cancellation during decoding and encoding preserves the destination", async () => {
  // The complete fixture has 32 * 21 MCUs: eleven decode checkpoints, then encode.
  for (const checkpoint of [1, 12, 13]) {
    const controller = new AbortController();
    const reason = new Error("cancel half turn");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++turns === checkpoint) controller.abort(reason); });
    const result = await run(halfTurn, {}, complete, controller.signal);
    assert.equal(result.exitCode, -1);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});

const progressive = readFileSync(new URL("./fixtures/progressive.jpg", import.meta.url));
const perfectArgs = args.map(arg => arg === "-trim" ? "-perfect" : arg);
const sequential = Buffer.from(sequentialScans[0]!.input, "base64");
test("separate baseline scans rotate through the command and preserve metadata between scans", async () => {
  const segments = metadata(new Uint8Array(source));
  const second = sequential.indexOf(Buffer.from([255, 0xda]), sequential.indexOf(Buffer.from([255, 0xda])) + 2);
  const input = Buffer.concat([sequential.subarray(0, second), ...segments, sequential.subarray(second)]);
  const result = await run(perfectArgs, {}, input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(metadata(result.output), [...metadata(new Uint8Array(sequential)), ...segments]);
});
test("separate baseline scans retain resource limits and cancellation in every scan", async () => {
  for (const [key, value] of Object.entries({maxInputBytes: sequential.length - 1, maxCoefficientBytes: 3071, maxBlocks: 23, maxOutputBytes: 500})) {
    const result = await run(perfectArgs, { limits: { [key]: value } }, sequential);
    assert.equal(result.exitCode, 1, key);
    assert.ok(result.stderr.includes(key === "maxInputBytes" ? "EFBIG" : key), result.stderr);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  for (const checkpoint of [1, 2, 3, 4]) {
    const controller = new AbortController();
    const reason = new Error("cancel sequential scan rotation");
    let turns = 0;
    registerYieldCheckpoint(controller.signal, () => { if (++turns === checkpoint) controller.abort(reason); });
    const result = await run(perfectArgs, {}, sequential, controller.signal);
    assert.equal("error" in result && result.error, reason);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("duplicate, missing and truncated baseline component scans preserve the destination", async () => {
  const scans: number[] = [];
  for (let i = 0; i < sequential.length - 1; i++) if (sequential[i] === 255 && sequential[i + 1] === 0xda) scans.push(i);
  assert.equal(scans.length, 3);
  const duplicate = Buffer.concat([sequential.subarray(0, scans[1]), sequential.subarray(scans[0], scans[1]), sequential.subarray(scans[1])]);
  const missing = Buffer.concat([sequential.subarray(0, scans[2]), sequential.subarray(-2)]);
  for (const input of [duplicate, missing, sequential.subarray(0, -2), sequential.subarray(0, scans[2]! + 12)]) {
    const result = await run(perfectArgs, {}, input);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("progressive command rotation preserves all APP/COM payloads", async () => {
  const segments = metadata(new Uint8Array(source));
  const input = Buffer.concat([progressive.subarray(0, 2), ...segments, progressive.subarray(2)]);
  const result = await run(perfectArgs, {}, input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(metadata(result.output), metadata(new Uint8Array(input)));
});
test("progressive resource limits and cancellation during later scans preserve the destination", async () => {
  for (const key of ["maxInputBytes", "maxCoefficientBytes", "maxOutputBytes", "maxBlocks"] as const) {
    const result = await run(perfectArgs, { limits: { [key]: 1 } }, progressive);
    assert.equal(result.exitCode, 1, key);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
  const controller = new AbortController();
  const reason = new Error("cancel progressive refinement");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 4) controller.abort(reason); });
  const result = await run(perfectArgs, {}, progressive, controller.signal);
  assert.equal(checkpoints, 4);
  assert.equal("error" in result && result.error, reason);
  assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
});
test("invalid progressive scan sequences and truncation never replace output", async () => {
  const scans: number[] = [];
  for (let i = 0; i < progressive.length - 1; i++) if (progressive[i] === 255 && progressive[i + 1] === 0xda) scans.push(i);
  const headerEnd = (offset: number) => offset + 2 + progressive[offset + 2]! * 256 + progressive[offset + 3]!;
  const badRange = Buffer.from(progressive);
  badRange[headerEnd(scans[1]!) - 2] = 64;
  const badRefinement = Buffer.from(progressive);
  badRefinement[headerEnd(scans.at(-1)!) - 1] = 0x30;
  const duplicate = Buffer.concat([progressive.subarray(0, scans[1]), progressive.subarray(scans[0], scans[1]), progressive.subarray(scans[1])]);
  const badRestart = readFileSync(new URL("./fixtures/progressive-restart.jpg", import.meta.url));
  const restart = badRestart.findIndex((byte, index) => byte === 255 && badRestart[index + 1] === 0xd0);
  assert.ok(restart > 0);
  badRestart[restart + 1] = 0xd7;
  for (const input of [badRange, badRefinement, duplicate, badRestart, progressive.subarray(0, -2), progressive.subarray(0, headerEnd(scans[3]!) + 2)]) {
    const result = await run(perfectArgs, {}, input);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
  }
});
test("out-of-range progressive refinement coefficients never replace output", async () => {
  const segment = (marker: number, payload: number[]) => [255, marker, (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload];
  const counts = [1, 1, ...new Array<number>(14).fill(0)];
  const input = Uint8Array.from([
    255, 0xd8,
    ...segment(0xdb, [0, ...new Array<number>(64).fill(1)]),
    ...segment(0xc2, [8, 0, 8, 0, 8, 1, 1, 0x11, 0]),
    ...segment(0xc4, [0, 1, ...new Array<number>(15).fill(0), 0, 16, ...counts, 0, 1]),
    ...segment(0xda, [1, 1, 0, 0, 0, 0]), 0x7f,
    ...segment(0xda, [1, 1, 0, 1, 1, 12]), 0x7f,
    ...segment(0xda, [1, 1, 0, 1, 1, 0xcb]), 0xbf,
    255, 0xd9,
  ]);
  const result = await run(perfectArgs, {}, input);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
});
test("changing quantization after a component has started never replaces output", async () => {
  const offset = progressive.indexOf(Buffer.from([255, 0xdb]));
  const length = progressive[offset + 2]! * 256 + progressive[offset + 3]!;
  const quant = Buffer.from(progressive.subarray(offset, offset + 2 + length));
  quant[5] = quant[5]! + 1;
  const input = Buffer.concat([progressive.subarray(0, -2), quant, progressive.subarray(-2)]);
  const result = await run(perfectArgs, {}, input);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.output, new Uint8Array([1, 2, 3]));
});
