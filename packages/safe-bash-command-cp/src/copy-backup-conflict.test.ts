import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory, readFuseFile, setattrFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

const originalFiles = { existing: "old data\n", source: "new data\n" };

async function run(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, contents] of Object.entries(originalFiles)) {
      await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(contents));
      await setattrFusePath(fs, `/${name}`, { mtimeNs: 1000000000n });
    }
    let stdout = "", stderr = "";
    const result = await createCpCommand().execute({
      command: "cp", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: toByteSource("y\n"),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    const files: Record<string, string> = {};
    for (const entry of await readFuseDirectory(fs, "/")) {
      const name = new TextDecoder().decode(entry.name);
      files[name] = new TextDecoder().decode(await readFuseFile(fs, `/${name}`));
    }
    return { ...result, stdout, stderr, files };
  } finally { await fs.destroy(); }
}

// GNU coreutils 9.7 and 9.12 recordings agree: these combinations fail before
// touching new, existing or same-file destinations, leaving exactly these files.
for (const options of [
  ["--backup=numbered", "--update=none"],
  ["--update=none", "--backup=numbered"],
  ["--suffix=.bak", "--update=none-fail"],
  ["--update=none-fail", "--suffix=.bak"],
  ["--backup=none", "-n"],
  ["-n", "--backup=none"],
]) {
  test(`cp rejects ${options.join(" ")} before copying`, async () => {
    for (const destination of ["new", "existing", "source"]) {
      const result = await run([...options, "source", destination]);
      assert.equal(result.exitCode, 1, destination);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /mutually exclusive/);
      assert.deepEqual(result.files, originalFiles);
    }
  });
}

// Successful controls from the same recordings; equal mtimes skip --update=older.
for (const [options, existingFiles] of [
  [["--backup=numbered"], { existing: "new data\n", "existing.~1~": "old data\n", source: "new data\n" }],
  [["--backup=none"], { existing: "new data\n", source: "new data\n" }],
  [["--update=none"], originalFiles],
  [["--backup=numbered", "--update=all"], { existing: "new data\n", "existing.~1~": "old data\n", source: "new data\n" }],
  [["--backup=numbered", "--update=older"], originalFiles],
] as const) {
  test(`cp keeps ${options.join(" ")} valid`, async () => {
    for (const destination of ["new", "existing"]) {
      assert.deepEqual(await run([...options, "source", destination]), {
        exitCode: 0, stdout: "", stderr: "",
        files: destination === "new" ? { ...originalFiles, new: "new data\n" } : existingFiles,
      });
    }
  });
}

test("cp backup validation uses the effective overwrite and update options", async () => {
  assert.deepEqual(await run(["-bni", "source", "existing"]), {
    exitCode: 0, stdout: "", stderr: "cp: overwrite 'existing'? ",
    files: { existing: "new data\n", "existing~": "old data\n", source: "new data\n" },
  });
  for (const options of [["-bin"], ["-b", "--update=all", "--update=none"]]) {
    const result = await run([...options, "source", "new"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /mutually exclusive/);
    assert.deepEqual(result.files, originalFiles);
  }
  assert.deepEqual(await run(["-b", "--update=none", "--update=all", "source", "existing"]), {
    exitCode: 0, stdout: "", stderr: "",
    files: { existing: "new data\n", "existing~": "old data\n", source: "new data\n" },
  });
});
