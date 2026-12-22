import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete FFmpeg 7.0.2 recordings for one 16x12 YUV444P frame, with and
// without the green reference marks and names at the default opacity.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vectorscope-graticule.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { args: string[]; expectedHex: string }[];
};
const input = Buffer.from(fixture.inputHex, "hex");

for (const option of ["graticule", "g"]) {
  test(`bundled vectorscope draws the recorded green graticule with ${option}`, async () => {
    const outputs: Buffer[] = [];
    for (const { args, expectedHex } of fixture.cases) {
      const fs = createMemoryFuseFileSystem();
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: args.map(arg => arg.replace("graticule=", `${option}=`)),
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, 256 * 256 * 3);
        assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1, "rendering must consult the caller budget");
        assert.ok(peak >= 512 * 1024 * 1024, "reserve the WASM heap containing the plot");
        assert.equal(reserved, 0);
        outputs.push(output);
      } finally { await fs.destroy(); }
    }
    const [base, green] = outputs as [Buffer, Buffer];
    assert.equal(green.filter((value, index) => value !== base[index]).length, 1152);
    let positions = 0;
    for (let pixel = 0; pixel < 65536; pixel++) {
      if (green[pixel] === base[pixel]) continue;
      assert.deepEqual([base[pixel], base[65536 + pixel], base[131072 + pixel]], [0, 128, 128]);
      assert.deepEqual([green[pixel], green[65536 + pixel], green[131072 + pixel]], [96, 32, 32]);
      positions++;
    }
    assert.equal(positions, 384);
  });
}

for (const budget of ["memory", "cpu"]) {
  test(`bundled green vectorscope honors ${budget} refusal and releases memory`, async () => {
    const fs = createMemoryFuseFileSystem();
    const reason = new Error(`${budget} budget refused`);
    let reserved = 0, writes = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: [...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stderr: { async write() {} },
        stdout: { async write(bytes) { assert.ok(bytes.length > 0); writes++; } },
        checkBudget() { if (budget === "cpu" && writes) throw reason; },
        memoryBudget: { reserve(bytes) {
          if (budget === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      })), error => error === reason);
      assert.equal(writes, budget === "memory" ? 0 : 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
