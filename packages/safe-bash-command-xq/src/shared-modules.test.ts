import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createXqCommand } from "./index.js";

test("xq reuses shared jq modules and observes edits on the next invocation", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/lib");
  for (let level = 0; level <= 11; level++) {
    const imports = level ? `include "a${level - 1}"; include "b${level - 1}";` : "";
    for (const name of ["a", "b"]) await writeFuseFile(fs, `/lib/${name}${level}.jq`, new TextEncoder().encode(`${imports} def value: ${level};`));
  }
  const command = createXqCommand();
  for (const expected of [11, 42]) {
    if (expected === 42) await writeFuseFile(fs, "/lib/a11.jq", new TextEncoder().encode('include "a10"; include "b10"; def value: 42;'));
    let reads = 0, stdout = "", stderr = "";
    const result = await command.execute({
      command: "xq", args: ["-c", "-L", "/lib", 'import "a11" as top; top::value'],
      cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource("<root/>"),
      fs: {
        ...fs,
        async open(...args) { reads++; return fs.open(...args); },
        async openSnapshot(...args) { reads++; return fs.openSnapshot!(...args); },
      },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, `${expected}\n`);
    assert.equal(stderr, "");
    assert.equal(reads, 23);
  }
});
