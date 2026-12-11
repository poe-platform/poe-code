import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { describe, test } from "node:test";

const selected = process.env.SAFE_BASH_TEST_OPTIONAL_BUILD;
if (selected !== undefined && selected !== "1") throw new Error("SAFE_BASH_TEST_OPTIONAL_BUILD must be 1 when supplied");

describe("compiled retained output descriptors", { skip: selected === undefined ? "Requires a current build and SAFE_BASH_TEST_OPTIONAL_BUILD=1" : false }, () => {
  test("renaming an open output preserves its file identity", async context => {
    const published = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const fs = createMemoryFuseFileSystem();
    const shell = new published.Shell({ fs: fs, env: { LC_ALL: "C" } }).use(published.agentCommands());
    context.after(() => shell.dispose());
    const source = `{ printf a; mv out moved; printf b; } >out; printf 'moved=<%s>;out=%s' "$(<moved)" "$(test -e out; printf '%s' $?)"`;
    const actual = await shell.exec(source);
    assert.equal(actual.exitCode, 0);
    assert.deepEqual(Buffer.from(actual.stdoutBytes), Buffer.from("moved=<ab>;out=1"));
    assert.deepEqual(Buffer.from(actual.stderrBytes), Buffer.alloc(0));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/moved")), Buffer.from("ab"));
    await assert.rejects(statFusePath(fs, "/out"), { code: "ENOENT" });
  });

  test("unavailable native creation refuses output without another writer", async context => {
    const published = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const backing = createMemoryFuseFileSystem();
    const fs = new Proxy(backing, { get(target, key) {
      if (key === "create") return undefined;
      if (key === "write" || key === "append" || key === "publish") return () => assert.fail("creation refusal cannot select another writer");
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const shell = new published.Shell({ fs }).use(published.agentCommands());
    context.after(() => shell.dispose());
    const actual = await shell.exec("printf ab >out");
    assert.equal(actual.exitCode, 1);
    assert.equal(actual.stdout, "");
    await assert.rejects(statFusePath(backing, "/out"), { code: "ENOENT" });
  });

  test("public redirections acquire existing and newly created native files", async context => {
    const published = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/existing", Uint8Array.of(9));
    const core = backing, existing = await core.lookup(core.root, new TextEncoder().encode("existing"));
    const opened: unknown[] = [], created: string[] = [];
    const fs = new Proxy(core, { get(target, key) {
      if (key === "open") return (...args: Parameters<typeof core.open>) => { opened.push(args[0]); return target.open(...args); };
      if (key === "create") return (...args: Parameters<NonNullable<typeof core.create>>) => { created.push(new TextDecoder().decode(args[1])); return target.create!(...args); };
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const shell = new published.Shell({ fs }).use(published.agentCommands());
    context.after(async () => { await shell.dispose(); await core.forget(existing.ino, 1); });
    const actual = await shell.exec("printf a >existing; printf b >created");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    assert.deepEqual(opened, [existing.ino]);
    assert.deepEqual(created, ["created"]);
    assert.deepEqual(await readFuseFile(backing, "/existing"), Uint8Array.of(97));
    assert.deepEqual(await readFuseFile(backing, "/created"), Uint8Array.of(98));
  });

  test("a rejected native open cannot fall back to another public writer", async context => {
    const published = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem, FsError } = await import("@poe-code/safe-fs");
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/out", Uint8Array.of(9));
    let opens = 0;
    const fs = new Proxy(backing, { get(target, key) {
      if (key === "open") return async () => { opens++; throw new FsError("ENOTSUP"); };
      if (key === "create" || key === "write" || key === "append" || key === "publish") return () => assert.fail("native open failure must not select a fallback");
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    } });
    const shell = new published.Shell({ fs }).use(published.agentCommands());
    context.after(() => shell.dispose());
    const actual = await shell.exec("printf a >out");
    assert.equal(actual.exitCode, 1);
    assert.equal(opens, 1);
    assert.deepEqual(actual.stdoutBytes, new Uint8Array());
    assert.deepEqual(await readFuseFile(backing, "/out"), Uint8Array.of(9));
  });

  for (const writer of ["printf b", "bash -c 'printf b'", "sh -c 'printf b'"]) test(`public counted output survives forwarding through ${writer}`, async context => {
    const published = await import("@poe-platform/safe-bash");
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const fs = createMemoryFuseFileSystem();
    const shell = new published.Shell({ fs: fs }).use(published.agentCommands());
    context.after(() => shell.dispose());
    const actual = await shell.exec(`printf a >out; ${writer} >>out; printf c`, { limits: { maxOutputBytes: 3 } });
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    assert.deepEqual(actual.stdoutBytes, Uint8Array.of(99));
    assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.of(97, 98));
  });
});
