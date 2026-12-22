import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/monitor-mode.json.gz", import.meta.url))).toString()) as {
  inputs: Record<string, string>;
  cases: { name: string; filter: string; args: string[]; width: number; height: number; opacity: number; expectedFrames: number; sha256: string }[];
};
for (const entry of fixture.cases) {
  it(`renders native monitor display modes: ${entry.name}`, async () => {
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

it("charges output bytes for repeated frames before writing them", async () => {
  const entry = fixture.cases[0]!;
  const frameBytes = entry.width * entry.height * 4;
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputs[entry.filter]!, "hex") });
  let written = 0, stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: frameBytes } }), {
    args: [...entry.args.slice(0, -1), "pipe:1"], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write(bytes: Uint8Array) { written += bytes.length; } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.notEqual(result.exitCode, 0);
  assert.match(stderr, /maxOutputBytes/);
  assert.equal(written, frameBytes);
});

it("stops writing repeated frames when the output consumer cancels", async () => {
  const entry = fixture.cases[0]!;
  const volume = Volume.fromJSON({ "/in": Buffer.from(fixture.inputs[entry.filter]!, "hex") });
  const controller = new AbortController();
  let writes = 0;
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    args: [...entry.args.slice(0, -1), "pipe:1"], cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() { writes++; controller.abort(); } },
    stderr: { async write() {} }
  } as never, volume), error => error === controller.signal.reason);
  assert.equal(writes, 1);
});
