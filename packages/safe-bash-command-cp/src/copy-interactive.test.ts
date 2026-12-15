import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

// Recorded with GNU coreutils 9.4 and glibc 2.39: C yesexpr is ^[yY],
// en_US.UTF-8 yesexpr is ^[+1yY]. Declining an overwrite returns status 1.
for (const [env, answer, accepted] of [
  [{ LC_ALL: "C" }, "y\n", true],
  [{ LC_ALL: "POSIX" }, "YES\n", true],
  [{ LC_ALL: "C.UTF-8" }, "+\n", false],
  [{ LC_ALL: "en_US.UTF-8" }, "+\n", true],
  [{ LC_ALL: "en_US.utf8" }, "1\n", true],
  [{ LC_ALL: "en_US.UTF-8" }, "no\n", false],
  [{ LC_ALL: "en_US.UTF-8" }, " yes\n", false],
  [{ LC_ALL: "en_US.UTF-8" }, "", false],
  [{ LC_ALL: "C", LC_MESSAGES: "en_US.UTF-8", LANG: "en_US.UTF-8" }, "1\n", false],
  [{ LC_ALL: "", LC_MESSAGES: "en_US.UTF-8", LANG: "C" }, "1\n", true],
  [{ LC_MESSAGES: "C", LANG: "en_US.UTF-8" }, "+\n", false],
  [{ LC_MESSAGES: "", LANG: "en_US.UTF-8" }, "+\n", true],
  [{ LANG: "C", LC_CTYPE: "en_US.UTF-8" }, "+\n", false],
] as const) {
  test(`cp -i with ${JSON.stringify(env)} and ${JSON.stringify(answer)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/source", new TextEncoder().encode("new"));
      await writeFuseFile(fs, "/target", new TextEncoder().encode("keep"));
      let stdout = "", stderr = "";
      const result = await createCpCommand().execute({
        command: "cp", args: ["-i", "source", "target"], cwd: "/", fs, env,
        stdin: toByteSource(answer), signal: new AbortController().signal,
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: accepted ? 0 : 1, stdout: "", stderr: "cp: overwrite 'target'? ",
      });
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/target")), accepted ? "new" : "keep");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/source")), "new");
    } finally { await fs.destroy(); }
  });
}
