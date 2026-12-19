import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSvgoCommand } from "../src/commands/svgo/index.js";

test("bundled svgo preserves owner refusal and optimizes with an accepting owner", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="32" height="32" fill="red"/></svg>';
  const original = new TextEncoder().encode("original");
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    command: "svgo", args: createCommandArguments(["in.svg", "--multipass", "-q", "-o", "out.svg"]).args,
    fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }
  };
  try {
    await writeFuseFile(fs, "/in.svg", new TextEncoder().encode(source));
    await writeFuseFile(fs, "/out.svg", original);
    const reason = new RangeError("owner refused SVG work");
    let checks = 0;
    await assert.rejects(async () => createSvgoCommand().execute({ ...context, checkBudget() {
      checks++;
      throw reason;
    } }), error => error === reason);
    assert.equal(checks, 1);
    assert.deepEqual(await readFuseFile(fs, "/out.svg"), original);
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, []);
    checks = 0;
    assert.deepEqual(await createSvgoCommand().execute({ ...context, checkBudget() { checks++; } }), { exitCode: 0 });
    assert.ok(checks > 1);
    assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/out.svg")).includes('<path fill="red"'));
    assert.deepEqual(stdout, []);
    assert.deepEqual(stderr, []);
  } finally { await fs.destroy(); }
});
