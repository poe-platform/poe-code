import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find selects orphan owners and groups from virtual accounts", async t => {
  const fs = await fixture({ known: "", orphan: "" });
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:7:8::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("staff:x:8:\n"));
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const known = new TextDecoder().decode(args[1]) === "known";
    return { ...entry, attr: { ...entry.attr, uid: known ? 7 : 9, gid: known ? 8 : 10 } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  for (const predicate of ["-nouser", "-nogroup", "-nouser -nogroup"]) {
    const result = await shell.exec(`find known orphan ${predicate}`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "orphan\n");
  }
  const known = await shell.exec("find known orphan ! -nouser ! -nogroup");
  assert.equal(known.exitCode, 0, known.stderr);
  assert.equal(known.stdout, "known\n");
});
