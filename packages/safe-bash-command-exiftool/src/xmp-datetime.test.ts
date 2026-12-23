import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, type ExiftoolCommandOptions } from "./command.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const date = "2024:06:11 12:34:56+02:00";
const modifyDate = "2020:01:02 03:04:05Z";
function sidecar(element: boolean): Uint8Array {
  const value = "2024-06-11T12:34:56+02:00";
  return new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/">'
    + '<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description r:about=""'
    + ' xmlns:e="http://ns.adobe.com/exif/1.0/" xmlns:m="http://ns.adobe.com/xap/1.0/"'
    + ' xmlns:p="http://ns.adobe.com/pdf/1.3/" xmlns:other="urn:other" other:DateTime="ignored"'
    + ' m:ModifyDate="2020-01-02T03:04:05Z" p:Producer="control"'
    + (element ? `><e:DateTime>${value}</e:DateTime></r:Description>` : ` e:DateTime="${value}"/>`)
    + '</r:RDF></x:xmpmeta>');
}

async function invoke(input: Uint8Array, args: readonly string[], options: ExiftoolCommandOptions = {},
  signal = new AbortController().signal, file = "sidecar.xmp"): Promise<string> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/" + file, input);
    let stdout = "", stderr = "";
    const result = await createExiftoolCommand(options).execute({ command: "exiftool", args: [...args, file],
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    return stdout;
  } finally {
    assert.deepEqual(await readFuseFile(fs, "/" + file), input);
    await fs.destroy();
  }
}

// Recorded ExifTool 13.59 behavior: ConvertXMPDate applies even with -n.
for (const element of [false, true]) {
  test(`XMP-exif DateTime reads RDF ${element ? "elements" : "attributes"}`, async () => {
    const input = sidecar(element);
    for (const numeric of [false, true]) {
      const result = await invoke(input, ["-j", ...(numeric ? ["-n"] : []), "-DateTime", "-ModifyDate", "-Producer"]);
      const expected = [{ SourceFile: "sidecar.xmp", DateTime: date, ModifyDate: modifyDate, Producer: "control" }];
      assert.deepEqual(JSON.parse(result), expected);
      assert.deepEqual(Object.keys(JSON.parse(result)[0]), Object.keys(expected[0]!), "selected tag order");
    }
    assert.deepEqual(JSON.parse(await invoke(input, ["-j", "-G1", "-XMP-exif:DateTime", "-XMP-xmp:ModifyDate"])),
      [{ SourceFile: "sidecar.xmp", "XMP-exif:DateTime": date, "XMP-xmp:ModifyDate": modifyDate }]);
    assert.equal(await invoke(input, ["-s", "-DateTime"]), "DateTime                        : " + date + "\n");
    assert.equal(await invoke(input, ["-s3", "-ModifyDate", "-DateTime"]), modifyDate + "\n" + date + "\n");
    assert.deepEqual(JSON.parse(await invoke(input, ["-j", "-XMP-xmp:DateTime"])), [{ SourceFile: "sidecar.xmp" }]);
  });
}

test("DateTime keeps resource limits and cancellation", async () => {
  const input = sidecar(false);
  for (const limit of ["maxWork", "maxRetainedBytes", "maxOutputBytes"] as const) {
    await assert.rejects(invoke(input, ["-j", "-DateTime"], { limits: { [limit]: 1 } }), /budget|bytes exceeded/);
  }
  const reason = new Error("cancel DateTime extraction");
  await assert.rejects(invoke(input, ["-j", "-DateTime"], {}, AbortSignal.abort(reason)), error => error === reason);
});

test("JPEG IFD0 ModifyDate is not an XMP DateTime alias", async () => {
  // Little-endian TIFF IFD0, one ASCII entry 0x0132 pointing at offset 26.
  const tiff = [73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 50, 1, 2, 0, 20, 0, 0, 0, 26, 0, 0, 0, 0, 0, 0, 0,
    ...new TextEncoder().encode("2001:02:03 04:05:06\0")];
  const input = new Uint8Array([255, 216, 255, 225, 0, tiff.length + 8, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
  assert.deepEqual(JSON.parse(await invoke(input, ["-j", "-DateTime", "-ModifyDate"], {}, undefined, "image.jpg")),
    [{ SourceFile: "image.jpg", ModifyDate: "2001:02:03 04:05:06" }]);
});
