import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";

// Go text/template string lengths and indices address UTF-8 bytes (gh 2.67.0).
for (const [name, data, template, expected] of [
  ["ASCII", { word: "ascii" }, "{{len .word}}:{{index .word 0}}:{{index .word 4}}\n", "5:97:105\n"],
  ["accent", { word: "é" }, "{{len .word}}:{{index .word 0}}:{{index .word 1}}\n", "2:195:169\n"],
  ["emoji", { word: "😀" }, "{{len .word}}:{{index .word 0}}:{{index .word 1}}:{{index .word 2}}:{{index .word 3}}\n", "4:240:159:152:128\n"],
  ["mixed Unicode", { word: "é😀" }, "{{len .word}}:{{index .word 0}}:{{index .word 2}}:{{index .word 5}}\n", "6:195:240:128\n"],
  ["combining text", { word: "a\u0301" }, "{{len .word}}:{{index .word 0}}:{{index .word 1}}:{{index .word 2}}\n", "3:97:204:129\n"],
  ["empty string", { word: "" }, "{{len .word}}\n", "0\n"],
  ["nested indices and numeric result", { words: ["é😀"] }, '{{len (index .words 0)}}:{{index .words 0 5 | printf "%d"}}\n', "6:128\n"],
  ["array behavior", { values: ["é", "😀"] }, "{{len .values}}:{{index .values 1}}\n", "2:😀\n"],
  ["map behavior", { values: { a: "é", b: "😀" } }, '{{len .values}}:{{index .values "b"}}\n', "2:😀\n"],
] as const) {
  test(`gh api template string bytes: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const requests: string[] = [];
    const command = createGhCommand({ http: async request => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)) };
    } });
    let stdout = "", stderr = "";
    try {
      const result = await command.execute({ command: "gh", args: ["api", "probe", "--template", template],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
      assert.deepEqual(requests, ["GET /probe"]);
    } finally { await fs.destroy(); }
  });
}
