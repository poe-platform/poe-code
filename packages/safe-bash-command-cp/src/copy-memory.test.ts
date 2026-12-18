import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { linkFusePath, mkdirFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function fixture(count = 4) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/s");
  await mkdirFusePath(fs, "/aliases");
  await mkdirFusePath(fs, "/out");
  for (let index = 0; index < count; index++) {
    await writeFuseFile(fs, `/s/f${index}`, new Uint8Array());
    await linkFusePath(fs, `/s/f${index}`, `/aliases/f${index}`);
    await setattrFusePath(fs, `/s/f${index}`, { atimeNs: 123n, mtimeNs: 456n });
  }
  return fs;
}

function ledger(limit = Infinity) {
  let live = 0, peak = 0, calls = 0;
  return {
    get live() { return live; },
    get peak() { return peak; },
    get calls() { return calls; },
    reserve(bytes: number) {
      calls++;
      assert.ok(bytes > 0);
      if (live + bytes > limit) throw new FsError("ENOMEM", { message: "copy memory exhausted" });
      live += bytes;
      peak = Math.max(peak, live);
      let released = false;
      return () => {
        assert.equal(released, false, "reservation released twice");
        released = true;
        live -= bytes;
      };
    },
  };
}

async function run(fs: CommandContext["fs"], memoryBudget: ReturnType<typeof ledger>, args: string[], signal = new AbortController().signal) {
  let stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args, cwd: "/", env: {}, fs, memoryBudget, signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stderr };
}

for (const preserve of ["timestamps", "links", "links,timestamps"]) {
  test(`cp admits ${preserve} state before retaining a source`, async () => {
    const fs = await fixture(), memory = ledger(0);
    try {
      await assert.rejects(run(fs, memory, [`--preserve=${preserve}`, "/s/f0", "/copy"]), { code: "ENOMEM" });
      assert.equal(memory.calls, 1);
      assert.equal(memory.live, 0);
      await assert.rejects(statFusePath(fs, "/copy"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });

  test(`cp releases partially admitted ${preserve} state when the ledger fills`, async () => {
    const fs = await fixture(), memory = ledger(2500);
    try {
      await assert.rejects(run(fs, memory, ["-R", `--preserve=${preserve}`, "/s", "/copy"]), { code: "ENOMEM" });
      assert.ok(memory.peak > 0);
      assert.equal(memory.live, 0);
      await assert.rejects(statFusePath(fs, "/copy"), { code: "ENOENT" });
    } finally { await fs.destroy(); }
  });

  test(`cp ${preserve} reservations grow with retained entries and preserve metadata`, async () => {
    const peaks: number[] = [];
    for (const count of [4, 8]) {
      const fs = await fixture(count), memory = ledger();
      try {
        const result = await run(fs, memory, ["-R", `--preserve=${preserve}`, "/s", "/aliases", "/out"]);
        assert.deepEqual(result, { exitCode: 0, stderr: "" });
        assert.ok(memory.peak > 0);
        assert.equal(memory.live, 0);
        peaks.push(memory.peak);
        const copied = await statFusePath(fs, "/out/s/f0");
        if (preserve.includes("timestamps")) {
          assert.equal(copied.atimeNs, 123n);
          assert.equal(copied.mtimeNs, 456n);
        }
        if (preserve.includes("links")) assert.equal(copied.ino, (await statFusePath(fs, "/out/aliases/f0")).ino);
      } finally { await fs.destroy(); }
    }
    assert.ok(peaks[1]! > peaks[0]!, `reservation peaks: ${peaks}`);
  });

  for (const failure of ["preflight", "copy", "cancel"] as const) {
    test(`cp releases ${preserve} state after ${failure} failure`, async () => {
      const fs = await fixture(), memory = ledger();
      const controller = new AbortController(), reason = new Error("stop copy");
      let created = 0;
      const create = fs.create!;
      fs.create = async (...args) => {
        if (++created === 2) {
          if (failure === "cancel") { controller.abort(reason); throw reason; }
          if (failure === "copy") throw new FsError("EIO", { message: "copy failed" });
        }
        return create(...args);
      };
      try {
        const operation = run(fs, memory, ["-R", `--preserve=${preserve}`, "/s", ...failure === "preflight" ? ["/missing"] : [], "/out"], controller.signal);
        if (failure === "cancel") await assert.rejects(operation, error => error === reason);
        else {
          const result = await operation;
          assert.equal(result.exitCode, 1, result.stderr);
          assert.ok(result.stderr.includes(failure === "preflight" ? "ENOENT" : "copy failed"), result.stderr);
        }
        assert.ok(memory.peak > 0);
        assert.equal(memory.live, 0);
        assert.ok(created >= 2);
      } finally { await fs.destroy(); }
    });
  }
}
