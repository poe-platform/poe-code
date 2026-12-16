import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import * as admission from "./commands/directory-admission.js";

for (const maxEntries of [1, 2]) test(`byte directory admission preserves names and limit ${maxEntries}`, async context => {
  const backing = createMemoryFuseFileSystem();
  context.after(() => backing.destroy());
  await writeFuseFile(backing, "/a", new Uint8Array());
  await writeFuseFile(backing, "/é", new Uint8Array());
  const fs = { ...backing, async readdir(...args: Parameters<typeof backing.readdir>) {
    const page = await backing.readdir(...args);
    return { ...page, entries: page.entries.map(entry => entry.name[0] === 97 ? { ...entry, name: Uint8Array.of(255) } : entry) };
  } };
  const open = context.mock.method(fs, "opendir");
  const close = context.mock.method(fs, "releasedir");
  const read = admission.createByteDirectoryReader(maxEntries);
  const reading = read({ fs, signal: new AbortController().signal }, "/", true);
  if (maxEntries === 1) await assert.rejects(reading, { code: "EFBIG" });
  else assert.deepEqual((await reading).map(entry => entry.name), [new TextEncoder().encode("é"), Uint8Array.of(255)]);
  assert.equal(open.mock.callCount(), close.mock.callCount());
});
