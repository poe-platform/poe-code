import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";
import { formatCommandOutputSync } from "./template.js";

// Recorded gh 2.67.0 behavior: only scalar null results become empty lines.
const data = { nil: null, items: [null, "text", null], empty: [], title: "Release", false: false, zero: 0 };
for (const [expression, output] of [
  [".missing", "\n"],
  [".nil", "\n"],
  [".items[]", "\ntext\n\n"],
  [".empty[]", ""],
  [".title", "Release\n"],
  [".false", "false\n"],
  [".zero", "0\n"],
  ["[.nil]", "[null]\n"],
  ["{nil: .nil}", '{"nil":null}\n'],
] as const) {
  test(`gh api --jq ${expression} renders scalar nulls as empty lines`, async () => {
    const fs = createMemoryFuseFileSystem();
    const requests: string[] = [];
    const command = createGhCommand({ http: async request => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
    } });
    let stdout = "";
    let stderr = "";
    try {
      const result = await command.execute({
        command: "gh", args: ["api", "probe", "--jq", expression], cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, output);
      assert.deepEqual(requests, ["GET /probe"]);
    } finally {
      await fs.destroy();
    }
  });
}

for (const { data, expression, output } of [
  { data: null, expression: ".", output: "\n" },
  { data: {}, expression: ".missing", output: "\n" },
  { data: { nil: null }, expression: ".nil", output: "\n" },
  { data: [{ nil: null }, { nil: "text" }, {}], expression: ".[].nil", output: "\ntext\n\n" },
  { data: [], expression: ".[].nil", output: "" },
  { data: [], expression: ".[0]", output: "\n" },
  { data: [null], expression: ".[0]", output: "\n" },
  { data: [{}], expression: ".[0].nil", output: "\n" },
  { data: [{ nil: null }], expression: ".[0].nil", output: "\n" },
  { data: { value: [null] }, expression: ".value", output: "[null]\n" },
  { data: false, expression: ".", output: "false\n" },
  { data: 0, expression: ".", output: "0\n" },
  { data: "text", expression: ".", output: "text\n" },
]) {
  test(`synchronous gh --jq ${expression} on ${JSON.stringify(data)}`, () => {
    assert.deepEqual(formatCommandOutputSync({ data, jqFlag: expression }), { handled: true, output });
  });
}
