import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles, observeFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./amovie-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; files: Record<string, string> };
  reference: { hex: string };
}[];

for (const { case: sample, reference } of fixtures) {
  it(`amovie matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
    const files = new Map(Object.entries({ "/in": sample.inputHex, ...sample.files })
      .map(([path, hex]) => [path, Buffer.from(hex, "hex") as Uint8Array]));
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand(), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString("hex"), reference.hex);
  });
}

for (const scenario of [
  { name: "combined source bytes", limits: { maxInputBytes: 1000 } },
  { name: "retained memory", limits: { maxMemoryBytes: 1 } },
  { name: "decoded packets", limits: { maxFrames: 0 } },
  { name: "sample cap", limits: { maxSamplesPerTrack: 0 } },
  { name: "cancel source read", cancel: true },
  ...["-1", "1.5", "", "2147483648", "no"].map(threads => ({ name: `invalid threads ${threads}`, threads })),
  { name: "missing named WAV", missing: true }
]) {
  it(`amovie rejects ${scenario.name} without output`, async () => {
    const sample = fixtures[0]!.case;
    const files = new Map<string, Uint8Array>(Object.entries({ "/in": sample.inputHex, ...sample.files })
      .map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
    if ("missing" in scenario) files.delete("/clip.wav");
    const args = [...sample.args];
    if ("threads" in scenario) args[args.indexOf("-filter_complex") + 1] = `amovie=filename=/clip.wav:dec_threads=${scenario.threads}[a]`;
    const controller = new AbortController();
    let stderr = "";
    const pending = executeWithFiles(createFfmpegCommand({ limits: "limits" in scenario ? scenario.limits : undefined }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files, memory => observeFiles(memory, { read(path, bytes) {
      if ("cancel" in scenario && path === "/clip.wav") controller.abort();
      return bytes;
    } }));
    if ("cancel" in scenario) {
      await assert.rejects(pending, { name: "AbortError" });
      assert.equal(controller.signal.aborted, true);
    } else {
      assert.notEqual((await pending).exitCode, 0, stderr);
    }
    assert.equal(files.has("/out"), false);
    if ("threads" in scenario) assert.ok(stderr.includes("invalid dec_threads"), stderr);
  });
}
