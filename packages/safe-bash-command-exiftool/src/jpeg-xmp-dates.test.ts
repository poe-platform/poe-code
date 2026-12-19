import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { jpegFrameScan } from "../tests/fixtures.js";

// ExifTool 13.59 XMP.pm declares all three properties with dateTimeInfo:
// ConvertXMPDate runs before PrintConv, including under -n.
const dates = ["CreateDate", "ModifyDate", "MetadataDate"];
for (const encoding of ["utf8", "utf16le", "utf16be"] as const) {
  for (const [value, expected] of [
    ["2024-02-29T12:34:56+01:30", "2024:02:29 12:34:56+01:30"],
    ["2024-02-29T12:34:56.123456Z", "2024:02:29 12:34:56.123456Z"],
    ["2024-02-29T12:34:56.120-08:00", "2024:02:29 12:34:56.120-08:00"],
    ["2024-02-29Tbad", "2024-02-29Tbad"],
  ] as const) {
    test(`JPEG XMP ${encoding} normalizes ${value} and preserves raw packets`, async t => {
      // Encode APP1 independently of the implementation, with both XML attributes
      // and elements exercising the shared date conversion.
      const xml = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        + `<r:Description xmlns:m="http://ns.adobe.com/xap/1.0/" m:CreateDate="${value}">`
        + `<m:ModifyDate>${value}</m:ModifyDate><m:MetadataDate>${value}</m:MetadataDate>`
        + '</r:Description></r:RDF></x:xmpmeta>';
      const packet = encoding === "utf8" ? Buffer.from(xml) : Buffer.from("\ufeff" + xml, "utf16le");
      if (encoding === "utf16be") packet.swap16();
      const payload = Buffer.concat([Buffer.from("http://ns.adobe.com/xap/1.0/\0"), packet]);
      const input = Uint8Array.from([255, 216, 255, 225,
        (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, ...jpegFrameScan]);
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/image.jpg", input);
      for (const mode of ["binary", "default", "numeric"] as const) {
        const args = mode === "binary" ? ["-b", "-XMP", "image.jpg"]
          : ["-j", ...(mode === "numeric" ? ["-n"] : []), ...dates.map(name => "-" + name), "image.jpg"];
        const chunks: Uint8Array[] = [];
        let stderr = "";
        const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {},
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const stdout = Buffer.concat(chunks);
        if (mode === "binary") assert.deepEqual(stdout, packet);
        else {
          const record = [{ SourceFile: "image.jpg", ...Object.fromEntries(dates.map(name => [name, expected])) }];
          assert.deepEqual(JSON.parse(stdout.toString()), record, mode);
          assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => input)!), record, "sync " + mode);
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
    });
  }
}
