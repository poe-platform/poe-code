import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu } from "./index.js";
import { metadata, run, trace } from "./test-helpers.js";

// GNU coreutils du 9.4, glibc en_US/de_DE UTF-8: recorded output only.
for (const [env, size, flags, output] of [
  [{ LC_ALL: "en_US.utf8" }, 12345, ["-B'1"], "12,345"],
  [{ LC_ALL: "de_DE.UTF-8" }, 12345, ["-B'1"], "12.345"],
  [{ LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" }, 12345, ["-B'1"], "12345"],
  [{ LANG: "en_US.utf8", LC_NUMERIC: "de_DE.UTF-8" }, 1025, ["-h"], "1,1K"],
  [{ LC_ALL: "", LANG: "de_DE.UTF-8" }, 1025, ["--si"], "1,1k"],
  [{ LC_ALL: "C.UTF-8" }, 1025, ["-h"], "1.1K"],
  [{ LC_ALL: "en_US.utf8" }, 12345, ["-B1"], "12345"],
] as const) test(`du numeric locale ${JSON.stringify(env)} ${flags}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new Uint8Array(size));
  const args = ["--apparent-size", ...flags, "file"];
  const stdout = `${output}\tfile\n`;
  assert.deepEqual(await run(args, {}, { fs, env }), { exitCode: 0, stdout, stderr: "" });
  assert.equal(evalSyncDu(args, "/", env, () => ({ type: "file", size })), stdout);
  assert.equal((await readFuseFile(fs, "/file")).length, size);
});

test("grouping retains bigint precision and output limits", async () => {
  const base = createMemoryFuseFileSystem();
  await writeFuseFile(base, "/file", new Uint8Array());
  const fs = metadata(base, stat => ({ ...stat, size: 9007199254740993n }));
  const env = { LC_ALL: "en_US.utf8" };
  const args = ["--apparent-size", "-B'1", "file"];
  assert.deepEqual(await run(args, {}, { fs, env }), { exitCode: 0, stdout: "9,007,199,254,740,993\tfile\n", stderr: "" });
  const limited = await run(args, { limits: { maxOutputBytes: 20 } }, { fs, env });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
});

for (const [env, pattern, remaining] of [
  [{ LC_ALL: "C" }, "?", ["é", "𐐀"]],
  [{ LC_ALL: "C.utf8" }, "?", []],
  [{ LC_ALL: "C.utf8" }, "[[:alpha:]]", ["1"]],
  [{ LC_ALL: "C.utf8" }, "[[:upper:]]", ["é", "a", "1"]],
  [{ LC_ALL: "C.utf8" }, "[a-z]", ["é", "𐐀", "1"]],
  [{ LC_ALL: "en_US.utf8" }, "[a-z]", ["𐐀", "1"]],
  [{ LC_ALL: "C", LC_CTYPE: "en_US.utf8" }, "[[:alpha:]]", ["é", "𐐀", "1"]],
  [{ LANG: "en_US.utf8", LC_COLLATE: "C" }, "[a-z]", ["é", "𐐀", "1"]],
  [{ LC_ALL: "C.utf8" }, "[𐐀]", ["é", "a", "1"]],
] as const) test(`du exclusion locale ${JSON.stringify(env)} ${pattern}`, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const name of ["é", "𐐀", "a", "1"]) await writeFuseFile(fs, `/${name}`, Uint8Array.of(120));
  assert.deepEqual(await run(["-b", `--exclude=${pattern}`, "é", "𐐀", "a", "1"], {}, { fs, env }),
    { exitCode: 0, stdout: remaining.map(name => `1\t${name}\n`).join(""), stderr: "" });
});

test("sync du delegates exclusions to the locale-aware walker", () => {
  assert.equal(evalSyncDu(["-b", "--exclude=?", "é"], "/", { LC_ALL: "C.UTF-8" }, () => {
    assert.fail("fallback must happen before inspecting files");
  }), undefined);
});

test("locale processing respects environment and matching work limits", async () => {
  const checked = trace(createMemoryFuseFileSystem());
  const result = await run(["-b", "file"], { limits: { maxArgumentBytes: 32 } },
    { fs: checked.fs, env: { LC_ALL: "en_US.UTF-8".repeat(20) } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("environment bytes limit"));
  assert.deepEqual(checked.calls, []);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/é", Uint8Array.of(120));
  const limited = await run(["-b", "--exclude=" + "*?".repeat(30), "é"], { limits: { maxSteps: 120 } },
    { fs, env: { LC_ALL: "C.UTF-8" } });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.ok(limited.stderr.includes("work limit"));
});
