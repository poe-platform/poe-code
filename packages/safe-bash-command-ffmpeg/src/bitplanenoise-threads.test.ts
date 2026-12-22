import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/bitplanenoise-threads.json" with { type: "json" };

async function run(args: string[]) {
  const fs = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex") });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, fs);
  return { ...result, stderr, output: fs.existsSync("/out") ? fs.readFileSync("/out") as Buffer : undefined };
}

for (const { name, args } of fixture.cases) {
  it(`matches recorded pixels and frame metadata for ${name}`, async () => {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output?.toString("hex"), fixture.expectedHex);
    let frame = -1;
    const records: [number, string][] = [];
    for (const line of result.stderr.split("\n")) {
      if (line.includes("frame:")) frame = Number.parseInt(line.split("frame:")[1]!, 10);
      const tag = "lavfi.bitplanenoise.0.3=";
      if (line.includes(tag)) records.push([frame, line.slice(line.indexOf(tag)).trim()]);
    }
    assert.deepEqual(records, fixture.records);
  });
}

for (const filter of ["3:1:threads=1", "bitplane=3:filter=1:threads=0", "threads=2147483647:bitplane=3:filter=1"]) {
  it(`preserves pixels for bitplanenoise=${filter}`, async () => {
    const args = fixture.cases[0]!.args.map(arg => arg.startsWith("bitplanenoise=")
      ? `bitplanenoise=${filter}` : arg);
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output?.toString("hex"), fixture.expectedHex);
  });
}

for (const option of ["threads=-1", "threads=2147483648", "threads=nope", "threads=", "threads=1:unknown=1"]) {
  it(`rejects bitplanenoise ${option} without creating output`, async () => {
    const args = fixture.cases[0]!.args.map(arg => arg.startsWith("bitplanenoise=")
      ? `bitplanenoise=bitplane=3:filter=1:${option}` : arg);
    const result = await run(args);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("bitplanenoise"), result.stderr);
    assert.equal(result.output, undefined);
  });
}
