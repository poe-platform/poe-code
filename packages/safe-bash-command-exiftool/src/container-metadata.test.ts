import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { zip } from "../tests/zip.js";
import { createExiftoolCommand } from "./command.js";
import { inspectContainerOrWebp } from "./containers.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
const xmp = Buffer.from('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>WebP title</dc:title></rdf:Description></rdf:RDF></x:xmpmeta>');
const exif = Buffer.from("49492a0008000000010012010300010000000600000000000000", "hex");
const icc = Buffer.alloc(132);
icc.writeUInt32BE(132); icc.write("acsp", 36); icc.write("RGB ", 16);
const canvas = Buffer.from("2c000000080000060000", "hex");

function webp(chunks: readonly (readonly [string, Uint8Array])[]): Uint8Array {
  const parts = chunks.map(([name, data]) => {
    const header = Buffer.alloc(8); header.write(name); header.writeUInt32LE(data.length, 4);
    return Buffer.concat([header, data, Buffer.alloc(data.length % 2)]);
  });
  const header = Buffer.from("RIFF0000WEBP");
  header.writeUInt32LE(4 + parts.reduce((size, part) => size + part.length, 0), 4);
  return new Uint8Array(Buffer.concat([header, ...parts]));
}

async function execute(bytes: Uint8Array, file: string, args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/" + file, bytes);
  const stdout: Uint8Array[] = [];
  let stderr = "";
  const result = await createExiftoolCommand().execute({ command: "exiftool", args,
    fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/" + file), bytes);
  return Buffer.concat(stdout);
}

// ExifTool 13.59 RIFF.pm routes EXIF, XMP and ICCP to the same readers as
// JPEG. The selected TIFF orientation, RDF title and ICC signature are the
// existing package contract; chunk order and odd RIFF padding cannot hide them.
for (const prefixed of [false, true]) {
  test(`WebP traverses embedded metadata and odd padding (EXIF prefix=${prefixed})`, async () => {
    const bytes = webp([["VP8X", canvas], ["JUNK", Buffer.from("odd")], ["ICCP", icc],
      ["EXIF", prefixed ? Buffer.concat([Buffer.from("Exif\0\0"), exif]) : exif], ["XMP ", xmp]]);
    const output = await execute(bytes, "a.webp", ["-j", "-n", "-ImageWidth", "-ImageHeight", "-Orientation", "-Title", "-ProfileFileSignature", "a.webp"]);
    assert.deepEqual(JSON.parse(output.toString()), [{ SourceFile: "a.webp", ImageWidth: 9, ImageHeight: 7,
      Orientation: 6, Title: "WebP title", ProfileFileSignature: "acsp" }]);
    assert.equal((await execute(bytes, "a.webp", ["-s3", "-Orientation", "a.webp"])).toString(), "Rotate 90 CW\n");
    assert.deepEqual(await execute(bytes, "a.webp", ["-b", "-ICC_Profile", "a.webp"]), icc);
    assert.deepEqual(await execute(bytes, "a.webp", ["-b", "-XMP", "a.webp"]), xmp);
  });
}

test("WebP finds a simple image header after an unknown chunk", () => {
  const bytes = webp([["JUNK", Buffer.from("odd")], ["VP8L", Buffer.from("2f08400100", "hex")]]);
  const tags = inspectContainerOrWebp(bytes, "WEBP", new Resources({ signal }))!.tags;
  assert.deepEqual(tags.filter(tag => ["ImageWidth", "ImageHeight"].includes(tag.name)).map(tag => tag.value), ["9", "6"]);
});

test("WebP rejects truncated later chunks and ignores bytes outside RIFF", () => {
  const valid = webp([["VP8X", canvas], ["XMP ", xmp]]);
  const bad = valid.slice();
  new DataView(bad.buffer).setUint32(34, 0xffffffff, true);
  assert.throws(() => inspectContainerOrWebp(bad, "WEBP", new Resources({ signal })), /Invalid or truncated WebP/);
  const odd = webp([["VP8X", canvas], ["JUNK", Buffer.from("odd")]]).slice(0, -1);
  new DataView(odd.buffer).setUint32(4, odd.length - 8, true);
  assert.throws(() => inspectContainerOrWebp(odd, "WEBP", new Resources({ signal })), /Invalid or truncated WebP/);
  const base = webp([["VP8X", canvas]]);
  const trailing = Buffer.concat([base, valid.subarray(30)]);
  assert.equal(inspectContainerOrWebp(trailing, "WEBP", new Resources({ signal }))!.tags.some(tag => tag.name === "Title"), false);
});

test("WebP metadata observes cumulative budgets and cancellation", () => {
  const bytes = webp([["VP8X", canvas], ["EXIF", exif], ["ICCP", icc], ["XMP ", xmp]]);
  const baseline = new Resources({ signal });
  inspectContainerOrWebp(bytes, "WEBP", baseline);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectContainerOrWebp(bytes, "WEBP", new Resources({ signal, [limit]: baseline.usage[kind] - 1 })), /budget exceeded/);
  }
  const controller = new AbortController(), reason = new Error("cancel metadata");
  controller.abort(reason);
  assert.throws(() => inspectContainerOrWebp(bytes, "WEBP", new Resources({ signal: controller.signal })), error => error === reason);
});

// ExifTool 13.59 OOXML.pm FoundTag: custom name words are capitalized,
// punctuation other than '-' and '_' is removed; OOXML escapes are decoded.
for (const stored of [true, false]) {
  test(`Office custom properties are readable alongside core metadata (stored=${stored})`, async () => {
    const bytes = zip([
      { name: "docProps/core.xml", text: '<properties><title>Core title</title></properties>', stored },
      { name: "docProps/custom.xml", text: '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><property name="project code!" pid="2"><vt:lpwstr>_x0041_17</vt:lpwstr></property><property name="ReviewCount" pid="3"><vt:i4>7</vt:i4></property></Properties>', stored },
    ]);
    const carrier = createExiftoolArguments({ files: ["a.docx"], tags: ["Title", "XML:ProjectCode", "XML:ReviewCount"], format: "json" }, { signal });
    assert.deepEqual(JSON.parse((await execute(bytes, "a.docx", [...carrier.args])).toString()),
      [{ SourceFile: "a.docx", Title: "Core title", ProjectCode: "A17", ReviewCount: 7 }]);
  });
}
