import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createMemoryFuseFileSystem, FsError, mkdirFusePath, readFuseFile, writeFuseFile
} from "@poe-platform/safe-fs/core";
import { findBase, resolve, resolvePromptDocument } from "@poe-code/config-extends-rust";

test("configuration consumers share the caller's public SafeFS runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/work");
  await writeFuseFile(fs, "/work/job.md", new TextEncoder().encode("Hello {{name}}"));
  assert.deepEqual(await findBase("job", ["/work"], fs), {
    filePath: "/work/job.md", content: "Hello {{name}}"
  });
  const document = await resolve([
    { source: "document", filePath: "/work/job.md", content: "Hello {{name}}" }
  ], { fs, view: { name: "World" } });
  assert.equal(document.data.prompt, "Hello World");
  const prompt = await resolvePromptDocument({
    cwd: "/work", filePath: "job.md", fs, variables: { name: "World" }
  });
  assert.equal(prompt.prompt, "Hello World");

  // Helpers can construct errors themselves, before calling the adapter.
  // A second installed SafeFS copy produces a different FsError class here.
  await assert.rejects(findBase("job\0", ["/work"], fs),
    error => error.constructor === FsError && error.code === "EINVAL");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/job.md")), "Hello {{name}}");
});
