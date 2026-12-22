import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";
import fixture from "./fixtures/estdif-mcost.json" with { type: "json" };

it("weights the middle sample when ranking estdif slopes", async t => {
  const outputs: Uint8Array[] = [];
  for (const { args, frameSha256 } of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0;
    const result = await createFfmpegCommand({ limits: { maxCpuMs: 1000, maxMemoryBytes: 4194304 } }).execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    const frameBytes = fixture.width * fixture.height;
    assert.equal(output.length, frameSha256.length * frameBytes);
    // Two single-thread FFmpeg 7.0.2 recordings agree on every frame digest.
    for (const [index, expected] of frameSha256.entries()) {
      assert.equal(createHash("sha256").update(output.subarray(index * frameBytes, (index + 1) * frameBytes)).digest("hex"), expected, `frame ${index}`);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 688);
});
