import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find lists metadata to stdout and virtual files", async t => {
  const fs = await fixture({ a: "hello", empty: "sentinel" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, allocatedBytes: 512n } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find /work/a -ls -fls /work/listing");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("-rw-rw-rw-"), result.stdout);
  assert.ok(result.stdout.endsWith(" /work/a\n"), result.stdout);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/work/listing")), result.stdout);
  const empty = await shell.exec("find /work/a -false -fls /work/empty");
  assert.equal(empty.exitCode, 0, empty.stderr);
  assert.equal(empty.stdout, "");
  assert.equal((await readFuseFile(fs, "/work/empty")).length, 0);
});
