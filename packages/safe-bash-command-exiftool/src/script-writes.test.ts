import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool, type ExiftoolCommandOptions } from "./command.js";
import { createExiftoolArguments } from "./sdk.js";
import { fixture } from "../tests/fixtures.js";
import { editPng, inspectPng } from "./png.js";

const signal = new AbortController().signal;
const original = fixture("original");
const first = fixture("first");
const second = editPng(fixture("second"), [{ name: "Description", operation: "set", value: "details" }], { signal });
const json = '[{"SourceFile":"./target.png","Title":"imported","Description":"two\\nlines"}]';
const csv = 'SourceFile,Title,Description\r\ntarget.png,"New, title","two\nlines"\r\n';

async function invoke(args: readonly string[], options?: ExiftoolCommandOptions, extra: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of [["target.png", original], ["first.png", first], ["second.png", second], ["target.sidecar.png", second]] as const) await writeFuseFile(fs, "/" + name, bytes);
  for (const [name, text] of Object.entries({ "tags.json": json, "tags.csv": csv, ...extra })) await writeFuseFile(fs, "/" + name, new TextEncoder().encode(text));
  let stdout = "", stderr = "";
  const result = await createExiftoolCommand(options).execute({ command: "exiftool", args, fs, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual(await readFuseFile(fs, "/first.png"), first);
  assert.deepEqual(await readFuseFile(fs, "/second.png"), second);
  const bytes = await readFuseFile(fs, "/target.png");
  const tags = Object.fromEntries(inspectPng(bytes, { signal }).tags.map(tag => [tag.name, tag.value]));
  return { ...result, stdout, stderr, fs, bytes, tags };
}

// Recorded ExifTool 13.59: copies/imports and explicit assignments apply in argv order.
for (const before of [true, false]) test(`copy with explicit assignment ${before ? "before" : "after"} source`, async () => {
  const copy = ["-tagsFromFile", "first.png", "-Title"];
  const args = before ? ["-Title=explicit", ...copy] : [...copy, "-Title=explicit"];
  const result = await invoke([...args, "target.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.tags.Title, before ? "first" : "explicit");
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(result.fs, "/target.png_original"), original);
});

test("multiple sources retain their selectors and filename templates use the target", async () => {
  const result = await invoke(["-tagsFromFile", "first.png", "-Title", "-tagsFromFile", "%d%f.sidecar.%e", "-Description", "-overwrite_original", "target.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.tags.Title, "first");
  assert.equal(result.tags.Description, "details");
  await assert.rejects(readFuseFile(result.fs, "/target.png_original"));
});

test("copy templates interpolate admitted tags without evaluating expressions", async () => {
  const result = await invoke(["-tagsFromFile", "second.png", "-Title<${Title}: $Description", "target.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.tags.Title, "second: details");
  assert.equal(result.tags.Description, undefined);
  const rejected = await invoke(["-tagsFromFile", "second.png", "-Title<${Title;system('x')}", "target.png"]);
  assert.equal(rejected.exitCode, 1);
  assert.deepEqual(rejected.bytes, original);
});

for (const [format, title] of [["json", "imported"], ["csv", "New, title"]] as const) test(`${format} imports selected records with ordinary backup publication`, async () => {
  const result = await invoke([`-${format}=tags.${format}`, "target.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.tags.Title, title);
  assert.equal(result.tags.Description, "two\nlines");
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "    1 image files updated\n");
  assert.deepEqual(await readFuseFile(result.fs, "/target.png_original"), original);
});

test("import selection and following explicit assignment preserve other tags", async () => {
  const result = await invoke(["-json=tags.json", "-Title", "-Title=explicit", "target.png"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.tags.Title, "explicit");
  assert.equal(result.tags.Description, undefined);
});

test("malformed imports and missing copy sources leave the target untouched", async () => {
  for (const [args, extra] of [
    [["-json=bad.json"], { "bad.json": '[{"SourceFile":"target.png","Title":{"bad":true}}]' }],
    [["-csv=bad.csv"], { "bad.csv": 'SourceFile,Title\ntarget.png,"unclosed' }],
    [["-tagsFromFile", "absent.png", "-Title", "-Title=new"], {}],
  ] as const) {
    const result = await invoke([...args, "target.png"], undefined, extra);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.bytes, original);
    await assert.rejects(readFuseFile(result.fs, "/target.png_original"));
  }
});

test("imports and copy templates count their inputs and work before publication", async () => {
  for (const args of [["-json=tags.json"], ["-tagsFromFile", "%d%f.sidecar.%e", "-Description"]]) {
    await assert.rejects(invoke([...args, "target.png"], { limits: { maxInputBytes: original.length } }), /input budget exceeded/);
  }
});

test("SDK preserves copy and import parity; sync defers unsupported write effects", async () => {
  const copy = createExiftoolArguments({ files: ["target.png"], tagsFromFile: "first.png", tags: ["Title"], assignments: [{ name: "Title", operation: "set", value: "explicit" }] }, { signal });
  assert.equal((await invoke(copy.args)).tags.Title, "explicit");
  let writes = 0;
  assert.equal(evalSyncExiftool(undefined, ["-json=tags.json", "target.png"], () => original, () => { writes++; return true; }), undefined);
  assert.equal(writes, 0);
});

test("SDK exposes multi-source copies, templates and CSV/JSON imports", async () => {
  const copy = createExiftoolArguments({ files: ["target.png"], tagsFromFile: [
    { file: "first.png", tags: ["Title"] }, { file: "%d%f.sidecar.%e", copies: { Description: "${Title}: $Description" } },
  ] }, { signal });
  const copied = await invoke(copy.args);
  assert.equal(copied.exitCode, 0, copied.stderr);
  assert.equal(copied.tags.Title, "first");
  assert.equal(copied.tags.Description, "second: details");
  for (const format of ["csv", "json"] as const) {
    const imported = createExiftoolArguments({ files: ["target.png"], importFile: { file: "tags." + format, format }, tags: ["Title"] }, { signal });
    const result = await invoke(imported.args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.tags.Title, format === "csv" ? "New, title" : "imported");
    assert.equal(result.tags.Description, undefined);
  }
});

test("CSV imports honor separators and JSON imports match normalized SourceFile paths", async () => {
  const result = await invoke(["-csvDelim", ";", "-csv=semi.csv", "target.png"], undefined, { "semi.csv": 'SourceFile;Title\n./target.png;"A;B"\n' });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.tags.Title, "A;B");
  const qualified = await invoke(["-json=groups.json", "-PNG:Title", "target.png"], undefined, { "groups.json": '[{"SourceFile":"/target.png","PNG:Title":"qualified","FileSize":123}]' });
  assert.equal(qualified.exitCode, 0, qualified.stderr);
  assert.equal(qualified.tags.Title, "qualified");
});

test("JSON list imports retain every XMP list member", async () => {
  const result = await invoke(["-json=list.json", "target.xmp"], undefined, {
    "target.xmp": '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description/></rdf:RDF>',
    "list.json": '[{"SourceFile":"target.xmp","Creator":["Blue, green","Red"]}]',
  });
  assert.equal(result.exitCode, 0, result.stderr);
  const { inspectXmpFile } = await import("./xmp.js");
  const tags = inspectXmpFile(await readFuseFile(result.fs, "/target.xmp"), { signal }).tags;
  assert.deepEqual(tags.find(tag => tag.name === "Creator")?.listValues, ["Blue, green", "Red"]);
});

test("each import format validates the source before publication", async () => {
  const result = await invoke(["-json=mixed.data", "-csv=mixed.data", "target.png"], undefined, { "mixed.data": json });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.bytes, original);
});
