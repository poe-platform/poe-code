import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";

const data = { items: [{ name: "one" }, { name: "two" }], empty: [], map: { name: "value" }, word: "é😀" };

// Recorded gh 2.67.0 stdout and terminal diagnostic (without Go's source location).
const reference = [
  ['{{index .items 0 "name"}}', "one", ""],
  ['{{index .items 1 "name"}}', "two", ""],
  ["{{index .items -1}}", "", "index out of range: -1"],
  ["{{index .items 2}}", "", "reflect: slice index out of range"],
  ["{{index .items 99}}", "", "index out of range: 99"],
  ["{{index .empty 0}}", "", "reflect: slice index out of range"],
  ["before{{index .items 2}}after", "before", "reflect: slice index out of range"],
  ['{{index .items "0"}}', "", "cannot index slice/array with type string"],
  ['{{index .map "name"}}', "value", ""],
  ['{{printf "%v" (index .map "absent")}}', "<nil>", ""],
  ["{{index .word 0}}", "195", ""],
  ["{{index .word 99}}", "", "index out of range: 99"],
] as const;

const extra = [
  ["{{index .word -1}}", "", "index out of range"],
  ["{{index .word 6}}", "", "index out of range"],
  ['{{index "" 0}}', "", "index out of range"],
  ['{{index .word "0"}}', "", "cannot index slice/array"],
  ["{{index .items true}}", "", "cannot index slice/array"],
  ["{{index .items nil}}", "", "cannot index slice/array"],
  ["{{index .items 0.5}}", "", "cannot index slice/array"],
  ["{{index .word 0.5}}", "", "cannot index slice/array"],
  ['{{range .items}}{{.name}}:{{index $.word 99}}after{{end}}', "one:", "index out of range"],
  ['before{{if index .items 2}}after{{end}}', "before", "index out of range"],
  ['{{index .items 0 "missing"}}', "", ""],
  ['{{index .items 0 "name" 2}}', "101", ""],
] as const;

for (const [template, expected, diagnostic] of [...reference, ...extra]) {
  test(`gh api template index: ${template}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createGhCommand({ http: async () => ({
      status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)),
    }) });
    let stdout = "", stderr = "";
    try {
      const result = await command.execute({ command: "gh", args: ["api", "probe", "--template", template],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, diagnostic ? 1 : 0, stderr);
      assert.equal(stdout, expected);
      if (diagnostic) assert.ok(stderr.includes(diagnostic), stderr);
      else assert.equal(stderr, "");
    } finally { await fs.destroy(); }
  });
}

for (const maxOutputBytes of [4, 6]) {
  test(`template error prefix respects the ${maxOutputBytes} byte output limit`, async () => {
    const fs = createMemoryFuseFileSystem();
    const command = createGhCommand({ limits: { maxOutputBytes }, http: async () => ({
      status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(data)),
    }) });
    let stdout = "", stderr = "";
    try {
      const result = await command.execute({ command: "gh", args: ["api", "probe", "--template", "before{{index .items 2}}after"],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 1);
      assert.equal(stdout, maxOutputBytes === 6 ? "before" : "");
      assert.equal(stderr, "gh: gh output byte limit exceeded\n");
    } finally { await fs.destroy(); }
  });
}
