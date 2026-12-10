import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import { addImage, createPresentation, createPptxCommandEngine } from "safe-bash-pptx-engine";
import { pptxCommands } from "../../../src/commands/pptx/index.js";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { Shell } from "../../../src/shell/index.js";

const context = {
  limits: {maxBytes: 262144, maxReads: 1000, chunkBytes: 4096},
  archiveLimits: {maxArchiveBytes: 262144, maxEntryBytes: 65536, maxTotalBytes: 262144, maxMembers: 64, maxPathBytes: 256, maxDepth: 16, maxPaxBytes: 1024, maxTextBytes: 65536, chunkSize: 4096},
  xmlLimits: {maxBytes: 65536, maxNodes: 4000, maxDepth: 32},
  relationshipLimits: {maxBytes: 65536, maxParts: 64, maxRelationships: 64}
};
const pixel = new Uint8Array([71,73,70,56,57,97,1,0,1,0,128,0,0,0,0,0,255,255,255,33,249,4,1,0,0,0,0,44,0,0,0,0,1,0,1,0,0,2,2,68,1,0,59]);
before(() => {
  const timer = globalThis.setTimeout;
  mock.method(globalThis, "setTimeout", ((callback: () => void, delay?: number) => delay === 0 ? setImmediate(callback) : timer(callback, delay)) as typeof setTimeout);
});
after(() => mock.restoreAll());

async function setup() {
  let original = await createPresentation({slides: [{}]}, context);
  for (let i = 0; i < 2; i++) original = await addImage(original, {slide: 1, bytes: pixel, contentType: "image/gif"}, context);
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  for (const [path, content] of Object.entries({"/work": null, "/work/extracted art": null})) {
    if (content === null) await mkdirFusePath(volume, path, { recursive: true });
    else await writeFuseFile(volume, path, typeof content === "string" ? new TextEncoder().encode(content) : content);
  }
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(original));
  const fs = { ...volume };
  const shell = new Shell({fs, cwd: "/work"}).use(pptxCommands({engine: createPptxCommandEngine({context, maxArgumentBytes: 8192, maxOutputBytes: 262144})}));
  return { shell, volume, fs, original };
}
const command = "pptx images extract deck.pptx --output-dir 'extracted art' --allow-partial-output --json";

test("pptx extraction publishes duplicate image occurrences through a quoted virtual script", async () => {
  const {shell, volume, original} = await setup();
  await writeFuseFile(volume, "/work/extract.sh", Buffer.from(command));
  const result = await shell.exec("sh extract.sh");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).affected, 0);
  assert.deepEqual((await readFuseDirectory(volume, "/work/extracted art")).map(entry => Buffer.from(entry.name).toString("utf8")), ["part-000001.gif", "part-000002.gif"]);
  for (const name of (await readFuseDirectory(volume, "/work/extracted art")).map(entry => Buffer.from(entry.name).toString("utf8"))) assert.deepEqual(await readFuseFile(volume, `/work/extracted art/${name}`), pixel);
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), original);
});

test("pptx extraction preflights every collision without publishing earlier files or deleting existing files", async () => {
  const {shell, volume} = await setup();
  const sentinel = new Uint8Array([1, 4, 9]);
  await writeFuseFile(volume, "/work/extracted art/part-000002.gif", Buffer.from(sentinel));
  await writeFuseFile(volume, "/work/extracted art/keep.txt", Buffer.from("keep"));
  const result = await shell.exec(command);
  assert.equal(result.exitCode, 3, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).data, null);
  assert.equal((await statFusePath(volume, "/work/extracted art/part-000001.gif").then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })), false);
  assert.deepEqual(await readFuseFile(volume, "/work/extracted art/part-000002.gif"), sentinel);
  const force = await shell.exec(command + " --force");
  assert.equal(force.exitCode, 0, force.stdout + force.stderr);
  assert.equal(Buffer.from(await readFuseFile(volume, "/work/extracted art/keep.txt")).toString("utf8"), "keep");
});

test("pptx extraction refuses input aliases even with force and requires publication opt-in", async () => {
  const {shell, volume, original} = await setup();
  const unsupported = await shell.exec("pptx images extract deck.pptx --output-dir 'extracted art' --json");
  assert.equal(unsupported.exitCode, 3, unsupported.stdout + unsupported.stderr);
  assert.equal(JSON.parse(unsupported.stdout).errors[0].code, "publication-unsupported");
  await linkFusePath(volume, "/work/deck.pptx", "/work/extracted art/part-000002.gif");
  const result = await shell.exec(command + " --force");
  assert.equal(result.exitCode, 3, result.stdout + result.stderr);
  assert.equal((await statFusePath(volume, "/work/extracted art/part-000001.gif").then(() => true, error => { if (error.code === "ENOENT") return false; throw error; })), false);
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), original);
});

test("pptx extraction preserves exact partial publication reporting on adapter write failures", async () => {
  const {shell, volume, fs} = await setup();
  const publish = fs.publish!;
  fs.publish = async (...args) => {
    if (new TextDecoder().decode(args[1]).endsWith("000002.gif")) throw new FsError("EACCES");
    return publish(...args);
  };
  const result = await shell.exec(command);
  assert.equal(result.exitCode, 3, result.stdout + result.stderr);
  const envelope = JSON.parse(result.stdout);
  assert.equal(envelope.affected, 1);
  assert.deepEqual(envelope.data.outputs.map((item: {path: string}) => item.path), ["extracted art/part-000001.gif"]);
  assert.deepEqual((await readFuseDirectory(volume, "/work/extracted art")).map(entry => Buffer.from(entry.name).toString("utf8")), ["part-000001.gif"]);
});
