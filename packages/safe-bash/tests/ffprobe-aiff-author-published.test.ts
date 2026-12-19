import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffprobeCommands } from "../src/commands/ffprobe/index.js";

// Independent 8 kHz mono PCM16 fixtures. AIFF AUTH maps to author;
// WAV INFO/IART maps to artist. Odd chunks include their required padding.
const aiffHeader = Buffer.from("464f524d0000000041494646", "hex");
const junk = Buffer.from("4a554e4b000000017f00", "hex");
const aiffTags = Buffer.from("4e414d450000000a4f6464207469746c65214155544800000005417564697400", "hex");
const comm = Buffer.from("434f4d4d000000120001000000050010400bfa00000000000000", "hex");
const sound = Buffer.from("53534e44000000120000000000000000000bff2b0bb80001fff7", "hex");
const wav = Buffer.from("524946460000000057415645666d74201000000001000100401f0000803e0000020010004c49535426000000494e464f494e414d0b0000004f6464207469746c652100004941525406000000417564697400646174610a0000000b002bffb80b0100f7ff", "hex");

for (const placement of ["before", "after", "wav"] as const) {
  test(`bundled ffprobe preserves container author/artist tags with ${placement} metadata`, async () => {
    const bytes = placement === "wav" ? Buffer.from(wav) : Buffer.concat([
      aiffHeader, junk, comm, ...(placement === "before" ? [aiffTags, sound] : [sound, aiffTags])
    ]);
    const format = placement === "wav" ? "wav" : "aiff";
    if (format === "wav") bytes.writeUInt32LE(bytes.length - 8, 4);
    else bytes.writeUInt32BE(bytes.length - 8, 4);
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" }).use(ffprobeCommands());
    try {
      // The extension deliberately disagrees with AIFF content.
      await writeFuseFile(fs, "/in.wav", bytes);
      for (const explicit of [false, true]) {
        const result = await shell.exec(`ffprobe -v error ${explicit ? `-f ${format}` : ""} -show_streams -show_format -of json /in.wav`);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        const report = JSON.parse(result.stdout);
        assert.deepEqual(report.format.tags, {
          title: "Odd title!", [format === "wav" ? "artist" : "author"]: "Audit"
        });
        assert.equal(report.format.format_name, format);
        assert.equal(report.streams[0].sample_rate, "8000");
        assert.equal(report.streams[0].channels, 1);
      }
    } finally {
      await shell.dispose();
      await fs.destroy();
    }
  });
}
