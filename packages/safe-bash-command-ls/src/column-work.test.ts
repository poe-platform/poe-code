import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createLsCommand } from "./index.js";

// Recorded GNU 9.10 hashes for the 1,000-name vertical fixture.
const hashes = new Map([
  [80, "4ff1f6459cbbb1a6cf4a9fd58d8c80ed39f9eaefa72547e6fc224974fa23ad43"],
  [240, "5e860f5ca169c3641a133d2c0974ffbf31bf6cf7fd2384d951524c41521ea730"],
  [1200, "d96c583478a153200992897a9319c9011c3a8f730e509b2eae3a9a4e78a6180b"],
  [6000, "d41eba6c6db7eaa16ed12a49c51b43b52a90d37265b76d6124fd2dcd2550ddd2"],
]);

for (const count of [100, 500, 1000]) for (const layout of ["-C", "-x"]) {
  test(`ls ${layout} bounds column work for ${count} names`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    await mkdirFusePath(fs, "/d");
    const names = Array.from({ length: count }, (_, i) => `f${String(i).padStart(5, "0")}${"x".repeat(26)}`);
    for (const name of names) await writeFuseFile(fs, `/d/${name}`, new Uint8Array());
    const original = globalThis.setImmediate;
    let turns = 0;
    t.mock.method(globalThis, "setImmediate", (...args: Parameters<typeof original>) => { turns++; return original(...args); });
    for (const width of hashes.keys()) {
      let checks = 0, stdout = "", stderr = "";
      turns = 0;
      const result = await createLsCommand().execute({
        command: "ls", args: [layout, `-w${width}`, "-T0"], fs, cwd: "/d", env: { LC_ALL: "C.UTF-8" },
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
        checkBudget() { checks++; },
      });
      assert.deepEqual(result, { exitCode: 0 });
      assert.equal(stderr, "");
      if (count === 1000 && layout === "-C") assert.equal(createHash("sha256").update(stdout).digest("hex"), hashes.get(width));
      const columns = Math.min(count, Math.floor((width + 2) / 34));
      const rows = Math.ceil(count / columns);
      const expected = layout === "-x"
        ? Array.from({ length: rows }, (_, row) => names.slice(row * columns, (row + 1) * columns).join("  "))
        : Array.from({ length: rows }, (_, row) => names.filter((_, index) => index % rows === row).join("  "));
      assert.equal(stdout, expected.join("\n") + "\n");
      assert.ok(checks < count * 300, `width ${width}: ${checks} checkpoints`);
      assert.ok(turns < count / 2 + 20, `width ${width}: ${turns} event-loop turns`);
    }
  });
}

for (const layout of ["-C", "-x"]) for (const phase of ["measurement", "search"]) {
  test(`ls ${layout} yields for cancellation during column ${phase}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy?.());
    await mkdirFusePath(fs, "/d");
    // Tabs bypass the width cache and first reach nameWidth in the search.
    for (let i = 0; i < 300; i++) await writeFuseFile(fs, `/d/${i}long${phase === "search" ? "\t" : ""}name`, new Uint8Array());
    const controller = new AbortController(), reason = { phase };
    const original = globalThis.setImmediate;
    let measuring = false, live = 0;
    t.mock.method(globalThis, "setImmediate", (callback: () => void) => {
      return original(() => { if (measuring) controller.abort(reason); callback(); });
    });
    await assert.rejects(async () => createLsCommand().execute({
      command: "ls", args: [layout, "-w240", "-T4"], fs, cwd: "/d", env: { LC_ALL: "C.UTF-8" },
      stdin: toByteSource(""), signal: controller.signal,
      stdout: { async write() { assert.fail("cancelled before output"); } },
      stderr: { async write() { assert.fail("cancellation has no diagnostics"); } },
      checkBudget() { if (!measuring && new Error().stack!.includes("nameWidth")) measuring = true; },
      memoryBudget: { reserve(bytes) { live += bytes; return () => { live -= bytes; }; } },
    }), error => error === reason);
    assert.equal(live, 0, "cancellation releases cached layout storage");
    assert.equal(controller.signal.reason, reason);
  });
}
