import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCsplitCommand } from "./index.js";

// GNU csplit (coreutils 9.4), UTF-8 input: 1\né\nz\n.
// en_US.UTF-8 classes and ranges split before é; C ranges split before z.
for (const fixture of [
  { env: { LC_ALL: "en_US.UTF-8" }, pattern: "[[:alpha:]]", before: "1\n", after: "é\nz\n" },
  { env: { LANG: "en_US.UTF-8" }, pattern: "[a-z]", before: "1\n", after: "é\nz\n" },
  { env: { LC_CTYPE: "en_US.UTF-8", LC_COLLATE: "C" }, pattern: "[a-z]", before: "1\né\n", after: "z\n" },
  { env: { LC_ALL: "C.UTF-8", LANG: "en_US.UTF-8" }, pattern: "[a-z]", before: "1\né\n", after: "z\n" },
  { env: { LC_ALL: "C", LC_CTYPE: "en_US.UTF-8", LC_COLLATE: "en_US.UTF-8" }, pattern: "[[:alpha:]]", before: "1\né\n", after: "z\n" },
  { env: { LC_ALL: "en_US.utf8" }, pattern: "[[=e=]]", before: "1\n", after: "é\nz\n" },
  { env: { LC_ALL: "C.UTF-8" }, pattern: "[[:alpha:]]", before: "1\n", after: "é\nz\n" },
]) {
  test(`csplit locale ${JSON.stringify(fixture.env)} ${fixture.pattern}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    const result = await createCsplitCommand().execute({
      command: "csplit", args: ["-", `/^${fixture.pattern}$/`], cwd: "/", env: fixture.env,
      fs, stdin: toByteSource("1\né\nz\n"), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, `${new TextEncoder().encode(fixture.before).length}\n${new TextEncoder().encode(fixture.after).length}\n`);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx00")), fixture.before);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/xx01")), fixture.after);
    await assert.rejects(readFuseFile(fs, "/xx02"), { code: "ENOENT" });
  });
}
