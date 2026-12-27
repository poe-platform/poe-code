import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext, type FuseStat } from "safe-bash-contracts";
import { createLsCommand, type LsCommandsOptions } from "./index.js";

async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d");
  const metadata = new Map<bigint, Partial<FuseStat>>();
  for (const [name, attr] of [
    ["a", { size: 7n, nlink: 2n, uid: 7, gid: 8, allocatedBytes: 512n }],
    ["b", { size: 1234n, nlink: 12n, uid: 123, gid: 456, allocatedBytes: 8192n }],
  ] as const) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    metadata.set((await statFusePath(fs, `/d/${name}`)).ino!, { mode: 0o644, mtimeNs: 0n, ...attr });
  }
  const lookup = fs.lookup, getattr = fs.getattr;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, ...metadata.get(entry.attr.ino!) } };
  };
  fs.getattr = async (...args) => {
    const attr = await getattr(...args);
    return { ...attr, ...metadata.get(attr.ino!) };
  };
  delete fs.statChild;
  delete fs.statChildren;
  return { fs, metadata };
}

async function run(fs: CommandContext["fs"], args: string[], configuration: LsCommandsOptions = {}, extra: Partial<CommandContext> = {}) {
  let stdout = "", stderr = "";
  const result = await createLsCommand(configuration).execute({
    command: "ls", args: [...args, "--time-style=+X"], fs, cwd: "/", env: { LC_ALL: "C", TZ: "UTC" },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, ...extra,
  });
  return { ...result, stdout, stderr };
}

test("single-column operands do not consume unused owner, group or link metadata", async t => {
  const { fs } = await fixture();
  t.after(() => fs.destroy());
  const lookup = fs.lookup;
  const reads: PropertyKey[] = [];
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: new Proxy(entry.attr, { get(target, key) {
      if (key === "uid" || key === "gid" || key === "nlink") reads.push(key);
      return Reflect.get(target, key);
    } }) };
  };
  assert.deepEqual(await run(fs, ["-1", "/d/a", "/d/b"]), {
    exitCode: 0, stdout: "/d/a\n/d/b\n", stderr: "",
  });
  assert.deepEqual(reads, []);
});

// GNU coreutils long-listing contract: numeric fields align right within the
// operand group or directory; resolved owner/group names align left.
test("long numeric fields align across operands and directory entries", async () => {
  const { fs } = await fixture();
  const expected = "-rw-r--r--  2   7   8    7 X a\n-rw-r--r-- 12 123 456 1234 X b\n";
  assert.deepEqual(await run(fs, ["-n", "/d"]), { exitCode: 0, stdout: "total 9\n" + expected, stderr: "" });
  assert.deepEqual(await run(fs, ["-n", "/d/a", "/d/b"]), {
    exitCode: 0, stdout: expected.replaceAll(" X a", " X /d/a").replaceAll(" X b", " X /d/b"), stderr: "",
  });
});

test("long listings resolve only virtual accounts and numeric listings skip account reads", async () => {
  const { fs } = await fixture();
  await mkdirFusePath(fs, "/etc");
  const passwd = "alice:x:7:8::/:/bin/sh\nbob:x:123:456::/:/bin/sh\n";
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode(passwd));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("staff:x:8:\nusers:x:456:\n"));
  assert.deepEqual(await run(fs, ["-l", "--author", "/d"]), { exitCode: 0,
    stdout: "total 9\n-rw-r--r--  2 alice staff alice    7 X a\n-rw-r--r-- 12 bob   users bob   1234 X b\n", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/etc/passwd")), passwd);
  fs.open = async () => { assert.fail("numeric listings must not read accounts"); };
  assert.equal((await run(fs, ["-n", "/d"])).exitCode, 0);
  assert.deepEqual(await run(fs, ["-1", "/d"]), { exitCode: 0, stdout: "a\nb\n", stderr: "" });
});

for (const [flags, total, a, b] of [
  [["-s"], "9", "1", "8"],
  [["--size", "-k"], "9", "1", "8"],
  [["-s", "--block-size=512"], "17", "1", "16"],
  [["-s", "--block-size", "1K"], "9", "1", "8"],
  [["-s", "--block-size=K"], "9K", "1K", "8K"],
  [["-sh"], "8.5K", "512", "8.0K"],
  [["-s", "--si"], "8.8k", "512", "8.2k"],
] as const) test(`ls ${flags.join(" ")} reports allocated blocks`, async () => {
  const { fs } = await fixture();
  const width = Math.max(a.length, b.length);
  assert.deepEqual(await run(fs, [...flags, "/d"]), { exitCode: 0,
    stdout: `total ${total}\n${a.padStart(width)} a\n${b.padStart(width)} b\n`, stderr: "" });
});

test("block sizes scale logical sizes without changing -k long sizes", async () => {
  const { fs } = await fixture();
  for (const [args, size] of [
    [["--block-size=1K"], "2"], [["--block-size=KB"], "2kB"], [["--si"], "1.3k"],
    [["-h"], "1.3K"], [["-k"], "1234"], [["--si", "--block-size=1"], "1234"],
  ] as const) assert.deepEqual(await run(fs, ["-n", ...args, "/d/b"]), {
    exitCode: 0, stdout: `-rw-r--r-- 12 123 456 ${size} X /d/b\n`, stderr: "",
  });
});

test("unknown allocation is explicit instead of estimated from logical size", async () => {
  const { fs, metadata } = await fixture();
  for (const attr of metadata.values()) Object.assign(attr, { allocatedBytes: undefined });
  assert.deepEqual(await run(fs, ["-s", "/d"]), { exitCode: 0, stdout: "total ?\n? a\n? b\n", stderr: "" });
  assert.ok((await run(fs, ["-n", "/d"])).stdout.startsWith("total ?\n"));
});

for (const flag of ["-Z", "--context"]) test(`${flag} shows unavailable security labels without changing layout`, async () => {
  const { fs } = await fixture();
  assert.deepEqual(await run(fs, [flag, "/d"]), { exitCode: 0, stdout: "? a\n? b\n", stderr: "" });
  assert.deepEqual(await run(fs, ["-n", flag, "/d/a"]), { exitCode: 0, stdout: "-rw-r--r-- 2 7 8 ? 7 X /d/a\n", stderr: "" });
});

test("block-size validation happens before filesystem inspection", async () => {
  const { fs } = await fixture();
  fs.lookup = async () => { assert.fail("invalid options must not inspect paths"); };
  for (const size of ["0", "-1", "wat", "1.5K", "", "1KK"]) {
    const result = await run(fs, [`--block-size=${size}`, "/d"]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("invalid"), result.stderr);
  }
});

test("sparse allocation, device numbers and size columns remain distinct", async () => {
  const { fs, metadata } = await fixture();
  const [a, b] = [...metadata.values()];
  Object.assign(a!, { type: "character", rdevMajor: 1n, rdevMinor: 3n, allocatedBytes: 0n });
  Object.assign(b!, { allocatedBytes: 0n });
  assert.deepEqual(await run(fs, ["-ns", "/d"]), { exitCode: 0,
    stdout: "total 0\n0 crw-r--r--  2   7   8 1, 3 X a\n0 -rw-r--r-- 12 123 456 1234 X b\n", stderr: "" });
});

test("account parsing preserves first matches and falls back for unavailable groups", async () => {
  const { fs } = await fixture();
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("#comment\nbad:x:no:8\nalice:x:7:8\nsecond:x:7:8\n"));
  assert.deepEqual(await run(fs, ["-l", "/d"]), { exitCode: 0,
    stdout: "total 9\n-rw-r--r--  2 alice   8    7 X a\n-rw-r--r-- 12   123 456 1234 X b\n", stderr: "" });
});

test("account memory admission releases buffers, handles and names on success and cancellation", async () => {
  for (const failure of [false, true]) {
    const { fs } = await fixture();
    await mkdirFusePath(fs, "/etc");
    await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:7:8\n" + "b".repeat(5000) + ":x:123:456\n"));
    let opened = 0, closed = 0, live = 0, reading = false;
    delete fs.openSnapshot;
    delete fs.openReadRange;
    const open = fs.open, release = fs.release, read = fs.read;
    fs.open = async (...args) => { const handle = await open(...args); opened++; return handle; };
    fs.release = async (...args) => { closed++; return release(...args); };
    fs.read = async (...args) => { reading = true; return read(...args); };
    const reason = { accountBudget: true };
    const execute = () => run(fs, ["-l", "/d"], {}, {
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
      checkBudget() { if (failure && reading) throw reason; },
    });
    if (failure) await assert.rejects(execute, error => error === reason);
    else assert.equal((await execute()).exitCode, 0);
    assert.ok(opened > 0);
    assert.equal(closed, opened);
    assert.equal(live, 0);
  }
});

test("new metadata columns obey the aggregate output limit", async () => {
  const { fs } = await fixture();
  const result = await run(fs, ["-nsZ", "/d"], { limits: { maxOutputBytes: 9 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "total 9\n");
  assert.ok(result.stderr.includes("EFBIG"));
});
