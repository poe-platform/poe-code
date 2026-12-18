import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { deferred, proxyFs, run } from "./helpers.js";

for (const [tail, exitCode, diagnostic] of [
  [["-f", "missing"], 1, "ENOENT"],
  [["--unknown"], 2, "unsupported option '--unknown'"],
  [["--help"], 0, "Usage: file"],
  [["--version"], 0, "file (virtual-bash-file-v1)"],
] as const) {
  test(`completed filename lists precede ${tail.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/names", Buffer.from("input\n"));
    await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
    const events: string[] = [];
    const result = await run(["-f", "names", ...tail], {}, { fs,
      stdout: { async write(bytes) { events.push(`stdout: ${Buffer.from(bytes).toString()}`); } },
      stderr: { async write(bytes) { events.push(`stderr: ${Buffer.from(bytes).toString()}`); } },
    });
    assert.equal(result.exitCode, exitCode);
    assert.equal(events.length, 2);
    assert.equal(events[0], "stdout: input: ASCII text\n");
    assert.ok(events[1]!.startsWith(exitCode ? "stderr: " : "stdout: "));
    assert.ok(events[1]!.includes(diagnostic));
  });
}

test("each filename list uses its active separator and precedes ordinary operands", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first", Buffer.from("input\n"));
  await writeFuseFile(fs, "/second", Buffer.from("longname\n"));
  for (const name of ["input", "longname", "operand"]) await writeFuseFile(fs, `/${name}`, Buffer.from("hello\n"));
  const result = await run(["operand", "-F=", "-f", "first", "-F|", "-f", "second", "-F:"], {}, { fs });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "input= ASCII text\nlongname| ASCII text\noperand: ASCII text\n");
});

test("filename lists close handles and await output before opening the next list", async () => {
  const memory = createMemoryFuseFileSystem();
  for (const name of ["first", "second"]) await writeFuseFile(memory, `/${name}`, Buffer.from("input\n"));
  await writeFuseFile(memory, "/input", Buffer.from("hello\n"));
  let opened = 0, released = 0, nextList = false;
  const fs = proxyFs(memory, {
    async lookup(...args: Parameters<typeof memory.lookup>) {
      if (Buffer.from(args[1]).toString() === "second") nextList = true;
      return memory.lookup(...args);
    },
    async openSnapshot(...args: Parameters<NonNullable<typeof memory.openSnapshot>>) {
      opened++;
      return memory.openSnapshot!(...args);
    },
    async release(...args: Parameters<typeof memory.release>) {
      released++;
      return memory.release(...args);
    },
  });
  const started = deferred(), resume = deferred();
  const running = run(["-f", "first", "-f", "second"], {}, { fs,
    stdout: { async write() { started.resolve(); await resume.promise; } },
  });
  try {
    await Promise.race([started.promise, running]);
    assert.equal(nextList, false);
    assert.equal(opened, 2);
    assert.equal(released, opened);
  } finally { resume.resolve(); await running; }
  assert.equal((await running).exitCode, 0);
  assert.equal(nextList, true);
  assert.equal(released, opened);
});

test("stdin consumed by an earlier listed operand is exhausted for a later stdin list", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/names", Buffer.from("-\n"));
  const result = await run(["-f", "names", "-f", "-", "-"], {}, { fs, stdin: toByteSource("hello\n") });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/dev/stdin: ASCII text\n/dev/stdin: empty\n");
});

for (const [limits, diagnostic] of [
  [{ maxEntries: 1 }, "entry"],
  [{ maxInputBytes: 18 }, "input"],
  [{ maxArgumentBytes: 29 }, "argument"],
  [{ maxOutputBytes: 35 }, "output"],
] as const) {
  test(`filename lists share the ${diagnostic} budget after emitting earlier results`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/names", Buffer.from("input\n"));
    await writeFuseFile(fs, "/input", Buffer.from("hello\n"));
    const result = await run(["-f", "names", "-f", "names"], { limits }, { fs });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "input: ASCII text\n");
    assert.ok(result.stderr.startsWith(`file: ${diagnostic}`));
    if ("maxOutputBytes" in limits) assert.ok(result.stdoutBytes.length + result.stderrBytes.length <= limits.maxOutputBytes);
  });
}
