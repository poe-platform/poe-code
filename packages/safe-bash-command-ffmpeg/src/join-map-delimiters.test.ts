import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixtures from "./join-map-delimiters.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 WASM results: 3- and 31-sample mono PCM16 inputs.
// FFmpeg 7.0.2's parse_maps also stops after a single terminal delimiter.
async function run(map: string, fixture = fixtures[0]!, sampleRate = 8000) {
  const volume = Volume.fromJSON({
    "/in": Buffer.from(fixture.input, "hex"),
    "/b": Buffer.from(fixture.second, "hex"),
    "/out": "KEEP"
  });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y",
      "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", "/in",
      "-f", "s16le", "-ar", String(sampleRate), "-ac", "1", "-i", "/b",
      "-filter_complex", `[0:a][1:a]join=inputs=2:channel_layout=stereo:map=${map}[out]`,
      "-map", "[out]", "-f", "s16le", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.equal((volume.readFileSync("/in") as Buffer).toString("hex"), fixture.input);
  assert.equal((volume.readFileSync("/b") as Buffer).toString("hex"), fixture.second);
  return { result, stderr, bytes: volume.readFileSync("/out") as Buffer };
}

for (const fixture of fixtures) {
  for (const sampleRate of [8000, 16000]) {
    for (const [map, expected] of [
      ["0.0-FL|1.0-FR", fixture.normal],
      ["0.FC-FL|1.FC-FR", fixture.normal],
      ["0.0-FL", fixture.normal],
      ["1.0-FL|0.0-FR", fixture.swapped]
    ] as const) {
      for (const suffix of ["", "|", "||"]) {
        it(`join map ${map}${suffix} at ${sampleRate} Hz, ${fixture.input.length / 4} samples`, async () => {
          const { result, stderr, bytes } = await run(map + suffix, fixture, sampleRate);
          if (suffix === "||") {
            assert.notEqual(result.exitCode, 0);
            assert.ok(stderr.includes("join: invalid channel map"), stderr);
            assert.equal(bytes.toString(), "KEEP");
          } else {
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(bytes.toString("hex"), expected);
          }
        });
      }
    }
  }
}

for (const map of ["|", "||", "|0.0-FL|1.0-FR", "0.0-FL||1.0-FR", "0.0-FL||1.0-FR|"]) {
  it(`rejects empty leading or interior join map entries: ${map}`, async () => {
    const { result, stderr, bytes } = await run(map);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("join: invalid channel map"), stderr);
    assert.equal(bytes.toString(), "KEEP");
  });
}
