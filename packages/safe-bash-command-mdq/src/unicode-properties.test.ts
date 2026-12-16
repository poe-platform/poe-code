import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { toByteSource } from "safe-bash-contracts/io";
import { mdq } from "./index.js";

// mdq 0.10.0 uses regex-syntax 0.8.10 Unicode property syntax. Each
// selector must return the matching paragraph without a compilation error.
for (const property of ["age=3.0", "lowercaseletter", "gc:Ll", "Ll"]) {
  test(`mdq selects paragraphs using Unicode ${property}`, async () => {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const fs = createMemoryFuseFileSystem();
    const result = await mdq({
      command: "mdq", args: [`P: /\\p{${property}}/`], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: toByteSource(new TextEncoder().encode("😀\n\nalpha\n")),
      stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.equal(Buffer.concat(stdout).toString(), "alpha\n");
    assert.equal(Buffer.concat(stderr).toString(), "");
  });
}
