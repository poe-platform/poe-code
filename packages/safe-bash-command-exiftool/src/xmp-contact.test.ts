import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { inspectXmpFile } from "./xmp.js";
import { Resources } from "./resources.js";

const recorded = JSON.parse(await readFile(new URL("./fixtures/xmp-contact.json", import.meta.url), "utf8"));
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

test("JPEG CreatorContactInfo matches recorded selected and unfiltered flat reads without changing input", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  assert.deepEqual(await invoke(recorded.args, fs), recorded.expected);
  const flat = await invoke(["-j", "xmp.jpg"], fs);
  assert.equal(flat.exitCode, 0, flat.stderr);
  assert.equal(flat.stderr, "");
  const metadata = JSON.parse(flat.stdout)[0];
  assert.deepEqual({ CreatorCity: metadata.CreatorCity, CreatorCountry: metadata.CreatorCountry }, recorded.flat);
  assert.deepEqual(await readFuseFile(fs, "/xmp.jpg"), input);
  await assert.rejects(readFuseFile(fs, "/xmp.jpg_original"));
});

test("SDK and synchronous contact selectors retain the XMP IPTC Core group", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  const args = createExiftoolArguments({ files: ["xmp.jpg"], format: "json", groupFamily: 1, tags: ["XMP:CreatorCity", "XMP-iptcCore:CreatorCountry"] }, { signal }).args;
  const result = await invoke(args, fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{ SourceFile: "xmp.jpg", "XMP-iptcCore:CreatorCity": "Boston", "XMP-iptcCore:CreatorCountry": "USA" }]);
  assert.equal(evalSyncExiftool(undefined, recorded.args, () => input), recorded.expected.stdout);
});

const rdf = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
const iptc = "http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/";
for (const content of [
  '<c:CreatorContactInfo r:parseType="Resource"><c:CiAdrCity>00123</c:CiAdrCity><c:CiAdrCtry>456</c:CiAdrCtry></c:CreatorContactInfo>',
  '<c:CreatorContactInfo><r:Description c:CiAdrCity="00123" c:CiAdrCtry="456"/></c:CreatorContactInfo>',
  '<c:CreatorContactInfo c:CiAdrCity="00123" c:CiAdrCtry="456"/>',
]) test(`contact structure supports RDF spelling: ${content}`, async () => {
  const xml = new TextEncoder().encode(`<r:RDF xmlns:r="${rdf}" xmlns:c="${iptc}" xmlns:other="urn:other"><r:Description>
    <c:CiAdrCity>top-level</c:CiAdrCity><other:CreatorContactInfo><c:CiAdrCity>wrong parent namespace</c:CiAdrCity></other:CreatorContactInfo>
    <c:CreatorContactInfo r:parseType="Resource"><other:CiAdrCity>wrong field namespace</other:CiAdrCity></c:CreatorContactInfo>
    ${content}</r:Description></r:RDF>`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/contact.xmp", xml);
  const result = await invoke(["-j", "-CreatorCity", "-CreatorCountry", "contact.xmp"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),
    [{ SourceFile: "contact.xmp", CreatorCity: "00123", CreatorCountry: "456" }]);
});

test("contact reads retain cumulative resource limits and cancellation between files", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/xmp.jpg", input);
  for (const limits of [{ maxWork: 1 }, { maxRetainedBytes: 1 }, { maxOutputBytes: 1 }]) {
    await assert.rejects(invoke(recorded.args, fs, { limits }), /budget exceeded|output bytes exceeded/);
  }
  const controller = new AbortController(), reason = new Error("cancel between contact files");
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { const result = await read(...args); controller.abort(reason); return result; };
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => { assert.notEqual(args[1], "second.jpg"); return lookup(...args); };
  await assert.rejects(invoke([...recorded.args, "second.jpg"], fs, undefined, controller.signal), error => error === reason);
});

test("flattened contact values are admitted before retaining their metadata", () => {
  const xml = new TextEncoder().encode(`<r:RDF xmlns:r="${rdf}" xmlns:c="${iptc}"><r:Description><c:CreatorContactInfo r:parseType="Resource"><c:CiAdrCity>Boston</c:CiAdrCity><c:CiAdrCtry>USA</c:CiAdrCtry></c:CreatorContactInfo></r:Description></r:RDF>`);
  const measured = new Resources({ signal });
  inspectXmpFile(xml, measured);
  for (const [kind, limit] of [["work", "maxWork"], ["retained", "maxRetainedBytes"]] as const) {
    assert.throws(() => inspectXmpFile(xml, { signal, [limit]: measured.usage[kind] - 1 }), /budget exceeded/);
  }
});
