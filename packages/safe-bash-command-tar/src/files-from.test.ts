import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: string[], input = "") {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand().execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/work", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

const files = {
  fileA: "ROOT_A", fileB: "ROOT_B", list: "fileA\n",
  "sub/fileA": "SUB_A", "sub/fileB": "SUB_B", "sub/list": "fileB\n",
};

// GNU tar 1.35 resolves list files from the invocation cwd and members from -C.
for (const directory of [["-C", "sub"], ["--directory=sub"]]) {
  for (const listFlag of ["-T", "--files-from"]) {
    for (const [list, members, contents] of [
      ["list", "fileA\n", "SUB_A"],
      ["./list", "fileA\n", "SUB_A"],
      ["sub/list", "fileB\n", "SUB_B"],
      ["/work/list", "fileA\n", "SUB_A"],
      ["-", "fileA\n", "SUB_A"],
      ["before-directory", "fileA\nfileB\n", "ROOT_ASUB_B"],
    ] as const) test(`tar ${directory.join(" ")} ${listFlag} ${list} keeps list and member directories separate`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/work/sub", { recursive: true });
        for (const [name, contents] of Object.entries(files)) {
          await writeFuseFile(fs, `/work/${name}`, new TextEncoder().encode(contents));
        }
        const selection = list === "before-directory"
          ? [listFlag, "list", ...directory, "fileB"]
          : [...directory, listFlag, list];
        assert.deepEqual(await run(fs, ["-cf", "/archive.tar", ...selection], "fileA\n"), {
          exitCode: 0, stdout: "", stderr: "",
        });
        assert.deepEqual(await run(fs, ["-tf", "/archive.tar"]), { exitCode: 0, stdout: members, stderr: "" });
        assert.deepEqual(await run(fs, ["-xOf", "/archive.tar"]), { exitCode: 0, stdout: contents, stderr: "" });
        for (const [name, contents] of Object.entries(files)) {
          assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${name}`)), contents);
        }
      } finally { await fs.destroy(); }
    });
  }
}
