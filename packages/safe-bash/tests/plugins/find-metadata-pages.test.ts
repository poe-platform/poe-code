import assert from "node:assert/strict";
import test from "node:test";
import { createFindDefinitions } from "../../src/commands/find.js";
import { fixture, run } from "../commands/helpers.js";

test("bundled find quits before requesting a later metadata page", async t => {
  const fs = await fixture({ a: "a", b: "b", c: "c" });
  Reflect.set(fs, "scanTree", undefined);
  const pages: string[][] = [];
  fs.statChildren = async (parent, names) => {
    pages.push(names.map(name => new TextDecoder().decode(name)));
    return Promise.all(names.map(async name => {
      const entry = await fs.lookup(parent, name);
      try { return { ...entry.attr }; }
      finally { await fs.forget(entry.ino, 1); }
    }));
  };
  t.after(() => fs.destroy());
  const result = await run("find", ["/work", "-mindepth", "1", "-size", "1c", "-print", "-quit"], {
    fs,
    commands: createFindDefinitions(async () => assert.fail("unexpected exec"), undefined, 1),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "/work/a\n");
  assert.deepEqual(pages, [["a"]]);
});
