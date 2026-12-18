import assert from "node:assert/strict";
import test from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find compares access-versus-change age and validates before deletion", async t => {
  const fs = await fixture({ a: "contents" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, ctimeNs: 0n, atimeNs: 129_600_000_000_000n } };
  });
  t.mock.method(fs, "open", async () => assert.fail("unexpected file payload read"));
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find a -used +1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a\n");
  const invalid = await shell.exec("find a -delete -used ++1");
  assert.equal(invalid.exitCode, 2);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("invalid time"), invalid.stderr);
  assert.ok(await statFusePath(fs, "/work/a"));
});
