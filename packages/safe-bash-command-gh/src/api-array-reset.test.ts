import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand } from "./index.js";

// Recorded native gh 2.67.0 fixtures. Keep JSON as wire text to preserve integers.
const fixtures: { flag: string; fields: string[]; body: string | null }[] = [
  ...["-f", "-F"].flatMap(flag => [
    { flag, fields: ["a[]=one", "a[]"], body: '{"a":[]}' },
    { flag, fields: ["a[]=one", "a[]", "a[]=two"], body: '{"a":["two"]}' },
    { flag, fields: ["a=one", "a[]"], body: '{"a":[]}' },
    { flag, fields: ["a[b]=one", "a[]"], body: '{"a":[]}' },
    { flag, fields: ["a[]", "a[]"], body: '{"a":[]}' },
    { flag, fields: ["a[b][]=one", "a[b][]"], body: '{"a":{"b":[]}}' },
    { flag, fields: ["rows[][name]=one", "rows[]"], body: '{"rows":[]}' },
    { flag, fields: ["a[]=one", "a[]=two"], body: '{"a":["one","two"]}' },
    { flag, fields: ["a[]", "a[]=one"], body: '{"a":["one"]}' },
    { flag, fields: ["a=one", "a[b]=two"], body: null },
  ]),
  { flag: "-F", fields: ["a[]=null"], body: '{"a":[]}' },
  { flag: "-F", fields: ["a[]=one", "a[]=null"], body: '{"a":[]}' },
  { flag: "-F", fields: ["a[]=null", "a[]=two"], body: '{"a":["two"]}' },
  { flag: "-f", fields: ["a[]=null"], body: '{"a":["null"]}' },
  { flag: "-F", fields: ["a[]=nil"], body: '{"a":["nil"]}' },
  { flag: "-F", fields: ["a[b][]=one", "a[b][]=null"], body: '{"a":{"b":[]}}' },
];

// Also exercise resets within grouped objects and appends of exact integers.
for (const reset of ["", "=null"]) {
  fixtures.push(
    { flag: "-F", fields: ["a=one", `a[]${reset}`], body: '{"a":[]}' },
    { flag: "-F", fields: ["a[b]=one", `a[]${reset}`], body: '{"a":[]}' },
    { flag: "-F", fields: ["a[b]=one", `a[b][]${reset}`], body: '{"a":{"b":[]}}' },
    { flag: "-F", fields: ["a[b][c]=one", `a[b][]${reset}`], body: '{"a":{"b":[]}}' },
    { flag: "-F", fields: ["a[]=one", `a[]${reset}`, `a[]${reset}`, "a[]=9223372036854775807"],
      body: '{"a":[9223372036854775807]}' },
    { flag: "-F", fields: ["rows[][name]=one", "rows[][values][]=old", `rows[][values][]${reset}`,
      "rows[][values][]=9007199254740993", "rows[][name]=two", "rows[][values][]=new"],
      body: '{"rows":[{"name":"one","values":[9007199254740993]},{"name":"two","values":["new"]}]}' },
  );
}

for (const { flag, fields, body } of fixtures) {
  test(`API array reset ${flag} ${fields.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const requests: { method: string; path: string; body: string }[] = [];
    let stdout = "";
    let stderr = "";
    const command = createGhCommand({ http: async request => {
      requests.push({ method: request.method, path: new URL(request.url).pathname,
        body: new TextDecoder().decode(request.body) });
      return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
    } });
    try {
      const result = await command.execute({
        command: "gh", args: ["api", "probe", ...fields.flatMap(field => [flag, field])],
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, body === null ? 1 : 0, stderr);
      assert.equal(stdout, body === null ? "" : "{}");
      // Safe Bash prefixes native diagnostics with the command name.
      assert.equal(stderr, body === null ? 'gh: expected map type under "a", got string\n' : "");
      assert.deepEqual(requests, body === null ? [] : [{ method: "POST", path: "/probe", body }]);
    } finally {
      await fs.destroy();
    }
  });
}
