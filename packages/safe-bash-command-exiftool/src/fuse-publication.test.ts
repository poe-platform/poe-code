import assert from "node:assert/strict";
import test from "node:test";
import {MemoryFileSystem} from "@poe-code/safe-fs/fs/memory";
import {resolveFusePath} from "@poe-code/safe-fs/core";
import {Publication} from "./publication.js";
import type {CommandContext} from "safe-bash-contracts/command";

test("ExifTool publishes through retained FUSE and preserves in-place hardlink identity", async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await memory.writeFile("/input", new TextEncoder().encode("before"));
  await memory.link("/input", "/alias");
  const entry = await resolveFusePath(fs, "/input");
  const publication = new Publication({fs, signal: new AbortController().signal} as CommandContext);
  await publication.publish("/input", new TextEncoder().encode("after"), entry.attr, true);
  assert.equal(new TextDecoder().decode(await memory.readFile("/alias")), "after");
  await publication.close(); await entry.forget(); await fs.destroy();
});
