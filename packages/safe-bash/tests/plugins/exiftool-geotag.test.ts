import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";
import fixture from "../fixtures/exiftool-jpeg-writes.json" with { type: "json" };

test("bundled ExifTool interpolates GPX coordinates directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const input = new Uint8Array(Buffer.from(fixture.input, "hex"));
  await writeFuseFile(fs, "/track.gpx", new TextEncoder().encode('<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="10" lon="20"><ele>120</ele><time>2024-01-31T23:29:00Z</time></trkpt><trkpt lat="12" lon="24"><ele>140</ele><time>2024-01-31T23:31:00Z</time></trkpt></trkseg></trk></gpx>'));
  for (const substitution of [false, true]) {
    const file = substitution ? "/substitution.jpg" : "/direct.jpg";
    await writeFuseFile(fs, file, input);
    const command = `exiftool -geotag /track.gpx '-geotime=2024:01:31 23:30:00Z' ${file}`;
    const result = await shell.exec(substitution ? `result=$(${command}); printf '%s\n' "$result"` : command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files updated\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, file + "_original"), input);
    const read = await shell.exec(`exiftool -n -j -GPSLatitude -GPSLongitude -GPSAltitude ${file}`);
    assert.equal(read.exitCode, 0, read.stderr);
    assert.deepEqual(JSON.parse(read.stdout), [{ SourceFile: file, GPSLatitude: 11, GPSLongitude: 22, GPSAltitude: 130 }]);
  }
});
