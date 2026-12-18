import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

test("ls sorts extensions from the last dot, including leading and trailing dots", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of [".z", "plain", "b.a", "z.b", "a.", "a.a", "multi.part.a"]) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  }
  // GNU coreutils 9.7 cmp_extension compares strrchr(name, '.') or "",
  // then the full name for ties. The terminal dot sorts after no extension.
  const names = ["plain", "a.", "a.a", "b.a", "multi.part.a", "z.b", ".z"];
  for (const sort of ["-X", "--sort=extension"]) {
    for (const reverse of [false, true]) {
      await context.test(`${sort}${reverse ? " -r" : ""}`, async () => {
        let stdout = "", stderr = "";
        const result = await createLsCommand().execute({
          command: "ls", args: ["-A", sort, ...(reverse ? ["-r"] : []), "/d"],
          fs, cwd: "/", env: { LC_ALL: "C" }, stdin: toByteSource(""),
          signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.deepEqual({ ...result, stdout, stderr }, {
          exitCode: 0, stdout: `${(reverse ? [...names].reverse() : names).join("\n")}\n`, stderr: "",
        });
      });
    }
  }
});
