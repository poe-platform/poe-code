import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { linkFusePath, mkdirFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createPagerCommand, evalSyncLess } from "./index.js";

// less 590 registers named inputs in first-occurrence order; more repeats them.
for (const files of [
  ["a", "a"], ["a", "b", "a"], ["a", "./a", "dir/../a", "/a"], ["a", "twin", "a"],
  ["a", "latest"], ["latest", "b", "a"], ["other", "chain", "a"], ["logs/a", "real/a"], ["a", "hard"],
]) {
  for (const name of ["less", "more"] as const) {
    for (const flags of [[], ["-N", "-s"], ["+/[AB]"]]) {
      test(`${name} registers inputs with ${[...flags, ...files].join(" ")}`, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        for (const file of ["a", "b", "twin"]) await writeFuseFile(fs, "/" + file, new TextEncoder().encode(file === "b" ? "B\n\n\n" : "A\n\n\n"));
        await mkdirFusePath(fs, "/real");
        await writeFuseFile(fs, "/real/a", new TextEncoder().encode("A\n\n\n"));
        for (const [link, target] of Object.entries({ latest: "a", other: "a", chain: "latest", logs: "real" })) {
          await symlinkFusePath(fs, target, "/" + link);
        }
        await linkFusePath(fs, "/a", "/hard");
        const selected = name === "less" ? [...new Set(files.map(file => ["b", "twin", "hard"].includes(file) ? file : "a"))] : files;
        let stdout = "", stderr = "", liveBytes = 0, releases = 0;
        const charges: number[] = [];
        const result = await createPagerCommand(name, { maxInputBytes: selected.length * 4 }).execute({
          command: name, args: [...flags, ...files], cwd: "/", env: {},
          fs: { ...fs,
            async release(...args) { releases++; return fs.release(...args); },
          },
          signal: new AbortController().signal, stdin: toByteSource(""),
          inputBudget: { maxBytes: Infinity, check(bytes) { charges.push(bytes); } },
          memoryBudget: { reserve(bytes) { liveBytes += bytes; return () => { liveBytes -= bytes; }; } },
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        const expected = selected.map(file => {
          const text = file === "b" ? "B" : "A";
          const body = flags.includes("-N") ? `     1  ${text}\n     2  \n` : `${text}\n\n\n`;
          return name === "more" ? `::::::::::::::\n${file}\n::::::::::::::\n${body}` : body;
        }).join("");
        assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
        assert.deepEqual(charges, selected.map((_, index) => (index + 1) * 4));
        assert.equal(releases, selected.length);
        assert.equal(liveBytes, 0);
      });
    }
  }
}

test("less registers supplied inputs once, retaining original names and one stdin consumption", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reads: string[] = [];
  let stdout = "";
  const result = await createPagerCommand("less", { maxInputBytes: 6 }, file => {
    reads.push(file);
    return toByteSource("A\n");
  }).execute({
    command: "less", args: ["./a", "-", "a", "-", "b", "/work/a"], cwd: "/work", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write() { assert.fail("Unexpected diagnostic"); } },
  });
  assert.deepEqual(result, { exitCode: 0 });
  assert.deepEqual(reads, ["./a", "-", "b"]);
  assert.equal(stdout, "A\nA\nA\n");
});

test("synchronous less registers exact names without assuming a filesystem resolver", () => {
  const reads: string[] = [];
  const result = evalSyncLess(undefined, ["a", "b", "a", "./a", "b"], file => {
    reads.push(file);
    return new TextEncoder().encode(file + "\n");
  });
  assert.deepEqual(reads, ["a", "b", "./a"]);
  assert.equal(result, "a\nb\n./a\n");
});
