import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, createCommandArguments } from "safe-bash-contracts";
import { createWhoamiCommand } from "./index.js";

async function run(passwd: Uint8Array, euid: number) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", passwd);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const result = await createWhoamiCommand({ euid }).execute({
    command: "whoami", args: createCommandArguments([]).args, cwd: "/", env: {}, fs,
    stdin: createBytePipe().readable,
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/etc/passwd")), passwd);
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

// Virtual passwd records have seven colon-separated fields and decimal IDs.
for (const [uid, euid] of [["", 0], ["0x10", 16], ["1e3", 1000], ["+1000", 1000], [" 1000", 1000], ["1000 ", 1000], ["1000.0", 1000]] as const) {
  test(`ignores malformed passwd UID ${JSON.stringify(uid)}`, async () => {
    const passwd = Buffer.from(`wrong:x:${uid}:1000::/:/bin/sh\ncorrect:x:${euid}:1000::/:/bin/sh\n`);
    assert.deepEqual(await run(passwd, euid), { exitCode: 0, stdout: Buffer.from("correct\n"), stderr: "" });
  });
}

test("ignores incomplete passwd records and reports an unresolved UID", async () => {
  assert.deepEqual(await run(Buffer.from("wrong:x:1000\nalso-wrong:x:1000:1000::/\n"), 1000), {
    exitCode: 1, stdout: Buffer.alloc(0), stderr: "whoami: cannot find name for user ID 1000\n",
  });
});

test("preserves username bytes and accepts decimal leading zeroes without a final newline", async () => {
  const name = Buffer.from([0xff, 0x80, 0x61]);
  const passwd = Buffer.concat([Buffer.from("#ignored:x:1000:1000::/:/bin/sh\n\n"), name, Buffer.from(":x:01000:1000::/:/bin/sh")]);
  assert.deepEqual(await run(passwd, 1000), { exitCode: 0, stdout: Buffer.concat([name, Buffer.from("\n")]), stderr: "" });
});

test("keeps built-in virtual identities when malformed records are skipped", async () => {
  assert.deepEqual(await run(Buffer.from("wrong:x::0::/:/bin/sh\n"), 0), {
    exitCode: 0, stdout: Buffer.from("root\n"), stderr: "",
  });
});

test("bounds field views for a long malformed row before a byte-preserving first match", async (t) => {
  const subarray = Uint8Array.prototype.subarray;
  let views = 0;
  t.mock.method(Uint8Array.prototype, "subarray", function (this: Uint8Array, begin?: number, end?: number) {
    views++;
    return subarray.call(this, begin, end);
  });
  const name = Buffer.from([0xff, 0x80, 0x61]);
  const passwd = Buffer.concat([
    Buffer.from("wrong:x:1000:1000::/:/bin/sh" + ":".repeat(32768) + "\nempty:x::1000::/:/bin/sh\n"),
    name,
    Buffer.from(":x:01000:1000::/:/bin/sh\nsecond:x:1000:1000::/:/bin/sh"),
  ]);
  assert.deepEqual(await run(passwd, 1000), {
    exitCode: 0, stdout: Buffer.concat([name, Buffer.from("\n")]), stderr: "",
  });
  assert.ok(views < 100, `malformed fields must not allocate a view each (got ${views})`);
});
