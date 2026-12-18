import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFindDefinitions } from "../../src/commands/find.js";
import { fixture, run } from "../commands/helpers.js";

test("bundled find resolves virtual account names before running actions", async t => {
  const fs = await fixture({ a: "keep", output: "keep output" });
  t.after(() => fs.destroy());
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", Buffer.from("alice:x:7:8::/:/bin/sh\n7:x:9:10::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", Buffer.from("staff:x:8:\n"));
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, uid: 7, gid: 8 } };
  });
  const commands = createFindDefinitions(async () => assert.fail("unexpected exec"));
  const selected = await run("find", ["/work/a", "-user", "alice", "-group", "staff"], { fs, commands });
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stdout, "/work/a\n");
  assert.equal(selected.stderr, "");
  const numericName = await run("find", ["/work/a", "-user", "7"], { fs, commands });
  assert.equal(numericName.exitCode, 0, numericName.stderr);
  assert.equal(numericName.stdout, "");
  const invalid = await run("find", ["/work/a", "-delete", "-fprint", "/work/output", "-group", "missing"], { fs, commands });
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("-group"), invalid.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/a")), "keep");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/output")), "keep output");
});
