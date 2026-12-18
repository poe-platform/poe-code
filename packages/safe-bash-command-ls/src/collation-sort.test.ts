import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function list(names: readonly string[], args: string[] = [], env: Record<string, string> = {}, configuration: LsCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of names) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  const before = await readFuseDirectory(fs, "/d");
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args: args.includes("-d") ? args.concat(names) : args.concat("/d"), fs, cwd: "/d", env,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  assert.deepEqual(await readFuseDirectory(fs, "/d"), before);
  return { ...result, stdout, stderr };
}

const success = (names: readonly string[]) => ({ exitCode: 0, stdout: names.join("\n") + "\n", stderr: "" });

// Portable collation contract: explicit runtime-supported locales, never the host default.
for (const [env, expected] of [
  [{ LC_COLLATE: "de_DE.UTF-8" }, ["a", "ä", "z"]],
  [{ LC_COLLATE: "sv_SE.UTF-8" }, ["a", "z", "ä"]],
  [{ LANG: "de_DE.UTF-8", LC_CTYPE: "C" }, ["a", "ä", "z"]],
  [{ LC_ALL: "C", LC_COLLATE: "de_DE.UTF-8" }, ["a", "z", "ä"]],
  [{ LC_ALL: "", LC_COLLATE: "", LANG: "de_DE.UTF-8" }, ["a", "ä", "z"]],
  [{ LC_ALL: "de_DE.UTF-8", LC_COLLATE: "sv_SE.UTF-8" }, ["a", "ä", "z"]],
] as const) test(`ls resolves collation ${JSON.stringify(env)}`, async () => {
  assert.deepEqual(await list(["z", "ä", "a"], [], env), success(expected));
});

for (const args of [["-d"], ["-S"], ["-X"], ["--sort=width"]]) test(`ls uses collation for ${args.join(" ")} names and ties`, async () => {
  assert.deepEqual(await list(["b", "A", "a"], args, { LC_ALL: "en_US.UTF-8" }), success(["a", "A", "b"]));
});

test("ls extension keys use collation before full-name ties and reverse", async () => {
  const names = ["a.z", "b.ä", "c.a"];
  assert.deepEqual(await list(names, ["-Xr"], { LC_COLLATE: "de_DE.UTF-8" }), success(["a.z", "b.ä", "c.a"]));
});

for (const locale of ["C", "POSIX", "C.UTF-8", "C.utf8"]) test(`ls ${locale} compares UTF-8 order beyond the BMP`, async () => {
  assert.deepEqual(await list(["𐀀", "\uE000", "a"], [], { LC_ALL: locale }), success(["a", "\uE000", "𐀀"]));
});

test("ls rejects unavailable collation instead of using the host default", async () => {
  const result = await list(["z", "a"], [], { LC_COLLATE: "xx_YY.UTF-8" });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("unsupported LC_COLLATE locale"), result.stderr);
});

// GNU file-version contract: dot entries first, tilde before even end-of-name,
// numeric runs without precision loss, and archive suffixes after their stem.
const versions = [".a2", ".a10", "~", "a~", "a", "a001", "a01", "a1", "a2", "a10", "a9007199254740992", "a9007199254740993", "pkg-2.tar.gz", "pkg-2.1", "pkg-10.tar.gz"];
for (const args of [["-Av"], ["-A", "--sort=version"], ["-Avr"]]) test(`ls GNU version sorting ${args.join(" ")}`, async () => {
  const expected = args.includes("-Avr") ? [...versions].reverse() : versions;
  assert.deepEqual(await list([...versions].reverse(), args, { LC_ALL: "sv_SE.UTF-8" }), success(expected));
});

test("ls version sorting keeps dot and dot-dot first", async () => {
  assert.deepEqual(await list([".a", "~", "a"], ["-av"]), success([".", "..", ".a", "~", "a"]));
});

test("ls ordinary numeric names retain lexical order", async () => {
  assert.deepEqual(await list(["a2", "a10", "a1"]), success(["a1", "a10", "a2"]));
});

for (const args of [[], ["-v"]]) test(`ls sorting preserves limits and cancellation ${args.join(" ")}`, async () => {
  const result = await list(["a", "ä", "z"], args, { LC_COLLATE: "de_DE.UTF-8" }, { limits: { maxDirectoryEntries: 2 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
  const reason = new Error("stop sorting");
  await assert.rejects(list(["a", "ä", "z"], args, {}, {}, {
    checkBudget() { if (new Error().stack!.includes("Array.sort")) throw reason; },
  }), error => error === reason);
});

for (const dots of [".", "..", "..."]) test(`ls version suffixes restart after ${dots.length} dots`, async () => {
  const prefix = `pkg-2${dots}`;
  assert.deepEqual(await list([`${prefix}1`, `${prefix}tar.gz`], ["-v"]), success([`${prefix}tar.gz`, `${prefix}1`]));
});

test("ls unsorted and version modes do not require collation data", async () => {
  const env = { LC_COLLATE: "xx_YY.UTF-8" };
  assert.deepEqual(await list(["a2", "a10"], ["-v"], env), success(["a2", "a10"]));
  const result = await list(["a2", "a10"], ["-U"], env);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.stdout.trim().split("\n").sort(), ["a10", "a2"]);
});

test("ls sorting releases admitted memory on completion and comparator failure", async () => {
  for (const fail of [false, true]) {
    let live = 0;
    const reason = { comparisonStopped: true };
    const run = list(["ä", "z", "a"], [], { LC_ALL: "de_DE.UTF-8" }, {}, {
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      checkBudget() { if (fail && new Error().stack!.includes("Array.sort")) throw reason; },
    });
    if (fail) await assert.rejects(run, error => error === reason);
    else assert.deepEqual(await run, success(["a", "ä", "z"]));
    assert.equal(live, 0);
  }
});
