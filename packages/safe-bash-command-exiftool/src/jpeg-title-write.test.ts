import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { SaxesParser } from "saxes";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, editJpeg, evalSyncExiftool, inspectJpeg } from "./index.js";
import { Resources, type ResourceLimits } from "./resources.js";
import { segments } from "./jpeg.js";
import { adobeApp14, jpegFrameScan } from "../tests/fixtures.js";
import deletion from "./fixtures/jpeg-title-delete.json" with { type: "json" };

const signal = new AbortController().signal;
const signature = "http://ns.adobe.com/xap/1.0/\0";
const base = new Uint8Array([255, 216, ...adobeApp14, ...jpegFrameScan]);
const assignment = (value: string) => [{ name: "Title", operation: "set" as const, value }];
function fixture(xml: string): Uint8Array {
  const payload = new TextEncoder().encode(signature + xml);
  return new Uint8Array([255, 216, 255, 225, (payload.length + 2) >>> 8, (payload.length + 2) & 255, ...payload, ...base.subarray(2)]);
}
const localized = fixture('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:custom="urn:custom" custom:keep="yes"><d:title><r:Alt><r:li xml:lang="fr">Titre français</r:li><r:li xml:lang="x-default">Old</r:li></r:Alt></d:title><d:description>Unrelated</d:description><custom:data>Opaque &amp; retained</custom:data></r:Description></r:RDF></x:xmpmeta><?xpacket end="w"?>');

async function invoke(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: readonly string[], limits?: Partial<ResourceLimits>, signal = new AbortController().signal) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(limits ? { limits } : {}).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Read the written packet independently: our metadata reader hides empty Title containers.
function xmpProperties(bytes: Uint8Array) {
  const jpeg = Buffer.from(bytes);
  const start = jpeg.indexOf(signature);
  assert.ok(start > 0);
  const xml = jpeg.subarray(start + signature.length, start + jpeg.readUInt16BE(start - 2) - 2);
  let titles = 0;
  const text: string[] = [];
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", tag => { if (tag.uri === "http://purl.org/dc/elements/1.1/" && tag.local === "title") titles++; });
  parser.on("text", value => text.push(value));
  parser.write(xml.toString()).close();
  return { titles, text };
}

for (const mode of ["CLI", "SDK"]) for (const recorded of deletion.cases) for (const expected of deletion.expected) {
  test(`JPEG last Title ${mode} value=${JSON.stringify(expected.value)} whitespace=${JSON.stringify(recorded.space)}`, async t => {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    const input = new Uint8Array(Buffer.from(recorded.input, "hex"));
    await writeFuseFile(fs, "/image.jpg", input);
    const args = mode === "CLI" ? ["-overwrite_original", `-Title=${expected.value}`, "image.jpg"]
      : createExiftoolArguments({ files: ["image.jpg"], assignments: assignment(expected.value), overwrite: "replace" }, { signal }).args;
    assert.deepEqual(await invoke(fs, args), { exitCode: 0, stdout: "    1 image files updated\n", stderr: "" });
    const output = await readFuseFile(fs, "/image.jpg");
    const properties = xmpProperties(output);
    assert.equal(properties.titles, expected.value ? 1 : 0, "deleting the last value must remove dc:title");
    if (expected.value) assert.ok(properties.text.includes(expected.value));
    assert.ok(properties.text.includes("Keep me"));
    const read = await invoke(fs, ["-j", "-Title", "-Subject", "-Artist", "-ISO", "image.jpg"]);
    assert.equal(read.exitCode, 0, read.stderr);
    assert.deepEqual(JSON.parse(read.stdout), expected.tags);
    // The first APP1 contains XMP; all other metadata and compressed image bytes survive.
    const tail = input.subarray(4 + new DataView(input.buffer).getUint16(4));
    assert.deepEqual(output.subarray(-tail.length), tail);
    await assert.rejects(readFuseFile(fs, "/image.jpg_original"), { code: "ENOENT" });
  });
}

// Recorded ExifTool 13.59 (2200871d9cef988051d2a99d67df3bda6cbb30a8):
// -overwrite_original -Title=123 -Artist=Alice -Comment=hello in.jpg succeeds;
// -j -n -Title -Artist -Comment returns numeric Title 123 and both text values.
for (const value of ["123", "Zażółć 🌈"]) test(`JPEG Title command writes ${value} alongside EXIF and COM`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.jpg", base);
  const result = await invoke(fs, ["-overwrite_original", `-Title=${value}`, "-Artist=Alice", "-Comment=hello", "in.jpg"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const read = await invoke(fs, ["-j", "-n", "-Title", "-Artist", "-Comment", "in.jpg"]);
  assert.deepEqual(JSON.parse(read.stdout), [{ SourceFile: "in.jpg", Title: value === "123" ? 123 : value, Artist: "Alice", Comment: "hello" }]);
  const output = await readFuseFile(fs, "/in.jpg");
  assert.deepEqual(output.subarray(-base.length + 2), base.subarray(2), "APP14 and compressed image bytes preserved");
  assert.equal(inspectJpeg(output, { signal }).tags.find(tag => tag.name === "Title")?.group, "XMP-dc");
});

test("JPEG Title replacement and deletion preserve language alternatives and unrelated XML", () => {
  let input = localized;
  for (const value of ['Zażółć 🌈 <&> "\r\n', ""]) {
    const output = editJpeg(input, assignment(value), { signal });
    const tags = inspectJpeg(output, { signal }).tags;
    assert.equal(tags.find(tag => tag.name === "Title")?.value, value || undefined);
    assert.equal(tags.find(tag => tag.name === "Title-fr")?.value, "Titre français");
    const properties = xmpProperties(output);
    assert.equal(properties.titles, 1);
    assert.ok(properties.text.includes("Titre français"));
    assert.equal(tags.find(tag => tag.name === "Description")?.value, "Unrelated");
    const packet = new TextDecoder().decode(tags.find(tag => tag.name === "XMP")!.raw);
    assert.ok(packet.includes('custom:keep="yes"'));
    assert.ok(packet.includes('<custom:data>Opaque &amp; retained</custom:data>'));
    assert.ok(packet.endsWith('<?xpacket end="w"?>'));
    assert.deepEqual(output.subarray(-base.length + 2), base.subarray(2));
    input = output;
  }
  assert.deepEqual(editJpeg(base, assignment(""), { signal }), base, "deleting absent Title does not create XMP");
});

test("JPEG Title SDK, synchronous command and backups use the same writer", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.jpg", localized);
  const args = createExiftoolArguments({ files: ["in.jpg"], assignments: assignment("New") }, { signal }).args;
  const result = await invoke(fs, args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await readFuseFile(fs, "/in.jpg_original"), localized);
  let sync: Uint8Array | undefined;
  evalSyncExiftool(undefined, ["-overwrite_original", "-Title=New", "in.jpg"], () => localized, (_path, bytes) => { sync = bytes; return true; });
  assert.deepEqual(sync, await readFuseFile(fs, "/in.jpg"));
});

test("JPEG Title edits a complete JPEG and preserves every non-XMP segment and scan byte", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/Canon.jpg", import.meta.url)));
  const output = editJpeg(input, assignment("Zażółć 🌈"), { signal });
  const before = segments(input, new Resources({ signal }));
  const after = segments(output, new Resources({ signal }));
  assert.deepEqual(after.slice(1).map(part => output.subarray(part.start, part.end)), before.map(part => input.subarray(part.start, part.end)));
  assert.deepEqual(output.subarray(after.at(-1)!.end), input.subarray(before.at(-1)!.end));
  assert.equal(inspectJpeg(output, { signal }).tags.find(tag => tag.name === "Title")?.value, "Zażółć 🌈");
});

test("JPEG Title replaces attribute and scalar properties and adds an absent default language", () => {
  for (const property of [
    '<r:Description d:title="Old"/>',
    '<r:Description><d:title>Old</d:title></r:Description>',
    '<r:Description><d:title><r:Alt><r:li xml:lang="fr">French</r:li></r:Alt></d:title></r:Description>',
  ]) {
    const input = fixture('<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:d="http://purl.org/dc/elements/1.1/">' + property + '</r:RDF>');
    const output = editJpeg(input, [...assignment("First"), ...assignment("Last")], { signal });
    assert.equal(inspectJpeg(output, { signal }).tags.find(tag => tag.name === "Title")?.value, "Last");
    assert.equal(segments(output, new Resources({ signal })).filter(part => part.marker === 225).length, 1);
  }
});

test("JPEG Title failures leave source, backups and destinations untouched", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  for (const [input, value, message] of [
    [localized, "x".repeat(65533), "XMP segment too large"],
    [localized, "invalid\0text", "XML"],
    [fixture("<broken>"), "New", ""],
    [new Uint8Array([...localized.subarray(0, localized.length - base.length + 2), ...localized.subarray(2)]), "New", "Multiple XMP packets"],
  ] as const) {
    await writeFuseFile(fs, "/in.jpg", input);
    for (const extra of [[], ["-o", "out.jpg"]]) {
      const result = await invoke(fs, [`-Title=${value}`, ...extra, "in.jpg"]);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(message), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/in.jpg"), input);
      assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    }
  }
});

test("JPEG Title resource limits and mid-edit cancellation precede publication", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.jpg", localized);
  for (const limits of [{ maxWork: 20000 }, { maxRetainedBytes: 20000 }, { maxDecodedBytes: 2000 }, { maxOutputBytes: 100 }]) {
    await assert.rejects(invoke(fs, ["-Title=" + "a".repeat(2000), "in.jpg"], limits), /budget exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/in.jpg"), localized);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
  const controller = new AbortController(), reason = new Error("cancel XMP serialization");
  let checks = 0;
  const resources = new Resources({ signal: controller.signal }, () => { if (++checks === 60) controller.abort(reason); });
  assert.throws(() => editJpeg(localized, assignment("New"), resources), error => error === reason);
});

test("JPEG Title owner refusal and cancellation release reservations without publishing", async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.jpg", localized);
  for (const cancel of [false, true]) {
    const controller = new AbortController(), reason = new Error("stop title edit");
    let reserved = 0, writes = 0;
    await assert.rejects(async () => createExiftoolCommand().execute({ command: "exiftool", args: ["-Title=New", "in.jpg"],
      fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
      memoryBudget: { reserve(bytes) {
        if (reserved + bytes > 20000) {
          if (cancel) controller.abort(reason); else throw reason;
        }
        reserved += bytes;
        return () => { reserved -= bytes; };
      } },
      stdout: { async write() { writes++; } }, stderr: { async write() { writes++; } },
    }), error => error === reason);
    assert.equal(reserved, 0);
    assert.equal(writes, 0);
    assert.deepEqual(await readFuseFile(fs, "/in.jpg"), localized);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  }
});
