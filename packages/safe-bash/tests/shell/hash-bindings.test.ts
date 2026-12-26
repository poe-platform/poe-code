import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { standardCommands } from "../../src/commands/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const middleware of [false, true]) {
  test(`explicit hash bindings invoke virtual executables, middleware=${middleware}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    if (middleware) shell.use((_command, next) => next());
    context.after(() => shell.dispose());

    const result = await shell.exec("hash -r; hash -p /bin/echo x; x hello; printf 'status=%s\\n' \"$?\"; hash -t x; hash -p /usr/bin/echo y; hash -d x; hash -t x 2>/dev/null; echo deleted=$?; y retained; hash -t y");
    assert.equal(result.stdout, "hello\nstatus=0\n/bin/echo\ndeleted=1\nretained\n/usr/bin/echo\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`ordinary registered commands populate the hash table, middleware=${middleware}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATH: "/usr/bin:/bin" } }).use(standardCommands());
    if (middleware) shell.use((_command, next) => next());
    context.after(() => shell.dispose());

    const result = await shell.exec("hash -r; cat /dev/null; hash -t cat; cat /dev/null; hash; hash -d cat; hash -t cat 2>/dev/null; echo deleted=$?; hash");
    assert.equal(result.stdout, "/usr/bin/cat\nhits\tcommand\n   2\t/usr/bin/cat\ndeleted=1\nhash: hash table empty\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`hash bindings override registered commands and preserve builtin precedence, middleware=${middleware}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/replacement", new TextEncoder().encode("echo replacement:$1"), { mode: 0o755 });
    const shell = new Shell({ fs }).use(standardCommands());
    if (middleware) shell.use((_command, next) => next());
    context.after(() => shell.dispose());

    const result = await shell.exec("hash -p /replacement cat echo; cat arg; echo builtin; hash -p /bin/echo cat; cat virtual; hash -d cat; cat /dev/null; hash -t cat; hash -t echo");
    assert.equal(result.stdout, "replacement:arg\nbuiltin\nvirtual\n/bin/cat\n/replacement\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`hash bypasses and stale bindings apply to registered commands, middleware=${middleware}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(standardCommands());
    if (middleware) shell.use((_command, next) => next());
    context.after(() => shell.dispose());

    const result = await shell.exec(`
      hash -p /bin/echo cat
      command cat bound
      command -p cat /dev/null
      set +h; cat /dev/null; set -h
      hash -t cat
      hash -p /missing cat
      cat /dev/null 2>/dev/null; echo missing=$?
      shopt -s checkhash
      cat /dev/null; hash -t cat
      hash -r; set +h; cat /dev/null; set -h; hash
    `);
    assert.equal(result.stdout, "bound\n/bin/echo\nmissing=127\n/bin/cat\nhash: hash table empty\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`PATH lookup selects and caches scripts before bundled commands, middleware=${middleware}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/cat", new TextEncoder().encode("echo script:$1"), { mode: 0o755 });
    const shell = new Shell({ fs, env: { PATH: "/:/bin" } }).use(standardCommands());
    if (middleware) shell.use((_command, next) => next());
    context.after(() => shell.dispose());

    const result = await shell.exec("cat first; cat second; hash -t cat; hash -d cat; hash; /bin/cat /dev/null; hash; set +h; cat third");
    assert.equal(result.stdout, "script:first\nscript:second\n/cat\nhash: hash table empty\nhash: hash table empty\nscript:third\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });

  test(`custom commands stay direct until explicitly hashed, middleware=${middleware}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATH: "/missing" } }).use(standardCommands());
    if (middleware) shell.use((_command, next) => next());
    context.after(() => shell.dispose());
    let calls = 0;
    shell.register({ name: "probe", execute(invocation) {
      assert.notEqual(Reflect.get(invocation, "externalInvocation"), true);
      calls++;
      return { exitCode: 7 };
    } });
    const direct = await shell.exec("probe", { limits: { maxPathComponents: 0, maxExpansionBytes: 5, maxFileSystemOperations: 0 } });
    assert.deepEqual([direct.exitCode, direct.stdout, direct.stderr], [7, "", ""]);
    const hashed = await shell.exec("hash -p /bin/echo probe; probe bound");
    assert.deepEqual([hashed.exitCode, hashed.stdout, hashed.stderr], [0, "bound\n", ""]);
    assert.equal(calls, 1);
  });
}
