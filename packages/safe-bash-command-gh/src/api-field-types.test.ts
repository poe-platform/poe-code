import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";

// Recorded GitHub CLI 2.67.0 request values; no native process or network needed.
for (const [input, expected] of [
  ["nil", "nil"], ["1.5", "1.5"], ["-1.5", "-1.5"],
  ["+2", 2], ["+42", 42],
  ["true", true], ["false", false], ["null", null],
  ["0", 0], ["-2", -2], ["01", 1],
  ["1e3", "1e3"], ["é😀", "é😀"],
] as const) {
  for (const flag of ["-F", "--field", "-f"]) {
    test(`API ${flag} preserves native scalar type for ${input}`, async () => {
      const requests: unknown[] = [];
      let stderr = "";
      const command = createGhCommand({ http: async request => {
        requests.push(JSON.parse(new TextDecoder().decode(request.body)));
        return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
      } });
      const result = await command.execute({
        command: "gh", args: ["api", "probe", flag, `value=${input}`],
        cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
        signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(requests, [{ value: flag === "-f" ? input : expected }]);
    });
  }
}
