import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";

// Recorded FFmpeg 7.0.2 stereo PCM16 and framecrc output, including EOF packets.
const { inputs, cases } = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/atempo-cascade.json.gz", import.meta.url))).toString()) as {
  inputs: string[];
  cases: { name: string; args: string[]; input: number; bytes: number; sha256: string }[];
};

for (const fixture of cases) {
  it(`matches native chained tempo output for ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", Buffer.from(inputs[fixture.input]!, "hex"));
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        args: fixture.args, command: "ffmpeg", cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, fixture.bytes);
      assert.equal(createHash("sha256").update(output).digest("hex"), fixture.sha256);
    } finally { await fs.destroy(); }
  });
}
