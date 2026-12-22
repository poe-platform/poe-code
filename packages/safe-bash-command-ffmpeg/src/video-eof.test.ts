import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 archived runs agree on status and diagnostic, but have
// different partial output lengths. Never rerun these graphs natively.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/video-eof.json.gz", import.meta.url))).toString()) as {
  inputHex: string; limits: FfmpegLimits; args: string[]; exitCode: number; diagnostic: string;
};

for (const format of ["rawvideo", "null-empty-framecrc"]) {
  it(`reports encoder EOF for an empty repeated segment output: ${format}`, async () => {
    const args = [...fixture.args];
    if (format === "null-empty-framecrc") {
      let output = 0;
      for (let index = args.indexOf("-filter_complex"); index < args.length; index++) {
        if (args[index] === "-f") args[index + 1] = output++ % 2 === 0 ? "null" : "framecrc";
      }
    }
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
    let stderr = "";
    let retained = 0;
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
      command: "ffmpeg", args, cwd: "/", env: {},
      signal: new AbortController().signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, fixture.exitCode, stderr);
    assert.ok(stderr.includes(fixture.diagnostic), stderr);
    assert.equal(retained, 0);
  });
}

it("initializes the leading empty output and lets nullsink consume the later empty pad", async () => {
  const args = [...fixture.args];
  const graphIndex = args.indexOf("-filter_complex") + 1;
  args[graphIndex] += ";[s2]nullsink";
  const emptyMap = args.indexOf("[s2]") - 1;
  args.splice(emptyMap, args.indexOf("/out3") + 1 - emptyMap);
  const input = Buffer.from(fixture.inputHex, "hex");
  const files = new Map<string, Uint8Array>([["/in", input]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
    command: "ffmpeg", args, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(files.get("/out")?.length, 0);
  assert.deepEqual(Buffer.from(files.get("/out2")!), input.subarray(0, 2 * 32 * 24));
  assert.deepEqual(Buffer.from(files.get("/out4")!), input.subarray(2 * 32 * 24));
});

it("preserves cancellation while reporting encoder EOF and releases reservations", async () => {
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(fixture.inputHex, "hex")]]);
  const controller = new AbortController();
  const reason = new Error("stop encoder EOF diagnostic");
  let retained = 0;
  await assert.rejects(executeWithFiles(createFfmpegCommand({ limits: fixture.limits }), {
    command: "ffmpeg", args: fixture.args, cwd: "/", env: {},
    signal: controller.signal, stdin: (async function* () {})(),
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } },
    stdout: { async write() {} },
    stderr: { async write(bytes) {
      if (new TextDecoder().decode(bytes).includes(fixture.diagnostic)) controller.abort(reason);
    } }
  }, files), error => error === reason);
  assert.equal(retained, 0);
});
