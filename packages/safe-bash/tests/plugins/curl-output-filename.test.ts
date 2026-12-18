import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { portableRuntime } from "../helpers/portable-runtime.js";

test("bundled curl admits expanded output filenames before dispatch", async context => {
  const { api } = await portableRuntime(`
    export { Shell } from "./src/shell/index.ts";
    export { createMemoryFuseFileSystem } from "./src/fs/memory/index.ts";
    export { curlCommands } from "./src/commands/curl/index.ts";
  `);
  const fs = api.createMemoryFuseFileSystem();
  let requests = 0;
  const shell = new api.Shell({ fs }).use(api.curlCommands({
    authorize: () => true, limits: { maxBufferBytes: 256, maxUrls: 4 },
    transport: async () => {
      requests++;
      return { status: 200, statusText: "OK", headers: [],
        body: { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode("body"); } }, async dispose() {} };
    },
  }));
  context.after(() => shell.dispose());
  const url = `https://example.test/{${"a".repeat(32)}}`;
  const rejected = await shell.exec(`curl -o '${"#1".repeat(32)}' '${url}'`);
  assert.equal(rejected.exitCode, 2, rejected.stderr);
  assert.ok(rejected.stderr.includes("Output filename exceeds host buffer limit"), rejected.stderr);
  assert.equal(requests, 0);
  const boundary = await shell.exec(`curl -o '/${"#1".repeat(7)}${"b".repeat(31)}' '${url}'`);
  assert.equal(boundary.exitCode, 0, boundary.stderr);
  assert.equal(requests, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/${"a".repeat(224)}${"b".repeat(31)}`)), "body");
});
