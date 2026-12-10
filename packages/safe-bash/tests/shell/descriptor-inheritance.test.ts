import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

test("literal command invocation preserves inherited descriptors", async () => {
  const { shell, fs, commands } = setup();
  commands.register({ name: "delegate", async execute(context) {
    assert.ok(context.invoke);
    return context.invoke("func", []);
  } });
  const actual = await shell.exec("func() { say x >&3; }; delegate 3>out");
  assert.equal(actual.exitCode, 0, actual.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "x\n");
});

test("admitted descriptor metadata validates the owning file revision", async () => {
  const { shell, fs, commands } = setup();
  await writeFuseFile(fs, "/input", Uint8Array.of(1));
  let inspected = false;
  commands.register({ name: "inspect", async execute(context) {
    const lease = await context.admittedHandles!.acquire(3, ["stat"], context.signal);
    try {
      const before = await lease.stat!(context.signal);
      assert.ok(before.revision);
      assert.equal((await lease.stat!(context.signal, before.revision)).size, 1n);
      await writeFuseFile(fs, "/input", Uint8Array.of(2));
      await assert.rejects(lease.stat!(context.signal, before.revision), { code: "EAGAIN" });
      inspected = true;
      return { exitCode: 0 };
    } finally { await lease.close(); }
  } });
  try {
    const result = await shell.exec("inspect 3</input");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(inspected, true);
  } finally { await shell.dispose(); }
});
