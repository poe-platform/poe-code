import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: twelve 16x16 H.264 frames at 4 fps. MOV edits
// select frames 4,5,0,1; disabling advanced edits keeps all twelve at -1s.
const fixture: {
  inputs: Record<string, string>;
  packets: Record<string, string[][]>;
  pixels: Record<string, string>;
} = JSON.parse(readFileSync(new URL("./fixtures/ffmpeg-advanced-editlist.json", import.meta.url), "utf8"));

async function run(options: string[], decode = false, input = "reordered-edits", extraInputs: string[] = [], map = "0:v", limits = {}) {
  const fs = createMemoryFuseFileSystem();
  const output: Uint8Array[] = [];
  let stderr = "", reserved = 0, peak = 0, checks = 0;
  try {
    const bytes = inflateSync(Buffer.from(fixture.inputs[input]!, "base64"));
    await writeFuseFile(fs, "/in.mp4", bytes);
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: ["-v", "error", "-y", "-copyts", ...options, "-i", "/in.mp4", ...extraInputs, "-map", map,
        ...(decode ? ["-fps_mode", "passthrough", "-f", "rawvideo"] : ["-c:v", "copy", "-f", "framecrc"]), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { output.push(chunk.slice()); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(count) {
        reserved += count;
        peak = Math.max(peak, reserved);
        return () => { reserved -= count; };
      } }
    });
    assert.equal(reserved, 0);
    assert.ok(peak > 0);
    assert.ok(checks > 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), bytes);
    return { ...result, stderr, output: Buffer.concat(output) };
  } finally { await fs.destroy(); }
}

function expected(input: string, mode: string, decode: boolean) {
  const edited = input === "reordered-edits" && ["default", "on"].includes(mode);
  return decode ? fixture.pixels[edited ? "edited" : "intra"]
    : fixture.packets[edited ? "edited" : input === "reordered-edits" && mode === "off" ? "shifted" : "intra"];
}
function actual(output: Buffer, decode: boolean) {
  return decode ? createHash("sha256").update(output).digest("hex")
    : output.toString().trim().split("\n").filter(line => !line.startsWith("#"))
      // FFmpeg 8 reports a different final packet duration; compare the reported
      // packet timeline and payload against the recorded FFmpeg 7 reference.
      .map(line => line.split(",").filter((_, index) => index !== 3).map(value => value.trim()));
}

for (const input of ["intra", "reordered-edits"]) {
  for (const [mode, options] of [
    ["default", []], ["off", ["-advanced_editlist", "0"]], ["on", ["-advanced_editlist", "1"]],
    ["ignored", ["-advanced_editlist", "1", "-ignore_editlist", "1"]]
  ] as const) {
    for (const decode of [false, true]) test(`bundled MOV ${input} ${mode} matches recorded ${decode ? "pixels" : "packets"}`, async () => {
      const result = await run([...options], decode, input);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(actual(result.output, decode), expected(input, mode, decode));
    });
  }
}
for (const value of ["false", "no", "off", "true", "yes", "on"]) test(`bundled MOV accepts advanced_editlist=${value}`, async () => {
  const result = await run(["-advanced_editlist", value]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(actual(result.output, false), expected("reordered-edits", ["false", "no", "off"].includes(value) ? "off" : "on", false));
});
for (const value of ["2", "-1", "bogus"]) test(`bundled MOV rejects advanced_editlist=${value}`, async () => {
  const result = await run(["-advanced_editlist", value]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("advanced_editlist"), result.stderr);
});
test("bundled MOV resets edit options for the next input", async () => {
  const result = await run(["-advanced_editlist", "0", "-ignore_editlist", "1"], false, "reordered-edits", ["-i", "/in.mp4"], "1:v");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(actual(result.output, false), expected("reordered-edits", "default", false));
});
test("bundled MOV ignore_editlist overrides disabled advanced edits", async () => {
  const result = await run(["-ignore_editlist", "yes", "-advanced_editlist", "off"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(actual(result.output, false), expected("reordered-edits", "ignored", false));
});
for (const limits of [{ maxInputBytes: 1 }, { maxOutputBytes: 1 }, { maxOperations: 1 }]) {
  test(`bundled MOV edit selection preserves ${Object.keys(limits)[0]}`, async () => {
    const result = await run(["-advanced_editlist", "1"], false, "reordered-edits", [], "0:v", limits);
    assert.notEqual(result.exitCode, 0);
  });
}
for (const gate of ["memory", "cpu"]) {
  test(`bundled MOV edit selection respects parent ${gate} denial`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.mp4", inflateSync(Buffer.from(fixture.inputs["reordered-edits"]!, "base64")));
    const reason = new Error(`MOV ${gate} denied`);
    let reserved = 0, checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-advanced_editlist", "1", "-i", "/in.mp4",
        "-c:v", "copy", "-f", "framecrc", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after budget denial"); } },
      stderr: { async write() {} },
      checkBudget() { if (gate === "cpu" && ++checks > 2) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (gate === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(reserved, 0);
  });
}
