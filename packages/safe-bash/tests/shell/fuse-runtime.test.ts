import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, rmdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { createPrintfCommands } from "safe-bash-command-printf";
import { openFileOutput } from "../../src/contracts/filesystem-output.js";
import { BytePath } from "@poe-code/safe-fs/contracts/object";
import { predicateCommands } from "../../src/commands/predicates.js";

async function fixture() {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  const shell = new Shell({ fs: backing, cwd: "/work" });
  for (const command of createPrintfCommands()) shell.commands.register(command);
  return { backing, shell };
}

test("FUSE shell cwd follows an ancestor rename and ignores a reused pathname", async () => {
  const { backing, shell } = await fixture();
  await writeFuseFile(backing, "/work/note", new TextEncoder().encode("original\n"));
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(backing, "/work", "/moved");
    await mkdirFusePath(backing, "/work");
    await writeFuseFile(backing, "/work/note", new TextEncoder().encode("replacement\n"));
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("relocate; read -r line < note; printf '%s' \"$line\"; printf updated > note; pwd -P");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "original/moved\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/moved/note")), "updated");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/note")), "replacement\n");
  } finally { await shell.dispose(); }
});

test("pure arithmetic and predicates do not refresh cwd for every loop iteration", async () => {
  const { backing, shell } = await fixture();
  for (const command of predicateCommands()) shell.commands.register(command);
  let paths = 0;
  const getpath = backing.getpath!;
  backing.getpath = (...args) => { paths++; return getpath(...args); };
  try {
    const result = await shell.exec("sum=0; for ((i=0;i<64;i++)); do ((sum+=i)); [ \"$i\" -lt 64 ]; done; printf '%s' \"$sum\"");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "2016");
    assert.ok(paths < 10, `pure loop performed ${paths} cwd refreshes`);
  } finally { await shell.dispose(); }
});

for (const [expression, exitCode, stderr = ""] of [
  ["1 = 1", 0],
  ["value", 0],
  ["-n value && ( -z '' || ! a != a )", 0],
  ["a < b && z > y && value == v*", 0],
  ["value =~ ^v.*e$", 0],
  ["a = b", 1],
  ["value =~ [", 2, "shell: line 1: [[ invalid ERE at 0: unclosed bracket expression\n"],
] as const) test(`literal string conditionals retain cwd without repeated backend calls: ${expression}`, async () => {
  const { backing, shell } = await fixture();
  let paths = 0, lookups = 0, forgotten = 0;
  const { getpath, lookup, forget } = backing;
  backing.getpath = (...args) => { paths++; return getpath!(...args); };
  backing.lookup = (...args) => { lookups++; return lookup(...args); };
  backing.forget = (...args) => { forgotten += args[1]; return forget(...args); };
  try {
    const result = await shell.exec(`for i in {1..100}; do [[ ${expression} ]]; done`);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, stderr.repeat(100));
    assert.equal(paths, 1);
    assert.equal(lookups, 1);
    assert.equal(forgotten, lookups, "execution releases its retained cwd");
  } finally { await shell.dispose(); }
});

for (const expression of [
  "-f note",
  "note -ef note",
  "\"$(read -r line < note; printf '%s' \"$line\")\" = original",
  "\"${missing:-$(read -r line < note; printf '%s' \"$line\")}\" = original",
  "\"$(( $(read -r line < note; printf '%s' \"${#line}\") ))\" = 8",
  "1 = 1 ]] > marker; [[ -f marker",
]) test(`conditionals refresh a renamed cwd before paths or expansions: ${expression}`, async () => {
  const { backing, shell } = await fixture();
  await writeFuseFile(backing, "/work/note", new TextEncoder().encode("original\n"));
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(backing, "/work", "/moved");
    await mkdirFusePath(backing, "/work");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(`relocate; [[ 1 = 1 ]]; [[ ${expression} ]]`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

for (const [source, fields] of [["[ 0 -lt 1 ]; :", 5], ["test 0 -lt 1; :", 4]] as const) {
  test(`pure predicate still counts its command name in expansion limits: ${source}`, async () => {
    const { shell } = await fixture();
    for (const command of predicateCommands()) shell.commands.register(command);
    try {
      await assert.rejects(shell.exec(source, { limits: { maxExpansionFields: fields - 1 } }),
        error => error instanceof ShellLimitError && error.limit === "maxExpansionFields");
      assert.equal((await shell.exec(source, { limits: { maxExpansionFields: fields } })).exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

test("pure predicate still bounds expansion of its command name", async () => {
  const { shell } = await fixture();
  for (const command of predicateCommands()) shell.commands.register(command);
  try {
    await assert.rejects(shell.exec("test ''; :", { limits: { maxExpansionBytes: 3 } }),
      error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    assert.equal((await shell.exec("test ''; :", { limits: { maxExpansionBytes: 4 } })).exitCode, 0);
  } finally { await shell.dispose(); }
});

for (const [assignment, expected] of [
  ["value=$(read -r line < note; printf '%s' \"$line\")", "original"],
  ["((value=$(read -r line < note; printf '%s' \"${#line}\")))", "8"],
]) test(`pure commands preserve logical PWD and retained cwd before ${assignment}`, async () => {
  const { backing, shell } = await fixture();
  for (const command of predicateCommands()) shell.commands.register(command);
  await writeFuseFile(backing, "/work/note", new TextEncoder().encode("original\n"));
  shell.commands.register({ name: "relocate", async execute() {
    await renameFusePath(backing, "/work", "/moved");
    await mkdirFusePath(backing, "/work");
    await writeFuseFile(backing, "/work/note", new TextEncoder().encode("replacement\n"));
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(`initial=$PWD; relocate; ((n=1)); saved=$PWD; [ "$n" -eq 1 ]; ${assignment}; printf '%s|%s|%s|' "$initial" "$saved" "$value"; pwd -P`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `/work|/work|${expected}|/moved\n`);
  } finally { await shell.dispose(); }
});

test("inode shell redirects retain independent offsets and preserve append", async () => {
  const { backing, shell } = await fixture();
  try {
    const result = await shell.exec("exec 3> note; printf abc >&3; exec 4>> note; printf X >&4; printf Y >&3; exec 3>&- 4>&-");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/note")), "abcY");
  } finally { await shell.dispose(); }
});

test("inode readwrite redirects write at the consumed shared cursor", async () => {
  const { backing, shell } = await fixture();
  await writeFuseFile(backing, "/work/note", new TextEncoder().encode("first\nsecond\n"));
  try {
    const result = await shell.exec("exec 3<> note; read -r line <&3; printf X >&3; exec 3>&-; printf '%s' \"$line\"");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "first");
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/note")), "first\nXecond\n");
  } finally { await shell.dispose(); }
});

test("FUSE descriptor operands consume output budget once", async () => {
  const { shell } = await fixture();
  shell.commands.register({ name: "writefd", async execute(context) {
    const output = await openFileOutput(context, "/dev/stdout", { flag: "w" });
    await output.sink.write(new TextEncoder().encode("abc"));
    await output.finish();
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("writefd", { limits: { maxOutputBytes: 3 } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "abc");
  } finally { await shell.dispose(); }
});

test("retained cwd refuses a deleted directory's reused pathname", async () => {
  const { backing, shell } = await fixture();
  shell.commands.register({ name: "replacecwd", async execute() {
    await rmdirFusePath(backing, "/work");
    await mkdirFusePath(backing, "/work");
    await writeFuseFile(backing, "/work/note", new TextEncoder().encode("replacement"));
    return { exitCode: 0 };
  } });
  try {
    await assert.rejects(shell.exec("replacecwd; printf changed > note"), { code: "ENOENT" });
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/note")), "replacement");
  } finally { await shell.dispose(); }
});

test("cwd bookkeeping preserves filesystem-free builtin budgets", async () => {
  const { shell } = await fixture();
  try {
    const result = await shell.exec("pwd; printf hi", { limits: { maxFileSystemOperations: 0 } });
    assert.equal(result.stdout, "/work\nhi");
    assert.equal(result.exitCode, 0, result.stderr);
  } finally { await shell.dispose(); }
});

test("retained cwd rejects unrepresentable native paths with a filesystem error", async () => {
  const { backing, shell } = await fixture();
  backing.getpath = async () => new BytePath(Uint8Array.of(47, 255));
  try { await assert.rejects(shell.exec("pwd"), { code: "ENOTSUP", syscall: "getcwd" }); }
  finally { await shell.dispose(); }
});

test("process substitution uses invocation descriptors without a temporary namespace", async () => {
  const { backing, shell } = await fixture();
  try {
    const result = await shell.exec("read -r line < <(printf 'hello\\n'); printf '%s' \"$line\"; printf ' world\\n' > >(read -r line; printf '%s' \"$line\")");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "helloworld");
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["work"]);
  } finally { await shell.dispose(); }
});
