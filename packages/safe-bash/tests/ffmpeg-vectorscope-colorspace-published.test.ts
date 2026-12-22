import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete FFmpeg 7.0.2 recordings: BT.601 and BT.709 green targets and labels.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vectorscope-colorspace.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { args: string[]; expectedHex: string }[];
};

for (const option of ["colorspace", "c"]) {
  test(`bundled vectorscope positions YUV graticules using ${option}`, async () => {
    const outputs: Buffer[] = [];
    const input = Buffer.from(fixture.inputHex, "hex");
    for (const { args, expectedHex } of fixture.cases) {
      const fs = createMemoryFuseFileSystem();
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: args.map(arg => arg.replace("colorspace=", `${option}=`)),
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) {
            assert.ok(checks > 0, "consult the caller budget before reserving memory");
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, 256 * 256 * 3);
        assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1, "keep consulting the caller CPU budget");
        assert.ok(peak >= 512 * 1024 * 1024, "account for the WASM heap containing the plot");
        assert.equal(reserved, 0, "release runtime and plot memory");
        outputs.push(output);
      } finally { await fs.destroy(); }
    }
    const [base, variant] = outputs as [Buffer, Buffer];
    assert.equal(base.filter((value, i) => value !== variant[i]).length, 2166);
    assert.equal(base.subarray(0, 65536).filter((value, i) => value === 96 && variant[i] === 0).length, 361);
    assert.equal(base.subarray(0, 65536).filter((value, i) => value === 0 && variant[i] === 96).length, 361);
  });
}
