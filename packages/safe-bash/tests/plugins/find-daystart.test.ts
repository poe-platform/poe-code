import assert from "node:assert/strict";
import test from "node:test";
import { setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find applies daystart only to later age predicates", async t => {
  t.mock.method(Date, "now", () => Date.UTC(2026, 5, 2, 12));
  const fs = await fixture({ a: "contents" });
  await setattrFusePath(fs, "/work/a", { mtimeNs: BigInt(Date.UTC(2026, 5, 1, 23)) * 1_000_000n });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("TZ=UTC find a ! -mtime 1 -daystart -mtime 1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "a\n");
});
