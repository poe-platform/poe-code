import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectPng, editPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { fixture } from "../tests/fixtures.js";

const signal = new AbortController().signal;
const text = (value: string): Uint8Array => new TextEncoder().encode(value);
function png(type: string, data: Uint8Array): Uint8Array {
  const base = fixture("Neighbor");
  return new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk(type, data), base.subarray(33)]));
}
// PNG text fields and TIFF/ICC layouts follow their container specifications.
// ExifTool 13.59 PNG.pm uses language suffixes and decodes these embedded profiles.
const exif = new Uint8Array([73,73,42,0,8,0,0,0,1,0,15,1,2,0,5,0,0,0,26,0,0,0,0,0,0,0,65,67,77,69,0]);
const xmp = text('<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description xmlns:d="http://purl.org/dc/elements/1.1/"><d:description><r:Alt><r:li xml:lang="x-default">XMP &amp; text</r:li></r:Alt></d:description></r:Description></r:RDF></x:xmpmeta>');
const profile = new Uint8Array(172);
const profileView = new DataView(profile.buffer);
profileView.setUint32(0, profile.length);
profile.set(text("acsp"), 36);
profileView.setUint32(128, 1);
profile.set(text("desc"), 132);
profileView.setUint32(136, 144);
profileView.setUint32(140, 28);
profile.set(text("desc"), 144);
profileView.setUint32(152, 16);
profile.set(text("Example profile\0"), 156);

const cases = [
  { name: "zTXt", bytes: png("zTXt", Buffer.concat([text("Description\0\0"), deflateSync(Buffer.from("caf\xe9", "latin1"))])), tag: "Description", value: "café", group: "PNG" },
  { name: "compressed iTXt", bytes: png("iTXt", Buffer.concat([text("Description\0\x01\0\0\0"), deflateSync(text("水 😀"))])), tag: "Description", value: "水 😀", group: "PNG" },
  { name: "qualified iTXt", bytes: png("iTXt", text("Description\0\0\0fr\0Description traduite\0bonjour")), tag: "Description-fr", value: "bonjour", group: "PNG" },
  { name: "XMP iTXt", bytes: png("iTXt", Buffer.concat([text("XML:com.adobe.xmp\0\0\0\0\0"), xmp])), tag: "Description", value: "XMP & text", group: "XMP-dc" },
  { name: "EXIF", bytes: png("eXIf", exif), tag: "Make", value: "ACME", group: "IFD0" },
  { name: "ICC", bytes: png("iCCP", Buffer.concat([text("Sample\0\0"), deflateSync(profile)])), tag: "ProfileDescription", value: "Example profile", group: "ICC_Profile" },
  { name: "trailer", bytes: new Uint8Array(Buffer.concat([fixture("Neighbor"), text("trailing data")])), tag: "Title", value: "Neighbor", group: "PNG" },
];

for (const entry of cases) {
  test(`PNG ${entry.name} reads metadata and neighboring tags without changing files`, async () => {
    const before = entry.bytes.slice();
    const tags = inspectPng(entry.bytes, { signal }).tags;
    const tag = tags.find(tag => tag.name === entry.tag);
    assert.equal(tag?.value, entry.value);
    assert.equal(tag?.group, entry.group);
    assert.equal(tags.find(tag => tag.name === "ImageWidth")?.value, "1");
    assert.deepEqual(editPng(entry.bytes, [], { signal }), before);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.png", entry.bytes);
    const args = ["-s3", "-ImageWidth", "-Title", "image.png"];
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const cleanups: (() => void | Promise<void>)[] = [];
    const carrier = createCommandArguments(args);
    const context: CommandContext = {
      command: "exiftool", args: carrier.args, argumentValues: carrier, fs, signal, cwd: "/", env: {},
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    };
    const result = await createExiftoolCommand().execute(context);
    for (const cleanup of cleanups) await cleanup();
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stdout).toString(), "1\nNeighbor\n");
    assert.equal(Buffer.concat(stderr).toString(), "");
    assert.equal(evalSyncExiftool(undefined, args, () => entry.bytes), "1\nNeighbor\n");
    assert.deepEqual(await readFuseFile(fs, "/image.png"), before);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
    assert.deepEqual(entry.bytes, before);
  });
}

test("PNG ICC profile name, binary bytes and SDK selectors are exposed", () => {
  const bytes = cases.find(entry => entry.name === "ICC")!.bytes;
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-ProfileName", "image.png"], () => bytes), "Sample\n");
  const tags = inspectPng(bytes, { signal }).tags;
  assert.deepEqual(tags.find(tag => tag.name === "ICC_Profile")?.raw, profile);
  assert.doesNotThrow(() => createExiftoolArguments({files: ["image.png"], tags: ["ProfileName", "ProfileDescription", "ICC_Profile"]}, {signal}));
});

test("PNG inflated metadata obeys cumulative budgets and cancellation", () => {
  const bytes = png("zTXt", Buffer.concat([text("Description\0\0"), deflateSync(text("A".repeat(20000)))]));
  for (const limits of [{maxDecodedBytes: 1000}, {maxRetainedBytes: 10000}, {maxWork: 10000}]) {
    assert.throws(() => inspectPng(bytes, {signal, ...limits}), /budget exceeded/);
  }
  const resources = new Resources({signal});
  inspectPng(bytes, resources);
  assert.ok(resources.usage.decoded >= 40000);
  assert.ok(resources.usage.retained >= 40000);
  assert.ok(resources.usage.work >= 20000);
  assert.throws(() => inspectPng(bytes, {signal: AbortSignal.abort("cancel")}), error => error === "cancel");
});

test("selected PNG writes retain embedded metadata and trailing bytes exactly", () => {
  for (const entry of cases) {
    const changed = editPng(entry.bytes, [{name: "Title", operation: "set", value: "Changed"}], {signal});
    const restored = editPng(changed, [{name: "Title", operation: "set", value: "Neighbor"}], {signal});
    assert.deepEqual(restored, entry.bytes);
  }
});

test("language-qualified text can be selected through the CLI and SDK", () => {
  const bytes = cases.find(entry => entry.name === "qualified iTXt")!.bytes;
  const args = createExiftoolArguments({files: ["image.png"], tags: ["Description-fr"], style: "values"}, {signal});
  assert.equal(evalSyncExiftool(undefined, args.args, () => bytes), "bonjour\n");
});

test("compressed text replacement removes its previous scalar value", () => {
  const bytes = cases[0]!.bytes;
  const edited = editPng(bytes, [{name: "Description", operation: "set", value: "new"}], {signal});
  assert.deepEqual(inspectPng(edited, {signal}).tags.filter(tag => tag.name === "Description").map(tag => tag.value), ["new"]);
});

test("malformed PNG metadata cannot bypass framing and codec checks", () => {
  for (const bytes of [
    png("zTXt", text("Description\0\x01bad")),
    png("iTXt", text("Description\0\x02\0\0\0bad")),
    png("iTXt", text("Description\0\0\0fr")),
    png("eXIf", exif.subarray(0, 20)),
    png("iCCP", Buffer.concat([text("Sample\0\0"), deflateSync(profile.subarray(0, 145))])),
    png("zTXt", Buffer.concat([text("Description\0\0"), deflateSync(text("text")).subarray(0, 5)])),
  ]) assert.throws(() => inspectPng(bytes, {signal}));
});
