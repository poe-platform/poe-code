import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/hilbert-windows.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 PCM16 at 33/65/129 taps, 11/16 samples per packet.
// Checksum rows were calculated independently from the recorded PCM bytes.
for (const { name, args, hex, framecrc } of reference.cases) for (const format of ["s16le", "framecrc"]) {
  it(`matches ${name} as ${format}`, async () => {
    const volume = Volume.fromJSON({});
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: reference.limits }), {
      args: args.map(arg => arg === "s16le" ? format : arg), cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
    const output = volume.readFileSync("/out") as Buffer;
    if (format === "s16le") assert.deepEqual(output, Buffer.from(hex, "hex"));
    else {
      const rows = output.toString().split("\n").filter(line => line && !line.startsWith("#"))
        .map(line => line.split(",").map(field => field.trim()));
      assert.deepEqual(rows, framecrc.map(row => row.split(", ")));
      assert.ok(output.toString().includes(`#tb 0: 1/${args[6]!.split("sample_rate=")[1]!.split(":")[0]}`));
    }
  });
}
