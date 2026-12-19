import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createQrencodeCommand } from "../../src/lazy-optional.js";

test("bundled qrencode preserves the owner's execution refusal and destination", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("original");
  await writeFuseFile(fs, "/qr.png", original);
  const reason = new Error("owner refused QR work");
  let checks = 0;
  await assert.rejects(async () => createQrencodeCommand().execute({
    command: "qrencode",
    args: createCommandArguments(["-o", "/qr.png", "HELLO"]).args,
    cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() { assert.fail("unexpected stderr"); } },
    signal: new AbortController().signal,
    checkBudget() { checks++; throw reason; }
  }), error => error === reason);
  assert.equal(checks, 1);
  assert.deepEqual(await readFuseFile(fs, "/qr.png"), original);
});
