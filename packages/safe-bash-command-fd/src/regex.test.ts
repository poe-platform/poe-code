import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFdCommand, evalSyncFd } from "./index.js";

// fd 10.2.0 uses Rust regex with dot_matches_new_line(true).
for (const [pattern, name, matches] of [
  ["(?P<stem>foo)", "foo", true],
  ["(?x) f o o", "foo", true],
  ["^a.b$", "a\nb", true],
  ["(?-s)^a.b$", "a\nb", false],
  ["(?i)^foo$", "FOO", true],
  ["(?-i)^foo$", "FOO", false],
  ["^fo+$", "foo", true],
  ["^fo+$", "bar", false],
  ["(?=foo)foo", "foo", null],
  ["(foo)\\1", "foofoo", null],
] as const) {
  test(`fd Rust regex: ${JSON.stringify(pattern)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    let stdout = "", stderr = "";
    try {
      const result = await createFdCommand().execute({
        command: "fd", args: ["-0", pattern], cwd: "/work", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, matches === null ? 1 : 0, stderr);
      assert.equal(stdout, matches ? `./${name}\0` : "");
      if (matches === null) assert.ok(stderr.startsWith("fd: "), stderr);
      else assert.equal(stderr, "");
    } finally { await fs.destroy(); }
  });
}

for (const pattern of ["^a.b$", "(?=foo)foo", "(?P<stem>foo)", "[a-z&&[^aeiou]]"]) {
  test(`fd sync delegates Rust regex: ${pattern}`, () => {
    assert.equal(evalSyncFd(["-I", pattern], "/work", () => ({
      type: "directory", size: 0, children: [{ name: "a\nb", type: "file", size: 0 }],
    })), undefined);
  });
}
