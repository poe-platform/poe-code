import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createIdCommand } from "./index.js";

async function fixture(args: string[], count = 4) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/etc", { recursive: true });
  await writeFuseFile(fs, "/etc/passwd", Buffer.from("alice:x:2000:20::/:/bin/sh\n".repeat(count)));
  await writeFuseFile(fs, "/etc/group", Buffer.from("staff:x:20:\n" + Array.from(
    { length: count }, (_, i) => `extra${i}:x:${30 + i}:alice,alice\n`).join("")));
  let stdout = "", stderr = "";
  const context: CommandContext = {
    command: "id", args: createCommandArguments(args).args, cwd: "/", env: {}, fs,
    stdin: createBytePipe().readable, signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  };
  return { context, output: () => ({ stdout, stderr }) };
}

test("an exhausted owning budget rejects unchanged before any work or output", async () => {
  for (const reason of [Object.assign(new Error("budget"), { name: "BudgetExceededError" }), new RangeError("budget")]) {
    const { context, output } = await fixture(["-G", "alice"]);
    let lookups = 0;
    await assert.rejects(async () => createIdCommand().execute({ ...context,
      fs: { ...context.fs, async lookup(...args) { lookups++; return context.fs.lookup(...args); } },
      checkBudget() { throw reason; },
    }), error => error === reason);
    assert.equal(lookups, 0);
    assert.deepEqual(output(), { stdout: "", stderr: "" });
  }
});

test("membership expansion stops at the owning budget without resolving later operands", async () => {
  const { context, output } = await fixture(["-G", "alice", "missing"]);
  let completedChecks = 0;
  await createIdCommand().execute({ ...context, checkBudget() { completedChecks++; } });
  assert.ok(completedChecks > 12, "account parsing and expansion must check the budget");
  const reason = new RangeError("owning budget");
  const interrupted = await fixture(["-G", "alice", "missing"]);
  let checks = 0;
  await assert.rejects(async () => createIdCommand().execute({ ...interrupted.context,
    checkBudget() { if (++checks === Math.floor(completedChecks / 2)) throw reason; },
  }), error => error === reason);
  assert.ok(checks < completedChecks);
  assert.deepEqual(interrupted.output(), { stdout: "", stderr: "" });
  assert.equal(output().stdout, "20 30 31 32 33\n");
});

test("duplicate passwd rows do not multiply group membership probes", async () => {
  for (const count of [4, 8, 16]) {
    for (const flag of ["-u", "-G"]) {
      const { context, output } = await fixture([flag, "alice"], count);
      const includes = Array.prototype.includes;
      let probes = 0;
      Array.prototype.includes = function (value: unknown, fromIndex?: number) {
        if (value === "alice") probes++;
        return includes.call(this, value, fromIndex);
      };
      let checks = 0;
      try {
        assert.equal((await createIdCommand().execute({ ...context, checkBudget() { checks++; } })).exitCode, 0);
      } finally {
        Array.prototype.includes = includes;
      }
      assert.ok(probes <= count, `${flag}: ${count} rows performed ${probes} probes`);
      assert.ok(checks > count && checks < 40 * count, `${checks} checkpoints for ${count} rows`);
      assert.deepEqual(output(), { stderr: "", stdout: flag === "-u" ? "2000\n"
        : [20, ...Array.from({ length: count }, (_, i) => 30 + i)].join(" ") + "\n" });
    }
  }
});

test("formatting configured group lists stops before later entries and preserves the budget reason", async () => {
  for (const flags of [[], ["-G"]]) {
    const { context, output } = await fixture([...flags, "configured"]);
    const reason = { budget: "formatting" };
    let groupReads = 0;
    const groups = Array.from({ length: 8 }, (_, i) => ({
      get gid() { groupReads++; return 100 + i; },
      name: `group${i}`,
    }));
    const command = createIdCommand({ accounts: [{ uid: 5000, gid: 50, user: "configured", groups }] });
    await assert.rejects(async () => command.execute({ ...context,
      checkBudget() { if (groupReads >= 2) throw reason; },
    }), error => error === reason);
    assert.ok(groupReads >= 2 && groupReads < groups.length);
    assert.deepEqual(output(), { stdout: "", stderr: "" });
  }
});

test("indexed accounts preserve first passwd matches and last group records", async () => {
  const { context, output } = await fixture(["alice", "+2001", "bob"]);
  await writeFuseFile(context.fs, "/etc/passwd", Buffer.from(
    "alice:x:2000:20::/:/bin/sh\nalice:x:2001:21::/:/bin/sh\nbob:x:2000:22::/:/bin/sh\n"));
  await writeFuseFile(context.fs, "/etc/group", Buffer.from(
    "staff:x:20:alice\nold:x:30:bob\nextra:x:40:alice,alice,bob\nnew:x:30:alice\n"));
  assert.equal((await createIdCommand().execute(context)).exitCode, 0);
  assert.deepEqual(output(), { stderr: "", stdout:
    "uid=2000(alice) gid=20(staff) groups=20(staff),30(new),40(extra)\n" +
    "uid=2001(alice) gid=21 groups=21,20(staff),30(new),40(extra)\n" +
    "uid=2000(bob) gid=22 groups=22,40(extra)\n" });
});
