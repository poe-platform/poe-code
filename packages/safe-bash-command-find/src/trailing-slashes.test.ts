import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createFindCommand } from "./index.js";

// GNU find 4.9/4.10 preserve the root's separators in %p and matching,
// while %P stays relative and %H remains the original operand.
for (const root of ["tree", "tree/", "tree//", "tree///", "./tree//"]) {
  const prefix = root.endsWith("/") ? root : `${root}/`;
  for (const action of ["print0", "printf", "path", "not path", "regex"]) {
    test(`find preserves ${root} through ${action}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await mkdirFusePath(fs, "/tree/sub", { recursive: true });
      await writeFuseFile(fs, "/tree/é", Buffer.from("content"));
      await writeFuseFile(fs, "/tree/sub/leaf", Buffer.from("nested"));
      const expression = action === "printf" ? ["-printf", "%p|%P|%H\\0"]
        : action === "print0" ? ["-print0"]
        : action === "path" ? ["-path", `${prefix}é`, "-print0"]
        : action === "not path" ? ["!", "-path", `${prefix}é`, "-print0"]
        : ["-regex", `${prefix.replaceAll(".", "\\.")}é`, "-print0"];
      const chunks: Uint8Array[] = [];
      let stderr = "";
      const result = await createFindCommand().execute({
        command: "find", args: [root, "-mindepth", "1", ...expression], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const names = action === "path" || action === "regex" ? ["é"]
        : action === "not path" ? ["sub", "sub/leaf"] : ["é", "sub", "sub/leaf"];
      const expected = names.map(name => action === "printf" ? `${prefix}${name}|${name}|${root}` : `${prefix}${name}`);
      assert.deepEqual(Buffer.concat(chunks).toString().split("\0").sort(), [...expected, ""].sort());
      assert.equal(Buffer.from(await readFuseFile(fs, "/tree/é")).toString(), "content");
      assert.equal(Buffer.from(await readFuseFile(fs, "/tree/sub/leaf")).toString(), "nested");
    });
  }
}
