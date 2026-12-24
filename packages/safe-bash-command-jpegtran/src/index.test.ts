import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createJpegtranCommand, type JpegtranCommandsOptions } from "./index.js";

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
