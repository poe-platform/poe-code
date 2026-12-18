import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { fixture } from "../tests/fixtures.js";
import { pngChunk, inspectPng } from "./png.js";
import { createExiftoolArguments } from "./sdk.js";

// Stored ZIP containing app.xml with TitlesOfParts [Alpha, Beta]. ExifTool 13.59:
// zero-based indices, negative indices from the end, missing out-of-range values.
const office = new Uint8Array(Buffer.from("504b030414000000000000000000dd02bb743e0100003e01000010000000646f6350726f70732f6170702e786d6c3c50726f7065727469657320786d6c6e733d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f657874656e6465642d70726f706572746965732220786d6c6e733a76743d22687474703a2f2f736368656d61732e6f70656e786d6c666f726d6174732e6f72672f6f6666696365446f63756d656e742f323030362f646f6350726f7073565479706573223e3c5469746c65734f6650617274733e3c76743a766563746f722073697a653d2232222062617365547970653d226c70737472223e3c76743a6c707374723e416c7068613c2f76743a6c707374723e3c76743a6c707374723e426574613c2f76743a6c707374723e3c2f76743a766563746f723e3c2f5469746c65734f6650617274733e3c2f50726f706572746965733e504b0102140014000000000000000000dd02bb743e0100003e010000100000000000000000000000000000000000646f6350726f70732f6170702e786d6c504b050600000000010001003e0000006c0100000000", "hex"));

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.docx", office);
  let stdout = "", stderr = "", reads = 0;
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { reads++; return read(...args); };
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const sourceReads = reads;
  assert.deepEqual(await readFuseFile(fs, "/a.docx"), office);
  return { ...result, stdout, stderr, reads: sourceReads };
}

for (const [index, expected] of [[0, "Alpha\n"], [1, "Beta\n"], [-1, "Beta\n"], [-2, "Alpha\n"], [2, ""], [-3, ""]] as const) {
  test(`Office list item ${index}`, async () => {
    const result = await invoke(["-listItem", String(index), "-s3", "-TitlesOfParts", "a.docx"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  });
}

test("list selection preserves scalar tags, missing output, and the original list", async () => {
  assert.equal((await invoke(["-listItem", "99", "-s3", "-FileName", "a.docx"])).stdout, "a.docx\n");
  assert.equal((await invoke(["-listItem", "2", "-f", "-s3", "-TitlesOfParts", "a.docx"])).stdout, "-\n");
  assert.equal((await invoke(["-s3", "-TitlesOfParts", "a.docx"])).stdout, "Alpha, Beta\n");
});

test("selected list items render as scalars in JSON, binary and templates", async () => {
  assert.deepEqual(JSON.parse((await invoke(["-listItem", "1", "-j", "-TitlesOfParts", "a.docx"])).stdout), [{ SourceFile: "a.docx", TitlesOfParts: "Beta" }]);
  assert.equal((await invoke(["-listItem", "1", "-b", "-TitlesOfParts", "a.docx"])).stdout, "Beta");
  assert.equal((await invoke(["-listItem", "1", "-p", "$TitlesOfParts", "a.docx"])).stdout, "Beta\n");
});

test("invalid list indices fail before file access", async () => {
  for (const index of ["", "1.5", "NaN", "Infinity", "0x1", "1e0", "-@", "--", "9007199254740992"]) {
    const result = await invoke(["-listItem", index, "a.docx"]);
    assert.equal(result.exitCode, 1, index);
    assert.match(result.stderr, /Invalid list item index/);
    assert.equal(result.reads, 0);
  }
  assert.match((await invoke(["a.docx", "-listItem"])).stderr, /Missing argument/);
});

test("list selection keeps full input admission, output limits and cancellation", async () => {
  const args = ["-listItem", "1", "-s3", "-TitlesOfParts", "a.docx"];
  assert.equal((await invoke(args, { limits: { maxOutputBytes: 15 } })).stdout, "Beta\n");
  for (const limits of [{ maxInputBytes: office.length - 1 }, { maxWork: 1 }, { maxDecodedBytes: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(args, { limits }), /exceeded/);
  }
  const reason = new Error("cancel list selection");
  await assert.rejects(invoke(args, undefined, AbortSignal.abort(reason)), error => error === reason);
});

test("SDK listItem matches CLI and rejects invalid numeric indices", async () => {
  const signal = new AbortController().signal;
  const { args } = createExiftoolArguments({ files: ["a.docx"], tags: ["TitlesOfParts"], style: "values", listItem: -1 }, { signal });
  const result = await invoke(args);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Beta\n");
  for (const listItem of [NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createExiftoolArguments({ files: ["a.docx"], listItem }, { signal }), /Invalid list item index/);
  }
});

test("XMP list selection applies to binary extraction and tag copies without changing its source", async () => {
  const signal = new AbortController().signal;
  const base = fixture();
  const xml = '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:dc="http://purl.org/dc/elements/1.1/"><rdf:Description><dc:description><rdf:Bag><rdf:li>Alpha</rdf:li><rdf:li>Beta</rdf:li></rdf:Bag></dc:description></rdf:Description></rdf:RDF>';
  const chunk = pngChunk("iTXt", new TextEncoder().encode("XML:com.adobe.xmp\0\0\0\0\0" + xml));
  const source = new Uint8Array(Buffer.concat([base.subarray(0, 33), chunk, base.subarray(33)]));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source.png", source);
  await writeFuseFile(fs, "/target.png", base);
  const command = createExiftoolCommand();
  let stdout = "";
  const context = { command: "exiftool", fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
  };
  assert.equal((await command.execute({ ...context, args: ["-listItem", "-1", "-b", "-Description", "source.png"] })).exitCode, 0);
  assert.equal(stdout, "Beta");
  const args = ["-listItem", "-1", "-tagsFromFile", "source.png", "-Description", "-overwrite_original", "target.png"];
  assert.equal((await command.execute({ ...context, args })).exitCode, 0);
  assert.equal(inspectPng(await readFuseFile(fs, "/target.png"), { signal }).tags.find(tag => tag.name === "Description")?.value, "Beta");
  assert.deepEqual(await readFuseFile(fs, "/source.png"), source);
  assert.equal(evalSyncExiftool(undefined, ["-listItem", "1", "-s3", "-Description", "source.png"], () => source), "Beta\n");
  let written: Uint8Array | undefined;
  assert.equal(evalSyncExiftool(undefined, args, file => file === "source.png" ? source : base, (_file, bytes) => { written = bytes; return true; }), "    1 image files updated\n");
  assert.equal(inspectPng(written!, { signal }).tags.find(tag => tag.name === "Description")?.value, "Beta");
});
