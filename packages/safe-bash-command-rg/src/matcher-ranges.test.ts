import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource, type CommandContext } from "safe-bash-contracts";
import { RegexExecutor } from "safe-bash-regex-engine/execution/portable";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { Matcher } from "./matcher.js";
import { parse } from "./options.js";
import { Limits, lineBatches } from "./shared.js";

// ASCII rows already carry their source range. Count searches need no byte views.
test("ASCII literal counts keep record byte views lazy", async () => {
  const context: CommandContext = {
    command: "rg", args: [], cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() {} }, stderr: { async write() {} },
  };
  const executor = new RegexExecutor(createBoundedRegexProvider());
  const session = executor.open(context.signal);
  const args = parse(["--crlf", "-c", "group03"]);
  const matcher = new Matcher(args.patterns, args, session);
  const backing = new TextEncoder().encode("é\0miss\r\ngroup03 group03\r\nmiss\ngroup03\0é");
  const bytes = backing.subarray(3, backing.length - 3);
  const state = { bytesRead: 0, bytesSearched: 0, binaryOffset: null, skipped: false };
  const results = [];
  try {
    for await (const rows of lineBatches(bytes, new Limits(context, {}), state, "binary", false, () => 2, false, true, true)) {
      for (const row of rows) if (row.terminated) Object.defineProperty(row, "bytes", {
        configurable: true,
        get() { assert.fail("literal range matching must not materialize a byte view"); },
      });
      results.push(...await matcher.batch(rows));
    }
    assert.deepEqual(results, [[], [{ start: 0, end: 7 }], [], [{ start: 0, end: 7 }]]);
  } finally { await session.close(); await executor.dispose(); }
});
