import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

async function run(fs: FuseFileSystem, suffix: string, files: string[], followSymlinks = false) {
  const values = createCommandArguments([`-i${suffix}`, ...(followSymlinks ? ["--follow-symlinks"] : []), "s/^/X/", ...files]);
  let stdout = "", stderr = "";
  const result = await createSedCommand().execute({
    command: "sed", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString(); } },
    stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString(); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
}

for (const suffix of ["", ".bak"]) {
  for (const [name, files] of [
    ["repeated path", ["a", "a"]],
    ["relative alias", ["a", "./a"]],
    ["hard links", ["a", "hard"]],
    ["followed symlink", ["a", "link"]],
    ["distinct files", ["a", "b"]],
    ["single hard link", ["a"]],
    ["single file", ["a"]],
  ] as const) test(`sed edits ${name} sequentially with suffix ${JSON.stringify(suffix)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/a", Buffer.from("draft\n"), { mode: 0o640 });
      const original = await fs.lookup(fs.root, Buffer.from("a"));
      if (name === "hard links" || name === "single hard link") await fs.link!(original.ino, fs.root, Buffer.from("hard"));
      if (name === "followed symlink") await symlinkFusePath(fs, "a", "/link");
      if (name === "distinct files") await writeFuseFile(fs, "/b", Buffer.from("draft\n"));
      const twice = name === "repeated path" || name === "relative alias" || name === "followed symlink";
      await run(fs, suffix, [...files], name === "followed symlink");
      assert.equal(Buffer.from(await readFuseFile(fs, "/a")).toString(), twice ? "XXdraft\n" : "Xdraft\n");
      assert.equal((await statFusePath(fs, "/a")).mode! & 0o7777, 0o640);
      if (name === "hard links" || name === "distinct files") {
        assert.equal(Buffer.from(await readFuseFile(fs, `/${files[1]}`)).toString(), "Xdraft\n");
        assert.notEqual((await fs.lookup(fs.root, Buffer.from(files[1]!))).ino, (await fs.lookup(fs.root, Buffer.from("a"))).ino);
      }
      if (name === "single hard link") {
        assert.equal(Buffer.from(await readFuseFile(fs, "/hard")).toString(), "draft\n");
        assert.equal((await fs.lookup(fs.root, Buffer.from("hard"))).ino, original.ino);
      }
      if (name === "followed symlink") {
        assert.equal((await statFusePath(fs, "/link", { followFinal: false })).type, "symlink");
        assert.equal(Buffer.from(await readFuseFile(fs, "/link")).toString(), "XXdraft\n");
        await assert.rejects(statFusePath(fs, "/link.bak"), { code: "ENOENT" });
      }
      if (suffix) {
        assert.equal(Buffer.from(await readFuseFile(fs, "/a.bak")).toString(), twice ? "Xdraft\n" : "draft\n");
        const backup = await fs.lookup(fs.root, Buffer.from("a.bak"));
        assert.notEqual(backup.ino, (await fs.lookup(fs.root, Buffer.from("a"))).ino);
        assert.equal(backup.attr.mode! & 0o7777, 0o640);
        if (twice) assert.notEqual(backup.ino, original.ino);
        else assert.equal(backup.ino, original.ino);
        if (name === "hard links" || name === "distinct files") {
          assert.equal(Buffer.from(await readFuseFile(fs, `/${files[1]}.bak`)).toString(), "draft\n");
          if (name === "hard links") {
            assert.equal((await fs.lookup(fs.root, Buffer.from("hard.bak"))).ino, original.ino);
            assert.equal(backup.attr.nlink, 2n);
          }
        }
      } else await assert.rejects(statFusePath(fs, "/a.bak"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });

  test(`sed edits the same file in separate invocations with suffix ${JSON.stringify(suffix)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/a", Buffer.from("draft\n"));
      await run(fs, suffix, ["a"]);
      await run(fs, suffix, ["a"]);
      assert.equal(Buffer.from(await readFuseFile(fs, "/a")).toString(), "XXdraft\n");
      if (suffix) assert.equal(Buffer.from(await readFuseFile(fs, "/a.bak")).toString(), "Xdraft\n");
    } finally { await fs.destroy(); }
  });
}
