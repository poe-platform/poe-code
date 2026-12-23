import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { Resources } from "./resources.js";
import { inspectXmpFile, structureXmpTags } from "./xmp.js";
import { encodeJsonTagValue } from "./presentation.js";
import { parseArguments } from "./arguments.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/xmp-struct.json", import.meta.url), "utf8"));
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

for (const item of recorded.cases) test(`structured JPEG contact matches recorded ${item.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const result = await invoke(item.args, fs);
  assert.equal(result.exitCode, item.expected.exitCode, result.stderr);
  assert.equal(result.stderr, item.expected.stderr);
  const metadata = JSON.parse(result.stdout);
  if (item.name === "structured") {
    const fields = ["SourceFile", "CreatorContactInfo", "CreatorCity", "CreatorCountry", "Subject"];
    metadata[0] = Object.fromEntries(Object.entries(metadata[0]).filter(([key]) => fields.includes(key)));
  }
  assert.deepEqual(metadata, item.expected.stdout);
  if (item.name === "nested") assert.equal(result.stdout, '[{\n  "SourceFile": "xmp.jpg",\n  "CreatorContactInfo": {\n    "CiAdrCity": "Boston",\n    "CiAdrCtry": "USA"\n  }\n}]\n');
  assert.deepEqual(await readFuseFile(fs, "/xmp.jpg"), input);
  await assert.rejects(readFuseFile(fs, "/xmp.jpg_original"));
});

test("structured contact retains string values, qualification, exclusions and explicit flat selectors", async () => {
  const xml = new TextEncoder().encode('<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:c="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/"><r:Description><c:CreatorContactInfo><r:Description c:CiAdrCity="00123" c:CiAdrCtry="A &amp; &quot;B&quot;"/></c:CreatorContactInfo></r:Description></r:RDF>');
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/contact.xmp", xml);
  const result = await invoke(["-j", "-struct", "-G1", "-XMP:all", "-CreatorCity", "contact.xmp"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "contact.xmp", "XMP-iptcCore:CreatorContactInfo": { CiAdrCity: "00123", CiAdrCtry: 'A & "B"' }, "XMP-iptcCore:CreatorCity": "00123" }]);
  const excluded = await invoke(["-j", "-struct", "-XMP:all", "-x", "CreatorContactInfo", "contact.xmp"], fs);
  assert.equal(excluded.exitCode, 0, excluded.stderr);
  assert.deepEqual(JSON.parse(excluded.stdout), [{ SourceFile: "contact.xmp" }]);
  const empty = new TextEncoder().encode('<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description/></r:RDF>');
  await writeFuseFile(fs, "/empty.xmp", empty);
  const absent = await invoke(["-j", "-struct", "-CreatorContactInfo", "empty.xmp"], fs);
  assert.equal(absent.exitCode, 0, absent.stderr);
  assert.deepEqual(JSON.parse(absent.stdout), [{ SourceFile: "empty.xmp" }]);

  const tags = inspectXmpFile(xml, { signal }).tags;
  const measured = new Resources({ signal });
  const contact = structureXmpTags(tags, [], measured).find(tag => tag.structValue)!;
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => structureXmpTags(tags, [], new Resources({ signal, [limit]: measured.usage[kind] - 1 })), /budget exceeded/);
  }
  const encoded = new Resources({ signal });
  const invocation = parseArguments(["-j", "-struct", "contact.xmp"], encoded.limits);
  encodeJsonTagValue(contact, invocation, encoded);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"], ["output", "maxOutputBytes"]] as const) {
    assert.throws(() => encodeJsonTagValue(contact, invocation, new Resources({ signal, [limit]: encoded.usage[kind] - 1 })), /budget exceeded/);
  }
});

test("SDK and synchronous JSON extraction expose the same nested contact", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const args = createExiftoolArguments({ files: ["xmp.jpg"], format: "json", struct: true, tags: ["CreatorContactInfo"] }, { signal }).args;
  const result = await invoke(args, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), recorded.cases[0].expected.stdout);
  assert.equal(evalSyncExiftool(undefined, args, () => input), result.stdout);
});

test("structured contact honors resource limits and cancellation between files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(recorded.cases[0].args, fs, { limits }), /budget exceeded|output bytes exceeded/);
  }
  const controller = new AbortController(), reason = new Error("cancel between structured contact files");
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const result = await read(...args); controller.abort(reason); return result; };
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { assert.notEqual(args[1], "second.jpg"); return lookup(...args); };
  await assert.rejects(invoke([...recorded.cases[0].args, "second.jpg"], fs, undefined, controller.signal), error => error === reason);
});
