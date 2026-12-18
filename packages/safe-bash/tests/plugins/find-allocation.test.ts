import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints allocation independently of logical size", async t => {
  const fs = await fixture({ sparse: "", missing: "" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const attr = { ...entry.attr, size: 4096n, allocatedBytes: 1024n };
    if (new TextDecoder().decode(args[1]) === "missing") Reflect.deleteProperty(attr, "allocatedBytes");
    return { ...entry, attr };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find sparse -printf '%b %k %S %s %p\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "2 1 0.25 4096 sparse\n");
  assert.equal(result.stderr, "");
  const missing = await shell.exec("find missing -printf '%S'");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.ok(missing.stderr.includes("allocatedBytes unavailable"), missing.stderr);
});
