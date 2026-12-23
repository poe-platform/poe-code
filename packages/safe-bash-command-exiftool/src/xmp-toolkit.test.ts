import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectXmpFile } from "./xmp.js";
import { Resources } from "./resources.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/xmp-toolkit.json", import.meta.url), "utf8"));
const input = new Uint8Array(Buffer.from(recorded.inputHex, "hex"));
const signal = new AbortController().signal;
async function invoke(args: readonly string[], fs: ReturnType<typeof createMemoryFuseFileSystem>, options?: ExiftoolCommandOptions, executionSignal = signal) {
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal: executionSignal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

test("JPEG XMPToolkit matches recorded ExifTool output and preserves input bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  assert.deepEqual(await invoke(recorded.args, fs), recorded.expected);
  const flat = await invoke(["-j", "xmp.jpg"], fs);
  assert.equal(flat.exitCode, 0, flat.stderr);
  assert.equal(JSON.parse(flat.stdout)[0].XMPToolkit, "Image::ExifTool 13.59");
  assert.deepEqual(await readFuseFile(fs, "/xmp.jpg"), input);
  await assert.rejects(readFuseFile(fs, "/xmp.jpg_original"));
});

test("SDK and synchronous XMPToolkit reads use the XMP-x group", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const args = createExiftoolArguments({ files: ["xmp.jpg"], format: "json", groupFamily: 1, tags: ["XMP-x:XMPToolkit"] }, { signal }).args;
  const result = await invoke(args, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "xmp.jpg", "XMP-x:XMPToolkit": "Image::ExifTool 13.59" }]);
  assert.equal(evalSyncExiftool(undefined, recorded.args, () => input), recorded.expected.stdout);
});

test("toolkit uses the packet namespace and value, including numeric-looking identifiers", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [attributes, expected] of [
    ['m:xmptk="Other &amp; toolkit 7"', "Other & toolkit 7"],
    ['m:xmptk="00123"', "00123"],
    ['other:xmptk="Wrong namespace"', undefined],
    ["", undefined],
  ] as const) {
    const xml = new TextEncoder().encode(`<m:xmpmeta xmlns:m="adobe:ns:meta/" xmlns:other="urn:other" ${attributes}><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description m:xmptk="Wrong location"/></r:RDF></m:xmpmeta>`);
    await writeFuseFile(fs, "/packet.xmp", xml);
    const result = await invoke(["-j", "-XMPToolkit", "packet.xmp"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "packet.xmp", ...(expected === undefined ? {} : { XMPToolkit: expected }) }]);
  }
});

test("toolkit reads enforce budgets and cancellation before the next file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(recorded.args, fs, { limits }), /budget exceeded|output bytes exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/xmp.jpg"), input);
  }
  const controller = new AbortController(), reason = new Error("cancel between toolkit files");
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const result = await read(...args); controller.abort(reason); return result; };
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { assert.notEqual(args[1], "second.jpg"); return lookup(...args); };
  await assert.rejects(invoke([...recorded.args, "second.jpg"], fs, undefined, controller.signal), error => error === reason);
});

test("toolkit metadata admission respects exact work and retained-memory boundaries", () => {
  const xml = new TextEncoder().encode('<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="Tool 7"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>');
  const measured = new Resources({ signal });
  assert.equal(inspectXmpFile(xml, measured).tags.find(tag => tag.name === "XMPToolkit")?.value, "Tool 7");
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectXmpFile(xml, { signal, [limit]: measured.usage[kind] - 1 }), /budget exceeded/);
    assert.doesNotThrow(() => inspectXmpFile(xml, { signal, [limit]: measured.usage[kind] }));
  }
});
