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
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// GNU tar 1.35 accepts these option lines in both named and stdin manifests.
for (const route of ["/list", "-"]) {
  for (const directive of ["-C sub", "-C\tsub", "  -C sub \t", " -Csub", "--directory sub", "\t--directory\tsub\t", " --directory=sub ", "-Csub", "--directory=sub", "-C\nsub"]) {
    test(`tar reads directory directive ${JSON.stringify(directive)} from ${route}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, "/sub");
        await mkdirFusePath(fs, "/other");
        for (const [path, contents] of [["/file", "ROOT"], ["/sub/file", "SUB"], ["/other/file", "OTHER"]]) {
          await writeFuseFile(fs, path!, new TextEncoder().encode(contents));
        }
        const list = `file\n${directive}\nfile\n-C ../other\nfile\n`;
        await writeFuseFile(fs, "/list", new TextEncoder().encode(list));
        assert.deepEqual(await run(fs, ["-cf", "/archive", "-T", route], route === "-" ? list : ""), { exitCode: 0, stdout: "", stderr: "" });
        assert.deepEqual(await run(fs, ["-tf", "/archive"]), { exitCode: 0, stdout: "file\nfile\nfile\n", stderr: "" });
        assert.deepEqual(await run(fs, ["-xOf", "/archive"]), { exitCode: 0, stdout: "ROOTSUBOTHER", stderr: "" });
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/list")), list);
      } finally { await fs.destroy(); }
    });
  }

  for (const mode of ["--verbatim-files-from", "--null", "--no-verbatim-files-from"]) {
    test(`tar preserves literal filenames with ${mode} from ${route}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        const names = mode === "--no-verbatim-files-from" ? [" spaced ", "tab\tname", "back\\slash"] : [" -C sub ", "\t--directory=sub\t"];
        for (const name of names) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(name));
        const separator = mode === "--null" ? "\0" : "\n";
        const entries = mode === "--no-verbatim-files-from" ? [" spaced ", "tab\\tname", "back\\\\slash"] : names;
        const list = entries.join(separator) + separator;
        await writeFuseFile(fs, "/list", new TextEncoder().encode(list));
        assert.deepEqual(await run(fs, ["-cf", "/archive", mode, "-T", route], route === "-" ? list : ""), { exitCode: 0, stdout: "", stderr: "" });
        assert.deepEqual(await run(fs, ["-tf", "/archive", "--quoting-style=literal"]), { exitCode: 0, stdout: names.join("\n") + "\n", stderr: "" });
        assert.deepEqual(await run(fs, ["-xOf", "/archive"]), { exitCode: 0, stdout: names.join(""), stderr: "" });
      } finally { await fs.destroy(); }
    });
  }
}
