import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { FsError } from "safe-bash-contracts/errors";
import { createIdCommand } from "./index.js";

function budget(rejectAt = Infinity, reason: unknown = new RangeError("memory exhausted")) {
  let live = 0, peak = 0, calls = 0, releases = 0;
  return {
    reserve(bytes: number) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      if (++calls === rejectAt) throw reason;
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => {
        assert.equal(released, false, "release must run once");
        released = true;
        releases++;
        live -= bytes;
      };
    },
    get live() { return live; }, get peak() { return peak; }, get calls() { return calls; },
    get releases() { return releases; },
  };
}

async function fixture(args = ["-Gn", "alice", "bob", "alice"], groups = 2) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", Buffer.from("alice:x:2000:20::/:/bin/sh\nbob:x:2001:20::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", Buffer.from("staff:x:20:\n" + Array.from(
    { length: groups }, (_, i) => `équipe${i}:x:${30 + i}:alice,bob,alice\n`).join("")));
  const stdout: string[] = [], stderr: string[] = [];
  const memoryBudget = budget();
  const controller = new AbortController();
  const context: CommandContext = {
    command: "id", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: createBytePipe().readable, signal: controller.signal, memoryBudget,
    stdout: { async write(bytes) { stdout.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new TextDecoder().decode(bytes)); } },
  };
  return { context, stdout, stderr, memoryBudget, controller };
}

test("memory admission rejects unchanged before account reads or output", async () => {
  const f = await fixture();
  const reason = Object.assign(new Error("admission"), { name: "BudgetExceededError" });
  let lookups = 0;
  const memory = budget(1, reason);
  try {
    await assert.rejects(async () => createIdCommand().execute({ ...f.context, memoryBudget: memory,
      fs: { ...f.context.fs, async lookup(...args) { lookups++; return f.context.fs.lookup(...args); } },
    }), error => error === reason);
    assert.equal(lookups, 0);
    assert.equal(memory.live, 0);
    assert.deepEqual(f.stdout, []);
  } finally { await f.context.fs.destroy(); }
});

test("account and record reservations release on success and every rejected admission", async () => {
  const f = await fixture();
  try {
    assert.equal((await createIdCommand().execute(f.context)).exitCode, 0);
    assert.deepEqual(f.stdout, Array(3).fill("staff équipe0 équipe1\n"));
    assert.deepEqual(f.stderr, []);
    assert.equal(f.memoryBudget.live, 0);
    assert.ok(f.memoryBudget.calls >= 5, "account and output storage need admission");
    assert.equal(f.memoryBudget.releases, f.memoryBudget.calls);
    for (let i = 1; i <= f.memoryBudget.calls; i++) {
      const reason = new RangeError(`admission ${i}`);
      const memory = budget(i, reason);
      await assert.rejects(async () => createIdCommand().execute({ ...f.context,
        memoryBudget: memory, stdout: { async write() {} },
      }), error => error === reason);
      assert.equal(memory.live, 0, `admission ${i}`);
      assert.equal(memory.releases, i - 1);
    }
  } finally { await f.context.fs.destroy(); }
});

test("read failure, output refusal and cancellation release all memory", async () => {
  for (const failure of ["read", "stdout", "stderr", "cancel", "admission-cancel"] as const) {
    const f = await fixture(failure === "stderr" ? ["missing"] : undefined);
    const reason = failure === "read" ? new FsError("EACCES") : new FsError("EPIPE");
    const context = { ...f.context };
    if (failure === "read") context.fs = { ...context.fs, async lookup(...args) {
      if (new TextDecoder().decode(args[1]) === "group") throw reason;
      return f.context.fs.lookup(...args);
    } };
    if (failure === "stdout" || failure === "stderr") context[failure] = { async write() { throw reason; } };
    if (failure === "cancel") context.stdout = { async write() { f.controller.abort(reason); } };
    if (failure === "admission-cancel") context.memoryBudget = { reserve(bytes) {
      const release = f.memoryBudget.reserve(bytes);
      f.controller.abort(reason);
      return release;
    } };
    try {
      await assert.rejects(async () => createIdCommand().execute(context), error => failure === "read"
        ? error instanceof FsError && error.code === "EACCES" : error === reason);
      assert.equal(f.memoryBudget.live, 0, failure);
      assert.equal(f.memoryBudget.releases, f.memoryBudget.calls, failure);
    } finally { await f.context.fs.destroy(); }
  }
});

test("repeated operands emit one record at a time and never resolve beyond a refused write", async () => {
  const f = await fixture(["-G", "alice", "later"]);
  const reason = new FsError("EPIPE");
  let laterReads = 0;
  const command = createIdCommand({ accounts: [{ uid: 9, gid: 9, user: "later",
    get groups() { laterReads++; return []; },
  }] });
  try {
    await assert.rejects(async () => command.execute({ ...f.context,
      stdout: { async write(bytes) {
        assert.equal(new TextDecoder().decode(bytes), "20 30 31\n");
        throw reason;
      } },
    }), error => error === reason);
    assert.equal(laterReads, 0);
    assert.equal(f.memoryBudget.live, 0);
  } finally { await f.context.fs.destroy(); }
});

test("shared memberships are charged while repeated records retire their storage", async () => {
  const peaks: number[] = [];
  for (const [groups, operands] of [[2, 1], [16, 1], [16, 32]] as const) {
    const f = await fixture(["-Gnz", ...Array<string>(operands).fill("alice")], groups);
    try {
      assert.equal((await createIdCommand().execute(f.context)).exitCode, 0);
      const record = ["staff", ...Array.from({ length: groups }, (_, i) => `équipe${i}`)].join("\0")
        + (operands! > 1 ? "\0\0" : "\0");
      assert.deepEqual(f.stdout, Array(operands).fill(record));
      assert.equal(f.memoryBudget.live, 0);
      peaks.push(f.memoryBudget.peak);
    } finally { await f.context.fs.destroy(); }
  }
  assert.ok(peaks[1]! > peaks[0]!, "membership expansion must consume memory");
  assert.ok(peaks[2]! < peaks[1]! * 2, "output memory must not multiply with operands");
});

test("username lookup work and memory do not grow with unrelated groups", async () => {
  for (const args of [["-un"], ["-un", "alice"], ["-u", "alice"]]) {
    const measurements = [];
    for (const groups of [1, 1000]) {
      const f = await fixture(args, groups);
      let checks = 0, reads = 0, readBytes = 0;
      try {
        assert.equal((await createIdCommand({ uid: 2000, gid: 20 }).execute({ ...f.context,
          checkBudget() { checks++; },
          fs: { ...f.context.fs, async read(...readArgs) {
            reads++;
            const bytes = await f.context.fs.read(...readArgs);
            readBytes += bytes.byteLength;
            return bytes;
          } },
        })).exitCode, 0);
        assert.deepEqual(f.stdout, [args[0] === "-u" ? "2000\n" : "alice\n"]);
        assert.deepEqual(f.stderr, []);
        assert.equal(f.memoryBudget.live, 0);
        measurements.push({ checks, reads, readBytes, peak: f.memoryBudget.peak });
      } finally { await f.context.fs.destroy(); }
    }
    assert.deepEqual(measurements[1], measurements[0], args.join(" "));
  }
});

test("current and configured accounts admit output and release on cancellation at every reservation", async () => {
  for (const args of [[], ["-Gn"], ["-u"], ["-Z"], ["configured"], ["-Gn", "configured"]]) {
    const f = await fixture(args);
    const command = createIdCommand({ uid: 2000, gid: 20, context: "test_context",
      accounts: [{ uid: 9, gid: 9, user: "configured", groups: [
        { gid: 9 }, { gid: 10, name: "long_name".repeat(64) },
      ] }],
    });
    try {
      await command.execute(f.context);
      assert.equal(f.memoryBudget.live, 0);
      for (let stop = 1; stop <= f.memoryBudget.calls; stop++) {
        const controller = new AbortController();
        const reason = { cancelled: stop };
        const memory = budget();
        await assert.rejects(async () => command.execute({ ...f.context,
          signal: controller.signal, stdout: { async write() {} },
          memoryBudget: { reserve(bytes) {
            const release = memory.reserve(bytes);
            if (memory.calls === stop) controller.abort(reason);
            return release;
          } },
        }), error => error === reason);
        assert.equal(memory.live, 0);
        assert.equal(memory.releases, stop);
      }
      const reason = new RangeError("finite memory limit");
      const memory = budget();
      await assert.rejects(async () => command.execute({ ...f.context,
        stdout: { async write() {} },
        memoryBudget: { reserve(bytes) {
          if (memory.live + bytes >= f.memoryBudget.peak) throw reason;
          return memory.reserve(bytes);
        } },
      }), error => error === reason);
      assert.equal(memory.live, 0);
    } finally { await f.context.fs.destroy(); }
  }
});
