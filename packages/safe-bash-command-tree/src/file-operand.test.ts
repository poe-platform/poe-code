import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "safe-bash-contracts";
import { createTreeCommand } from "./index.js";

async function run(fs: FuseFileSystem, args: readonly string[]) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTreeCommand().execute({
    command: "tree", args, cwd: "/", env: { LC_ALL: "C", TZ: "UTC0" }, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

// Recorded Tree 2.2.1 output; Tree 2.1.1 also agrees except that it rejects -L1.
for (const flags of [[], ["-l"], ["--prune"], ["-L1"]]) {
  for (const [operand, type] of [["r/plain.ts", "file"], ["file-link", "link"], ["dir-link", "link"]] as const) {
    for (const format of ["--charset=ASCII", "-Ji"]) {
      test(`file operand markers and directory link control: ${[format, ...flags, operand].join(" ")}`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/r");
          await mkdirFusePath(fs, "/outside/empty", { recursive: true });
          for (const path of ["r/plain.ts", "outside/one.ts", "outside/two.js"]) {
            await writeFuseFile(fs, `/${path}`, new Uint8Array([1]));
          }
          await symlinkFusePath(fs, "r/plain.ts", "/file-link");
          await symlinkFusePath(fs, "outside", "/dir-link");
          const result = await run(fs, [format, ...flags, operand]);
          assert.equal(result.exitCode, 0);
          assert.equal(result.stderr, "");
          const pruned = flags.includes("--prune");
          if (format === "-Ji") {
            assert.deepEqual(JSON.parse(result.stdout), [
              { type, name: operand, contents: operand === "dir-link"
                ? [...(pruned ? [] : [{ type: "directory", name: "empty" }]),
                  { type: "file", name: "one.ts" }, { type: "file", name: "two.js" }]
                : [{ error: "error opening dir" }] },
              { type: "report", directories: operand === "dir-link" ? pruned ? 1 : 2 : 0, files: operand === "dir-link" ? 2 : 1 },
            ]);
          } else {
            assert.equal(result.stdout, operand === "dir-link"
              ? `dir-link\n${pruned ? "" : "|-- empty\n"}|-- one.ts\n\`-- two.js\n\n${pruned ? "1 directory" : "2 directories"}, 2 files\n`
              : `${operand}  [error opening dir]\n\n0 directories, 1 file\n`);
          }
        } finally { await fs.destroy(); }
      });
    }
  }
}

test("files and file links within a directory stay ordinary leaves", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/r");
    await writeFuseFile(fs, "/r/plain.ts", new Uint8Array([1]));
    await symlinkFusePath(fs, "plain.ts", "/r/link");
    for (const flags of [[], ["-l"], ["--prune"], ["-L1"]]) {
      assert.deepEqual(await run(fs, ["--charset=ASCII", ...flags, "r"]), {
        exitCode: 0, stderr: "", stdout: "r\n|-- link -> plain.ts\n`-- plain.ts\n\n1 directory, 2 files\n",
      });
      const result = await run(fs, ["-Ji", ...flags, "r"]);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), [
        { type: "directory", name: "r", contents: [
          { type: "link", name: "link", target: "plain.ts" }, { type: "file", name: "plain.ts" },
        ] },
        { type: "report", directories: 1, files: 2 },
      ]);
    }
  } finally { await fs.destroy(); }
});

test("missing operands retain the existing diagnostic and failure status", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.deepEqual(await run(fs, ["--charset=ASCII", "missing"]), {
      exitCode: 1, stderr: "tree: missing: no such file or directory, lookup\n",
      stdout: "missing  [no such file or directory, lookup]\n\n0 directories, 0 files\n",
    });
    const result = await run(fs, ["-Ji", "missing"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "tree: missing: no such file or directory, lookup\n");
    assert.deepEqual(JSON.parse(result.stdout), [
      { type: "unknown", name: "missing", error: "no such file or directory, lookup" },
      { type: "report", directories: 0, files: 0 },
    ]);
  } finally { await fs.destroy(); }
});
