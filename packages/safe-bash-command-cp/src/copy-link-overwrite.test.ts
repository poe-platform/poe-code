import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, readlinkFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

// GNU cp keeps an existing destination by default for both link types.
// An affirmative -i permits hard-link replacement, but not symlink replacement.
for (const link of ["-l", "-s"]) {
  for (const option of ["", "-f", "--remove-destination", "-b", "-n", "-i", "new"]) {
    test(`cp ${link} ${option || "without overwrite options"} handles an unrelated destination`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const sourceBytes = new TextEncoder().encode("SOURCE\n");
        const oldBytes = new TextEncoder().encode("OLD\n");
        await writeFuseFile(fs, "/src", sourceBytes);
        if (option !== "new") await writeFuseFile(fs, "/dest", oldBytes);
        const original = option === "new" ? undefined : await statFusePath(fs, "/dest");
        let stdout = "", stderr = "";
        const result = await createCpCommand().execute({
          command: "cp", args: [link, ...option && option !== "new" ? [option] : [], "src", "dest"],
          fs, cwd: "/", env: {}, signal: new AbortController().signal,
          stdin: toByteSource("y\n"),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        const fails = option === "" || option === "-i" && link === "-s";
        assert.equal(result.exitCode, fails ? 1 : 0, stderr);
        assert.equal(stdout, "");
        if (fails) assert.match(stderr, /file (already )?exists/i);
        else assert.equal(stderr, option === "-i" ? "cp: overwrite 'dest'? " : "");
        if (option === "-i") assert.ok(stderr.startsWith("cp: overwrite 'dest'? "), stderr);

        const source = await statFusePath(fs, "/src");
        const destination = await statFusePath(fs, "/dest", { followFinal: false });
        const preserved = fails || option === "-n";
        assert.equal(destination.type, preserved || link === "-l" ? "file" : "symlink");
        assert.deepEqual(await readFuseFile(fs, "/dest"), preserved ? oldBytes : sourceBytes);
        if (preserved) {
          assert.equal(destination.ino, original!.ino);
          assert.notEqual(destination.ino, source.ino);
          await writeFuseFile(fs, "/src", new TextEncoder().encode("CHANGED\n"));
          assert.deepEqual(await readFuseFile(fs, "/dest"), oldBytes);
        } else if (link === "-l") assert.equal(destination.ino, source.ino);
        else assert.equal(await readlinkFusePath(fs, "/dest"), "src");
        if (option === "-b") {
          assert.deepEqual(await readFuseFile(fs, "/dest~"), oldBytes);
          assert.equal((await statFusePath(fs, "/dest~")).ino, original!.ino);
        }
      } finally { await fs.destroy(); }
    });
  }
}
