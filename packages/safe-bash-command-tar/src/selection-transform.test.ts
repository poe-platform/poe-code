import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import { createTarCommand, type TarCommandsOptions } from "./index.js";
import { headerBytes, parseHeader, applyPax } from "./format.js";

async function run(fs: FuseFileSystem, args: string[], limits?: TarCommandsOptions["limits"]) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createTarCommand(limits ? { limits } : {}).execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

const names = ["A.txt", "a.txt", "dir/A.txt", "dir/sub/a.txt", "dir/f7.txt", "dir/fx.txt"];
async function archive(fs: FuseFileSystem, members = names) {
  await writeFuseFile(fs, "/archive", Buffer.concat([
    ...members.map(name => headerBytes({ name, type: "0", linkname: "", size: 0, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n })),
    new Uint8Array(1024),
  ]));
}

// Recorded with GNU tar 1.35 in the C locale; no native reference tool runs in tests.
for (const [flags, expected] of [
  [["--no-anchored", "A.txt"], ["A.txt", "dir/A.txt"]],
  [["--ignore-case", "A.TXT"], ["A.txt", "a.txt"]],
  [["--wildcards", "*.txt"], names],
  [["--wildcards", "--no-wildcards-match-slash", "*.txt"], ["A.txt", "a.txt"]],
  [["--wildcards", "--no-anchored", "--no-wildcards-match-slash", "*.txt"], names],
  [["--wildcards", "dir/f[[:digit:]].txt"], ["dir/f7.txt"]],
  [["--exclude=A.txt"], ["a.txt", "dir/sub/a.txt", "dir/f7.txt", "dir/fx.txt"]],
  [["--anchored", "--exclude=A.txt"], names.slice(1)],
  [["--ignore-case", "--exclude=a.txt"], ["dir/f7.txt", "dir/fx.txt"]],
  [["--no-wildcards", "--exclude=*.txt"], names],
  [["--ignore-case", "A.TXT", "--no-ignore-case", "dir/A.txt"], names.slice(0, 3)],
  [["--wildcards", "A.*", "--no-wildcards", "dir/fx.txt"], ["A.txt", "dir/fx.txt"]],
  [["--anchored", "--exclude=A.txt", "--no-anchored", "--exclude=fx.txt"], names.slice(1, -1)],
  [["--no-wildcards-match-slash", "--anchored", "--exclude=*.txt"], names.slice(2)],
  [["--no-wildcards-match-slash", "--wildcards-match-slash", "--exclude=*.txt"], []],
] as const) test(`tar selects members with ${flags.join(" ")}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await archive(fs);
    assert.deepEqual(await run(fs, ["tf", "archive", ...flags]), {
      exitCode: 0, stdout: expected.map(name => `${name}\n`).join(""), stderr: "",
    });
  } finally { await fs.destroy(); }
});

test("tar applies exclusion flags positionally during creation and extraction", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dir");
    await writeFuseFile(fs, "/dir/A.txt", new TextEncoder().encode("keep"));
    await writeFuseFile(fs, "/dir/f7.txt", new TextEncoder().encode("drop"));
    assert.deepEqual(await run(fs, ["cf", "archive", "--anchored", "--exclude=A.txt", "--no-anchored", "--exclude=f[[:digit:]].txt", "dir"]), { exitCode: 0, stdout: "", stderr: "" });
    await mkdirFusePath(fs, "/dest");
    assert.deepEqual(await run(fs, ["xf", "archive", "-C", "dest", "--no-anchored", "--ignore-case", "a.txt"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dest/dir/A.txt")), "keep");
    await assert.rejects(statFusePath(fs, "/dest/dir/f7.txt"), { code: "ENOENT" });
  } finally { await fs.destroy(); }
});

for (const [expression, input, expected] of [
  ["s,a,X,2", "ababa", "abXba"],
  ["s,a,X,2g", "ababa", "abXbX"],
  ["s,a,X,g", "ababa", "XbXbX"],
  ["s,a,X,0", "ababa", "Xbaba"],
  [String.raw`s,.*,\U&,`, "AbCd", "ABCD"],
  [String.raw`s,.*,\L&\E-X,`, "AbCd", "abcd-X"],
  [String.raw`s,.*,\u&,`, "abCd", "AbCd"],
  [String.raw`s,.*,\l&,`, "AbCd", "abCd"],
  [String.raw`s,\(ab\)\(CD\),\U\1\L\2,`, "abCD", "ABcd"],
] as const) test(`tar transforms ${input} with ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await archive(fs, [input]);
    assert.deepEqual(await run(fs, ["tf", "archive", `--transform=${expression}`, "--show-transformed-names"]), { exitCode: 0, stdout: `${expected}\n`, stderr: "" });
  } finally { await fs.destroy(); }
});

// Recorded GNU tar 1.35 directory names exclude the stored slash during substitution.
for (const [expression, directory, file] of [
  ["s,$,-v2,", "empty-v2", "file-v2"],
  ["s,^empty$,renamed,", "renamed", "file"],
  ["s,^empty/,renamed/,", "empty", "file"],
  ["s,^,prefix-,", "prefix-empty", "prefix-file"],
  ["s,file,renamed,", "empty", "renamed"],
] as const) test(`tar transforms directory names with ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/archive", Buffer.concat([
      headerBytes({ name: "empty/", type: "5", linkname: "", size: 0, mode: 0o755, uid: 0, gid: 0, mtimeNs: 0n }),
      headerBytes({ name: "file", type: "0", linkname: "", size: 5, mode: 0o644, uid: 0, gid: 0, mtimeNs: 0n }),
      Buffer.from("hello"), new Uint8Array(507 + 1024),
    ]));
    const flags = [`--transform=${expression}`, "--show-transformed-names"];
    const expected = { exitCode: 0, stdout: `${directory}/\n${file}\n`, stderr: "" };
    assert.deepEqual(await run(fs, ["tf", "archive", ...flags]), expected);
    await mkdirFusePath(fs, "/dest");
    assert.deepEqual(await run(fs, ["xvf", "archive", "-C", "dest", ...flags]), expected);
    assert.deepEqual((await readFuseDirectory(fs, "/dest")).map(entry => new TextDecoder().decode(entry.name)).sort(), [directory, file].sort());
    assert.equal((await statFusePath(fs, `/dest/${directory}`)).type, "directory");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/dest/${file}`)), "hello");
  } finally { await fs.destroy(); }
});

for (const [flags, member, symlink, hardlink] of [
  ["", "new", "new", "new"],
  ["rSH", "new", "target", "target"],
  ["RsH", "target", "new", "target"],
  ["RSh", "target", "target", "new"],
  ["rsh", "new", "new", "new"],
] as const) test(`tar creation scopes transforms with ${flags || "default"}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/target", new Uint8Array());
    await symlinkFusePath(fs, "target", "/symbol");
    await linkFusePath(fs, "/target", "/hard");
    assert.deepEqual(await run(fs, ["cf", "archive", "--format=ustar", `--transform=s,target,new,${flags}`, "target", "symbol", "hard"]), { exitCode: 0, stdout: "", stderr: "" });
    const bytes = await readFuseFile(fs, "/archive");
    const entries = [0, 512, 1024].map(offset => applyPax(parseHeader(bytes.subarray(offset, offset + 512))!, new Map(), new Map()));
    assert.deepEqual(entries.map(entry => [entry.name, entry.type, entry.linkname]), [[member, "0", ""], ["symbol", "2", symlink], ["hard", "1", hardlink]]);
  } finally { await fs.destroy(); }
});

test("tar extraction preserves symlink scope and transforms hardlink targets once", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/target", new TextEncoder().encode("content"));
    await symlinkFusePath(fs, "target", "/symbol");
    await linkFusePath(fs, "/target", "/hard");
    assert.equal((await run(fs, ["cf", "archive", "target", "symbol", "hard"])).exitCode, 0);
    await mkdirFusePath(fs, "/dest");
    assert.deepEqual(await run(fs, ["xf", "archive", "-C", "dest", "--transform=s,^,prefix-,S"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(await readlinkFusePath(fs, "/dest/prefix-symbol"), "target");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dest/prefix-hard")), "content");
    await writeFuseFile(fs, "/dest/prefix-target", new TextEncoder().encode("changed"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dest/prefix-hard")), "changed");
  } finally { await fs.destroy(); }
});

test("tar keeps matching work and converted replacement output bounded", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await archive(fs);
    const matching = await run(fs, ["tf", "archive", "--wildcards", "--ignore-case", "*.txt"], { maxPatternSteps: 2 });
    assert.equal(matching.exitCode, 2);
    assert.ok(matching.stderr.includes("work limit exceeded"), matching.stderr);
    await archive(fs, ["abcdef"]);
    const converting = await run(fs, ["tf", "archive", String.raw`--transform=s,.*,\U&&&&&&&&&&,`, "--show-transformed-names"], { maxPathBytes: 48 });
    assert.equal(converting.exitCode, 2);
    assert.ok(converting.stderr.includes("limit exceeded"), converting.stderr);
  } finally { await fs.destroy(); }
});

for (const [pattern, expected] of [
  ["[[:upper:]].txt", "A.txt\n"],
  ["[[:lower:]].txt", "a.txt\n"],
  ["[A-Z].txt", "A.txt\na.txt\n"],
  ["[![:upper:]].txt", "a.txt\n"],
] as const) test(`tar case folding preserves POSIX class membership in ${pattern}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await archive(fs);
    assert.deepEqual(await run(fs, ["tf", "archive", "--wildcards", "--ignore-case", pattern]), { exitCode: 0, stdout: expected, stderr: "" });
  } finally { await fs.destroy(); }
});
