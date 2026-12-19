import assert from "node:assert/strict";
import { test } from "node:test";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand } from "./index.js";
import { editXmp } from "./xmp.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const xmp = "http://ns.adobe.com/xap/1.0/";
const source = `<r:RDF xmlns:r="${rdf}"><r:Description xmlns:m="${xmp}" xmlns:k="urn:kept" k:keep="yes" m:CreateDate="2000-01-01T00:00:00Z"><m:ModifyDate>2000-01-01T00:00:00Z</m:ModifyDate><k:value>unrelated &amp; retained</k:value></r:Description></r:RDF>`;

// Inspect serialized XML independently of ExifTool's date display normalization.
function properties(bytes: Uint8Array): Record<string, string[]> {
  const values: Record<string, string[]> = {};
  let key = "";
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", tag => {
    key = tag.uri + ":" + tag.local;
    (values[key] ??= []).push("");
    for (const attribute of Object.values(tag.attributes)) {
      (values[attribute.uri + ":" + attribute.local] ??= []).push(attribute.value);
    }
  });
  parser.on("text", text => { values[key]![values[key]!.length - 1] += text; });
  parser.write(decoder.decode(bytes)).close();
  return values;
}

for (const [input, expected] of [
  ["2024:02:29 12:34:56+01:00", "2024-02-29T12:34:56+01:00"],
  ["2025:01:02 03:04:05-03:00", "2025-01-02T03:04:05-03:00"],
  ["2026:06:01 02:03:04.125+05:30", "2026-06-01T02:03:04.125+05:30"],
  ["2024:02:29 12:34:56Z", "2024-02-29T12:34:56Z"],
  ["2024:02:29 12:34:56", "2024-02-29T12:34:56"],
  ["2024-02-29T12:34:56.125-03:30", "2024-02-29T12:34:56.125-03:30"],
]) {
  for (const overwrite of [false, true]) {
    test(`standalone XMP dates serialize ${input}, overwrite=${overwrite}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const original = encoder.encode(overwrite ? `<x:xmpmeta xmlns:x="adobe:ns:meta/">${source}</x:xmpmeta>` : source);
        await writeFuseFile(fs, "/s.xmp", original);
        let stdout = "", stderr = "";
        const result = await createExiftoolCommand().execute({
          command: "exiftool", args: [
            ...(overwrite ? ["-overwrite_original"] : []),
            "-CreateDate=2001:02:03 04:05:06Z", `-CreateDate=${input}`, "-ModifyDate=2002:03:04 05:06:07Z", `-ModifyDate=${input}`, "s.xmp",
          ],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += decoder.decode(bytes); } },
          stderr: { async write(bytes) { stderr += decoder.decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stdout, "    1 image files updated\n");
        assert.equal(stderr, "");
        const stored = properties(await readFuseFile(fs, "/s.xmp"));
        assert.deepEqual(stored[xmp + ":CreateDate"], [expected]);
        assert.deepEqual(stored[xmp + ":ModifyDate"], [expected]);
        assert.deepEqual(stored["urn:kept:keep"], ["yes"]);
        assert.deepEqual(stored["urn:kept:value"], ["unrelated & retained"]);
        if (overwrite) await assert.rejects(readFuseFile(fs, "/s.xmp_original"), { code: "ENOENT" });
        else assert.deepEqual(await readFuseFile(fs, "/s.xmp_original"), original);
      } finally { await fs.destroy(); }
    });
  }
}

test("XMP date writes retain output and work limits and allow date removal", () => {
  const original = encoder.encode(source);
  const assignment = { name: "CreateDate", operation: "set" as const, value: "2024:02:29 12:34:56+01:00" };
  const options = { signal: new AbortController().signal };
  const output = editXmp(original, [assignment], options);
  assert.deepEqual(editXmp(original, [assignment], { ...options, maxOutputBytes: output.length }), output);
  assert.throws(() => editXmp(original, [assignment], { ...options, maxOutputBytes: output.length - 1 }), /output budget exceeded/);
  assert.throws(() => editXmp(original, [assignment], { ...options, maxWork: 1 }), /work budget exceeded/);
  const removed = properties(editXmp(original, [assignment, { ...assignment, value: "" }], options));
  assert.equal(removed[xmp + ":CreateDate"], undefined);
  assert.deepEqual(removed[xmp + ":ModifyDate"], ["2000-01-01T00:00:00Z"]);
});

test("XMP dates can be added to an empty RDF description", () => {
  const input = encoder.encode(`<r:RDF xmlns:r="${rdf}"><r:Description/></r:RDF>`);
  const output = editXmp(input, [
    { name: "CreateDate", operation: "set", value: "2024:02:29 12:34:56+01:00" },
    { name: "ModifyDate", operation: "set", value: "2025-01-02T03:04:05-03:00" },
  ], { signal: new AbortController().signal });
  const stored = properties(output);
  assert.deepEqual(stored[xmp + ":CreateDate"], ["2024-02-29T12:34:56+01:00"]);
  assert.deepEqual(stored[xmp + ":ModifyDate"], ["2025-01-02T03:04:05-03:00"]);
});
