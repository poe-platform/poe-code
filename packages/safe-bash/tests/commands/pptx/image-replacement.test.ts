import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test, { before, after, mock } from "node:test";
import { addImage, createPresentation, createPptxCommandEngine, readImages } from "safe-bash-pptx-engine";
import { pptxCommands } from "../../../src/commands/pptx/index.js";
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

test("pptx replacement publishes through a quoted virtual script and protects the image source", async () => {
  let original = await createPresentation({slides: [{}]}, context);
  for (let i = 0; i < 2; i++) original = await addImage(original, {slide: 1, bytes: pixel, contentType: "image/gif", altText: "Harbor"}, context);
  const volume = createMemoryFuseFileSystem();
  await mkdirFusePath(volume, "/work");
  await writeFuseFile(volume, "/work/deck.pptx", Buffer.from(original));
  const changed = pixel.slice();
  changed[13] = 128;
  await writeFuseFile(volume, "/work/new art.gif", Buffer.from(changed));
  await writeFuseFile(volume, "/work/replace.sh", Buffer.from("pptx images replace deck.pptx --slide 1 --image 1 --file 'new art.gif' --alt-text 'Harbor & tide' --output changed.pptx --json"));
  const fs = { ...volume };
  const shell = new Shell({fs, cwd: "/work"}).use(pptxCommands({engine: createPptxCommandEngine({context, maxArgumentBytes: 8192, maxOutputBytes: 262144})}));
  const result = await shell.exec("sh replace.sh");
  assert.equal(result.exitCode, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).affected, 1);
  const images = await readImages(await readFuseFile(volume, "/work/changed.pptx"), {}, context);
  assert.equal(images.occurrences[0]!.altText, "Harbor & tide");
  assert.equal(images.occurrences[1]!.altText, "Harbor");
  assert.notEqual(images.occurrences[0]!.sha256, images.occurrences[1]!.sha256);
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), original);
  const overwrite = await shell.exec("pptx images replace deck.pptx --slide 1 --image 1 --file 'new art.gif' --output 'new art.gif' --force --json");
  assert.notEqual(overwrite.exitCode, 0);
  assert.deepEqual(await readFuseFile(volume, "/work/new art.gif"), changed);
  const sentinel = new Uint8Array([9, 2, 6]);
  await writeFuseFile(volume, "/work/cancelled.pptx", Buffer.from(sentinel));
  const controller = new AbortController();
  const reason = new Error("Cancel before destination publication");
  const lookup = fs.lookup;
  let destinationObserved = false;
  fs.lookup = async (parent, name, options) => {
    if (new TextDecoder().decode(name) === "cancelled.pptx") {
      destinationObserved = true;
      controller.abort(reason);
      options?.signal?.throwIfAborted();
    }
    return lookup(parent, name, options);
  };
  await assert.rejects(shell.exec("pptx images replace deck.pptx --slide 1 --image 1 --file 'new art.gif' --output cancelled.pptx --force --json", {signal: controller.signal}), error => error === reason);
  assert.equal(destinationObserved, true);
  assert.deepEqual(await readFuseFile(volume, "/work/cancelled.pptx"), sentinel);
  assert.deepEqual(await readFuseFile(volume, "/work/deck.pptx"), original);
});
