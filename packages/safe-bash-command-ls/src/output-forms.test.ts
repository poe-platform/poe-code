import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, symlinkFusePath, linkFusePath, readFuseFile, readlinkFusePath, setattrFusePath, statFusePath } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

// The memory provider accepts UTF-8 names; expose native byte names over its inodes.
function byteNameFileSystem(): FuseFileSystem {
  const backing = createMemoryFuseFileSystem();
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...backing,
    lookup(parent, name, options) { return backing.lookup(parent, key(name), options); },
    mkdir(parent, name, mode, options) { return backing.mkdir!(parent, key(name), mode, options); },
    create(parent, name, options) { return backing.create!(parent, key(name), options); },
    symlink(parent, name, target, options) { return backing.symlink!(parent, key(name), key(target), options); },
    async readlink(...args) { return Buffer.from(Buffer.from(await backing.readlink(...args)).toString(), "hex"); },
    async readdir(...args) {
      const page = await backing.readdir(...args);
      return { ...page, entries: page.entries.map(entry => ({ ...entry, name: Buffer.from(Buffer.from(entry.name).toString(), "hex") })) };
    },
  };
  delete fs.statChild; delete fs.statChildren; delete fs.readdirChild; delete fs.scanTree;
  return fs;
}

async function list(names: (string | Uint8Array)[], args: string[], configuration: LsCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d");
  for (const name of names) await writeFuseFile(fs, new BytePath(Buffer.concat([Buffer.from("/d/"), Buffer.from(name)])), new Uint8Array());
  const chunks: Uint8Array[] = [];
  let stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args, fs, cwd: "/d", env: { LC_ALL: "C.UTF-8", TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  });
  return { ...result, stdout: Buffer.concat(chunks), stderr };
}

// GNU coreutils ls: NUL changes record terminators, and resets quoting/hiding
// in option order; it forces columns to single-column but retains long format.
test("ls zero separates literal names and honors later quoting", async () => {
  for (const args of [["--zero"], ["-qQ", "--zero"], ["--zero", "-C"]]) {
    assert.deepEqual(await list(["a\nb", "é"], args), { exitCode: 0, stdout: Buffer.from("a\nb\0é\0"), stderr: "" });
  }
  assert.deepEqual(await list(["a\nb"], ["--zero", "-Q"]), { exitCode: 0, stdout: Buffer.from('"a\\nb"\0'), stderr: "" });
  const long = await list(["a"], ["-l", "--zero", "--time-style=+X", "a"]);
  assert.deepEqual(long, { exitCode: 0, stdout: Buffer.from("-rw-rw-rw- 1 0 0 0 X a\0"), stderr: "" });
});

// Recorded GNU coreutils 9.7/9.10 behavior: directory headings and group
// separators keep LF even when file names are terminated by NUL.
test("ls zero retains LF directory headings and group separators", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/tree", { recursive: true });
  for (const [name, contents] of [["z", "a"], ["aa", "aaa"], ["b", "bb"]] as const) {
    await writeFuseFile(fs, `/d/tree/${name}`, Buffer.from(contents));
    await setattrFusePath(fs, `/d/tree/${name}`, { mode: 0o644 });
  }
  for (const [args, expected] of [
    [["--zero", "-R", "tree"], "tree:\naa\0b\0z\0"],
    [["--zero", "tree"], "aa\0b\0z\0"],
    [["-R", "tree"], "tree:\naa\nb\nz\n"],
  ] as const) {
    assert.deepEqual(await list([], [...args], {}, { fs }), {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  }

  await mkdirFusePath(fs, "/d/tree/sub");
  await linkFusePath(fs, "/d/tree/aa", "/d/tree/sub/hard");
  await symlinkFusePath(fs, "../aa", "/d/tree/sub/link");
  for (const [args, expected] of [
    [["--zero", "-R", "tree"], "tree:\naa\0b\0sub\0z\0\ntree/sub:\nhard\0link\0"],
    [["--zero", "tree", "tree/sub"], "tree:\naa\0b\0sub\0z\0\ntree/sub:\nhard\0link\0"],
    [["--zero", "tree/z", "tree/sub"], "tree/z\0\ntree/sub:\nhard\0link\0"],
    [["-R", "tree"], "tree:\naa\nb\nsub\nz\n\ntree/sub:\nhard\nlink\n"],
  ] as const) {
    assert.deepEqual(await list([], [...args], {}, { fs }), {
      exitCode: 0, stdout: Buffer.from(expected), stderr: "",
    });
  }
  for (const [name, contents] of [["z", "a"], ["aa", "aaa"], ["b", "bb"]] as const) {
    assert.deepEqual(await readFuseFile(fs, `/d/tree/${name}`), new TextEncoder().encode(contents));
    assert.equal((await statFusePath(fs, `/d/tree/${name}`)).mode! & 0o7777, 0o644);
  }
  assert.equal((await statFusePath(fs, "/d/tree/aa")).ino, (await statFusePath(fs, "/d/tree/sub/hard")).ino);
  assert.equal(await readlinkFusePath(fs, "/d/tree/sub/link"), "../aa");
});

test("ls hides controls after quoting and show-control-chars clears hiding", async () => {
  for (const args of [["-q"], ["--hide-control-chars"], ["--show-control-chars", "-q"]]) {
    assert.deepEqual(await list(["a\tb\nc", "界"], args), { exitCode: 0, stdout: Buffer.from("a?b?c\n界\n"), stderr: "" });
  }
  assert.equal((await list(["a\tb"], ["-q", "--show-control-chars"])).stdout.toString(), "a\tb\n");
  assert.equal((await list(["a\tb"], ["-qb"])).stdout.toString(), "a\\tb\n");
  assert.equal((await list(["é"], ["-q"], {}, { env: { LC_ALL: "C" } })).stdout.toString(), "??\n");
});

test("ls columns and commas measure Unicode display cells", async () => {
  assert.deepEqual(await list(["界", "é", "zz", "aaa"], ["-C", "-w9", "-T0"]), {
    exitCode: 0, stdout: Buffer.from("aaa  zz\né    界\n"), stderr: "",
  });
  assert.equal((await list(["界", "é", "zz", "aaa"], ["-m", "-w8"])).stdout.toString(), "aaa, é,\nzz, 界\n");
});

test("ls tab sizes control padding and literal tab widths", async () => {
  assert.equal((await list(["aaa", "b", "c"], ["-x", "-T4"])).stdout.toString(), "aaa\t b\tc\n");
  assert.equal((await list(["aaa", "b", "c"], ["-x", "--tabsize=0"])).stdout.toString(), "aaa  b  c\n");
  assert.equal((await list(["a\tb", "cc"], ["-x", "-T4", "-w8"])).stdout.toString(), "a\tb\ncc\n");
  for (const arg of ["--tabsize=-1", "-Tbad", "--tabsize=", "--tabsize=9007199254740992"]) {
    const result = await list(["a"], [arg]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes("tab"));
  }
});

test("ls dired emits UTF-8 byte ranges and recursive directory ranges", async () => {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  await writeFuseFile(fs, "/d/é", new Uint8Array());
  await symlinkFusePath(fs, "é", "/d/link");
  const result = await list([], ["-lDR", "--time-style=+X", "."], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const lines = result.stdout.toString().split("\n");
  const ranges = (tag: string) => {
    const positions = lines.find(line => line.startsWith(tag))!.slice(tag.length).trim().split(" ").map(Number);
    return positions.filter((_, index) => index % 2 === 0).map((start, index) => result.stdout.subarray(start, positions[index * 2 + 1]).toString());
  };
  assert.deepEqual(ranges("//DIRED//"), ["link", "sub", "é"]);
  assert.deepEqual(ranges("//SUBDIRED//"), [".", "./sub"]);
  assert.ok(lines.includes("//DIRED-OPTIONS// --quoting-style=literal"));
  assert.ok(lines[0]!.startsWith("  .:"));
  const invalid = await list(["a"], ["-lD", "--zero"]);
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout.length, 0);
  assert.ok(invalid.stderr.includes("incompatible"));
});

test("ls hyperlinks use sandbox absolute paths and do not affect column widths", async () => {
  const linked = (name: string, url: string) => `\x1b]8;;file:///d/${url}\x07${name}\x1b]8;;\x07`;
  assert.deepEqual(await list(["a b", "é"], ["--hyperlink=always", "-x", "-w8", "-T0"]), {
    exitCode: 0, stdout: Buffer.from(`${linked("a b", "a%20b")}  ${linked("é", "%c3%a9")}\n`), stderr: "",
  });
  for (const arg of ["--hyperlink=auto", "--hyperlink=never"]) {
    assert.deepEqual(await list(["a"], [arg]), { exitCode: 0, stdout: Buffer.from("a\n"), stderr: "" });
  }
  assert.equal((await list(["a"], ["--hyperlink=bad"])).exitCode, 2);
});

test("ls retains non-UTF-8 names and escapes or hides invalid bytes", async () => {
  const name = Buffer.from([0x61, 0xff, 0xc3, 0xa9]);
  assert.deepEqual(await list([name, "ok"], ["--zero"]), {
    exitCode: 0, stdout: Buffer.concat([name, Buffer.from("\0ok\0")]), stderr: "",
  });
  assert.equal((await list([name], ["-b"])).stdout.toString(), "a\\377é\n");
  assert.equal((await list([name], ["-q"])).stdout.toString(), "a?é\n");
  assert.equal((await list([name], ["--hyperlink"])).stdout.toString(), "\x1b]8;;file:///d/a%ff%c3%a9\x07a�é\x1b]8;;\x07\n");
});

test("ls raw names retain metadata, recursion, and symlink targets", async () => {
  const fs = byteNameFileSystem();
  const dir = Buffer.from([47, 100, 47, 255]);
  await mkdirFusePath(fs, new BytePath(dir), { recursive: true });
  await writeFuseFile(fs, new BytePath(Buffer.concat([dir, Buffer.from("/leaf")])), new Uint8Array());
  await symlinkFusePath(fs, Buffer.from([255]), "/d/link");
  const result = await list([], ["-lRb", "--time-style=+X"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.toString().includes(" link -> \\377\n"));
  assert.ok(result.stdout.toString().includes("./\\377:\n"));
  assert.ok(result.stdout.toString().includes(" X leaf\n"));
});

test("ls new output forms preserve output and directory limits", async () => {
  for (const args of [["--zero"], ["--hyperlink"], ["-lD", "--time-style=+X"], ["-xT4"]]) {
    const result = await list([Buffer.from([255]), "ok"], args, { limits: { maxOutputBytes: 1 } });
    assert.notEqual(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.length, 0);
    assert.ok(result.stderr.includes("output limit"), result.stderr);
  }
  const result = await list([Buffer.from([255]), "ok"], ["--zero"], { limits: { maxDirectoryEntries: 1 } });
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("EFBIG"), result.stderr);
});


test("ls keeps distinct invalid names and never matches them via replacement characters", async () => {
  const names = [Buffer.from([255]), Buffer.from([254]), "�", "ÿ"];
  const result = await list(names, ["--zero", "--ignore=ÿ", "--ignore=�"]);
  assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from([254, 0, 255, 0]), stderr: "" });
  assert.equal((await list([Buffer.from([255])], ["-Q"])).stdout.toString(), '"\\377"\n');
  assert.equal((await list([Buffer.from([255])], ["--quoting-style=shell"])).stdout[0], 255);
  const ambiguous = await list(["a"], ["--hid"]);
  assert.equal(ambiguous.exitCode, 2);
  assert.ok(ambiguous.stderr.includes("ambiguous"));
});

test("ls hyperlink ranges exclude classification suffixes in every layout", async () => {
  const fs = byteNameFileSystem();
  await mkdirFusePath(fs, "/d/sub", { recursive: true });
  for (const args of [["-Fp"], ["-FpC"], ["-Fpm"]]) {
    const result = await list([], [...args, "--hyperlink=always"], {}, { fs });
    assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from("\x1b]8;;file:///d/sub\x07sub\x1b]8;;\x07/\n"), stderr: "" });
  }
});
