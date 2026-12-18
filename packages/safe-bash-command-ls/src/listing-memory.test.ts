import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

async function fixture(args = ["-C", "/d/a", "/d/b", "/d/z"]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/d/sub/deep", { recursive: true });
  for (const name of ["a", "b", "z", "sub/child", "sub/deep/leaf"]) {
    await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
  }
  const controller = new AbortController();
  let stdout = "", stderr = "", live = 0, calls = 0, deny = Infinity;
  const reason = { stopped: true };
  const context: CommandContext = {
    command: "ls", args, fs, cwd: "/", env: {}, signal: controller.signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0);
      if (++calls === deny) throw reason;
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } },
  };
  return { context, controller, reason, get live() { return live; }, get calls() { return calls; },
    get stdout() { return stdout; }, get stderr() { return stderr; }, deny(call: number) { deny = call; } };
}

test("explicit operands reject before inspection or output when memory is unavailable", async () => {
  const host = await fixture();
  host.deny(1);
  host.context.fs.lookup = async () => { assert.fail("inspection before local storage admission"); };
  await assert.rejects(async () => createLsCommand().execute(host.context), error => error === host.reason);
  assert.equal(host.calls, 1);
  assert.equal(host.live, 0);
  assert.equal(host.stdout + host.stderr, "");
  assert.equal(host.controller.signal.aborted, false);
});

for (const args of [["-C", "/d/a", "/d/b", "/d/z"], ["-laR", "/d"]]) {
  test(`every memory denial unwinds retained storage: ${args.join(" ")}`, async t => {
    // Timestamp padding must make the same reservations throughout the sweep.
    t.mock.method(Date, "now", () => Date.UTC(2026, 11, 18, 22, 9, 59));
    const successful = await fixture(args);
    assert.equal((await createLsCommand().execute(successful.context)).exitCode, 0);
    assert.ok(successful.calls > 0);
    assert.equal(successful.live, 0);
    if (args[0] === "-C") assert.equal(successful.stdout, "/d/a  /d/b  /d/z\n");
    for (let call = 1; call <= successful.calls; call++) {
      const host = await fixture(args);
      host.deny(call);
      await assert.rejects(async () => createLsCommand().execute(host.context), error => error === host.reason);
      assert.equal(host.live, 0, `reservation ${call}`);
      assert.equal(host.stderr, "", `reservation ${call} must terminate without diagnostics`);
    }
  });
}

for (const args of [["-C", "/d/a", "/d/b", "/d/z"], ["-m", "/d"], ["-lR", "/d"]]) {
  for (const outcome of ["sink failure", "abort"] as const) test(`${outcome} releases ${args.join(" ")}`, async () => {
    const host = await fixture(args);
    host.context.stdout.write = async bytes => {
      assert.ok(host.live > 0);
      if (args[0] === "-lR" && !new TextDecoder().decode(bytes).includes("leaf")) return;
      if (outcome === "abort") host.controller.abort(host.reason);
      else throw host.reason;
    };
    if (outcome === "abort") await assert.rejects(async () => createLsCommand().execute(host.context), error => error === host.reason);
    else {
      try { assert.notEqual((await createLsCommand().execute(host.context)).exitCode, 0); }
      catch (error) { assert.equal(error, host.reason); }
    }
    assert.equal(host.live, 0);
  });
}

test("recursive traversal keeps ancestor storage live and avoids an unbudgeted whole-tree scan", async () => {
  const host = await fixture(["-R", "/d"]);
  host.context.fs.scanTree = async () => { assert.fail("whole-tree allocation bypasses the command budget"); };
  const opendir = host.context.fs.opendir;
  const liveAtOpen: number[] = [];
  host.context.fs.opendir = async (...args) => { liveAtOpen.push(host.live); return opendir(...args); };
  assert.equal((await createLsCommand().execute(host.context)).exitCode, 0, host.stderr);
  assert.equal(liveAtOpen.length, 3);
  assert.ok(liveAtOpen[0]! > 0);
  assert.ok(liveAtOpen[1]! > liveAtOpen[0]!);
  assert.ok(liveAtOpen[2]! > liveAtOpen[1]!);
  assert.equal(host.live, 0);
  assert.ok(host.stdout.includes("/d/sub/deep:\nleaf\n"));
});
