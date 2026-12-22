import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/monitor-flags.json.gz", import.meta.url))).toString()) as {
  inputs: Record<string, string>;
  cases: { name: string; filter: string; args: string[]; width: number; height: number; opacity: number; expectedFrames: number; sha256: string }[];
};
for (const entry of fixture.cases) {
  it(`renders native monitor statistics: ${entry.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputs[entry.filter]!, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args: entry.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, entry.width * entry.height * 4 * entry.expectedFrames);
    assert.equal(createHash("sha256").update(output).digest("hex"), entry.sha256);
    for (let offset = 3; offset < output.length; offset += 4) assert.equal(output[offset], Math.trunc(255 * entry.opacity));
  });
}
