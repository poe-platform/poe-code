import assert from "node:assert/strict";
import {it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-platform/safe-fs/core";
import {PagedStorage, PagedStorageCache} from "@poe-platform/safe-fs/storage";
import {BackedJson, indexJsonObjects, parseBackedJson} from "./index.js";

it("shares caller storage across parsing, indexing and streamed replay", async () => {
  const fs = createMemoryFuseFileSystem();
  const context = {fs, cwd: "/", env: {}, signal: new AbortController().signal};
  const cache = new PagedStorageCache(1);
  const storage = new PagedStorage(context, 1, cache);
  const scratch = new PagedStorage(context, 1, cache);
  const cooperate = async () => {context.signal.throwIfAborted();};
  const tree = new BackedJson(storage, cooperate);
  const input = '{"z":0,"2":"' + "é".repeat(9000) + '","z":1,"1":true}';
  try {
    await parseBackedJson((async function* () {yield input;})(), tree, scratch, cooperate,
      (_offset, message) => {throw new SyntaxError(message);}, undefined, true);
    const order = await indexJsonObjects(tree, scratch, cooperate);
    let output = "";
    const decoder = new TextDecoder();
    for await (const bytes of tree.chunks(tree.rootPosition, order)) output += decoder.decode(bytes, {stream: true});
    output += decoder.decode();
    assert.equal(output, JSON.stringify(JSON.parse(input)));
    assert.ok(cache.residentBytes > 0);
    assert.ok(cache.residentBytes <= cache.pageBytes);
    // JSON traversal must leave caller-owned storage usable until explicitly closed.
    assert.equal(await tree.smallText((await tree.property(tree.rootPosition, "z"))!, 1), "0");
  } finally {
    await storage.close();
    await scratch.close();
    try {
      assert.equal(cache.residentBytes, 0);
      assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    } finally {
      await fs.destroy();
    }
  }
});
