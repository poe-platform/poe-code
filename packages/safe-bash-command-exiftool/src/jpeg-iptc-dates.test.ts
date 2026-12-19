import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

// ExifTool 13.59: IPTC.pm applies Exif.pm ExifDate/ExifTime as ValueConv,
// so separators and timezone offsets survive -n and per-tag # selectors.
const dates = [[30, "ReleaseDate"], [37, "ExpirationDate"], [47, "ReferenceDate"],
  [55, "DateCreated"], [62, "DigitalCreationDate"]] as const;
const times = [[35, "ReleaseTime"], [38, "ExpirationTime"], [60, "TimeCreated"],
  [63, "DigitalCreationTime"]] as const;

function jpeg(date: string, time: string): Uint8Array {
  const fields: [number, string][] = [
    ...dates.map(([id]): [number, string] => [id, date]),
    ...times.map(([id]): [number, string] => [id, time]),
    [47, "20000101"], [105, "Calendar"], [25, "20240229"], [25, "123456+0130"],
  ];
  // Independently encode IIM datasets and an even-padded Photoshop APP13 resource.
  // Alternate normal and extended IIM lengths.
  const iim = fields.flatMap(([id, value], index) => {
    const bytes = new TextEncoder().encode(value);
    return [28, 2, id, ...(index % 2 ? [128, 1, bytes.length] : [0, bytes.length]), ...bytes];
  });
  const payload = [...new TextEncoder().encode("Photoshop 3.0\0"),
    56, 66, 73, 77, 4, 4, 0, 0,
    0, 0, iim.length >>> 8, iim.length & 255, ...iim, ...(iim.length % 2 ? [0] : [])];
  return Uint8Array.from([255, 216, 255, 237,
    (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, 255, 217]);
}

for (const fixture of [
  { date: "20240229", time: "123456+0130", expectedDate: "2024:02:29", expectedTime: "12:34:56+01:30" },
  { date: "19991231", time: "000001-0800", expectedDate: "1999:12:31", expectedTime: "00:00:01-08:00" },
  { date: "2024:02:29", time: "123456", expectedDate: "2024:02:29", expectedTime: "12:34:56" },
  { date: "2024-02-29\0", time: "12 34 56+0000\0", expectedDate: "2024:02:29", expectedTime: "12:34:56+00:00" },
  { date: "unknown", time: "unknown", expectedDate: "unknown", expectedTime: "unknown" },
]) {
  test(`IPTC dates and times normalize ${JSON.stringify(fixture)} without modifying other metadata`, async () => {
    const input = jpeg(fixture.date, fixture.time), original = input.slice();
    const expected = {
      ...Object.fromEntries(dates.map(([, name]) => [name, fixture.expectedDate])),
      ...Object.fromEntries(times.map(([, name]) => [name, fixture.expectedTime])),
      ReferenceDate: [fixture.expectedDate, "2000:01:01"],
      Headline: "Calendar", Keywords: ["20240229", "123456+0130"],
    };
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/image.jpg", input);
      for (const numeric of [false, true]) {
        const args = ["-j", ...(numeric ? ["-n"] : []), ...Object.keys(expected).map(name => "-" + name), "image.jpg"];
        assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => input)!),
          [{ SourceFile: "image.jpg", ...expected }]);
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "image.jpg", ...expected }]);
      }
      assert.equal(evalSyncExiftool(undefined, ["-s3", "-ReleaseDate#", "-ReleaseTime#", "image.jpg"], () => input),
        fixture.expectedDate + "\n" + fixture.expectedTime + "\n");
      assert.deepEqual(await readFuseFile(fs, "/image.jpg"), original);
      assert.deepEqual(input, original);
    } finally { await fs.destroy(); }
  });
}
