import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import recorded from "./fixtures/ffmpeg-afir-partitions.json" with { type: "json" };

async function run(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    const files = { "/in": recorded.inputHex, ...recorded.files };
    for (const [path, hex] of Object.entries(files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.ok(checks > 1);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    for (const [path, hex] of Object.entries(files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
    }
    return { output: Buffer.from(await readFuseFile(fs, "/out")), stderr };
  } finally { await fs.destroy(); }
}

// Recorded FFmpeg 7.0.2: 65 stereo taps span multiple 8/16/32-sample partitions.
// Compare every float, including partition boundaries and the final partial block.
for (const { option, args, outputHex } of recorded.cases) {
  test(`bundled afir preserves long impulse tails with ${option}`, async () => {
    const { output, stderr } = await run(args);
    assert.equal(stderr, "");
    assert.equal(output.length, 513 * 2 * 4);
    const expected = Buffer.from(outputHex, "hex");
    assert.equal(output.length, expected.length);
    for (let offset = 0; offset < output.length; offset += 4) {
      const actual = output.readFloatLE(offset), reference = expected.readFloatLE(offset);
      assert.ok(Math.abs(actual - reference) <= 2e-7,
        `${option}: frame ${Math.floor(offset / 8)}, channel ${offset / 4 % 2}: ${actual} != ${reference}`);
    }

    // The native configurations differ by less than the output tolerance, so
    // inspect actual partition dimensions and negotiated precision independently.
    const diagnosticArgs = [...args];
    diagnosticArgs[diagnosticArgs.indexOf("-v") + 1] = "debug";
    const diagnostic = await run(diagnosticArgs);
    assert.deepEqual(diagnostic.output, output);
    const lines = diagnostic.stderr.split("\n");
    const partitions = lines.filter(line => line.includes("partition size: "))
      .map(line => Number(line.slice(line.lastIndexOf(": ") + 2)));
    assert.deepEqual([...new Set(partitions)], option === "minp" ? [16, 32]
      : option === "maxp" ? [8, 16] : [8, 16, 32]);
    assert.ok(lines.some(line => line.includes("nb_taps: 65")), diagnostic.stderr);
    const precision = option === "precision" ? "dblp" : "fltp";
    assert.ok(lines.some(line => line.includes(`fmt:${precision} r:8000Hz -> ch:2 chl:stereo fmt:flt`)),
      diagnostic.stderr);
  });
}
