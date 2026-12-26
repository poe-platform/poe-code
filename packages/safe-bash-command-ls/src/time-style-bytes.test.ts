import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, setattrFusePath } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource, type ShellValue } from "safe-bash-contracts";
import { createLsCommand, type LsLimits } from "./index.js";

async function listing(args: ShellValue[], limits?: Partial<LsLimits>) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", new Uint8Array());
    await setattrFusePath(fs, "/a", { mode: 0o644, mtimeNs: 946684800123456789n });
    const values = createCommandArguments([...args, "a"]);
    const stdout: Buffer[] = [], stderr: Buffer[] = [];
    let live = 0;
    const result = await createLsCommand(limits ? { limits } : {}).execute({
      command: "ls", args: values.args, argumentValues: values, fs, cwd: "/",
      env: { LC_ALL: "C.UTF-8", TZ: "UTC" }, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
      stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    });
    assert.equal(live, 0);
    return { status: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

// Recorded GNU coreutils 9.4/9.10 output, with owner/group columns suppressed.
for (const [format, expected] of [
  ["2b41ff25735a", "41ff3934363638343830305a"],
  ["2b41fe25595a", "41fe323030305a"],
  ["2b41c3a925735a", "41c3a93934363638343830305a"],
  ["2b4125735a", "413934363638343830305a"],
  ["2bff255f3659fe", "ff202032303030fe"],
] as const) {
  for (const attached of [false, true]) {
    test(`ls preserves time format ${format} (${attached ? "attached" : "separate"})`, async () => {
      const raw = Buffer.from(format, "hex");
      const args = attached ? [shellValueFromBytes(Buffer.concat([Buffer.from("--time-style="), raw]))]
        : ["--time-style", shellValueFromBytes(raw)];
      const result = await listing(["-gG", ...args]);
      assert.equal(result.status, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.stdout, Buffer.concat([Buffer.from("-rw-r--r-- 1 0 "), Buffer.from(expected, "hex"), Buffer.from(" a\n")]));
    });
  }
}

test("ls selects raw old/recent formats and strips posix prefixes", async t => {
  const raw = shellValueFromBytes(Buffer.concat([Buffer.from("posix-posix-+old"), Buffer.from([0xff]),
    Buffer.from("%Y\nnew"), Buffer.from([0xfe]), Buffer.from("%s")]));
  t.mock.method(Date, "now", () => Date.parse("2000-01-02T00:00:00Z"));
  const recent = await listing(["-gG", "--time-style", raw]);
  assert.equal(recent.status, 0);
  assert.deepEqual(recent.stdout, Buffer.concat([Buffer.from("-rw-r--r-- 1 0 new"), Buffer.from([0xfe]), Buffer.from("946684800 a\n")]));
  t.mock.method(Date, "now", () => Date.parse("2001-01-02T00:00:00Z"));
  const old = await listing(["-gG", "--time-style", raw]);
  assert.equal(old.status, 0);
  assert.deepEqual(old.stdout, Buffer.concat([Buffer.from("-rw-r--r-- 1 0 old"), Buffer.from([0xff]), Buffer.from("2000 a\n")]));
});

test("ls keeps raw timestamp byte counts for dired and output limits", async () => {
  const raw = shellValueFromBytes(Buffer.from("2b41ff25735a", "hex"));
  const args = ["-gG", "--time-style", raw];
  const result = await listing(args);
  const dired = await listing(["--dired", ...args]);
  assert.equal(dired.status, 0);
  const start = 30;
  assert.deepEqual(dired.stdout, Buffer.concat([Buffer.from("  "), result.stdout,
    Buffer.from(`//DIRED// ${start} ${start + 1}\n//DIRED-OPTIONS// --quoting-style=literal\n`)]));
  assert.equal((await listing(args, { maxOutputBytes: 30 })).status, 0);
  const denied = await listing(args, { maxOutputBytes: 29 });
  assert.notEqual(denied.status, 0);
  assert.equal(denied.stdout.length, 0);
});

test("ls retains option precedence and rejects excessive raw format widths/newlines", async () => {
  const raw = shellValueFromBytes(Buffer.from("2bff2559", "hex"));
  const overridden = await listing(["-gG", "--time-style", raw, "--full-time"]);
  assert.equal(overridden.status, 0);
  assert.equal(overridden.stdout.toString(), "-rw-r--r-- 1 0 2000-01-01 00:00:00.123456789 +0000 a\n");
  const selected = await listing(["-gG", "--full-time", "--time-style", raw,
    "--time-style", shellValueFromBytes(Buffer.from("2bfe2559", "hex"))]);
  assert.equal(selected.status, 0);
  assert.deepEqual(selected.stdout, Buffer.concat([Buffer.from("-rw-r--r-- 1 0 "), Buffer.from([0xfe]), Buffer.from("2000 a\n")]));
  const width = await listing(["-gG", "--time-style", shellValueFromBytes(Buffer.from("2bff253130303030303030303059", "hex"))], { maxFormatWidth: 64 });
  assert.notEqual(width.status, 0);
  assert.equal(width.stdout.length, 0);
  assert.match(width.stderr, /format width limit exceeded/);
  const newlines = await listing(["-gG", "--time-style", shellValueFromBytes(Buffer.from("2bff0afe0a", "hex"))]);
  assert.notEqual(newlines.status, 0);
  assert.equal(newlines.stdout.length, 0);
  assert.match(newlines.stderr, /expected at most one newline/);
});
