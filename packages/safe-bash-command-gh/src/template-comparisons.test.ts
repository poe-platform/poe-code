import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";
import { evaluateGoTemplate } from "./template.js";

// Recorded gh 2.67.0 results; all requests below use the injected fixture transport.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/template-comparisons.json", import.meta.url), "utf8")) as {
  response: string;
  cases: { template: string; exitCode: number; stdout: string; stderr: string }[];
};
for (const expected of fixture.cases) {
  test(`template comparisons: ${expected.template}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const requests: string[] = [];
    const command = createGhCommand({ http: async request => {
      requests.push(`${request.method} ${new URL(request.url).pathname}`);
      return { status: 200, headers: {}, body: new TextEncoder().encode(fixture.response) };
    } });
    let stdout = "", stderr = "";
    try {
      const result = await command.execute({ command: "gh", args: ["api", "probe", "--template", expected.template],
        fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, expected.exitCode, stderr);
      assert.equal(stdout, expected.stdout);
      if (expected.stderr) assert.ok(stderr.endsWith(expected.stderr.slice(expected.stderr.indexOf("error calling"))), stderr);
      else assert.equal(stderr, "");
      assert.deepEqual(requests, ["GET /probe"]);
    } finally { await fs.destroy(); }
  });
}

for (const [template, expected] of [
  ["{{eq 2 2}}:{{ne 2 3}}", "true:true"],
  ["{{eq 2.0 2.0}}:{{ne 2.0 3.0}}", "true:true"],
  ["{{2 | eq 2}}:{{2.0 | eq .number}}", "true:true"],
  ["{{eq (len .items) 2}}:{{eq (index .word 0) 195}}", "true:true"],
  ["{{range $i, $v := .items}}{{eq $i 0}};{{end}}", "true;false;"],
  ["{{eq .nil nil}}:{{eq .missing nil}}:{{ne .number nil}}", "true:true:true"],
  ["{{eq nil .items}}:{{eq .map nil}}", "false:false"],
  ["{{eq .number 1.0 2.0}}:{{eq .number 2.0 true}}", "true:true"],
  ["{{if 0}}bad{{else}}zero{{end}}:{{or 0 2 | eq 2}}", "zero:true"],
  ['{{printf "%d" 2}}:{{json 2}}:{{len .items}}', "2:2:2"],
] as const) {
  test(`template comparison controls: ${template}`, () => {
    assert.equal(evaluateGoTemplate(JSON.parse(fixture.response), template), expected);
  });
}

for (const template of [
  "{{eq 2 2.0}}", "{{ne 2.0 2}}", "{{eq .text 2}}", "{{ne .bool .number}}",
  "{{2 | eq .number}}", "{{eq (or 0 2) .number}}", "{{eq (len .items) .number}}",
  "{{eq .number true 2.0}}", "{{eq .items .items}}", "{{ne .map .map}}",
]) {
  test(`template comparison rejects incompatible values: ${template}`, () => {
    assert.throws(() => evaluateGoTemplate(JSON.parse(fixture.response), template), /comparison|non-comparable/);
  });
}
