import assert from "node:assert/strict";
import test from "node:test";
import { createFindDefinitions } from "../../src/commands/find.js";
import { fixture, run } from "../commands/helpers.js";

test("bundled find selects distinct numeric uid and gid metadata", async t => {
  const fs = await fixture({ a: "contents" });
  t.after(() => fs.destroy());
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, uid: 7, gid: 8 } };
  });
  t.mock.method(fs, "open", async () => assert.fail("unexpected file payload read"));
  const commands = createFindDefinitions(async () => assert.fail("unexpected exec"));
  const result = await run("find", ["/work/a", "-uid", "7", "-gid", "+7"], { fs, commands });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/work/a\n");
  const invalid = await run("find", ["/work/a", "-print", "-uid", "++7"], { fs, commands });
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("invalid"), invalid.stderr);
});
