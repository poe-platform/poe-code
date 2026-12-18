import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createExprCommand } from "../../src/commands/expr/index.js";

test("bundled expr rejects excess raw arguments without copying operands", async () => {
  let reads = 0, stderr = "";
  const args = new Proxy(Array<string>(8).fill("x"), {
    get(target, property, receiver) {
      if (typeof property === "string" && Number.isInteger(Number(property))) reads++;
      return Reflect.get(target, property, receiver);
    },
  });
  const result = await createExprCommand({ limits: { maxNodes: 1 } }).execute({
    command: "expr", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() { throw new Error("expr acquired stdin"); } },
    stdout: { async write() { assert.fail("rejected expr wrote stdout"); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  assert.deepEqual({ ...result, stderr, reads }, {
    exitCode: 3, stderr: "expr: argument count limit exceeded\n", reads: 0,
  });
});
