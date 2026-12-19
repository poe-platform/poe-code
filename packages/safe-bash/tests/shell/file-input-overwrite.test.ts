import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results with LC_ALL=C; no native shell is run here.
for (const { name, replace, expected, contents, status } of [
  { name: "overwrite", replace: "echo new >out", expected: "ew", contents: "new\n", status: 0 },
  { name: "truncate", replace: ": >out", expected: "", contents: "", status: 1 },
]) {
  for (const descriptor of ["3<out", "3<>out", "3<out 4<&3"]) {
    test(`file input ${name} resumes at the consumed offset (${descriptor})`, async context => {
      const { shell, fs } = setup();
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.commands.register(command);
      const next = descriptor.includes("4") ? 4 : 3;
      const result = await shell.exec(`echo old >out; exec ${descriptor}; read -N1 x <&3; ${replace}; read y <&${next}; status=$?; echo "$y"; [[ "$x" == o ]] || exit 99; exec 3<&-; exit "$status"`, { env: { LC_ALL: "C" } });
      assert.equal(result.stdout, `${expected}\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, status);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), contents);
    });
  }
}

test("file input does not retain read-ahead after a full line", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec('echo old >out; echo stale >>out; { read x; echo new >out; echo fresh >>out; read y; status=$?; echo "$x/$y"; exit "$status"; } <out');
  assert.equal(result.stdout, "old/fresh\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "new\nfresh\n");
});

test("file read-ahead does not charge unread bytes again between reads", async context => {
  const { shell } = setup({ limits: { maxInputBytes: 6 } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec('echo abcde >out; exec 3<out; read -N1 x <&3; read -N1 y <&3; read z <&3; echo "$x/$y/$z"');
  assert.equal(result.stdout, "a/b/cde\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("pipe input preserves unread buffered bytes between readers", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec('echo old | { read -N1 x; read y; status=$?; echo "$x/$y"; exit "$status"; }');
  assert.equal(result.stdout, "o/ld\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const read of ["read -r x", "read -N 1 x"]) {
  test(`unchanged regular-file ${read} transfers each byte once`, async context => {
    const { shell, fs } = setup({ limits: { maxInputBytes: 2000 } });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);
    await writeFuseFile(fs, "/rows", new TextEncoder().encode("x\n".repeat(1000)));
    const backendRead = fs.read.bind(fs);
    let reads = 0;
    let bytes = 0;
    context.mock.method(fs, "read", async (...args: Parameters<typeof fs.read>) => {
      const chunk = await backendRead(...args);
      reads++;
      bytes += chunk.length;
      return chunk;
    });
    const result = await shell.exec(`i=0; while ${read}; do ((++i)); done < rows; echo "$i"`);
    assert.equal(result.stdout, read === "read -r x" ? "1000\n" : "2000\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    // Counted reads fetch only their requested byte; unbounded lines read ahead.
    assert.deepEqual({ reads, bytes }, { reads: read === "read -r x" ? 2 : 2001, bytes: 2000 });
  });
}

for (const field of ["identityDomain", "dev", "ino"] as const) {
  test(`file input stops reusing read-ahead when ${field} becomes unknown`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);
    await writeFuseFile(fs, "/rows", new TextEncoder().encode("abcdef\n"));
    const getattr = fs.getattr.bind(fs);
    let unknown = false;
    context.mock.method(fs, "getattr", async (...args: Parameters<typeof fs.getattr>) => {
      const stat = await getattr(...args);
      if (!unknown) return stat;
      const { [field]: omitted, ...rest } = stat;
      void omitted;
      // Versions cannot be compared without their identity qualification.
      return { ...rest, changeVersion: 1n };
    });
    shell.register({ name: "unknown", execute() { unknown = true; return { exitCode: 0 }; } });
    shell.register({ name: "change", async execute() {
      await writeFuseFile(fs, "/rows", new TextEncoder().encode("abfresh\n"));
      return { exitCode: 0 };
    } });
    const result = await shell.exec('{ read -N1 a; unknown; read -N1 b; change; read c; echo "$a/$b/$c"; } <rows');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a/b/fresh\n", ""]);
  });
}

test("file input records its version before a read that races with an overwrite", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  await writeFuseFile(fs, "/rows", new TextEncoder().encode("old\n"));
  const backendRead = fs.read.bind(fs);
  let changed = false;
  context.mock.method(fs, "read", async (...args: Parameters<typeof fs.read>) => {
    const bytes = await backendRead(...args);
    if (!changed) {
      changed = true;
      await writeFuseFile(fs, "/rows", new TextEncoder().encode("new\n"));
    }
    return bytes;
  });
  const result = await shell.exec('{ read -N1 a; read b; echo "$a/$b"; } <rows');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "o/ew\n", ""]);
});

for (const publication of ["conditional", "staged"] as const) {
  test(`immutable ${publication} input reuses read-ahead without metadata polling`, async context => {
    const { shell, fs } = setup();
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.commands.register(command);
    await writeFuseFile(fs, "/rows", new TextEncoder().encode("x\n".repeat(100)));
    context.mock.method(fs as Required<Pick<typeof fs, "fileInfo">>, "fileInfo", async () => ({ seekable: true, publication }));
    const read = context.mock.method(fs, "read");
    const getattr = context.mock.method(fs, "getattr");
    const result = await shell.exec('i=0; while read -r x; do ((++i)); done <rows; echo "$i"');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "100\n", ""]);
    assert.equal(read.mock.callCount(), 2);
    assert.ok(getattr.mock.callCount() <= 3, `${getattr.mock.callCount()} metadata reads`);
  });
}
