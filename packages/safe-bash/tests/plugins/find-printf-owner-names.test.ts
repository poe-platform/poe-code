import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints virtual owner names and numeric fallbacks", async t => {
  const fs = await fixture({ known: "", unknown: "" });
  await mkdirFusePath(fs, "/etc");
  await writeFuseFile(fs, "/etc/passwd", new TextEncoder().encode("alice:x:7:8::/:/bin/sh\n"));
  await writeFuseFile(fs, "/etc/group", new TextEncoder().encode("staff:x:8:\n"));
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const unknown = new TextDecoder().decode(args[1]) === "unknown";
    return { ...entry, attr: { ...entry.attr, uid: unknown ? 70 : 7, gid: unknown ? 80 : 8 } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find known unknown -printf '[%8u][%-8g] %U %G %f\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[   alice][staff   ] 7 8 known\n[      70][80      ] 70 80 unknown\n");
});
