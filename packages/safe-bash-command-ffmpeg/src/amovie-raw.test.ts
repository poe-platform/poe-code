import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./amovie-raw-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; files: Record<string, string> };
  reference: { hex: string };
}[];
for (const { case: sample, reference } of fixtures) {
  it(`amovie matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")],
      ...Object.entries(sample.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")] as const)]);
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

for (const limits of [{ maxFrames: 1 }, { maxInputBytes: 2000 }, { maxMemoryBytes: 3000 }]) {
  it(`amovie retains resource limits: ${JSON.stringify(limits)}`, async () => {
    const sample = fixtures.at(-1)!.case;
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")],
      ...Object.entries(sample.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")] as const)]);
    const result = await executeWithFiles(createFfmpegCommand({ limits }), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.equal(files.has("/out"), false);
  });
}
