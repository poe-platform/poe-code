import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

// JSON uses ExifTool 13.59 lexical scalar conversion even for IPTC string datasets.
const fields = [[5, "ObjectName"], [80, "By-line"], [105, "Headline"], [120, "Caption-Abstract"]] as const;

function jpeg(value: string): Uint8Array {
  const text = new TextEncoder().encode(value);
  // Independently encode the numeric record version and Photoshop APP13 data.
  const iim = [28, 2, 0, 0, 2, 0, 4,
    ...fields.flatMap(([id]) => [28, 2, id, 0, text.length, ...text])];
  const payload = [...new TextEncoder().encode("Photoshop 3.0\0"),
    56, 66, 73, 77, 4, 4, 0, 0, 0, 0, iim.length >>> 8, iim.length & 255,
    ...iim, ...(iim.length % 2 ? [0] : [])];
  return Uint8Array.from([255, 216, 255, 237,
    (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, 255, 217]);
}

for (const [value, scalar] of [["123", 123], ["true", true], ["false", false], ["null", "null"], ["News caption", "News caption"]] as const) {
  const input = jpeg(value);
  const args = ["-j", ...fields.map(([, name]) => "-" + name), "-ApplicationRecordVersion", "image.jpg"];
  const expected = [{ SourceFile: "image.jpg", ...Object.fromEntries(fields.map(([, name]) => [name, scalar])),
    ApplicationRecordVersion: 4 }];

  test(`sync JSON serializes IPTC text ${JSON.stringify(value)}`, () => {
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => input)!), expected);
  });

  test(`command JSON serializes IPTC text ${JSON.stringify(value)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/image.jpg", input);
      let stdout = "", stderr = "";
      const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(JSON.parse(stdout), expected);
    } finally { await fs.destroy(); }
  });
}
