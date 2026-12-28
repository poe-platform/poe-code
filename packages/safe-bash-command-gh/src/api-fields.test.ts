import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, type GhHttpRequest } from "./index.js";

async function run(fields: string[], flag: string) {
  const requests: GhHttpRequest[] = [];
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  let stderr = "";
  const command = createGhCommand({ http: async request => {
    requests.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode("{}") };
  } });
  try {
    const result = await command.execute({ command: "gh",
      args: ["api", "probe", ...fields.flatMap(field => [flag, field])],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr, requests };
  } finally {
    await fs.destroy();
  }
}

// Diagnostics follow cli/cli v2.67.0 pkg/cmd/api/fields.go.
for (const flag of ["-f", "-F"]) {
  for (const { fields, diagnostic } of [
    { fields: ["a=first", "a=second"], diagnostic: 'unexpected override existing field under "a"' },
    { fields: ["a[b]=first", "a[b]=second"], diagnostic: 'unexpected override existing field under "b"' },
    { fields: ["a=one", "a[b]=two"], diagnostic: 'expected map type under "a", got string' },
    { fields: ["a[b]=one", "a=two"], diagnostic: 'unexpected override existing field under "a"' },
    { fields: ["a=one", "a[]=two"], diagnostic: 'expected array type under "a", got string' },
    { fields: ["a[]=one", "a=two"], diagnostic: 'unexpected override existing field under "a"' },
    { fields: ["a[]=one", "a[b]=two"], diagnostic: 'expected map type under "a", got []interface {}' },
    { fields: ["a[b]=one", "a[]=two"], diagnostic: 'expected array type under "a", got map[string]interface {}' },
    { fields: ["a[b]=one", "a[b][c]=two"], diagnostic: 'expected map type under "b", got string' },
    { fields: ["a[b][c]=one", "a[b]=two"], diagnostic: 'unexpected override existing field under "b"' },
    { fields: ["a[b][]=one", "a[b][c]=two"], diagnostic: 'expected map type under "b", got []interface {}' },
    { fields: ["a[b][c]=one", "a[b][]=two"], diagnostic: 'expected array type under "b", got map[string]interface {}' },
    { fields: ["a[][b][]=one", "a[][b]=two"], diagnostic: 'unexpected override existing field under "b"' },
  ]) {
    test(`API rejects conflicting ${flag} fields ${fields.join(", ")} before transport`, async () => {
      const result = await run(fields, flag);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(diagnostic), result.stderr);
      assert.deepEqual(result.requests, []);
    });
  }

  test(`API preserves distinct ${flag} fields and repeated array appends`, async () => {
    const result = await run(["name=value", "a[b]=one", "a[c]=two", "labels[]=first", "labels[]=second",
      "a[values][]", "a[values][]=third", "a[values][]=fourth", "toString=data"], flag);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.requests.length, 1);
    assert.deepEqual(JSON.parse(new TextDecoder().decode(result.requests[0]!.body)), {
      name: "value", a: { b: "one", c: "two", values: ["third", "fourth"] },
      labels: ["first", "second"], toString: "data",
    });
  });
}

for (const value of ["null", "false", "0", ""]) {
  for (const key of ["a", "a[b]", "a[]"]) {
    test(`API rejects overwriting or extending typed ${JSON.stringify(value)} with ${key}`, async () => {
      const result = await run([`a=${value}`, `${key}=two`], "-F");
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /(?:unexpected override existing field|expected (?:map|array) type) under "a"/u);
      assert.deepEqual(result.requests, []);
    });
  }
}
