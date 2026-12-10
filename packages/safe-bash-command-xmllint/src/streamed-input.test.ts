import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createXmllintCommand } from "./index.js";

for (const file of [false, true]) test(`XML parsing stops its input at a node limit (file=${file})`, async () => {
  let closed = false, diagnostics = "";
  const source = { async *[Symbol.asyncIterator](): AsyncGenerator<Uint8Array, void> {
    try {
      yield new TextEncoder().encode("<r><x/>");
      assert.fail("XML parser must enforce its node budget before requesting another chunk");
    } finally { closed = true; }
  } };
  const fs = createMemoryFuseFileSystem();
  const core = fs;
  await writeFuseFile(fs, "/input.xml", new TextEncoder().encode("<r><x/>"));
  const iterator = source[Symbol.asyncIterator]();
  const injected = { ...core,
    async read() { const next = await iterator.next(); return next.done ? new Uint8Array() : next.value; },
    async release(...args: Parameters<typeof core.release>) { await iterator.return(undefined); await core.release(...args); },
  };
  const result = await createXmllintCommand({ limits: { maxNodes: 1 } }).execute({ command: "xmllint",
    ...createCommandArguments(["--noout", ...(file ? ["/input.xml"] : [])]),
    cwd: "/", env: {}, fs: injected, signal: new AbortController().signal, stdin: source,
    stdout: { async write() { assert.fail("--noout must not emit XML"); } },
    stderr: { async write(bytes) { diagnostics += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 5, diagnostics);
  assert.equal(closed, true);
});
