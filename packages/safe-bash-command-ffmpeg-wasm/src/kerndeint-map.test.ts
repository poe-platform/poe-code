import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/kerndeint-map.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { operation: string; args: string[]; options: { order: number }; outputHex: string }[];
};

for (const { operation, args, options, outputHex } of fixture.cases) {
  it(`matches recorded YUV420P kerndeint ${operation} samples, fields and timing`, async () => {
    const input = Buffer.from(fixture.inputHex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({ fs,
        command: "ffmpeg", args, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(outputHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(output.length, 4 * 1536);
      assert.ok(stderr.includes("config in time_base: 1/4, frame_rate: 4/1"), stderr);
      const info = stderr.split("\n").filter(line => line.includes("pts_time:"));
      assert.equal(info.length, 4, stderr);
      for (let n = 0; n < 4; n++) {
        const fields = info[n]!.split(" ").filter(Boolean);
        assert.ok(fields.includes(`pts_time:${n / 4}`), info[n]);
        assert.equal(fields[fields.indexOf("duration:") + 1], "1", info[n]);
        assert.ok(fields.includes("duration_time:0.25"), info[n]);
        assert.ok(info[n]!.includes("i:P"), info[n]);
        let offset = n * 1536;
        for (const size of [32, 16, 16]) {
          for (let y = 0; y < size; y++) {
            if (y % 2 !== options.order || y < 4 || y >= size - 4) {
              const sourceY = y % 2 !== options.order ? y : y + 1 - 2 * options.order;
              assert.deepEqual(output.subarray(offset + y * size, offset + (y + 1) * size),
                input.subarray(offset + sourceY * size, offset + (sourceY + 1) * size));
            }
          }
          offset += size * size;
        }
      }
    } finally { await fs.destroy(); }
  });
}
