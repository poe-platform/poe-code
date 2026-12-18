import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const depth of [0, 16, 64]) test(`trailing slash reuses directory types at depth ${depth}`, async context => {
  const cwd = "/d".repeat(depth) || "/";
  const { fs, shell } = setup({ cwd });
  if (depth) await mkdirFusePath(fs, cwd, { recursive: true });
  const names = Array.from({ length: 128 }, (_, index) => `job${index}`).sort();
  for (const name of names) await mkdirFusePath(fs, `${cwd}/${name}`);
  const lookup = context.mock.method(fs, "lookup");
  const forget = context.mock.method(fs, "forget");
  try {
    const lookups: number[] = [];
    for (const suffix of ["", "/"]) {
      const before = lookup.mock.callCount();
      const result = await shell.exec(`shopt -s nullglob; args job*${suffix}`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), names.map(name => name + suffix));
      lookups.push(lookup.mock.callCount() - before);
    }
    context.diagnostic(`lookup counts: job*=${lookups[0]}, job*/=${lookups[1]}`);
    assert.equal(lookups[1], lookups[0], "trailing slash must not add per-result lookups");
  } finally { await shell.dispose(); }
  assert.equal(forget.mock.calls.reduce((count, call) => count + call.arguments[1], 0), lookup.mock.callCount());
});

test("trailing slash verifies symlink targets and literal suffixes", async () => {
  const { fs, shell } = setup({ cwd: "/work" });
  await mkdirFusePath(fs, "/work/jobdir/child", { recursive: true });
  await writeFuseFile(fs, "/work/jobfile", new Uint8Array());
  await writeFuseFile(fs, "/work/jobdir/file", new Uint8Array());
  await symlinkFusePath(fs, "jobdir", "/work/joblink");
  await symlinkFusePath(fs, "jobfile", "/work/jobfilelink");
  await symlinkFusePath(fs, "missing", "/work/jobbroken");
  await symlinkFusePath(fs, "jobloop", "/work/jobloop");
  try {
    for (const [pattern, expected] of [
      ["job*/", ["jobdir/", "joblink/"]],
      ["/work/job*/", ["/work/jobdir/", "/work/joblink/"]],
      ["job*/*/", ["jobdir/child/", "joblink/child/"]],
      ["job*/child/", ["jobdir/child/", "joblink/child/"]],
      ["job*/file/", []],
      ["job*/missing/", []],
      ["job*/missing", []],
      ["job*/missing*", []],
    ] as const) {
      const result = await shell.exec(`shopt -s nullglob; args ${pattern}`);
      assert.equal(result.exitCode, 0, pattern);
      assert.equal(result.stderr, "", pattern);
      assert.deepEqual(JSON.parse(result.stdout), expected, pattern);
    }
  } finally { await shell.dispose(); }
});
