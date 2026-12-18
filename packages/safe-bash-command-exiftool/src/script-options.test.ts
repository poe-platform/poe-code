import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";
import { editPng, pngChunk } from "./png.js";
import { editJpeg } from "./jpeg.js";

const signal = new AbortController().signal;
const gps = new Uint8Array(await readFile(new URL("./fixtures/jpeg-metadata/GPS.jpg", import.meta.url)));
const jpeg = editJpeg(gps, [{ name: "Artist", operation: "set", value: "Alice" }], { signal });
const base = fixture("neighbor");
const xml = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:creator><rdf:Seq><rdf:li>Blue, green</rdf:li><rdf:li>Red</rdf:li></rdf:Seq></dc:creator></rdf:Description></rdf:RDF>';
const list = new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("iTXt", new TextEncoder().encode("XML:com.adobe.xmp\0\0\0\0\0" + xml)), base.subarray(33)]));
const dated = editPng(base, [{ name: "ModifyDate", operation: "set", value: "2024:02:28 18:20:05" }], { signal });

async function invoke(args: readonly string[], input: Uint8Array = list, options?: ExiftoolCommandOptions, abort = signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.png", input);
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: abort,
    stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/input.png"), input);
  await assert.rejects(readFuseFile(fs, "/input.png_original"));
  return { ...result, stdout, stderr };
}

// ExifTool 13.59's list separator joins members, preserving commas inside members.
for (const mode of ["-j", "-s3", "-b"] as const) test(`list separator ${mode} preserves member boundaries`, async () => {
  const result = await invoke([mode, "-sep", "/", "-Creator", "input.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(mode === "-j" ? JSON.parse(result.stdout)[0].Creator : result.stdout, "Blue, green/Red" + (mode === "-s3" ? "\n" : ""));
});

test("separator leaves default JSON lists and selected single members intact", async () => {
  assert.deepEqual(JSON.parse((await invoke(["-j", "-Creator", "input.png"])).stdout)[0].Creator, ["Blue, green", "Red"]);
  assert.equal((await invoke(["-s3", "-sep", "/", "-listItem", "1", "-Creator", "input.png"])).stdout, "Red\n");
  assert.equal((await invoke(["-s3", "-sep", "", "-Creator", "input.png"])).stdout, "Blue, greenRed\n");
});

test("date formatting and numeric bypass preserve neighboring text tags", async () => {
  const args = ["-j", "-d", "%Y-%m-%d %H:%M:%S", "-ModifyDate", "-Title", "input.png"];
  const result = await invoke(args, dated);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.png", ModifyDate: "2024-02-28 18:20:05", Title: "neighbor" }]);
  assert.equal((await invoke(["-s3", "-d", "%Y", "-ModifyDate#", "input.png"], dated)).stdout, "2024:02:28 18:20:05\n");
  assert.equal(evalSyncExiftool(undefined, args, () => dated), result.stdout);
});

test("qualified EXIF selectors and GPS reads use existing metadata", async () => {
  const result = await invoke(["-j", "-n", "-EXIF:Artist", "-GPSLatitude", "input.png"], jpeg);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.png", Artist: "Alice", GPSLatitude: 54.9896666666667 }]);
});

test("wildcards, group-all and qualified exclusions select matching groups", async () => {
  const result = await invoke(["-j", "-G1", "-XMP:all", "-PNG:Tit?e", "-x", "XMP:Creat*", "input.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.png", "PNG:Title": "neighbor" }]);
  const grouped = await invoke(["-j", "-G1", "-EXIF:Artist", "input.png"], jpeg);
  assert.deepEqual(JSON.parse(grouped.stdout), [{ SourceFile: "input.png", "IFD0:Artist": "Alice" }]);
  assert.equal(evalSyncExiftool(undefined, ["-j", "-G1", "-PNG:Tit*", "input.png"], () => list), result.stdout);
});

test("metadata API settings share ordinary extraction behavior", async () => {
  const result = await invoke(["-j", "-api", "ListJoin=/", "-Creator", "input.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  // API ListJoin controls text PrintConv; -sep also requests scalar JSON lists.
  assert.equal((await invoke(["-s3", "-api", "ListJoin=/", "-Creator", "input.png"])).stdout, "Blue, green/Red\n");
  assert.equal((await invoke(["-s3", "-api", "DateFormat=%Y", "-ModifyDate", "input.png"], dated)).stdout, "2024\n");
  assert.equal((await invoke(["-j", "-api", "Composite=0", "-ImageSize", "input.png"])).stdout, '[{\n  "SourceFile": "input.png"\n}]\n');
});

test("new extraction paths retain budgets and cancellation", async () => {
  const args = ["-j", "-G1", "-sep", "/", "-XMP:Creat*", "input.png"];
  for (const limits of [{ maxInputBytes: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }, { maxWork: 1 }]) {
    await assert.rejects(invoke(args, list, { limits }), /exceeded/);
  }
  const reason = new Error("cancel script options");
  await assert.rejects(invoke(args, list, undefined, AbortSignal.abort(reason)), error => error === reason);
});

test("typed formatting and selectors produce the same results as CLI", async () => {
  const { args } = createExiftoolArguments({ files: ["input.png"], tags: ["XMP:Creat*"], format: "json", groupFamily: 1, separator: "/" }, { signal });
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.png", "XMP-dc:Creator": "Blue, green/Red" }]);
  const dates = createExiftoolArguments({ files: ["input.png"], tags: ["ModifyDate"], style: "values", dateFormat: "%Y", api: ["PrintConv=1"] }, { signal });
  assert.equal((await invoke(dates.args, dated)).stdout, "2024\n");
});

test("separator option values cannot acquire argument-file authority", async () => {
  const result = await invoke(["-s3", "-sep", "-@", "-Creator", "input.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Blue, green-@Red\n");
});

test("qualified force-print selectors do not fabricate missing values", async () => {
  const result = await invoke(["-j", "-f", "-G1", "-PNG:Title", "input.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.png", "PNG:Title": "neighbor" }]);
});

test("date formatting preserves leap-day fields and explicit time zones", async () => {
  const xmp = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><rdf:Description xmp:CreateDate="2024-02-29T18:20:05+01:30"/></rdf:RDF>';
  const bytes = new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("iTXt", new TextEncoder().encode("XML:com.adobe.xmp\0\0\0\0\0" + xmp)), base.subarray(33)]));
  const result = await invoke(["-s3", "-d", "%F %T %z %j %a %%", "-CreateDate", "input.png"], bytes);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "2024-02-29 18:20:05 +0130 060 Thu %\n");
  const unsupported = await invoke(["-d", "%Q", "-ModifyDate", "input.png"]);
  assert.equal(unsupported.exitCode, 1);
  assert.match(unsupported.stderr, /Unsupported ExifTool date format/);
});

// Compact stored app.xml from the recorded Office case: commas belong to items.
test("recorded Office list separator preserves commas inside a member", async () => {
  const bytes = new Uint8Array(Buffer.from("504b03041400000000007682925de1920261590100005901000010000000646f6350726f70732f6170702e786d6c3c50726f7065727469657320786d6c6e733a76743d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f646f6350726f70735654797065732220786d6c6e733d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f657874656e6465642d70726f70657274696573223e3c5469746c65734f6650617274733e3c76743a766563746f722073697a653d2233222062617365547970653d226c70737472223e3c76743a6c707374723e426c75652c20677265656e3c2f76743a6c707374723e3c76743a6c707374723e3030373c2f76743a6c707374723e3c76743a6c707374723e343c2f76743a6c707374723e3c2f76743a766563746f723e3c2f5469746c65734f6650617274733e3c2f50726f706572746965733e504b010214031400000000007682925de19202615901000059010000100000000000000000000000800100000000646f6350726f70732f6170702e786d6c504b050600000000010001003e000000870100000000", "hex"));
  const result = await invoke(["-j", "-sep", "/", "-TitlesOfParts", "input.png"], bytes);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "input.png", TitlesOfParts: "Blue, green/007/4" }]);
});
