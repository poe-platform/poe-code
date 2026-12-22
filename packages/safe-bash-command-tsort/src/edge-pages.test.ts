import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createTsortCommand } from "./index.js";
import type { TsortLimits } from "./internal.js";

async function run(input: string | Uint8Array, limits: Partial<TsortLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createTsortCommand({ limits }).execute({
      command: "tsort", args: [], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(input),
      stdout: { async write(chunk) { stdout += Buffer.from(chunk).toString("latin1"); } },
      stderr: { async write(chunk) { stderr += Buffer.from(chunk).toString("latin1"); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

for (const length of [15, 16, 17, 4097]) {
  test(`preserves raw ${length}-byte names and truncates at NUL`, async () => {
    const name = Buffer.alloc(length, 255);
    const input = Buffer.concat([name, Buffer.from("\0hidden b\n"), name, Buffer.from(" b\n")]);
    assert.deepEqual(await run(input), {
      exitCode: 0, stdout: `${name.toString("latin1")}\nb\n`, stderr: "",
    });
  });
}

for (const edges of [4095, 4096, 4097, 8191, 8192, 8193]) {
  for (const interior of [false, true]) {
    test(`removes ${interior ? "interior" : "head"} cycle edge ${edges} across blocks`, async () => {
      // The interior case splices the edge on either side of a block boundary.
      const input = "b z\n".repeat(edges - 1) + "b a\n" + (interior ? "b z\n" : "") + "a b\n";
      assert.deepEqual(await run(input, { maxBufferedBytes: 600000, maxWork: 200000 }), {
        exitCode: 1, stdout: "a\nb\nz\n",
        stderr: "tsort: -: input contains a loop:\ntsort: a\ntsort: b\n",
      });
    });
  }
}

for (const edges of [4095, 4096, 4097]) {
  test(`counts every duplicate edge at ${edges} edges and ignores self pairs`, async () => {
    const input = "a a\n" + "a b\n".repeat(edges) + "b b\n";
    assert.deepEqual(await run(input, { maxEdges: edges }), { exitCode: 0, stdout: "a\nb\n", stderr: "" });
    assert.deepEqual(await run(input, { maxEdges: edges - 1 }), {
      exitCode: 1, stdout: "", stderr: "tsort: edges limit exceeded\n",
    });
  });
}

for (const limits of [{ maxBufferedBytes: 190000 }, { maxWork: 30000 }]) {
  test(`refuses a graph spanning blocks with finite ${Object.keys(limits)[0]}`, async () => {
    assert.deepEqual(await run("a b\na c\n".repeat(4097), limits), {
      exitCode: 1, stdout: "",
      stderr: `tsort: ${"maxWork" in limits ? "work" : "buffered bytes"} limit exceeded\n`,
    });
  });
}
