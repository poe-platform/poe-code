import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../../safe-fs/src/fs/memory/index.js";
import { toByteSource, type CommandContext } from "../../src/contracts/index.js";
import { MoveBudget, moveAcrossDevices } from "../../src/commands/move.js";

function context(fs: CommandContext["fs"]): CommandContext {
  return { command: "mv", args: [], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} } };
}

test("cross-device move publishes atomically and retains the old destination handle", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/source", Uint8Array.of(1, 2));
  await backing.writeFile("/target", Uint8Array.of(9));
  const fs = backing.fuse!;
  const prior = await fs.lookup(fs.root, new TextEncoder().encode("target"));
  const handle = await fs.open(prior.ino, { access: "read" });
  const command = context(fs);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.deepEqual(await backing.readFile("/target"), Uint8Array.of(1, 2));
  assert.deepEqual(await fs.read(prior.ino, handle, 0n, 10), Uint8Array.of(9));
  await assert.rejects(backing.stat("/source"), { code: "ENOENT" });
  await fs.release(prior.ino, handle);
  await fs.forget(prior.ino, 1);
  await fs.destroy();
});

test("cross-device recursive move removes source aliases using atomic unlink receipts", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/source/sub", { recursive: true });
  await backing.writeFile("/source/one", Uint8Array.of(1, 2));
  await backing.link("/source/one", "/source/sub/two");
  const command = context(backing.fuse!);
  assert.equal(await moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), true);
  assert.deepEqual(await backing.readFile("/target/one"), Uint8Array.of(1, 2));
  assert.deepEqual(await backing.readFile("/target/sub/two"), Uint8Array.of(1, 2));
  await assert.rejects(backing.stat("/source"), { code: "ENOENT" });
  await command.fs.destroy();
});

test("cross-device move preserves a concurrently changed source alias", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/source");
  await backing.writeFile("/source/one", Uint8Array.of(1));
  await backing.link("/source/one", "/source/two");
  const core = backing.fuse!;
  let removed = false;
  const fs = { ...core, async unlink(...args: Parameters<NonNullable<typeof core.unlink>>) {
    const result = await core.unlink!(...args);
    if (!removed) {
      removed = true;
      const remaining = new TextDecoder().decode(args[1]) === "one" ? "/source/two" : "/source/one";
      await backing.writeFile(remaining, Uint8Array.of(7));
    }
    return result;
  } };
  const command = context(fs);
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), { code: "EBUSY" });
  const remaining = await backing.readdir("/source");
  assert.equal(remaining.length, 1);
  assert.deepEqual(await backing.readFile(`/source/${remaining[0]!.name}`), Uint8Array.of(7));
  await core.destroy();
});

for (const race of ["source", "destination"] as const) test(`cross-device move rejects ${race} changes during publication without deleting source`, async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/source", Uint8Array.of(1));
  await backing.writeFile("/target", Uint8Array.of(9));
  const core = backing.fuse!;
  const fs = { ...core, async publish(...args: Parameters<NonNullable<typeof core.publish>>) {
    await backing.writeFile(race === "source" ? "/source" : "/target", Uint8Array.of(8));
    return core.publish!(...args);
  } };
  const command = context(fs);
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)),
    error => error instanceof Error && ["EBUSY", "EAGAIN"].includes((error as { code?: string }).code ?? ""));
  assert.deepEqual(await backing.readFile("/source"), Uint8Array.of(race === "source" ? 8 : 1));
  assert.deepEqual(await backing.readFile("/target"), Uint8Array.of(race === "source" ? 9 : 8));
  await core.destroy();
});

test("cross-device move releases the retained reader after falsey cancellation", async () => {
  const backing = new MemoryFileSystem();
  await backing.writeFile("/source", Uint8Array.of(1));
  await backing.writeFile("/target", Uint8Array.of(9));
  const core = backing.fuse!;
  const controller = new AbortController();
  let opened = 0, released = 0;
  const fs = { ...core,
    async open(...args: Parameters<typeof core.open>) { opened++; return core.open(...args); },
    async read(...args: Parameters<typeof core.read>) {
      const bytes = await core.read(...args);
      controller.abort(false);
      return bytes;
    },
    async release(...args: Parameters<typeof core.release>) { released++; await core.release(...args); },
  };
  const command = { ...context(fs), signal: controller.signal };
  await assert.rejects(moveAcrossDevices(command, "/source", "/target", false, new MoveBudget(command.signal)), reason => reason === false);
  assert.equal(opened, 1);
  assert.equal(released, 1);
  assert.deepEqual(await backing.readFile("/source"), Uint8Array.of(1));
  assert.deepEqual(await backing.readFile("/target"), Uint8Array.of(9));
  await core.destroy();
});
