import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output-budget";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2 recordings, independently checked against a cubic model.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/curves-plot.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string> }; expectedHex: string; plot: string;
}[];

async function run(fixture: typeof cases[number], limits: FfmpegLimits = {}, rejectFileOutput = false) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP", "/plot": "KEEP PLOT" });
  let stderr = "", plots = 0;
  const registerCleanup = () => {};
  if (rejectFileOutput) bindFileOutputBudget({ registerCleanup }, () => ({
    async write(bytes) {
      assert.equal(new TextDecoder().decode(bytes), fixture.plot);
      throw new Error("plot filesystem output budget exceeded");
    }
  }));
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    registerCleanup, command: "ffmpeg", args: fixture.case.args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume, memory => observeFiles(memory, { create(path) { if (path === "/plot") plots++; } }));
  for (const [path, bytes] of Object.entries(files)) assert.deepEqual(volume.readFileSync(path), bytes);
  return { result, stderr, plots, bytes: volume.readFileSync("/out") as Buffer, plot: volume.readFileSync("/plot", "utf8") };
}

for (const fixture of cases) it(`matches recorded video and exact Gnuplot text for ${fixture.case.name}`, async () => {
  const output = await run(fixture);
  assert.equal(output.result.exitCode, 0, output.stderr);
  assert.equal(output.bytes.toString("hex"), fixture.expectedHex);
  assert.equal(output.plot, fixture.plot);
  assert.equal(output.plots, 1);
});

it("rejects plot output and memory limits before replacing either destination", async () => {
  for (const limits of [{ maxOutputBytes: cases[0]!.plot.length - 1 }, { maxMemoryBytes: 4096 }]) {
    const output = await run(cases[0]!, limits);
    assert.notEqual(output.result.exitCode, 0);
    assert.ok(output.stderr.includes(Object.keys(limits)[0]!), output.stderr);
    assert.equal(output.bytes.toString(), "KEEP");
    assert.equal(output.plot, "KEEP PLOT");
    assert.equal(output.plots, 0);
  }
});

it("admits plot bytes through the invocation filesystem output budget before opening the file", async () => {
  const output = await run(cases[0]!, {}, true);
  assert.notEqual(output.result.exitCode, 0);
  assert.ok(output.stderr.includes("plot filesystem output budget exceeded"), output.stderr);
  assert.equal(output.plots, 0);
  assert.equal(output.plot, "KEEP PLOT");
  assert.equal(output.bytes.toString(), "KEEP");
});
