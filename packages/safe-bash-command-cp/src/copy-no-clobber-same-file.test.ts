import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

// Expected skips, copies, and same-file failures recorded with GNU coreutils 9.7 and 9.12.
for (const options of [["-n"], ["--no-clobber"], ["-fn"], ["-nf"], ["-i", "-n"], ["-P", "-n"], ["--update=none"], [], ["-n", "-i"]]) {
  for (const target of ["source", "./source", "hard", "link", "new", "existing"]) {
    test(`cp ${[...options, "source", target].join(" ")} preserves effective no-clobber behavior`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const contents = new TextEncoder().encode("unchanged\n");
        const kept = new TextEncoder().encode("keep\n");
        await writeFuseFile(fs, "/source", contents);
        await writeFuseFile(fs, "/existing", kept);
        await linkFusePath(fs, "/source", "/hard");
        await symlinkFusePath(fs, "source", "/link");
        const original = await statFusePath(fs, "/source");
        const originalLink = await statFusePath(fs, "/link", { followFinal: false });
        let stdout = "", stderr = "";
        const result = await createCpCommand().execute({
          command: "cp", args: [...options, "source", target], cwd: "/", fs, env: { LC_ALL: "C" },
          stdin: toByteSource("y\n"), signal: new AbortController().signal,
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        });
        const interactive = options.at(-1) === "-i";
        const skips = options.length > 0 && !interactive;
        const sameFile = target !== "new" && target !== "existing";
        assert.deepEqual({ ...result, stdout, stderr }, {
          exitCode: sameFile && !skips ? 1 : 0,
          stdout: "",
          stderr: sameFile && !skips ? `cp: 'source' and '${target}' are the same file\n`
            : interactive && target === "existing" ? "cp: overwrite 'existing'? " : "",
        });
        for (const path of ["/source", "/hard", "/link"]) {
          assert.deepEqual(await readFuseFile(fs, path), contents);
          const stat = await statFusePath(fs, path);
          assert.equal(stat.ino, original.ino);
          assert.equal(stat.nlink, original.nlink);
        }
        assert.equal((await statFusePath(fs, "/link", { followFinal: false })).ino, originalLink.ino);
        assert.equal(await readlinkFusePath(fs, "/link"), "source");
        assert.deepEqual(await readFuseFile(fs, "/existing"), target === "existing" && !skips ? contents : kept);
        if (target === "new") assert.deepEqual(await readFuseFile(fs, "/new"), contents);
      } finally { await fs.destroy(); }
    });
  }
}
