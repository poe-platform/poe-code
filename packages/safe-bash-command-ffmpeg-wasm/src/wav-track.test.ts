import assert from "node:assert/strict";
import { before, it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// Recorded @ffmpeg/core 0.12.10 output, plus an unknown INFO tag.
const cases = [
  { name: "IPRT", track: "03/12", bytes: Buffer.from("524946468e00000057415645666d74201000000001000100401f0000803e0000020010004c49535422000000494e464f495052540600000030332f3132005a5a5a5a08000000756e6b6e6f776e006461746140000000000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f", "hex") },
  { name: "ITRK", track: "003", bytes: Buffer.from("524946468c00000057415645666d74201000000001000100401f0000803e0000020010004c49535420000000494e464f4954524b04000000303033005a5a5a5a08000000756e6b6e6f776e006461746140000000000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f", "hex") },
  { name: "IPRT-ITRK", track: "02", bytes: Buffer.from("524946469800000057415645666d74201000000001000100401f0000803e0000020010004c4953542c000000494e464f4950525403000000303100004954524b03000000303200005a5a5a5a08000000756e6b6e6f776e006461746140000000000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f", "hex") },
  { name: "ITRK-IPRT", track: "02", bytes: Buffer.from("524946469800000057415645666d74201000000001000100401f0000803e0000020010004c4953542c000000494e464f4954524b03000000303100004950525403000000303200005a5a5a5a08000000756e6b6e6f776e006461746140000000000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f", "hex") }
];

for (const { name, track, bytes } of cases) for (const target of ["/a.wav", "-"]) for (const explicit of [false, true]) {
  it(`normalizes WAV track ${name}: ${target}, forced=${explicit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      if (target !== "-") await writeFuseFile(fs, target, bytes);
      for (const command of [createFfprobeCommand(), createFfmpegCommand()]) {
        let output = "", diagnostic = "";
        const args = ["-v", "error", ...(explicit ? ["-f", "wav"] : []),
          ...(command.name === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", target]
            : ["-i", target, "-f", "ffmetadata", "-"])];
        const result = await command.execute({ command: command.name, args, cwd: "/", env: {}, fs,
          signal: AbortSignal.timeout(10000),
          stdin: (async function* () {
            if (target === "-") for (let offset = 0; offset < bytes.length; offset += 13) yield bytes.subarray(offset, offset + 13);
          })(),
          stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
        });
        assert.equal(result.exitCode, 0, diagnostic);
        if (command.name === "ffprobe") {
          assert.equal(output.split('"track"').length, 2, "one track entry only");
          assert.deepEqual(JSON.parse(output).format.tags, { track, ZZZZ: "unknown" });
        } else {
          const [header, ...lines] = output.trim().split("\n");
          assert.equal(header, ";FFMETADATA1");
          assert.equal(lines.filter(line => line.startsWith("track=")).length, 1);
          const { encoder, ...tags } = Object.fromEntries(lines.map(line => line.split("=")));
          assert.ok(encoder);
          assert.deepEqual(tags, { track, ZZZZ: "unknown" });
        }
      }
    } finally { await fs.destroy(); }
  });
}

for (const target of ["/a.wav", "-"]) it(`preserves WAV input limits: ${target}`, async () => {
  const { bytes } = cases[0]!;
  const fs = createMemoryFuseFileSystem();
  try {
    if (target !== "-") await writeFuseFile(fs, target, bytes);
    for (const command of [createFfprobeCommand, createFfmpegCommand]) {
      let diagnostic = "";
      const instance = command({ limits: { maxInputBytes: bytes.length - 1 } });
      const args = instance.name === "ffprobe" ? ["-show_entries", "format_tags", "-of", "json", target]
        : ["-v", "error", "-i", target, "-f", "ffmetadata", "-"];
      const result = await instance.execute({ command: instance.name, args, cwd: "/", env: {}, fs,
        signal: AbortSignal.timeout(10000),
        stdin: (async function* () { if (target === "-") yield bytes; })(),
        stdout: { async write() {} },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(diagnostic.includes("input limit exceeded"), diagnostic);
    }
  } finally { await fs.destroy(); }
});
