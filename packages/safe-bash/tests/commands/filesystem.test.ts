import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, renameFusePath, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, type FuseRevision, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";

import { fixture, run } from "./helpers.js";
import { Shell } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";

test("ls supports escape, shell, C and literal quoting in shell scripts", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch 'a b' c; ls -b; ls --quoting-style=shell; ls --quoting-style=c; ls --quoting-style=literal; ls -N");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "a\\ b\nc\n'a b'\nc\n\"a b\"\n\"c\"\na b\nc\na b\nc\n");
  for (const [args, expected] of [
    [["--escape"], "a\\ b\nc\n"],
    [["--quoting-style", "shell"], "'a b'\nc\n"],
    [["-Qb"], "a\\ b\nc\n"],
    [["-bN"], "a b\nc\n"],
    [["--quoting-style=c", "-N"], "a b\nc\n"],
    [["-N", "--quoting-style=c"], "\"a b\"\n\"c\"\n"],
  ] as const) {
    const listed = await run("ls", [...args], { fs });
    assert.equal(listed.stderr, "");
    assert.equal(listed.exitCode, 0);
    assert.equal(listed.stdout, expected);
  }
});

test("ls applies quoting to recursive headings, indicators and link targets", async context => {
  const fs = await fixture({ "a b/child name": "" });
  await symlinkFusePath(fs, "child name", "/work/a b/link name");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const recursive = await shell.exec("ls -RF --quoting-style=shell 'a b'");
  assert.equal(recursive.exitCode, 0);
  assert.equal(recursive.stderr, "");
  assert.equal(recursive.stdout, "'a b':\n'child name'\n'link name'@\n");
  const link = await shell.exec("ls -l --quoting-style=c 'a b/link name'");
  assert.equal(link.exitCode, 0);
  assert.equal(link.stderr, "");
  assert.ok(link.stdout.endsWith(' "a b/link name" -> "child name"\n'));
  const directory = await shell.exec("ls -dbF 'a b'");
  assert.equal(directory.stdout, "a\\ b/\n");
});

test("ls and find preserve literal filenames in captured output", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch é 'a\\b'; ls; find . -name 'é'");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a\\b\né\n./é\n");
  for (const name of ["é", "文", "😀", "a\\b", "tab\there", "line\nbreak"]) {
    await writeFuseFile(fs, `/work/${name}`, new Uint8Array());
    const listed = await run("ls", ["-d", name], { fs });
    assert.equal(listed.exitCode, 0);
    assert.equal(listed.stdout, `${name}\n`);
    for (const action of [[], ["-print"], ["-print0"], ["-depth"]]) {
      const found = await run("find", [name, ...action], { fs });
      assert.equal(found.exitCode, 0);
      assert.equal(found.stdout, `${name}${action[0] === "-print0" ? "\0" : "\n"}`);
    }
  }
});

test("ls groups directories before files", async context => {
  const fs = await fixture({});
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec('touch a z; mkdir d; ls --group-directories-first; echo "st=$?"');
  assert.equal(result.stdout, "d\na\nz\nst=0\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);

  await mkdirFusePath(fs, "/work/b");
  for (const [args, expected] of [
    [["--group-directories-first"], "b\nd\na\nz\n"],
    [["--group-directories-first", "-r"], "d\nb\nz\na\n"],
    [["--group-directories-first", "-U"], "a\nb\nd\nz\n"],
    [["--group-directories-first", "-d", "z", "d", "a", "b"], "b\nd\na\nz\n"],
  ] as const) {
    const listed = await run("ls", [...args], { fs });
    assert.equal(listed.stdout, expected);
    assert.equal(listed.stderr, "");
    assert.equal(listed.exitCode, 0);
  }
  await writeFuseFile(fs, "/work/--group-directories-first", new Uint8Array());
  const literal = await run("ls", ["--", "--group-directories-first"], { fs });
  assert.equal(literal.stdout, "--group-directories-first\n");
  assert.equal(literal.exitCode, 0);
});

test("ls accepts color options in captured output", async context => {
  const fs = await fixture({});
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch a; ls --color=never; echo $?; ls --color=auto; ls --color");
  assert.equal(result.stdout, "a\n0\na\na\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  for (const option of ["--color", "--colour"]) {
    for (const suffix of ["", "=never", "=auto", "=always"]) {
      const listed = await run("ls", [option + suffix], { fs });
      assert.equal(listed.exitCode, 0, listed.stderr);
      assert.equal(listed.stdout, "a\n");
      assert.equal(listed.stderr, "");
    }
    const invalid = await run("ls", [option + "=invalid"], { fs });
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.stdout, "");
    assert.ok(invalid.stderr.includes("invalid argument"));
  }
  await writeFuseFile(fs, "/work/--color=never", new Uint8Array());
  const literal = await run("ls", ["--", "--color=never"], { fs });
  assert.equal(literal.exitCode, 0, literal.stderr);
  assert.equal(literal.stdout, "--color=never\n");
});

test("ls long directory listings include totals before pipeline consumers", async context => {
  const fs = await fixture({});
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("mkdir d; echo hi > d/f; ls -l d | head -1; ls -la d | wc -l");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "total 4\n4\n");
});

test("ls totals cover empty, filtered, recursive and human-readable directory listings", async context => {
  const fs = await fixture({ "d/f": "hi\n", "d/.hidden": "hidden", "d/empty": "" });
  await mkdirFusePath(fs, "/work/d/sub");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  for (const [script, expected] of [
    ["ls -l d/sub", "total 0\n"],
    ["ls -l d | head -1", "total 4\n"],
    ["ls -lA d | head -1", "total 8\n"],
    ["ls -lh d | head -1", "total 4.0K\n"],
    ["ls -lR d | grep '^total'", "total 4\ntotal 0\n"],
    ["ls -l d/sub d/sub", "d/sub:\ntotal 0\n\nd/sub:\ntotal 0\n"],
    ["ls -l d/f | wc -l", "1\n"],
    ["ls -ld d | wc -l", "1\n"],
  ] as const) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected, script);
  }
});

test("ls totals use reported allocation, including zero and partial KiB blocks", async () => {
  const fs = await fixture({ sparse: "content", small: "x", other: "y" });
  const native = fs;
  const sparse = await resolveFusePath(native, "/work/sparse");
  const lookup = native.lookup.bind(native);
  native.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, allocatedBytes: entry.ino === sparse.ino ? 0n : 512n } };
  };
  const result = await run("ls", ["-l"], { fs: native });
  await sparse.forget();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.split("\n")[0], "total 1");
});

test("cp, mv and implicit ln accept the current directory as destination", async context => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("mkdir d; touch d/a d/b d/c; cp d/a .; echo $?; mv d/b .; echo $?; ln -s d/c; echo $?; ls");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "0\n0\n0\na\nb\nc\nd\n");
  assert.equal(await readlinkFusePath(fs, "/work/c"), "d/c");
  await assert.rejects(statFusePath(fs, "/work/d/b"), { code: "ENOENT" });
});

for (const command of ["cp", "mv", "ln", "ln -s", "install"]) {
  for (const [destination, directory] of [
    [".", "/work"], ["./", "/work"], ["..", "/"], ["../", "/"],
    ["target/.", "/work/target"], ["target/./", "/work/target"],
    ["target/..", "/work"], ["target/../", "/work"],
  ]) {
    test(`${command} recognizes directory destination ${destination}`, async context => {
      const fs = await fixture({ "source/file": "contents" });
      await mkdirFusePath(fs, "/work/target");
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      context.after(() => shell.dispose());
      const result = await shell.exec(`${command} /work/source/file ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `${directory}/file`)), "contents");
      if (command === "mv") await assert.rejects(statFusePath(fs, "/work/source/file"), { code: "ENOENT" });
      if (command === "ln") assert.equal((await statFusePath(fs, `${directory}/file`)).ino, (await statFusePath(fs, "/work/source/file")).ino);
      if (command === "ln -s") assert.equal(await readlinkFusePath(fs, `${directory}/file`), "/work/source/file");
    });
  }
}

for (const script of ["cp -t . source/file", "cp -r source/. .", "ln source/file", "cd source; mv * .."]) {
  test(`directory destination works with ${script}`, async context => {
    const fs = await fixture({ "source/file": "contents" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "contents");
  });
}

for (const command of ["cp", "mv", "ln", "install"]) {
  for (const destination of ["missing/.", "missing/..", "file/.", "file/.."]) {
    test(`${command} rejects invalid directory prefix in ${destination}`, async context => {
      const fs = await fixture({ "source/input": "contents", file: "keep" });
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      context.after(() => shell.dispose());
      const result = await shell.exec(`${command} source/input ${destination}`);
      assert.equal(result.exitCode, 1);
      assert.notEqual(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/source/input")), "contents");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "keep");
      await assert.rejects(statFusePath(fs, "/work/input"), { code: "ENOENT" });
    });
  }
}

for (const command of ["cp", "mv", "ln"]) {
  test(`${command} rejects the undocumented -B option before changing files`, async () => {
    const fs = await fixture({ source: "new", target: "old" });
    const result = await run(command, ["-B", "simple", "source", "target"], { fs });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "new");
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/target")).toString(), "old");
    await assert.rejects(statFusePath(fs, "/work/target~"), { code: "ENOENT" });
  });
}

for (const flags of ["-v", "--verbose", ""]) {
  for (const operand of ["empty", "./empty", "empty/", "/work/empty"]) {
    test(`rmdir ${flags} preserves operand spelling ${operand}`, async context => {
      const fs = await fixture({});
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      context.after(() => shell.dispose());
      const result = await shell.exec(`mkdir empty; rmdir ${flags} ${operand}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, flags ? `rmdir: removing directory, '${operand}'\n` : "");
      await assert.rejects(statFusePath(fs, "/work/empty"), { code: "ENOENT" });
    });
  }
}

for (const flags of ["-pv", "--parents --verbose"]) {
  test(`rmdir ${flags} preserves parent operand spelling`, async context => {
    const fs = await fixture({});
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`mkdir -p outer/inner; rmdir ${flags} outer/inner`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "rmdir: removing directory, 'outer/inner'\nrmdir: removing directory, 'outer'\n");
    await assert.rejects(statFusePath(fs, "/work/outer"), { code: "ENOENT" });
    assert.equal((await statFusePath(fs, "/work")).type, "directory");
  });
}

for (const option of ["-l", "--link", "-s", "--symbolic-link"]) {
  test(`cp ${option} creates a filesystem link through Shell`, async () => {
    const fs = await fixture({ input: "original" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`cp ${option} ./input output`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    if (option === "-s" || option === "--symbolic-link") {
      assert.equal(await readlinkFusePath(fs, "/work/output"), "./input");
    } else {
      assert.equal((await statFusePath(fs, "/work/input")).ino, (await statFusePath(fs, "/work/output")).ino);
    }
    await writeFuseFile(fs, "/work/input", new TextEncoder().encode("changed"));
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "changed");
  });
}

test("cp link modes replace destinations, honor no-clobber and back up entries", async () => {
  for (const option of ["-l", "-s"]) {
    const fs = await fixture({ input: "new", output: "old" });
    assert.equal((await run("cp", [option, "-n", "input", "output"], { fs })).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "old");
    assert.equal((await run("cp", [option, "-b", "input", "output"], { fs })).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output~")), "old");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new");
    await removeFusePath(fs, "/work/output", { recursive: false });
    await writeFuseFile(fs, "/work/output", new TextEncoder().encode("replacement"));
    assert.equal((await run("cp", [option, "input", "output"], { fs })).exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new");
    assert.equal((await run("cp", [option, "input", "input"], { fs })).exitCode, 1);
  }
});

test("cp refuses unsupported link modes before replacing a destination", async () => {
  for (const [option, method] of [["-l", "link"], ["-s", "symlink"]]) {
    const backing = await fixture({ input: "new", output: "old" });
    const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
      if (property === method) return undefined;
      const member: unknown = Reflect.get(target, property, target);
      return typeof member === "function" ? member.bind(target) : member;
    } });
    assert.equal((await run("cp", [option!, "input", "output"], { fs })).exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "old");
  }
});

test("cp recursively links files and rejects relative symbolic targets outside cwd", async () => {
  const fs = await fixture({ "tree/child": "data" });
  assert.equal((await run("cp", ["-Rl", "tree", "output"], { fs })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/tree/child")).ino, (await statFusePath(fs, "/work/output/child")).ino);
  assert.equal((await run("cp", ["-Rs", "/work/tree", "symbolic"], { fs })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/symbolic/child"), "/work/tree/child");
  assert.equal((await run("cp", ["-s", "tree/child", "output/link"], { fs })).exitCode, 1);
  assert.equal((await run("cp", ["-ls", "tree/child", "link"], { fs })).exitCode, 2);
});

for (const option of ["-u", "--update"]) {
  for (const targetTime of [undefined, 1000, 2000, 3000]) {
    test(`mv ${option} updates destination with mtime ${targetTime}`, async () => {
      const fs = await fixture({ input: "new", ...(targetTime === undefined ? {} : { output: "old" }) });
      await setattrFusePath(fs, "/work/input", {atimeNs:BigInt(2000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
      if (targetTime !== undefined) await setattrFusePath(fs, "/work/output", {atimeNs:BigInt(targetTime)*1000000n,mtimeNs:BigInt(targetTime)*1000000n});
      const shell = new Shell({ fs: fs, cwd: "/work" });
      shell.use(agentCommands());
      const result = await shell.exec(`mv ${option} -bv input output`);
      const skipped = targetTime !== undefined && targetTime >= 2000;
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, skipped ? "" : `renamed 'input' -> 'output'${targetTime === 1000 ? " (backup: 'output~')" : ""}\n`);
      assert.equal(Buffer.from(await readFuseFile(fs, "/work/output")).toString(), skipped ? "old" : "new");
      if (skipped) assert.equal(Buffer.from(await readFuseFile(fs, "/work/input")).toString(), "new");
      else await assert.rejects(statFusePath(fs, "/work/input", {followFinal:false}), { code: "ENOENT" });
      if (targetTime === 1000) assert.equal(Buffer.from(await readFuseFile(fs, "/work/output~")).toString(), "old");
      else await assert.rejects(statFusePath(fs, "/work/output~", {followFinal:false}), { code: "ENOENT" });
    });
  }
}

for (const option of ["--preserve=mode", "-p"]) {
  test(`cp ${option} preserves mode and copies contents`, async () => {
    const fs = await fixture({ input: "new", output: "old" });
    await setattrFusePath(fs, "/work/input", {mode:0o600});
    await setattrFusePath(fs, "/work/input", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
    const result = await run("cp", [option, "input", "output"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new");
    assert.equal((await statFusePath(fs, "/work/output")).mode! & 0o7777, 0o600);
    if (option === "-p") assert.equal((await statFusePath(fs, "/work/output")).mtimeNs, 2000000000n);
  });
}

test("cp --attributes-only retains existing contents and creates empty missing files", async () => {
  const fs = await fixture({ input: "new", output: "old" });
  for (const target of ["output", "missing"]) {
    const result = await run("cp", ["--attributes-only", "input", target], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${target}`)), target === "output" ? "old" : "");
  }
});

test("cp -d copies a symbolic link without dereferencing it", async () => {
  const fs = await fixture({ input: "new" });
  await symlinkFusePath(fs, "input", "/work/source");
  const result = await run("cp", ["-d", "source", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/work/output"), "input");
});

test("cp -d preserves hard links across source operands", async () => {
  const fs = await fixture({ input: "new" });
  await linkFusePath(fs, "/work/input", "/work/alias");
  await mkdirFusePath(fs, "/work/output");
  const result = await run("cp", ["-d", "input", "alias", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  await writeFuseFile(fs, "/work/output/input", new TextEncoder().encode("changed"));
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output/alias")), "changed");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "new");
});

test("cp recursively preserves directory modes and timestamps after copying children", async () => {
  const fs = await fixture({ "input/file": "new" });
  await setattrFusePath(fs, "/work/input", {mode:0o700});
  await setattrFusePath(fs, "/work/input", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  const result = await run("cp", ["-Rp", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal((await statFusePath(fs, "/work/output")).mode! & 0o7777, 0o700);
  assert.equal((await statFusePath(fs, "/work/output")).mtimeNs, 2000000000n);
});

test("cp refuses unsupported preservation before changing destination bytes", async () => {
  const backing = await fixture({ input: "new", output: "old" });
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "setattr") return undefined;
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  for (const option of ["--preserve=mode", "--preserve=xattr", "--preserve=invalid"]) {
    const result = await run("cp", [option, "input", "output"], { fs });
    assert.notEqual(result.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/output")), "old");
  }
});

async function prefixFixture(readOnly = false) {
  const { MockS3Client, createS3FuseFileSystem } = await import("@poe-code/safe-fs");
  const transport = new MockS3Client({ buckets: ["bucket"] });
  for (const key of ["work/reports/drafts/note", "work/other/note", "work/explicit/note", "work/explicit/"]) {
    await transport.putObject({ Bucket: "bucket", Key: key, Body: new TextEncoder().encode(key.endsWith("/") ? "" : "kept") });
  }
  const backing = createS3FuseFileSystem({ transport, bucket: "bucket", readOnly });
  return { backing, fs: backing, transport };
}

test("mkdir -p persists a native S3 implicit prefix after its last descendant is removed", async () => {
  const control = await prefixFixture();
  assert.equal((await run("rm", ["reports/drafts/note"], { fs: control.fs })).exitCode, 0);
  assert.equal((await run("test", ["-d", "reports/drafts"], { fs: control.fs })).exitCode, 1);
  await control.fs.destroy();
  const current = await prefixFixture();
  try {
    const created = await run("mkdir", ["-p", "reports/drafts"], { fs: current.fs });
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal((await run("rm", ["reports/drafts/note"], { fs: current.fs })).exitCode, 0);
    assert.equal((await run("test", ["-d", "reports/drafts"], { fs: current.fs })).exitCode, 0);
    assert.equal((await run("test", ["-d", "reports"], { fs: current.fs })).exitCode, 0);
  } finally { await current.fs.destroy(); }
});

for (const operand of ["reports/drafts", "explicit"]) {
  test(`mkdir -pv -m 700 preserves existing native S3 directory mode: ${operand}`, async () => {
    const current = await prefixFixture();
    try {
      const result = await run("mkdir", ["-pv", "-m", "700", operand], { fs: current.fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal((await statFusePath(current.backing, `/work/${operand}`)).mode! & 0o777, 0o755);
      assert.equal((await run("rm", [`${operand}/note`], { fs: current.fs })).exitCode, 0);
      assert.equal((await run("test", ["-d", operand], { fs: current.fs })).exitCode, 0);
    } finally { await current.fs.destroy(); }
  });
}

test("mkdir -p leaves an explicit native readonly directory untouched", async () => {
  const current = await prefixFixture(true);
  try {
    const before = current.transport.requests.length;
    const result = await run("mkdir", ["-pv", "-m", "700", "explicit"], { fs: current.fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal((await statFusePath(current.backing, "/work/explicit")).mode! & 0o777, 0o755);
    assert.ok(current.transport.requests.slice(before).every(request => request.operation !== "putObject"));
  } finally { await current.fs.destroy(); }
});

test("mkdir -p refuses native S3 implicit materialization on a readonly backend", async () => {
  const current = await prefixFixture(true);
  try {
    const result = await run("mkdir", ["-p", "reports/drafts"], { fs: current.fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EROFS/u);
    assert.equal((await statFusePath(current.backing, "/work/reports/drafts/note")).type, "file");
  } finally { await current.fs.destroy(); }
});

test("mkdir -p admits the native mkdir operation before any operand mutation", async () => {
  const backing = await fixture();
  const fs = new Proxy(backing, { get(target, key) { return key === "mkdir" ? undefined : Reflect.get(target, key); } });
  const result = await run("mkdir", ["-p", "first", "second"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /ENOTSUP/u);
  await assert.rejects(statFusePath(backing, "/work/first"), { code: "ENOENT" });
  await assert.rejects(statFusePath(backing, "/work/second"), { code: "ENOENT" });
});

for (const args of [["existing"], ["collision"], ["-p", "collision"]]) {
  test(`mkdir ${args.join(" ")} preserves existing-directory/file EEXIST errors`, async () => {
    const backing = await fixture({ "existing/file": "kept", collision: "file" }), fs = backing;
    fs.mkdir = async () => { assert.fail("existing operands must not be recreated"); };
    const result = await run("mkdir", args, { fs });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EEXIST/u);
    assert.equal(result.stdout, "");
  });
}

for (const flags of ["-pv", "--parents --verbose"]) {
  test(`mkdir ${flags} reports each new parent through Shell`, async context => {
    const fs = await fixture({});
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`mkdir ${flags} outer/inner outer/second`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "mkdir: created directory 'outer'\nmkdir: created directory 'outer/inner'\nmkdir: created directory 'outer/second'\n");
    assert.equal((await statFusePath(fs, "/work/outer/inner")).type, "directory");
    assert.equal((await shell.exec(`mkdir ${flags} outer/inner`)).stdout, "");
    const trailing = await shell.exec(`mkdir ${flags} ./relative/deep/`);
    assert.equal(trailing.exitCode, 0, trailing.stderr);
    assert.equal(trailing.stdout, "mkdir: created directory './relative'\nmkdir: created directory './relative/deep/'\n");
  });
}

test("mkdir passes native creation modes only for absent directories", async () => {
  const backing = await fixture({ "existing/file": "kept" }), fs = backing, mkdir = fs.mkdir!;
  await setattrFusePath(backing, "/work/existing", {mode:0o755});
  const modes: (number | undefined)[] = [];
  fs.mkdir = async (...args) => { modes.push(args[2]); return mkdir(...args); };
  const result = await run("mkdir", ["-pv", "-m", "700", "existing", "new/deep"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "mkdir: created directory 'new'\nmkdir: created directory 'new/deep'\n");
  assert.equal((await statFusePath(backing, "/work/new")).mode! & 0o777, 0o755);
  assert.equal((await statFusePath(backing, "/work/new/deep")).mode! & 0o777, 0o700);
  assert.equal((await statFusePath(backing, "/work/existing")).mode! & 0o777, 0o755);
  assert.deepEqual(modes, [0o755, 0o700]);
});

test("mkdir preserves ordinary native errors and continues with other operands", async () => {
  const backing = await fixture(), fs = backing, mkdir = fs.mkdir!;
  const calls: string[] = [];
  fs.mkdir = async (...args) => {
    const name = new TextDecoder().decode(args[1]); calls.push(name);
    if (name === "denied") throw new FsError("EACCES");
    return mkdir(...args);
  };
  const result = await run("mkdir", ["-pv", "denied", "new"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EACCES/u);
  assert.equal(result.stdout, "mkdir: created directory 'new'\n");
  assert.deepEqual(calls, ["denied", "new"]);
});

for (const phase of ["preflight", "execution", "mkdir"]) for (const reason of [false, 0, "", null]) {
  test(`mkdir -p preserves ${JSON.stringify(reason)} cancellation during native ${phase}`, async () => {
    const backing = await fixture(), fs = backing, lookup = fs.lookup, mkdir = fs.mkdir!;
    const controller = new AbortController();
    let observations = 0, mutations = 0;
    fs.lookup = async (...args) => {
      if (new TextDecoder().decode(args[1]) === "new") {
        observations++;
        if (phase === "preflight" || phase === "execution" && observations === 2) controller.abort(reason);
      }
      return lookup(...args);
    };
    fs.mkdir = async (...args) => {
      mutations++;
      if (phase === "mkdir") controller.abort(reason);
      return mkdir(...args);
    };
    await assert.rejects(run("mkdir", ["-p", "new"], { fs, signal: controller.signal }), error => Object.is(error, reason));
    assert.equal(mutations, phase === "mkdir" ? 1 : 0);
    await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
  });
}

test("mkdir creates parents and octal modes, reports errors without abandoning other operands", async () => {
  const fs = await fixture({ collision: "data" });
  assert.equal((await run("mkdir", ["-p", "-m", "700", "nested/child"], { fs })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/nested/child")).mode! & 0o777, 0o700);
  const result = await run("mkdir", ["collision", "other"], { fs });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /EEXIST/u);
  assert.equal((await statFusePath(fs, "/work/other")).type, "directory");
  assert.equal((await run("mkdir", ["-m", "invalid", "bad"], { fs })).exitCode, 2);
});

for (const [args, expected] of [
  [["-d", "@0"], 0],
  [["--date=@-1.25"], -1250],
  [["-d2024-01-02T03:04:05Z"], Date.UTC(2024, 0, 2, 3, 4, 5)],
  [["-t", "202401020304.05"], Date.UTC(2024, 0, 2, 3, 4, 5)],
  [["-t", "2401020304"], Date.UTC(2024, 0, 2, 3, 4)],
  [["-t", "6901020304"], Date.UTC(1969, 0, 2, 3, 4)],
] as const) {
  test(`touch ${args.join(" ")} sets explicit timestamps on new and existing files`, async () => {
    const fs = await fixture({ existing: "keep" });
    const result = await run("touch", [...args, "new", "existing"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    for (const name of ["new", "existing"]) {
      const stat = await statFusePath(fs, `/work/${name}`);
      assert.equal(stat.atimeNs, BigInt(Math.round((expected) * 1_000_000)));
      assert.equal(stat.mtimeNs, BigInt(Math.round((expected) * 1_000_000)));
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/existing")), "keep");
  });
}

test("touch explicit timestamps work through Shell and stat", async () => {
  const shell = new Shell({ fs: (await fixture()), cwd: "/work", env: { TZ: "UTC" } }).use(agentCommands());
  try {
    const result = await shell.exec("touch -d @0 output; stat -c %Y output");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "0\n");
    assert.equal(result.stderr, "");
  } finally { await shell.dispose(); }
});

test("touch explicit timestamps refuse unsupported timestamp creation before writing", async () => {
  const backing = await fixture();
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "setattr") return undefined;
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await run("touch", ["-d", "@0", "new"], { fs });
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(backing, "/work/new"), { code: "ENOENT" });
  assert.equal((await run("touch", ["-c", "-d", "@0", "new"], { fs })).exitCode, 0);
});

test("touch explicit timestamps honor TZ, selected times, no-create, and reference-relative dates", async () => {
  const fs = await fixture({ existing: "keep", reference: "" });
  await setattrFusePath(fs, "/work/existing", {atimeNs:BigInt(1000)*1000000n,mtimeNs:BigInt(2000)*1000000n});
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(3000)*1000000n,mtimeNs:BigInt(4000)*1000000n});
  assert.equal((await run("touch", ["-a", "-t", "202401020304.05", "existing"], { fs, env: { TZ: "UTC-2" } })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/existing")).atimeNs, BigInt(Math.round((Date.UTC(2024, 0, 2, 1, 4, 5)) * 1_000_000)));
  assert.equal((await statFusePath(fs, "/work/existing")).mtimeNs, 2000000000n);
  assert.equal((await run("touch", ["-mr", "reference", "-d", "1 second", "existing"], { fs })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/existing")).mtimeNs, 5000000000n);
  assert.equal((await run("touch", ["-c", "-d", "@0", "absent"], { fs })).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/absent"), { code: "ENOENT" });
});

for (const args of [["-d", "invalid"], ["-t", "202402300304"], ["-t", "202401020304.99"], ["-t", "123"], ["-d", "@0", "-t", "202401020304"]]) {
  test(`touch rejects ${args.join(" ")} before creating files`, async () => {
    const fs = await fixture();
    const result = await run("touch", [...args, "new"], { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /^touch: /);
    await assert.rejects(statFusePath(fs, "/work/new"), { code: "ENOENT" });
  });
}

test("touch ignores historical -f through Shell, including combined options", async () => {
  const fs = await fixture({ source: "keep", reference: "reference" });
  await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(100)*1000000n,mtimeNs:BigInt(200)*1000000n});
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(123)*1000000n,mtimeNs:BigInt(456)*1000000n});
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  try {
    for (const command of ["touch -f source created", "touch -fc missing", "touch -famr reference source created"]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
    }
    await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
    for (const path of ["source", "created"]) {
      const stat = await statFusePath(fs, `/work/${path}`);
      assert.equal(stat.atimeNs, 123000000n);
      assert.equal(stat.mtimeNs, 456000000n);
    }
    assert.equal(Buffer.from(await readFuseFile(fs, "/work/source")).toString(), "keep");
    assert.deepEqual(await readFuseFile(fs, "/work/created"), new Uint8Array());
  } finally {
    await shell.dispose();
  }
});

test("touch creates without truncation, honors no-create and reference access/modify times", async () => {
  const fs = await fixture({ source: "keep", reference: "ref" });
  await setattrFusePath(fs, "/work/reference", {atimeNs:BigInt(123)*1000000n,mtimeNs:BigInt(456)*1000000n});
  await setattrFusePath(fs, "/work/source", {atimeNs:BigInt(11)*1000000n,mtimeNs:BigInt(22)*1000000n});
  assert.equal((await run("touch", ["-ar", "reference", "source"], { fs })).exitCode, 0);
  const stat = await statFusePath(fs, "/work/source");
  assert.equal(stat.atimeNs, 123000000n);
  assert.equal(stat.mtimeNs, 22000000n);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/source")), "keep");
  await run("touch", ["-c", "absent"], { fs });
  await assert.rejects(statFusePath(fs, "/work/absent"), { code: "ENOENT" });
  await run("touch", ["new"], { fs });
  assert.equal((await statFusePath(fs, "/work/new")).size, 0n);
});

for (const [source, target] of [
  ["input", "output"],
  ["./input", "./output"],
  ["nested/../input", "nested/../output"],
  ["/work/input", "/work/output"],
]) {
  test(`cp -v preserves operand spelling for ${source} -> ${target}`, async () => {
    const fs = await fixture({ input: "a", "nested/keep": "kept" });
    const shell = new Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(agentCommands());
    const result = await shell.exec(`cp -v ${source} ${target}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `'${source}' -> '${target}'\n`);
    assert.deepEqual(await readFuseFile(fs, "/work/output"), new TextEncoder().encode("a"));
  });
}

test("cp -v preserves destination directory spelling for multiple operands", async () => {
  const fs = await fixture({ first: "one", second: "two", "out/keep": "kept" });
  const result = await run("cp", ["-v", "./first", "second", "./out//"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "'./first' -> './out/first'\n'second' -> './out/second'\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out/first")), "one");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out/second")), "two");
});

test("cp -Rv preserves operand spelling for nested files and symlinks", async () => {
  const fs = await fixture({ "source/deep/file": "payload" });
  await symlinkFusePath(fs, "deep/file", "/work/source/link");
  const result = await run("cp", ["-Rv", "./source/", "./destination"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.stdout.trimEnd().split("\n").sort(), [
    "'./source/' -> './destination'",
    "'./source/deep' -> './destination/deep'",
    "'./source/deep/file' -> './destination/deep/file'",
    "'./source/link' -> './destination/link'",
  ].sort());
  assert.equal(await readlinkFusePath(fs, "/work/destination/link"), "deep/file");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/destination/deep/file")), "payload");
});

test("cp -nv stays silent when skipping an existing destination", async () => {
  const fs = await fixture({ input: "new", output: "kept" });
  const result = await run("cp", ["-nv", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "kept");
});

test("cp handles multiple files, no-clobber and same-inode protection", async () => {
  const fs = await fixture({ first: "one", second: "two", target: "keep" });
  await run("mkdir", ["out"], { fs });
  assert.equal((await run("cp", ["first", "second", "out"], { fs })).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out/second")), "two");
  await run("cp", ["-n", "first", "target"], { fs });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target")), "keep");
  await linkFusePath(fs, "/work/first", "/work/alias");
  assert.match((await run("cp", ["first", "alias"], { fs })).stderr, /same file/u);
  assert.equal((await run("cp", ["first", "second", "missing-dir"], { fs })).exitCode, 1);
});

test("cp recursively copies trees, preserves nested symlinks and rejects self-descendants", async () => {
  const fs = await fixture({ "source/deep/file": "payload" });
  await symlinkFusePath(fs, "deep/file", "/work/source/link");
  assert.equal((await run("cp", ["-R", "source", "destination"], { fs })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/destination/link"), "deep/file");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/destination/deep/file")), "payload");
  assert.equal((await run("cp", ["source", "other"], { fs })).exitCode, 1);
  assert.match((await run("cp", ["-R", "source", "source/inside"], { fs })).stderr, /into itself/u);
  await symlinkFusePath(fs, "source", "/work/alias");
  assert.match((await run("cp", ["-R", "source", "alias/inside"], { fs })).stderr, /into itself/u);
  await symlinkFusePath(fs, ".", "/work/source/loop");
  assert.match((await run("cp", ["-RL", "source", "followed"], { fs })).stderr, /ELOOP/u);
});

for (const [command, expected, target] of [
  ["mv -v input output", "renamed 'input' -> 'output'\n", "/work/output"],
  ["mv --verbose ./input ./output", "renamed './input' -> './output'\n", "/work/output"],
  ["mv -v /work/input /work/output", "renamed '/work/input' -> '/work/output'\n", "/work/output"],
  ["mv -v input ./destination//", "renamed 'input' -> './destination/input'\n", "/work/destination/input"],
] as const) {
  test(`mv verbose preserves operand spelling: ${command}`, async () => {
    const fs = await fixture({ input: "a" });
    await mkdirFusePath(fs, "/work/destination");
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    try {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.stdoutBytes, new TextEncoder().encode(expected));
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, target)), "a");
      await assert.rejects(statFusePath(fs, "/work/input"), { code: "ENOENT" });
    } finally { await shell.dispose(); }
  });
}

for (const option of ["-t target", "-ttarget", "--target-directory target", "--target-directory=target"]) {
  test(`mv accepts ${option} with multiple sources and verbose output`, async () => {
    const fs = await fixture({ input: "abc\n", second: "def\n" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`mkdir target; mv -v ${option} input second`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "renamed 'input' -> 'target/input'\nrenamed 'second' -> 'target/second'\n");
    for (const [name, bytes] of [["input", "abc\n"], ["second", "def\n"]]) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/target/${name}`)), bytes);
      await assert.rejects(statFusePath(fs, `/work/${name}`), { code: "ENOENT" });
    }
  });
}

for (const option of ["-T", "--no-target-directory"]) {
  test(`mv ${option} treats the destination as an exact path`, async () => {
    const fs = await fixture({ input: "abc\n" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`mv ${option} input output`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "abc\n");
    await assert.rejects(statFusePath(fs, "/work/input"), { code: "ENOENT" });
    await mkdirFusePath(fs, "/work/target");
    const rejected = await shell.exec(`mv ${option} output target`);
    assert.equal(rejected.exitCode, 1, rejected.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "abc\n");
    await assert.rejects(statFusePath(fs, "/work/target/output"), { code: "ENOENT" });
  });
}

test("mv -T replaces an empty directory instead of nesting the source", async () => {
  const fs = await fixture({ "source/note": "kept" });
  await mkdirFusePath(fs, "/work/target");
  const result = await run("mv", ["-T", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/note")), "kept");
  await assert.rejects(statFusePath(fs, "/work/source"), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/work/target/source"), { code: "ENOENT" });
});

test("mv -t follows a directory symlink and preserves no-clobber behavior", async () => {
  const fs = await fixture({ input: "new", "target/input": "old", second: "moved" });
  await symlinkFusePath(fs, "target", "/work/link");
  const result = await run("mv", ["input", "second", "-nv", "-t", "link"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "renamed 'second' -> 'link/second'\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "new");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/input")), "old");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/target/second")), "moved");
});

for (const args of [
  ["-t"], ["--target-directory"], ["-t", "target"],
  ["-t", "target", "-T", "input"], ["-T", "input", "second", "output"],
  ["-t", "target", "-t", "other", "input"],
]) {
  test(`mv rejects invalid target-directory arguments: ${args.join(" ")}`, async () => {
    const fs = await fixture({ input: "abc\n", second: "def\n" });
    await mkdirFusePath(fs, "/work/target");
    const result = await run("mv", args, { fs });
    assert.equal(result.exitCode, 2, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "abc\n");
    assert.deepEqual(await readFuseDirectory(fs, "/work/target"), []);
  });
}

for (const target of ["missing", "second"]) {
  test(`mv -t requires an existing directory: ${target}`, async () => {
    const fs = await fixture({ input: "abc\n", second: "def\n" });
    const result = await run("mv", ["-t", target, "input"], { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "abc\n");
  });
}

test("mv -nv stays silent when skipping an existing destination", async () => {
  const fs = await fixture({ input: "new", output: "kept" });
  const result = await run("mv", ["-nv", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "new");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "kept");
});

test("mv renames and honors no-clobber without host filesystem operations", async () => {
  const fs = await fixture({ first: "one", second: "two" });
  await run("mv", ["-n", "first", "second"], { fs });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/second")), "two");
  assert.equal((await run("mv", ["first", "renamed"], { fs })).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/first"), { code: "ENOENT" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/renamed")), "one");
});

for (const option of ["--interactive=always", "--interactive", "-i"]) {
  for (const answer of ["y\n", "n\n", ""]) test(`rm ${option} respects answer ${JSON.stringify(answer)}`, async () => {
    const fs = await fixture({ input: "abc" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`rm ${option} input`, { stdin: answer });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "rm: remove regular file 'input'? ");
    if (answer.startsWith("y")) await assert.rejects(statFusePath(fs, "/work/input"), { code: "ENOENT" });
    else assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/input")), "abc");
  });
}

for (const args of [["--interactive=never"], ["-I"], ["--interactive=once"], ["-if"], ["-i", "-f"]]) {
  test(`rm ${args.join(" ")} removes one file without prompting or reading stdin`, async () => {
    const fs = await fixture({ input: "abc" });
    const stdin = { async *[Symbol.asyncIterator]() { throw new Error("unexpected stdin read"); yield new Uint8Array(); } };
    const result = await run("rm", [...args, "input"], { fs, stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    await assert.rejects(statFusePath(fs, "/work/input"), { code: "ENOENT" });
  });
}

test("rm interactive option ordering, multiple answers, and once threshold", async () => {
  for (const args of [["-fi"], ["-f", "--interactive=always"]]) {
    const fs = await fixture({ a: "a", b: "b" });
    const result = await run("rm", [...args, "a", "b"], { fs, stdin: "n\ny\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "rm: remove regular file 'a'? rm: remove regular file 'b'? ");
    assert.equal((await statFusePath(fs, "/work/a")).type, "file");
    await assert.rejects(statFusePath(fs, "/work/b"), { code: "ENOENT" });
  }
  for (const answer of ["y\n", "n\n"]) {
    const fs = await fixture({ a: "a", b: "b", c: "c", d: "d" });
    const result = await run("rm", ["-I", "a", "b", "c", "d"], { fs, stdin: answer });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "rm: remove 4 arguments? ");
    for (const name of ["a", "b", "c", "d"]) {
      if (answer === "y\n") await assert.rejects(statFusePath(fs, `/work/${name}`), { code: "ENOENT" });
      else assert.equal((await statFusePath(fs, `/work/${name}`)).type, "file");
    }
  }
});

test("rm interactive recursive removal preserves declined descendants", async () => {
  const fs = await fixture({ "dir/a": "a", "dir/b": "b" });
  const result = await run("rm", ["-ri", "dir"], { fs, stdin: "y\nn\ny\ny\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "rm: descend into directory 'dir'? rm: remove regular file 'dir/a'? rm: remove regular file 'dir/b'? ");
  assert.equal((await statFusePath(fs, "/work/dir/a")).type, "file");
  await assert.rejects(statFusePath(fs, "/work/dir/b"), { code: "ENOENT" });
});

test("rm invalid interactive policy leaves files intact", async () => {
  const fs = await fixture({ input: "abc" });
  assert.equal((await run("rm", ["--interactive=invalid", "input"], { fs })).exitCode, 2);
  assert.equal((await statFusePath(fs, "/work/input")).type, "file");
});

test("rm once recursive confirmation uses singular and preserves a declined tree", async () => {
  const fs = await fixture({ "dir/input": "abc" });
  const result = await run("rm", ["--interactive=once", "-r", "dir"], { fs, stdin: "n\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "rm: remove 1 argument recursively? ");
  assert.equal((await statFusePath(fs, "/work/dir/input")).type, "file");
});

test("rm refuses directories by default, protects root, removes links not targets, and supports force", async () => {
  const fs = await fixture({ "directory/file": "keep" });
  await symlinkFusePath(fs, "directory", "/work/link");
  assert.equal((await run("rm", ["directory"], { fs })).exitCode, 1);
  assert.equal((await run("rm", ["link"], { fs })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/directory/file")).type, "file");
  assert.equal((await run("rm", ["-rf", "/"], { fs })).exitCode, 1);
  assert.equal((await run("rm", ["-rf", "."], { fs })).exitCode, 1);
  assert.equal((await run("rm", ["-f", "missing"], { fs })).exitCode, 0);
  assert.equal((await run("rm", ["-r", "directory"], { fs })).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/directory"), { code: "ENOENT" });
});

test("rmdir checks directory type and emptiness and supports parent removal", async () => {
  const fs = await fixture({ file: "x", "nonempty/file": "x" });
  assert.match((await run("rmdir", ["file"], { fs })).stderr, /ENOTDIR/u);
  assert.match((await run("rmdir", ["nonempty"], { fs })).stderr, /ENOTEMPTY/u);
  await mkdirFusePath(fs, "/work/parents/child", { recursive: true });
  assert.equal((await run("rmdir", ["-p", "parents/child"], { fs })).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/work/parents"), { code: "ENOENT" });
  assert.equal((await statFusePath(fs, "/work")).type, "directory");
});

test("rmdir --ignore-fail-on-non-empty preserves contents and removes other empty operands", async () => {
  const fs = await fixture();
  const shell = new Shell({ fs: fs, cwd: "/work" });
  await shell.use(agentCommands());
  const result = await shell.exec("mkdir sub empty; touch sub/input; rmdir --ignore-fail-on-non-empty sub empty");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.stdoutBytes, new Uint8Array());
  assert.deepEqual(result.stderrBytes, new Uint8Array());
  assert.equal((await statFusePath(fs, "/work/sub/input")).type, "file");
  await assert.rejects(statFusePath(fs, "/work/empty"), { code: "ENOENT" });
});

test("rmdir --ignore-fail-on-non-empty -p stops at a nonempty parent", async () => {
  const fs = await fixture({ "parents/kept": "data" });
  await mkdirFusePath(fs, "/work/parents/child/leaf", { recursive: true });
  const result = await run("rmdir", ["--ignore-fail-on-non-empty", "-p", "parents/child/leaf"], { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  await assert.rejects(statFusePath(fs, "/work/parents/child"), { code: "ENOENT" });
  assert.deepEqual(await readFuseFile(fs, "/work/parents/kept"), new TextEncoder().encode("data"));
});

for (const [operand, code] of [["missing", "ENOENT"], ["file", "ENOTDIR"], ["link", "ENOTDIR"]] as const) {
  test(`rmdir --ignore-fail-on-non-empty preserves ${code} for ${operand}`, async () => {
    const fs = await fixture({ file: "data", "nonempty/file": "kept" });
    await symlinkFusePath(fs, "nonempty", "/work/link");
    await mkdirFusePath(fs, "/work/empty");
    const result = await run("rmdir", ["--ignore-fail-on-non-empty", "nonempty", operand, "empty"], { fs });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(code));
    assert.ok(!result.stderr.includes("ENOTEMPTY"));
    assert.equal(result.stdout, "");
    await assert.rejects(statFusePath(fs, "/work/empty"), { code: "ENOENT" });
    assert.equal((await statFusePath(fs, "/work/nonempty/file")).type, "file");
  });
}

for (const code of ["EACCES", "ENOTSUP", "EROFS", "ENOTEMPTY"] as const) {
  test(`rmdir --ignore-fail-on-non-empty preserves ${code} errors and cancellation`, async () => {
    const fs = await fixture({ "sub/input": "kept" });
    const controller = new AbortController();
    const reason = new FsError(code, { path: "/work/sub" });
    const native = fs;
    native.rmdir = async () => { throw reason; };
    const result = await run("rmdir", ["--ignore-fail-on-non-empty", "sub"], { fs: native });
    assert.equal(result.exitCode, code === "ENOTEMPTY" ? 0 : 1);
    assert.equal(result.stderr === "", code === "ENOTEMPTY");
    native.rmdir = async () => { controller.abort(reason); throw reason; };
    await assert.rejects(run("rmdir", ["--ignore-fail-on-non-empty", "sub"], { fs: native, signal: controller.signal }), error => error === reason);
    assert.equal((await statFusePath(fs, "/work/sub/input")).type, "file");
  });
}

for (const flags of ["-sr", "--symbolic --relative"]) {
  test(`ln ${flags} creates relative targets through Shell`, async () => {
    const fs = await fixture({ source: "data", "nested/input": "nested" });
    await mkdirFusePath(fs, "/work/out");
    await symlinkFusePath(fs, "out", "/work/alias");
    await symlinkFusePath(fs, "source", "/work/source-alias");
    await symlinkFusePath(fs, "missing/child", "/work/missing-alias");
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    for (const [source, destination, expected] of [
      ["source", "output", "source"],
      ["/work/source", "out/absolute", "../source"],
      ["source-alias", "alias/resolved", "../source"],
      ["missing/child", "out/dangling", "../missing/child"],
      ["missing-alias", "out/dangling-alias", "../missing/child"],
      ["out/../source", "out/dots", "../source"],
      ["out", "out/self", "."],
    ]) {
      const result = await shell.exec(`ln ${flags} ${source} ${destination}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(await readlinkFusePath(fs, `/work/${destination}`), expected);
    }
    const result = await shell.exec(`ln ${flags} -v -t alias nested/input`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(await readlinkFusePath(fs, "/work/out/input"), "../nested/input");
    assert.equal(result.stdout, "'alias/input' -> '../nested/input'\n");
    assert.deepEqual(await readFuseFile(fs, "/work/out/input"), await readFuseFile(fs, "/work/nested/input"));
    const replaced = await shell.exec(`ln ${flags} -f -b source out/input`);
    assert.equal(replaced.exitCode, 0, replaced.stderr);
    assert.equal(await readlinkFusePath(fs, "/work/out/input"), "../source");
    assert.equal(await readlinkFusePath(fs, "/work/out/input~"), "../nested/input");
  });
}

for (const option of ["-i", "--interactive", "-fi", "--force --interactive"]) {
  for (const answer of ["y\n", " Y es\n", "n\n", "", "\n"]) {
    test(`ln ${option} respects answer ${JSON.stringify(answer)} through Shell`, async () => {
      const fs = await fixture({ source: "SOURCE\n", dest: "DEST\n" });
      const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
      const result = await shell.exec(`ln ${option} source dest`, { stdin: answer });
      const accepted = answer.trimStart().startsWith("y") || answer.trimStart().startsWith("Y");
      assert.equal(result.exitCode, accepted ? 0 : 1, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "ln: replace 'dest'? ");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest")), accepted ? "SOURCE\n" : "DEST\n");
    });
  }
}

test("ln force after interactive and absent destinations do not read stdin", async () => {
  for (const args of [["-if"], ["--interactive", "--force"], ["-i", "-S", "if", "-f"]]) {
    const fs = await fixture({ source: "new", dest: "old" });
    const stdin = { async *[Symbol.asyncIterator]() { throw new Error("unexpected stdin read"); yield new Uint8Array(); } };
    const result = await run("ln", [...args, "source", "dest"], { fs, stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest")), "new");
  }
  const fs = await fixture({ source: "new" });
  const result = await run("ln", ["-i", "source", "dest"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
});

test("ln interactive directory links consume one answer per replacement and back up accepted entries", async () => {
  const fs = await fixture({ a: "new a", b: "new b", "out/a": "old a", "out/b": "old b" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("ln -sibv a b out", { stdin: "n\ny\n" });
  assert.equal(result.exitCode, 1, result.stderr);
  assert.equal(result.stderr, "ln: replace 'out/a'? ln: replace 'out/b'? ");
  assert.equal(await readlinkFusePath(fs, "/work/out/b"), "b");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out/a")), "old a");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out/b~")), "old b");
  await assert.rejects(statFusePath(fs, "/work/out/a~"), { code: "ENOENT" });
  assert.equal(result.stdout, "'out/b' -> 'b'\n");
});

test("ln relative requires symbolic mode before replacing files", async () => {
  const fs = await fixture({ source: "data", output: "keep" });
  const result = await run("ln", ["-rf", "source", "output"], { fs });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "ln: cannot do --relative without --symbolic\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "keep");
});

for (const option of ["-L", "--logical", "-P", "--physical"]) {
  test(`ln ${option} accepts regular sources through Shell`, async () => {
    const fs = await fixture({ source: "data" });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`ln ${option} source output`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/work/output")).ino, (await statFusePath(fs, "/work/source")).ino);
  });
}

for (const [flags, logical] of [
  ["", false], ["-P", false], ["--physical", false],
  ["-L", true], ["--logical", true], ["-LP", false], ["-PL", true],
  ["--logical --physical", false], ["--physical --logical", true],
  ["-L -S P", true], ["-P -S L", false], ["-L -SP", true],
] as const) {
  test(`ln ${flags} selects the source symlink mode`, async () => {
    const fs = await fixture({ source: "data" });
    await symlinkFusePath(fs, "source", "/work/link");
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`ln ${flags} link output`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, "/work/output", {followFinal:false})).type, logical ? "file" : "symlink");
    assert.equal((await statFusePath(fs, "/work/output", {followFinal:false})).ino,
      (await statFusePath(fs, logical ? "/work/source" : "/work/link", {followFinal:false})).ino);
  });
}

test("ln physical links dangling sources, logical replacement preserves destinations on failure", async () => {
  const fs = await fixture({ output: "old" });
  await symlinkFusePath(fs, "missing", "/work/link");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  assert.equal((await shell.exec("ln -Pf link output")).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/output"), "missing");
  assert.equal((await shell.exec("ln -Lf link output")).exitCode, 1);
  assert.equal(await readlinkFusePath(fs, "/work/output"), "missing");
  assert.equal((await shell.exec("ln -Ls missing symbolic")).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/symbolic"), "missing");
  assert.equal((await shell.exec("ln -Ps missing other")).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/other"), "missing");
});

test("ln supports hardlinks and literal relative symbolic targets, replacement and target directories", async () => {
  const fs = await fixture({ source: "data" });
  await mkdirFusePath(fs, "/work/out");
  assert.equal((await run("ln", ["source", "hard"], { fs })).exitCode, 0);
  assert.equal((await statFusePath(fs, "/work/hard")).ino, (await statFusePath(fs, "/work/source")).ino);
  assert.equal((await run("ln", ["-s", "../source", "out/symbolic"], { fs })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/out/symbolic"), "../source");
  assert.equal((await run("ln", ["-sf", "missing", "out/symbolic"], { fs })).exitCode, 0);
  assert.equal(await readlinkFusePath(fs, "/work/out/symbolic"), "missing");
  assert.equal((await run("ln", ["source", "out"], { fs })).exitCode, 0);
  assert.equal((await run("ln", ["-f", "missing", "source"], { fs })).exitCode, 1);
  assert.equal((await statFusePath(fs, "/work/source")).size, 4n);
});

for (const option of [["-t", "target"], ["-ttarget"], ["--target-directory", "target"], ["--target-directory=target"]]) {
  test(`ln ${option.join(" ")} links every source into the selected directory`, async () => {
    const fs = await fixture({ input: "abc\n", "nested/other": "other" });
    await mkdirFusePath(fs, "/work/target");
    const result = await run("ln", [...option, "input", "nested/other"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    for (const [source, destination] of [["input", "input"], ["nested/other", "other"]]) {
      assert.deepEqual(await readFuseFile(fs, `/work/target/${destination}`), await readFuseFile(fs, `/work/${source}`));
      assert.equal((await statFusePath(fs, `/work/target/${destination}`)).ino, (await statFusePath(fs, `/work/${source}`)).ino);
    }
  });
}

test("ln target-directory supports symbolic links and directory symlinks", async () => {
  const fs = await fixture({ input: "abc\n" });
  await mkdirFusePath(fs, "/work/target");
  await symlinkFusePath(fs, "target", "/work/alias");
  const result = await run("ln", ["-sn", "-t", "alias", "missing"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/work/target/missing"), "missing");
});

test("ln target-directory refuses absent or non-directory destinations without replacing them", async () => {
  for (const target of ["missing", "file"]) {
    const fs = await fixture({ input: "abc\n", file: "kept" });
    const result = await run("ln", ["-f", "-t", target, "input"], { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/file")), "kept");
    await assert.rejects(statFusePath(fs, "/work/missing"), { code: "ENOENT" });
  }
});

test("ln target-directory rejects missing arguments, missing sources and conflicting -T", async () => {
  const fs = await fixture({ input: "abc\n" });
  await mkdirFusePath(fs, "/work/target");
  for (const args of [["-t"], ["-t", "target"], ["-Tt", "target", "input"], ["-t", "target", "-T", "input"]]) {
    assert.equal((await run("ln", args, { fs })).exitCode, 2);
  }
  assert.deepEqual(await readFuseDirectory(fs, "/work/target"), []);
});

test("ln backups validate opaque receipts and publish with the earlier admitted guard", async () => {
  const memory = await fixture({ source: "new", target: "old" });
  const revisions = new WeakMap<FuseRevision, FuseRevision>();
  let guarded: FuseRevision | undefined, published = 0;
  const fs: FuseFileSystem = { ...memory,
    async lookup(...args) {
      const entry = await memory.lookup(...args);
      if (Buffer.from(args[1]).toString() !== "target" || !entry.attr.revision) return entry;
      const revision = {} as FuseRevision;
      revisions.set(revision, entry.attr.revision);
      return { ...entry, attr: { ...entry.attr, revision } };
    },
    async getattr(ino, fh, options) {
      const expected = options?.expected;
      if (expected && revisions.has(expected)) guarded = expected;
      return memory.getattr(ino, fh, { ...options, ...(expected ? { expected: revisions.get(expected) ?? expected } : {}) });
    },
    async link(ino, parent, name, options) {
      published++;
      assert.ok(guarded);
      assert.equal(options?.expected, guarded);
      return memory.link!(ino, parent, name, { ...options, expected: revisions.get(guarded) ?? guarded });
    },
  };
  const result = await run("ln", ["-b", "source", "target"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(published, 1);
  assert.equal(Buffer.from(await readFuseFile(memory, "/work/target")).toString(), "new");
  assert.equal(Buffer.from(await readFuseFile(memory, "/work/target~")).toString(), "old");
});

test("ln numbered backups preserve replaced bytes and select the next number", async () => {
  const fs = await fixture({ input: "new\n", output: "old\n", "output.~2~": "older" });
  const result = await run("ln", ["-f", "--backup=numbered", "input", "output"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output.~3~")), "old\n");
  assert.equal((await statFusePath(fs, "/work/input")).ino, (await statFusePath(fs, "/work/output")).ino);
});

test("ln short backup aliases and suffix options replace without force", async () => {
  for (const args of [["-b"], ["-b", "-S", ".audit"], ["--backup", "--suffix=.audit"]]) {
    const fs = await fixture({ source: "new", dest: "old" });
    const result = await run("ln", [...args, "source", "dest"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/dest${args.length === 1 ? "~" : ".audit"}`)), "old");
  }
});

test("ln backs up symbolic entries and restores the destination after a failed link", async () => {
  const fs = await fixture({ source: "new", dest: "old" });
  const failed = await run("ln", ["-b", "missing", "dest"], { fs });
  assert.equal(failed.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest")), "old");
  await symlinkFusePath(fs, "missing", "/work/link");
  const result = await run("ln", ["-sb", "source", "link"], { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await readlinkFusePath(fs, "/work/link~"), "missing");
  assert.equal(await readlinkFusePath(fs, "/work/link"), "source");
});

test("ln honors backup environment controls and existing numbered backups", async () => {
  const fs = await fixture({ source: "new", dest: "old", "dest.~4~": "older" });
  assert.equal((await run("ln", ["-b", "source", "dest"], { fs })).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest.~5~")), "old");
  await writeFuseFile(fs, "/work/other", new TextEncoder().encode("previous"));
  const result = await run("ln", ["--backup", "source", "other"], { fs, env: { VERSION_CONTROL: "simple", SIMPLE_BACKUP_SUFFIX: ".saved" } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/other.saved")), "previous");
});

test("ln disabled backups preserve existing destinations and invalid controls are usage errors", async () => {
  const fs = await fixture({ source: "new", dest: "old" });
  for (const args of [["--backup=none"], ["--backup=none", "--suffix=.saved"]]) {
    assert.equal((await run("ln", [...args, "source", "dest"], { fs })).exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/dest")), "old");
  }
  assert.equal((await run("ln", ["--backup=invalid", "source", "dest"], { fs })).exitCode, 2);
});

test("ln restores a backup if hardlink creation fails after the rename", async () => {
  const backing = await fixture({ source: "new", dest: "old" });
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "link") return async () => { throw new FsError("EIO"); };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  assert.equal((await run("ln", ["-b", "source", "dest"], { fs })).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/work/dest")), "old");
  await assert.rejects(statFusePath(backing, "/work/dest~"), { code: "ENOENT" });
});

for (const flags of ["-v", "--verbose", "-fv", "-f --verbose"]) {
  test(`ln ${flags} reports successful hard links using operand paths`, async () => {
    const fs = await fixture({ input: "new\n", ...flags.includes("f") ? { output: "old\n" } : {} });
    const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
    const result = await shell.exec(`ln ${flags} input output`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "'output' => 'input'\n");
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, "/work/output")).ino, (await statFusePath(fs, "/work/input")).ino);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "new\n");
    await assert.rejects(statFusePath(fs, "/work/output.~1~"), { code: "ENOENT" });
  });
}

test("ln verbose reports each successful directory link and stays silent for failures", async () => {
  const fs = await fixture({ first: "one", second: "two", "out/first": "existing" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const result = await shell.exec("ln -v first second missing out");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "'out/second' => 'second'\n");
  assert.notEqual(result.stderr, "");
  assert.equal((await statFusePath(fs, "/work/out/second")).ino, (await statFusePath(fs, "/work/second")).ino);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/out/first")), "existing");
});

test("ln verbose distinguishes symbolic links and displays the implicit target", async () => {
  const fs = await fixture({ "sub/input": "data" });
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  const symbolic = await shell.exec("ln -sv sub/input symbolic");
  assert.equal(symbolic.exitCode, 0, symbolic.stderr);
  assert.equal(symbolic.stdout, "'symbolic' -> 'sub/input'\n");
  assert.equal(await readlinkFusePath(fs, "/work/symbolic"), "sub/input");
  const implicit = await shell.exec("ln -v sub/input");
  assert.equal(implicit.exitCode, 0, implicit.stderr);
  assert.equal(implicit.stdout, "'./input' => 'sub/input'\n");
});

test("readlink and realpath distinguish literal targets, existing and missing paths", async () => {
  const fs = await fixture({ file: "x" });
  await symlinkFusePath(fs, "file", "/work/link");
  assert.equal((await run("readlink", ["-n", "link"], { fs })).stdout, "file");
  assert.equal((await run("readlink", ["-f", "link"], { fs })).stdout, "/work/file\n");
  assert.equal((await run("readlink", ["file"], { fs })).exitCode, 1);
  assert.equal((await run("realpath", ["missing"], { fs })).stdout, "/work/missing\n");
  assert.equal((await run("realpath", ["-e", "missing"], { fs })).exitCode, 1);
  assert.equal((await run("realpath", ["-mz", "absent/deep/file"], { fs })).stdout, "/work/absent/deep/file\0");
  await mkdirFusePath(fs, "/work/deep/inside", { recursive: true });
  await symlinkFusePath(fs, "deep/inside", "/work/directory-link");
  assert.equal((await run("realpath", ["directory-link/.."], { fs })).stdout, "/work/deep\n");
  assert.match((await run("realpath", ["file/.."], { fs })).stderr, /ENOTDIR/u);
});

test("readlink canonicalize-missing resolves virtual paths and preserves output bytes", async () => {
  const fs = await fixture({ file: "x", "deep/inside/file": "x" });
  await symlinkFusePath(fs, "deep/inside", "/work/link");
  await symlinkFusePath(fs, "absent/target", "/work/dangling");
  await symlinkFusePath(fs, "cycle", "/work/cycle");
  const shell = new Shell({ fs: fs, cwd: "/work" });
  await shell.use(agentCommands());
  const reproduced = await shell.exec("readlink -m missing");
  assert.equal(reproduced.exitCode, 0, reproduced.stderr);
  assert.equal(reproduced.stdout, "/work/missing\n");
  const operands = ["absent/deep/file", "link/../missing", "dangling/child", "file/child", "file/..", "absent/../link/file", "cycle/child", "/../../work/missing"];
  const paths = ["/work/absent/deep/file", "/work/deep/missing", "/work/absent/target/child", "/work/file/child", "/work", "/work/deep/inside/file", "/work/cycle/child", "/work/missing"];
  for (const flags of [["-m"], ["--canonicalize-missing"], ["-mz"], ["-mn"]]) {
    const result = await run("readlink", [...flags, ...operands], { fs });
    const separator = flags[0] === "-mz" ? "\0" : "\n";
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.stdoutBytes, Buffer.from(paths.map(path => path + separator).join("")));
    assert.equal(result.stderr, flags[0] === "-mn" ? "readlink: ignoring --no-newline with multiple arguments\n" : "");
  }
  assert.equal((await run("readlink", ["-mn", "missing"], { fs })).stdout, "/work/missing");
  for (const flags of ["-em", "-fem", "-mem"]) assert.equal((await run("readlink", [flags, "absent/deep"], { fs })).stdout, "/work/absent/deep\n");
  for (const flags of ["-me", "-mf", "-emf"]) assert.equal((await run("readlink", [flags, "absent/deep"], { fs })).exitCode, 1);
  assert.equal((await run("readlink", ["-m", "--", "-missing"], { fs })).stdout, "/work/-missing\n");
});

test("readlink missing canonicalization bytes match the Linux oracle without host fixtures", { skip: process.platform !== "linux" }, async context => {
  const fs = await fixture({ "/dev/null": "" });
  await mkdirFusePath(fs, "/proc/self", { recursive: true });
  await symlinkFusePath(fs, process.cwd(), "/proc/self/cwd");
  const operands = ["/__poe_readlink_missing_170__/deep/../file", "/dev/null/child", "/dev/null/..", "/proc/self/cwd/__poe_readlink_missing_170__/../missing"];
  for (const flags of ["-m", "--canonicalize-missing", "-mz", "-mn", "-em", "-mem"]) {
    const native = spawnSync("readlink", [flags, ...operands], { timeout: 1000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    if (native.error && "code" in native.error && native.error.code === "ENOENT") { context.skip("native readlink unavailable"); return; }
    assert.ifError(native.error);
    if (native.status !== 0 && native.stderr.toString().includes("illegal option")) { context.skip("native readlink lacks GNU -m support"); return; }
    const result = await run("readlink", [flags, ...operands], { fs });
    assert.equal(result.exitCode, native.status, native.stderr.toString());
    assert.deepEqual(result.stdoutBytes, native.stdout);
    assert.deepEqual(result.stderrBytes, native.stderr);
  }
});

test("readlink missing canonicalization preserves filesystem failures and cancellation", async context => {
  const fs = await fixture();
  const native = fs;
  context.mock.method(native, "lookup", async () => { throw new FsError("EACCES", { path: "/work" }); });
  const denied = await run("readlink", ["-m", "missing"], { fs });
  assert.equal(denied.exitCode, 1);
  assert.equal(denied.stdout, "");
  assert.equal(denied.stderr, "");
  const verbose = await run("readlink", ["-vm", "missing"], { fs });
  assert.equal(verbose.exitCode, 1);
  assert.equal(verbose.stdout, "");
  assert.equal(verbose.stderr, "readlink: EACCES: permission denied '/work'\n");
  const controller = new AbortController();
  const reason = new Error("cancel canonicalization");
  context.mock.method(native, "lookup", async () => { controller.abort(reason); throw new FsError("ENOENT"); });
  await assert.rejects(run("readlink", ["-m", "missing"], { fs, signal: controller.signal }), error => error === reason);
});

test("realpath strips symlinks and dot components lexically", async () => {
  const fs = await fixture({ input: "a", "deep/inside/file": "x" });
  await symlinkFusePath(fs, "deep/inside", "/work/link");
  await symlinkFusePath(fs, "missing", "/work/dangling");
  await symlinkFusePath(fs, "cycle", "/work/cycle");
  const shell = new Shell({ fs: fs, cwd: "/work" });
  shell.use(agentCommands());
  const reproduced = await shell.exec("realpath -s --relative-to=. input");
  assert.equal(reproduced.exitCode, 0, reproduced.stderr);
  assert.equal(reproduced.stdout, "input\n");
  assert.equal(reproduced.stderr, "");
  for (const option of ["-s", "--strip", "--no-symlinks"]) {
    const result = await run("realpath", [option, "link", "link/../input", "absent/deep", "dangling", "//work///input", "/../../work/input"], { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "/work/link\n/work/input\n/work/absent/deep\n/work/dangling\n/work/input\n/work/input\n");
    assert.equal(result.stderr, "");
  }
  assert.equal((await run("realpath", ["-s", "cycle"], { fs })).stdout, "/work/cycle\n");
  assert.equal((await run("realpath", ["-sz", "--relative-to=link", "link/file"], { fs })).stdout, "file\0");
  assert.equal((await run("realpath", ["-sm", "--relative-base=absent", "absent/deep", "input"], { fs })).stdout, "deep\n/work/input\n");
  assert.equal((await run("realpath", ["-se", "link"], { fs })).stdout, "/work/link\n");
  assert.equal((await run("realpath", ["-se", "absent/deep"], { fs })).exitCode, 1);
  assert.equal((await run("realpath", ["-se", "dangling"], { fs })).exitCode, 1);
  assert.equal((await run("realpath", ["-se", "link/../input"], { fs })).stdout, "/work/input\n");
  for (const operand of ["input/", "input/..", "absent/../input"]) {
    assert.equal((await run("realpath", ["-se", operand], { fs })).exitCode, 1, operand);
  }
  for (const operand of ["input/child", "input/", "input/..", "absent/../input", "absent/."]) {
    assert.equal((await run("realpath", ["-s", operand], { fs })).exitCode, 1, operand);
  }
  assert.equal((await run("realpath", ["-sm", "input/..", "absent/../input"], { fs })).stdout, "/work\n/work/input\n");
  assert.equal((await run("realpath", ["-s", ""], { fs })).exitCode, 1);
});

test("realpath lexical output bytes match the GNU oracle", async context => {
  const cases = [
    ["-s", "--relative-to=.", "input"],
    ["--strip", "link", "absent/deep", "//work///input"],
    ["-sm", "link/../input", "//work///input/.", "/../../work/input"],
    ["--no-symlinks", "--relative-base=absent", "absent/deep", "input"],
    ["-sz", "--relative-to=link", "link/file", "link"],
    ["-sm", "--relative-to=absent", "absent/deep"],
  ];
  const fs = await fixture({ input: "a", "deep/inside/file": "x" });
  await symlinkFusePath(fs, "deep/inside", "/work/link");
  for (const args of cases) {
    // Absolute virtual paths make lexical resolution independent of host fixtures.
    const nativeArgs = args.map(arg => arg.startsWith("--relative-")
      ? arg.replace("=.", "=/work").replace("=absent", "=/work/absent").replace("=link", "=/work/link")
      : arg.startsWith("-") || arg.startsWith("/") ? arg : `/work/${arg}`);
    const native = spawnSync("realpath", nativeArgs, { timeout: 1000, env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
    if (native.error && "code" in native.error && native.error.code === "ENOENT") { context.skip("native realpath unavailable"); return; }
    assert.ifError(native.error);
    if (native.status !== 0 && native.stderr.toString().startsWith("realpath: illegal option -- s")) { context.skip("native realpath lacks GNU -s support"); return; }
    const result = await run("realpath", args, { fs });
    assert.equal(result.exitCode, native.status, `${JSON.stringify(nativeArgs)}: ${native.stderr.toString()}`);
    assert.deepEqual(result.stdoutBytes, native.stdout);
    assert.deepEqual(result.stderrBytes, native.stderr);
  }
});

test("ls returns status 2 for inaccessible command-line operands", async context => {
  const fs = await fixture({ a: "" });
  for (const args of [["a", "nope"], ["nope"], ["nope", "a"]]) {
    const result = await run("ls", args, { fs });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, args.includes("a") ? "a\n" : "");
    assert.match(result.stderr, /nope/u);
  }
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch a; ls a nope 2>/dev/null; echo $?; ls nope 2>/dev/null; echo $?");
  assert.equal(result.stdout, "a\n2\n2\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("ls groups directories first in shell scripts", async context => {
  const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec('touch a z; mkdir d; ls --group-directories-first; echo "st=$?"');
  assert.equal(result.stdout, "d\na\nz\nst=0\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("ls directory grouping preserves sorting, symlink and operand rules", async () => {
  const fs = await fixture({ a: "aaaa", z: "z", ".hidden": "", "--group-directories-first": "" });
  await mkdirFusePath(fs, "/work/d");
  await mkdirFusePath(fs, "/work/e");
  await symlinkFusePath(fs, "e", "/work/b");
  for (const [args, stdout] of [
    [["--group-directories-first"], "d\ne\n--group-directories-first\na\nb\nz\n"],
    [["--group-directories-first", "-r"], "e\nd\nz\nb\na\n--group-directories-first\n"],
    [["--group-directories-first", "-Lp"], "b/\nd/\ne/\n--group-directories-first\na\nz\n"],
    [["--group-directories-first", "-A"], "d\ne\n--group-directories-first\n.hidden\na\nb\nz\n"],
    [["--group-directories-first", "-d", "z", "e", "a", "d"], "d\ne\na\nz\n"],
    [["--group-directories-first", "-Sd", "z", "e", "a", "d"], "d\ne\na\nz\n"],
    [["--group-directories-first", "-Srd", "z", "e", "a", "d"], "e\nd\nz\na\n"],
    [["--group-directories-first", "-Ud", "z", "e", "a", "d"], "z\ne\na\nd\n"],
    [["-Ud", "--group-directories-first", "z", "e", "a", "d"], "z\ne\na\nd\n"],
    [["--group-directories-first", "--sort=none", "-d", "z", "e", "a", "d"], "z\ne\na\nd\n"],
    [["--group-directories-first", "-fd", "z", "e", "a", "d"], "z\ne\na\nd\n"],
    [["--", "--group-directories-first"], "--group-directories-first\n"],
  ] as const) {
    const result = await run("ls", args, { fs });
    assert.equal(result.exitCode, 0, args.join(" "));
    assert.equal(result.stderr, "", args.join(" "));
    assert.equal(result.stdout, stdout, args.join(" "));
  }
});

test("ls accepts color options in shell scripts", async context => {
  const shell = new Shell({ fs: (await fixture()), cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("touch a; ls --color=never; echo $?; ls --color=auto; ls --color");
  assert.equal(result.stdout, "a\n0\na\na\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

for (const spelling of ["--color", "--colour"]) {
  for (const suffix of ["", "=never", "=auto", "=always"]) {
    test(`ls ${spelling}${suffix} accepts captured plain-text output and preserves operands`, async () => {
      const result = await run("ls", [spelling + suffix, "a"], { fs: await fixture({ a: "", b: "" }) });
      assert.equal(result.stdout, "a\n");
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, 0);
    });
  }
  for (const selection of ["", "invalid"]) {
    test(`ls rejects ${spelling}=${selection}`, async () => {
      const result = await run("ls", [`${spelling}=${selection}`], { fs: await fixture({ a: "" }) });
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes("invalid argument"));
      assert.equal(result.exitCode, 2);
    });
  }
  test(`ls treats ${spelling}=never after -- as an operand`, async () => {
    const operand = `${spelling}=never`;
    const result = await run("ls", ["--", operand], { fs: await fixture({ [operand]: "" }) });
    assert.equal(result.stdout, `${operand}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("ls implements hidden names, classification, explicit directories, recursion and long records", async () => {
  const fs = await fixture({ zebra: "z", alpha: "a", ".hidden": "h", "nested/file": "x" });
  await symlinkFusePath(fs, "alpha", "/work/link");
  assert.equal((await run("ls", [], { fs })).stdout, "alpha\nlink\nnested\nzebra\n");
  assert.equal((await run("ls", ["-AF"], { fs })).stdout, ".hidden\nalpha\nlink@\nnested/\nzebra\n");
  assert.equal((await run("ls", ["-d", "nested"], { fs })).stdout, "nested\n");
  assert.match((await run("ls", ["-a"], { fs })).stdout, /^\.\n\.\.\n\.hidden\n/u);
  assert.match((await run("ls", ["-R", "nested"], { fs })).stdout, /^nested:\nfile\n$/u);
  assert.match((await run("ls", ["-l", "link"], { fs })).stdout, /^lrwxrwxrwx .* link -> alpha\n$/u);
  assert.equal((await run("ls", ["--made-up"], { fs })).exitCode, 2);
});

test("ls, readlink, and ln -sf handle symlinks pointing through regular files or loops", async () => {
  const fs = await fixture({});
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  await writeFuseFile(fs, "/d/real_file", new TextEncoder().encode("hello"));
  await symlinkFusePath(fs, "real_file/sub", "/d/broken_enotdir");
  await symlinkFusePath(fs, "loop", "/d/loop");
  const sh = new Shell({ fs: fs, cwd: "/" }).use(agentCommands());

  const lsDir = await sh.exec("ls /d");
  assert.equal(lsDir.exitCode, 0, lsDir.stderr);
  assert.equal(lsDir.stdout, "broken_enotdir\nloop\nreal_file\nsub\n");

  const lsLongF = await sh.exec("ls -lF /d");
  assert.equal(lsLongF.exitCode, 0, lsLongF.stderr);
  assert.match(lsLongF.stdout, /broken_enotdir -> real_file\/sub\n/u);
  assert.match(lsLongF.stdout, /loop -> loop\n/u);

  const lsLoop = await sh.exec("ls /d/loop");
  assert.equal(lsLoop.exitCode, 0, lsLoop.stderr);
  assert.equal(lsLoop.stdout, "/d/loop\n");

  assert.equal((await sh.exec("readlink /d/broken_enotdir")).stdout, "real_file/sub\n");
  assert.equal((await sh.exec("readlink /d/loop")).stdout, "loop\n");

  assert.equal((await sh.exec("ln -sf real_file /d/broken_enotdir")).exitCode, 0);
  assert.equal((await sh.exec("ln -sf real_file /d/loop")).exitCode, 0);
});

test("readlink -v/-q/-s, realpath -s -P ordering, and ls --file-type/-B/--sort=none|name|extension|version", async () => {
  const vfs = await fixture({ file: "x", "backup~": "y", "a.txt": "1", "b.md": "2" });
  await symlinkFusePath(vfs, "file", "/work/link");
  assert.equal((await run("readlink", ["file"], { fs: vfs })).stderr, "");
  assert.notEqual((await run("readlink", ["-v", "file"], { fs: vfs })).stderr, "");
  assert.equal((await run("readlink", ["-v", "-q", "file"], { fs: vfs })).stderr, "");
  assert.equal((await run("realpath", ["-s", "-P", "link"], { fs: vfs })).stdout, "/work/file\n");
  assert.match((await run("ls", ["--file-type"], { fs: vfs })).stdout, /link@/u);
  assert.doesNotMatch((await run("ls", ["-B"], { fs: vfs })).stdout, /backup~/u);
  assert.equal((await run("ls", ["--sort=extension", "a.txt", "b.md"], { fs: vfs })).stdout, "b.md\na.txt\n");
});

test("chmod retains its original inode through a parent symlink swap", async () => {
  const backing = await fixture({ "sub/a": "safe" });
  await mkdirFusePath(backing, "/private");
  await writeFuseFile(backing, "/private/a", new Uint8Array(), { mode: 0o600 });
  await setattrFusePath(backing, "/work/sub/a", {mode:0o644});
  const fs = backing, setattr = fs.setattr!;
  let swapped = false;
  fs.setattr = async (...args) => {
    swapped = true;
    await renameFusePath(backing, "/work/sub", "/work/held");
    await symlinkFusePath(backing, "/private", "/work/sub");
    try { return await setattr(...args); }
    finally { await removeFusePath(backing, "/work/sub"); await renameFusePath(backing, "/work/held", "/work/sub"); }
  };
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("chmod 777 sub/a");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(swapped, true);
    assert.equal((await statFusePath(backing, "/private/a")).mode! & 0o777, 0o600);
    assert.equal((await statFusePath(backing, "/work/sub/a")).mode! & 0o777, 0o777);
  } finally { await shell.dispose(); }
});

test("rm -r retains its original directory through a parent symlink swap", async () => {
  const backing = await fixture({ "sub/tree/a": "safe" });
  await mkdirFusePath(backing, "/private/tree", { recursive: true });
  await writeFuseFile(backing, "/private/tree/a", Buffer.from("secret"));
  const fs = { ...backing }, unlink = fs.unlink!;
  let swapped = false;
  fs.unlink = async (...args) => {
    swapped = true;
    await renameFusePath(backing, "/work/sub", "/work/held");
    await symlinkFusePath(backing, "/private", "/work/sub");
    try { return await unlink(...args); }
    finally { await removeFusePath(backing, "/work/sub"); await renameFusePath(backing, "/work/held", "/work/sub"); }
  };
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  try {
    const result = await shell.exec("rm -r sub/tree");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(swapped, true);
    assert.equal(Buffer.from(await readFuseFile(backing, "/private/tree/a")).toString(), "secret");
    await assert.rejects(statFusePath(backing, "/work/sub/tree"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});

test("#709: ls reuses directory listing metadata on S3 and bounds backend transport calls by maxFileSystemOperations", async () => {
  const { MockS3Client, createS3FuseFileSystem, createMountFuseFileSystem } = await import("@poe-code/safe-fs");
  const observedCalls: number[] = [];
  for (const count of [6, 16]) {
    const transport = new MockS3Client({ buckets: ["bucket"] });
    for (let index = 0; index < count; index++) {
      await transport.putObject({ Bucket: "bucket", Key: `item-${String(index).padStart(2, "0")}`, Body: new Uint8Array([1]) });
    }
    const s3 = createS3FuseFileSystem({ transport, bucket: "bucket" });
    const mounted = createMountFuseFileSystem([{path:'/',core:s3,readOnly:false}]);
    const sh = new Shell({ fs: mounted, cwd: "/", limits: { maxFileSystemOperations: 100 } }).use(agentCommands());
    const start = transport.requests.length;
    const result = await sh.exec("ls /");
    assert.equal(result.exitCode, 0, result.stderr);
    const backendCalls = transport.requests.length - start;
    assert.ok(backendCalls <= 10, `expected <= 10 S3 backend calls for ls / with ${count} objects, got ${backendCalls}`);
    observedCalls.push(backendCalls);
  }
  assert.equal(observedCalls[0], observedCalls[1]);

  const transport = new MockS3Client({ buckets: ["bucket"] });
  for (let index = 0; index < 16; index++) {
    await transport.putObject({ Bucket: "bucket", Key: `item-${String(index).padStart(2, "0")}`, Body: new Uint8Array([1]) });
  }
  const s3 = createS3FuseFileSystem({ transport, bucket: "bucket" });
  const mounted = createMountFuseFileSystem([{path:'/',core:s3,readOnly:false}]);
  const sh = new Shell({ fs: mounted, cwd: "/", limits: { maxFileSystemOperations: 20 } }).use(agentCommands());
  const start = transport.requests.length;
  await assert.rejects(() => sh.exec("ls -l /"), /maxFileSystemOperations/u);
  assert.ok(transport.requests.length - start <= 20);
});
