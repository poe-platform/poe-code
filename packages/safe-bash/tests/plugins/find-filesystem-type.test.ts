import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find selects, prints, and prunes exposed filesystem types", async t => {
  const fs = await fixture({ a: "local", "remote/b": "remote" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const name = new TextDecoder().decode(args[1]);
    return { ...entry, attr: { ...entry.attr, filesystemType: name === "remote" || name === "b" ? "remote-store" : "memory" } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find . -fstype remote-store -prune -o -printf '%p:%F\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, ".:memory\n./a:memory\n");
  const remote = await shell.exec("find remote/b -fstype remote-store -printf '%F'");
  assert.equal(remote.exitCode, 0, remote.stderr);
  assert.equal(remote.stdout, "remote-store");
});

test("bundled find diagnoses unavailable filesystem type", async t => {
  const fs = await fixture({ a: "local" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, filesystemType: undefined } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find a -fstype memory");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes("filesystem type unavailable"), result.stderr);
});
