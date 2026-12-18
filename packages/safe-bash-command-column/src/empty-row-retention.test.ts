import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { CommandContext } from "safe-bash-contracts";
import { createColumnCommand } from "./index.js";

async function run(rows: readonly string[], args: readonly string[], maxRetainedBytes: number) {
  let stdout = "", stderr = "", read = 0, closed = 0;
  const cleanups: (() => void | Promise<void>)[] = [];
  const fs = createMemoryFuseFileSystem();
  const context: CommandContext = {
    command: "column", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: (async function* () {
      try {
        for (const row of rows) { read++; yield new TextEncoder().encode(row + "\n"); }
      } finally { closed++; }
    })(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    registerCleanup(cleanup) { cleanups.push(cleanup); },
  };
  try {
    const result = await createColumnCommand({ limits: { maxRetainedBytes } }).execute(context);
    assert.equal(closed, 1, "the command must close its input before returning");
    for (const cleanup of cleanups) { await cleanup(); await cleanup(); }
    assert.equal(closed, 1, "registered cleanup must not close the source twice");
    assert.equal((await fs.getattr(fs.root)).type, "directory", "the borrowed filesystem stays usable");
    return { ...result, stdout, stderr, read };
  } finally { await fs.destroy(); }
}

for (const [name, args] of [
  ["packed table", ["-t", "-L"]],
  ["named table", ["-t", "-L", "-N", "A"]],
  ["hidden table", ["-t", "-L", "-H", "1"]],
  ["reordered table", ["-t", "-L", "-O", "1"]],
  ["JSON table", ["-J", "-L", "-N", "A"]],
  ["list", ["-L", "-c", "1"]],
] as const) {
  for (const blank of ["", " \t\r\v\f"]) {
    test(`${name} stops at the first unadmitted blank row ${JSON.stringify(blank)}`, async () => {
      assert.deepEqual(await run(["a", blank, blank, blank], args, 80), {
        exitCode: 1, stdout: "", stderr: "column: EFBIG: column retention limit exceeded\n", read: 2,
      });
    });
  }
}

for (const count of [1, 2, 4]) {
  test(`${count} retained blank rows require 64 bytes each`, async () => {
    const rows = ["a", ...Array<string>(count).fill("")];
    for (const args of [["-t", "-L"], ["-t", "-L", "-N", "A", "-d"], ["-L", "-c", "1"]]) {
      assert.deepEqual(await run(rows, args, 80 + count * 64), {
        exitCode: 0, stdout: "a\n" + "\n".repeat(count), stderr: "", read: count + 1,
      });
      assert.deepEqual(await run([...rows, "unread"], args, 80 + count * 64 - 1), {
        exitCode: 1, stdout: "", stderr: "column: EFBIG: column retention limit exceeded\n", read: count + 1,
      });
    }
  });
}

test("blank-only named tables charge rows without any cells", async () => {
  assert.deepEqual(await run(["", "", ""], ["-t", "-L", "-N", "A"], 1), {
    exitCode: 1, stdout: "", stderr: "column: EFBIG: column retention limit exceeded\n", read: 1,
  });
  assert.deepEqual(await run(["", " \t", ""], ["-t", "-L", "-N", "A"], 192), {
    exitCode: 0, stdout: "A\n\n\n\n", stderr: "", read: 3,
  });
});

test("ignored blank rows do not consume retention", async () => {
  assert.deepEqual(await run(["a", "", " \t", ""], ["-t"], 80), {
    exitCode: 0, stdout: "a\n", stderr: "", read: 4,
  });
});
