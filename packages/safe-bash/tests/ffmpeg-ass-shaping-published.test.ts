import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-ass-shaping.json" with { type: "json" };

async function render(args: string[], captions = fixture.captions, frames = 1, options: FfmpegCommandsOptions = {}) {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(fixture.inputBytes * frames);
  let stderr = "";
  let reserved = 0;
  let peak = 0;
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/captions.ass", new TextEncoder().encode(captions));
    const result = await createFfmpegCommand(options).execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(reserved, 0, "runtime memory is released after success or failure");
    assert.ok(peak > 0, "runtime memory must be reserved");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    return { ...result, stderr, output: result.exitCode === 0 ? await readFuseFile(fs, "/out") : undefined };
  } finally { await fs.destroy(); }
}

for (const control of fixture.cases) {
  test(`bundled ${control.args[control.args.indexOf("-vf") + 1]} preserves the pre-cue frame`, async () => {
    const result = await render(control.args);
    assert.equal(result.exitCode, control.exitCode, result.stderr);
    assert.equal(result.output!.length, control.outputBytes);
    assert.equal(createHash("sha256").update(result.output!).digest("hex"), control.sha256);
  });
}

function argsFor(filter: string, frames = "3") {
  const args = [...fixture.cases[0]!.args];
  args[args.indexOf("-vf") + 1] = filter;
  args[args.indexOf("-frames:v") + 1] = frames;
  return args;
}

const visibleCaptions = fixture.captions.replace("0:00:02.00,0:00:03.00", "0:00:01.00,0:00:02.00")
  .replace("HELLO", "AV office");

test("bundled ASS shaping affects visible glyph positioning and defaults to automatic complex shaping", async () => {
  const outputs = new Map<string, Uint8Array>();
  for (const mode of ["", "auto", "simple", "complex", "-1", "0", "1"]) {
    const result = await render(argsFor(`ass=/captions.ass${mode ? `:shaping=${mode}` : ""}`), visibleCaptions, 3);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = result.output!;
    assert.equal(output.length, 3 * fixture.inputBytes);
    assert.ok(output.subarray(0, fixture.inputBytes).every(byte => byte === 0), "pre-cue frame stays black");
    assert.ok(output.subarray(2 * fixture.inputBytes).every(byte => byte === 0), "expired cue stays black");
    const active = output.subarray(fixture.inputBytes, 2 * fixture.inputBytes);
    assert.ok(active.some(byte => byte > 0), "the active cue must contain visible glyphs");
    outputs.set(mode, active);
  }
  for (const mode of ["", "auto", "-1", "1"]) assert.deepEqual(outputs.get(mode), outputs.get("complex"), mode);
  assert.deepEqual(outputs.get("0"), outputs.get("simple"));
  assert.notDeepEqual(outputs.get("simple"), outputs.get("complex"), "complex positioning must affect the visible cue");
});

test("bundled ASS rejects invalid shaping modes", async () => {
  for (const mode of ["bogus", "-2", "2", ""]) {
    const result = await render(argsFor(`ass=/captions.ass:shaping=${mode}`, "1"));
    assert.notEqual(result.exitCode, 0, mode);
    assert.ok(result.stderr.includes("shaping"), result.stderr);
  }
});

test("bundled ASS shaping retains the output byte limit", async () => {
  const result = await render(argsFor("ass=/captions.ass:shaping=complex"), visibleCaptions, 3,
    { limits: { maxFileBytes: fixture.inputBytes } });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("file write limit exceeded"), result.stderr);
});
