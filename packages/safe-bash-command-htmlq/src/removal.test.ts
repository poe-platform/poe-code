import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import type { CommandContext } from "safe-bash-contracts/command";
import { evalSyncHtmlq, htmlq, htmlqBytes } from "./index.js";

// Recorded htmlq 0.5.0 Q18: removal stops after the first match.
const cases = [
  ["<div><span>1</span><span>2</span></div>", "<div><span>2</span></div>\n"],
  ["<div><span>1</span><span>2</span></div><div><span>3</span><span>4</span></div>",
    "<div><span>2</span></div>\n<div><span>4</span></div>\n"],
  ["<div><span><span>nested</span></span><span>last</span></div>",
    "<div><span>last</span></div>\n"],
  ["<div>kept</div>", "<div>kept</div>\n"]
] as const;

for (const implementation of ["sync", "memory", "stored"] as const) {
  test(`${implementation} removal selects only the first match per parent`, async () => {
    for (const [input, expected] of cases) {
      const bytes = new TextEncoder().encode(input);
      const args = ["div", "-r", "span"];
      if (implementation === "sync") {
        assert.equal(evalSyncHtmlq(bytes, args), expected);
        continue;
      }
      const signal = new AbortController().signal;
      const stdin = (async function* () { yield bytes; })();
      let output = "";
      if (implementation === "memory") {
        for await (const chunk of htmlqBytes(stdin, args, { signal }))
          output += new TextDecoder().decode(chunk);
      } else {
        const fs = createMemoryFuseFileSystem();
        const context = {
          command: "htmlq", args: [], cwd: "/", env: {}, fs, signal, stdin,
          stdout: { async write(chunk: Uint8Array) { output += new TextDecoder().decode(chunk); } },
          stderr: { async write() { assert.fail("Unexpected diagnostic"); } }
        } as unknown as CommandContext;
        assert.equal((await htmlq(context, { selector: "div", removeNodes: ["span"] })).exitCode, 0);
        assert.deepEqual(await readFuseDirectory(fs, "/"), [], "temporary storage is removed");
      }
      assert.equal(output, expected);
    }
  });
}
