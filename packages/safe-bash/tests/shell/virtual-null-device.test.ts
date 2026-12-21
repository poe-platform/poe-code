import { linkFusePath, mkdirFusePath, readFuseDirectory, readFuseFile, resolveFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

for (const [script, expected] of [
  ["head -c 4 /dev/zero | od -An -tx1", " 00 00 00 00\n"],
  ["head -c 8 /dev/urandom | wc -c", "8\n"],
  ["shuf --random-source=/dev/zero -i 1-3 | wc -l", "3\n"],
  ["head -c 8 /dev/random | wc -c", "8\n"],
  ["head -c 4 </dev/zero | od -An -tx1", " 00 00 00 00\n"],
] as const) test(`generated device input: ${script}`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs: fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`set -o pipefail; ${script}`);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, expected);
});
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { metadataCommands } from "../../src/commands/metadata/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { createDuCommand } from "../../src/commands/du/index.js";
import type { FuseStat, FuseFileSystem } from "../../src/contracts/index.js";
import { createMountFuseFileSystem, createReadOnlyFuseFileSystem } from "@poe-code/safe-fs/core";
import { predicateCommands } from "../../src/commands/predicates.js";
import { agentCommands } from "../../src/plugins/index.js";
import { collectBytes, FsError, toByteSource } from "../../src/contracts/index.js";
import { safeJsCommands } from "../../src/commands/safejs/index.js";
import { contractRuntime } from "../commands/safejs/helpers.js";
import { networkCommands } from "../../src/commands/network/index.js";


for (const operator of [">", ">>"]) test(`default device view preserves backend implicit-parent output: ${operator}`, async context => {
  const backing = createMemoryFuseFileSystem();
  let creates = 0;
  const core = backing;
  const fs = new Proxy(core, { get(target, key) {
    if (key === "lookup") return async (...args: Parameters<typeof core.lookup>) => {
      try { return await core.lookup(...args); }
      catch (error) {
        if (!(error instanceof FsError) || error.code !== "ENOENT" || !["missing", "deep"].includes(new TextDecoder().decode(args[1]))) throw error;
        return core.mkdir!(args[0], args[1], 0o755, args[2]);
      }
    };
    if (key === "create") return async (...args: Parameters<NonNullable<typeof core.create>>) => { creates++; return core.create!(...args); };
    if (key === "mkdir") return () => { assert.fail("Shell must delegate implicit parent creation to native lookup"); };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs }).use(standardCommands());
  context.after(() => shell.dispose());
  for (const text of ["first", "ok"]) {
    const result = await shell.exec(`printf ${text} ${operator} /missing/deep/file`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
  }
  assert.equal(creates, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/missing/deep/file")), operator === ">" ? "ok" : "firstok");
});

for (const deviceView of ["invalid", null, false, 0]) test(`invalid device view rejects before filesystem access: ${String(deviceView)}`, () => {
  const fs = new Proxy({} as FuseFileSystem, { get() { assert.fail("filesystem accessed before option validation"); } });
  assert.throws(() => new Shell({ fs, deviceView } as never), { message: "deviceView must be default or provided" });
});

for (const operator of [">", ">>", ">|"]) for (const override of [false, true]) test(`provided device view preserves supplied ordinary null through nested execution: ${operator}, override=${override}`, async context => {
  const initial = createMemoryFuseFileSystem();
  const fs = override ? createMemoryFuseFileSystem() : initial;
  await mkdirFusePath(fs, "/dev");
  await writeFuseFile(fs, "/dev/null", new TextEncoder().encode("provided"));
  await writeFuseFile(fs, "/job", new TextEncoder().encode(`cat /dev/null; printf changed ${operator}/dev/null`));
  const shell = new Shell({ fs: initial, deviceView: "provided" }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("(sh /job); cat /dev/null", override ? { fs: fs } : {});
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const content = operator === ">>" ? "providedchanged" : "changed";
  assert.equal(result.stdout, `provided${content}`);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dev/null")), content);
  if (override) await assert.rejects(statFusePath(initial, "/dev"), { code: "ENOENT" });
});

test("provided device view does not manufacture a missing null entry", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, deviceView: "provided" }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("test -e /dev/null");
  assert.equal(result.exitCode, 1);
  await assert.rejects(statFusePath(fs, "/dev/null"), { code: "ENOENT" });
});

test("provided null redirects preserve parent admission and ordinary file creation", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, deviceView: "provided" }).use(standardCommands());
  context.after(() => shell.dispose());
  const missing = await shell.exec("printf rejected >/dev/null");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stderr, "shell: line 1: /dev/null: No such file or directory\n");
  await mkdirFusePath(fs, "/dev");
  const created = await shell.exec("{ printf created; } >/dev/null; cat /dev/null");
  assert.equal(created.exitCode, 0, created.stderr);
  assert.equal(created.stdout, "created");
  assert.equal((await statFusePath(fs, "/dev/null")).type, "file");
});

test("provided device view retains canonical output accounting", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs, deviceView: "provided", limits: { maxOutputBytes: 4 } }).use(standardCommands());
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("printf overflow >/out"), { limit: "maxOutputBytes" });
  assert.deepEqual(await readFuseFile(fs, "/out"), new Uint8Array());
});

test("provided device view retains filesystem cancellation admission", async context => {
  const fs = createMemoryFuseFileSystem();
  const caller = new AbortController();
  let refusal: Promise<void> | undefined;
  const shell = new Shell({ fs: fs, deviceView: "provided" });
  context.after(() => shell.dispose());
  shell.register({ name: "cancel", async execute(command) {
    const core = command.fs;
    caller.abort(false);
    refusal = assert.rejects(writeFuseFile(core, "/forbidden", Uint8Array.of(1)), reason => reason === false);
    await refusal;
    return { exitCode: 0 };
  } });
  await assert.rejects(shell.exec("cancel", { signal: caller.signal }), reason => reason === false);
  assert.ok(refusal);
  await refusal;
  await assert.rejects(statFusePath(fs, "/forbidden"), { code: "ENOENT" });
});

function fixture(context: TestContext, fs = createMemoryFuseFileSystem()) {
  const shell = new Shell({ fs: fs }).use(standardCommands()).use(metadataCommands()).use(fileCommands());
  shell.register(createDuCommand());
  context.after(() => shell.dispose());
  return { shell, fs };
}

test("null device discards redirects and command writes without mutating historical backing rows", async context => {
  const { shell, fs } = fixture(context);
  await mkdirFusePath(fs, "/dev");
  await writeFuseFile(fs, "/dev/null", new TextEncoder().encode("historical diagnostics"));
  await writeFuseFile(fs, "/input", new TextEncoder().encode("payload"));
  const mutations: string[] = [];
  for (const method of ["write", "append", "create", "publish", "unlink", "rename"] as const) {
    const original = fs[method]!.bind(fs);
    context.mock.method(fs, method, (...args: unknown[]) => {
      mutations.push(`${method}:${String(args[0])}`);
      return Reflect.apply(original, fs, args);
    }, {});
  }
  const result = await shell.exec("missing700 2>/dev/null; printf discard >/dev/null; printf append >>/dev/null; cat /dev/null; printf tee | tee /dev/null; cp /input /dev/null; cp -f /input /dev/null; cat /dev/null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "tee");
  assert.equal(result.stderr, "");
  assert.deepEqual(mutations, []);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dev/null")), "historical diagnostics");
});

test("fresh null device exists through overrides, relative paths, aliases and nested commands", async context => {
  const { shell, fs } = fixture(context);
  const override = createMemoryFuseFileSystem();
  await mkdirFusePath(override, "/work");
  await symlinkFusePath(override, "/dev/null", "/alias");
  const result = await shell.exec("printf hidden >../dev/./null; printf alias >/alias; sh -c 'cat /dev/null; printf nested >/dev/null'; value=$(cat /alias); (cat /dev/null); printf '<%s>' \"$value\"", { fs: override, cwd: "/work" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "<>");
  assert.equal(result.stderr, "");
  await assert.rejects(statFusePath(override, "/dev/null"), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/dev"), { code: "ENOENT" });
});

test("null device has character metadata and is never classified as a regular file", async context => {
  const { shell } = fixture(context);
  const result = await shell.exec("test -c /dev/null && test ! -f /dev/null && test -r /dev/null && test -w /dev/null && test ! -x /dev/null && stat -c '%F|%A|%a|%f|%s' /dev/null; find /dev -type c; find /dev -type f; file -b /dev/null; file -b --mime-type /dev/null; ls -l /dev/null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith("character special file|crw-rw-rw-|666|21b6|0\n/dev/fd/0\n/dev/fd/1\n/dev/fd/2\n/dev/null\n/dev/random\n/dev/stderr\n/dev/stdin\n/dev/stdout\n/dev/urandom\n/dev/zero\ncharacter special\ninode/chardevice\n"), result.stdout);
  assert.ok(result.stdout.split("\n").some(line => line.startsWith("crw-rw-rw- ")), result.stdout);
});

test("null directory listings merge siblings without duplicates or backing allocation", async context => {
  const { shell, fs } = fixture(context);
  assert.equal((await shell.exec("ls /dev")).stdout, "fd\nnull\nrandom\nstderr\nstdin\nstdout\nurandom\nzero\n");
  await assert.rejects(statFusePath(fs, "/dev"), { code: "ENOENT" });
  await mkdirFusePath(fs, "/dev");
  await writeFuseFile(fs, "/dev/null", new Uint8Array([1]));
  await writeFuseFile(fs, "/dev/sibling", new Uint8Array([2]));
  assert.equal((await shell.exec("ls /dev")).stdout, "fd\nnull\nrandom\nsibling\nstderr\nstdin\nstdout\nurandom\nzero\n");
  assert.equal((await shell.exec("ls /")).stdout, "bin\ndev\nusr\n");
});

test("regular file copies, identity and capabilities survive the root device view", async context => {
  const { shell, fs } = fixture(context);
  await writeFuseFile(fs, "/input", new TextEncoder().encode("ordinary"));
  await linkFusePath(fs, "/input", "/alias");
  const identity = await resolveFusePath(fs, "/input");
  context.after(() => identity.forget());
  const before = identity.attr;
  shell.register({ name: "inspect-view", async execute(command) {
    const entry = await resolveFusePath(command.fs, "/input");
    const alias = await resolveFusePath(command.fs, "/alias");
    try { assert.equal(entry.ino, alias.ino); assert.equal(entry.attr.size, BigInt(before.size)); }
    finally { await entry.forget(); await alias.forget(); }
    return { exitCode: 0 };
  } });
  const result = await shell.exec("inspect-view && test /input -ef /alias && test -f /input && cp /input /copy && cat /copy");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ordinary");
  const after = await statFusePath(fs, "/input");
  const retained = await resolveFusePath(fs, "/input");
  try { assert.equal(await fs.sameInode!(identity.ino, retained.ino), true); }
  finally { await retained.forget(); }
  assert.equal(after.ino, before.ino);
  assert.equal(after.dev, before.dev);
  assert.equal(after.nlink, before.nlink);
});

test("directory commands classify existing device entries before mutation admission", async context => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/existing");
  await symlinkFusePath(backing, "/dev", "/device-directory");
  await symlinkFusePath(backing, "/dev/null", "/device-file");
  const shell = new Shell({ fs: (createReadOnlyFuseFileSystem(backing)) }).use(standardCommands());
  context.after(() => shell.dispose());
  for (const source of ["mkdir -p /dev", "mkdir -p /device-directory", "mkdir -p /existing"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, `${source}: ${result.stderr}`);
    assert.equal(result.stderr, "");
  }
  for (const [source, code] of [
    ["mkdir -p /dev/null", "EEXIST"], ["mkdir -p /device-file", "EEXIST"],
    ["rmdir /dev/null", "ENOTDIR"], ["rmdir /device-file", "ENOTDIR"],
    ["mkdir /new", "EROFS"], ["rmdir /existing", "EROFS"],
  ] as const) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1, source);
    assert.ok(result.stderr.includes(code), `${source}: ${result.stderr}`);
  }
  await assert.rejects(statFusePath(backing, "/dev"), { code: "ENOENT" });
  await assert.rejects(statFusePath(backing, "/new"), { code: "ENOENT" });
  assert.equal((await statFusePath(backing, "/existing")).type, "directory");
});

test("forced compression replacement admits the ordinary destination capability", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(agentCommands());
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new TextEncoder().encode("payload"));
  await writeFuseFile(fs, "/input.gz", new TextEncoder().encode("previous"));
  const result = await shell.exec("gzip -fk /input && zcat /input.gz");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "payload");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "payload");
});

for (const permissions of [true, false, undefined]) test(`path permission admission requires explicit true: ${String(permissions)}`, async context => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/tmp");
  await writeFuseFile(backing, "/tool", new TextEncoder().encode("printf executed"), { mode: 0o755 });
  const fs = new Proxy(backing, {
    get(target, property) {
      if (property === "access" && permissions !== true) return async (...args: Parameters<typeof target.access>) => { if (args[1] === 1) return target.access(...args); throw new FsError("ENOTSUP", { message: "execution permissions are not supported" }); };
      if (property === "create" && permissions !== true) return async () => { throw new FsError("ENOTSUP", { message: "creation permissions are not supported" }); };
      if (property === "getattr") return async (...args: Parameters<typeof target.getattr>) => ({ ...await target.getattr(...args), permissions });
      if (property === "lookup") return async (...args: Parameters<typeof target.lookup>) => { const entry = await target.lookup(...args); return { ...entry, attr: { ...entry.attr, permissions } }; };
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  const shell = new Shell({ fs, env: { PATH: "/" } }).use(standardCommands()).use(metadataCommands());
  context.after(() => shell.dispose());
  for (const source of ["tool", "/tool", "[[ -r /tool ]]", "mktemp /tmp/private.XXXXXX"]) {
    const result = await shell.exec(source);
    if (permissions === true) assert.equal(result.exitCode, 0, `${source}: ${result.stderr}`);
    else {
      assert.notEqual(result.exitCode, 0, source);
      assert.match(result.stderr, /permission|unsupported conditional profile/u, source);
      assert.equal(result.stdout, "");
    }
  }
  if (permissions !== true) assert.deepEqual(await readFuseDirectory(backing, "/tmp"), []);
});

for (const code of ["ENOTSUP", "EACCES"] as const) test(`patch conditional mutation preserves ordinary ${code} failures`, async context => {
  const backing = createMemoryFuseFileSystem();
  let writes = 0;
  const fs = new Proxy(backing, {
    get(target, property) {
      if (property === "publish") return async (_parent: unknown, name: Uint8Array) => { writes++; assert.equal(new TextDecoder().decode(name), "new"); throw new FsError(code); };
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  const shell = new Shell({ fs }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("apply_patch '*** Begin Patch\n*** Add File: new\n+created\n*** End Patch'");
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, `apply_patch: operation 1; prior changes may remain: ${code === "ENOTSUP" ? "operation not supported" : "permission denied"}: /new\n`);
  assert.equal(writes, 1);
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

test("patch admission preserves declared ordinary permission failures", async context => {
  const backing = createMemoryFuseFileSystem();
  let accesses = 0;
  const fs = new Proxy(backing, {
    get(target, property) {
      if (property === "access") return async (...args: Parameters<typeof target.access>) => { if (args[1] === 1) return target.access(...args); accesses++; throw new FsError("ENOTSUP"); };
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  const shell = new Shell({ fs }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("apply_patch '*** Begin Patch\n*** Add File: new\n+created\n*** End Patch'");
  assert.equal(result.exitCode, 1, result.stdout);
  assert.equal(result.stderr, "apply_patch: operation not supported: /\n");
  assert.equal(accesses, 1);
  assert.deepEqual(await readFuseDirectory(backing, "/"), []);
});

test("null writes stay available while ordinary paths retain backing read-only capabilities", async context => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", new TextEncoder().encode("retained"));
  const fs = createReadOnlyFuseFileSystem(backing);
  const shell = new Shell({ fs: fs }).use(standardCommands());
  context.after(() => shell.dispose());
  const discard = await shell.exec("printf discarded >/dev/null; cat /input; printf tee | tee -a /dev/null; cp /input /dev/null");
  assert.equal(discard.exitCode, 0, discard.stderr);
  assert.equal(discard.stdout, "retainedtee");
  assert.equal(discard.stderr, "");
  const denied = await shell.exec("printf changed >/input");
  assert.notEqual(denied.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input")), "retained");
  await assert.rejects(statFusePath(backing, "/dev"), { code: "ENOENT" });
});

for (const source of ["cat /input", "head /input", "cat < /input", "split /input /piece", "sort /input -o /sorted"]) {
  for (const retained of [false, true]) test(`ordinary read capability admission survives the mixed device view: ${source}, retained=${retained}`, async context => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", new TextEncoder().encode("b\na\n"));
    let retainedCalls = 0;
    const fs = new Proxy(backing, {
      get(target, property) {
        if (property === "open") return async (...args: Parameters<typeof target.open>) => {
          if (!retained) throw new FsError("ENOTSUP");
          retainedCalls++;
          return target.open(...args);
        };
        const member = Reflect.get(target, property);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const shell = new Shell({ fs }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    const supported = retained;
    assert.equal(result.exitCode, supported ? 0 : source.startsWith("sort") ? 2 : 1, result.stderr);
    if (!supported) {
      const command = source.split(" ")[0]!;
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /not supported|ENOTSUP/u, command);
      assert.equal(retainedCalls, 0);
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input"]);
    } else if (source.startsWith("split")) assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/pieceaa")), "b\na\n");
    else if (source.startsWith("sort")) assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/sorted")), "a\nb\n");
    else assert.equal(result.stdout, "b\na\n");
    const offset = retainedCalls;
    const bounded = await shell.exec("gzip -c /input");
    assert.equal(bounded.exitCode, retained ? 0 : 1, bounded.stderr);
    if (retained) {
      assert.equal(bounded.stderr, "");
      assert.deepEqual(gunzipSync(bounded.stdoutBytes), Buffer.from("b\na\n"));
    } else {
      assert.equal(bounded.stdout, "");
      assert.match(bounded.stderr, /not supported|ENOTSUP/u);
    }
    assert.equal(retainedCalls - offset, retained ? 1 : 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input")), "b\na\n");
  });
}

test("cross-mount moves preserve ordinary directory permissions and timestamps", async context => {
  const origin = createMemoryFuseFileSystem();
  const destination = createMemoryFuseFileSystem();
  await mkdirFusePath(origin, "/directory", { mode: 0o751 });
  await setattrFusePath(origin, "/directory", {atimeNs:BigInt(123000)*1000000n,mtimeNs:BigInt(456000)*1000000n});
  const shell = new Shell({ fs: (createMountFuseFileSystem([{path:'/',core:createMemoryFuseFileSystem(),readOnly:false},{path:"/origin",core:origin,readOnly:false},{path:"/destination",core:destination,readOnly:false}])) }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("mv /origin/directory /destination/directory");
  assert.equal(result.exitCode, 0, result.stderr);
  const stat = await statFusePath(destination, "/directory");
  assert.equal(stat.mode! & 0o7777, 0o751);
  assert.equal(stat.mtimeNs, 456000000000n);
  await assert.rejects(statFusePath(origin, "/directory"), { code: "ENOENT" });
});

for (const retainedRead of [true, false]) for (const source of ["diff /input /input", "gzip -c /input | gzip -d"]) {
  test(`named-file input preserves independent retained-reader admission: ${retainedRead}, ${source}`, async context => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", new TextEncoder().encode("payload"));
    let opened = 0;
    const fs = new Proxy(backing, {
      get(target, property) {
        if (property === "open") return async (...args: Parameters<typeof target.open>) => {
          if (!retainedRead) throw new FsError("ENOTSUP");
          opened++;
          return target.open(...args);
        };
        const member = Reflect.get(target, property);
        return typeof member === "function" ? member.bind(target) : member;
      },
    });
    const shell = new Shell({ fs }).use(agentCommands());
    context.after(() => shell.dispose());
    const result = await shell.exec(`set -o pipefail; ${source}`);
    if (retainedRead) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, source.startsWith("diff") ? "" : "payload");
      assert.equal(result.stderr, "");
      assert.ok(opened > 0);
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /not supported|ENOTSUP/u);
      assert.equal(result.stdout, "");
      assert.equal(opened, 0);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input")), "payload");
  });
}

for (const source of ["join /input /input", "html-to-markdown /input", "rg -F a /input", "node /input", "curl --data-binary @/input https://example.test/"]) {
  test(`native readers stay bounded through the device view: ${source}`, async context => {
    const backing = createMemoryFuseFileSystem();
    await writeFuseFile(backing, "/input", new TextEncoder().encode("a\nb\n"));
    let reads = 0;
    const fs = new Proxy(backing, { get(target, property) {
      if (property === "read") return async (...args: Parameters<typeof target.read>) => {
        assert.ok(Number.isSafeInteger(args[3]) && args[3] > 0 && args[3] <= 65536);
        reads++;
        return target.read(...args);
      };
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    } });
    const runtime = {
      ...contractRuntime(async value => { assert.ok(value.includes("\na\nb\n")); }),
      makeFsModule() { return { readFile() { assert.fail("the guest must not read files"); } }; },
    };
    const shell = new Shell({ fs }).use(agentCommands({
      tableText: { limits: { maxChunkBytes: 16 } }, htmlToMarkdown: { limits: { maxInputBytes: 16 } }, search: { maxFileBytes: 16 },
    })).use(safeJsCommands({ runtime, limits: { maxSourceBytes: 16 } })).use(networkCommands({
      limits: { maxUploadBytes: 16 }, authorize: () => true,
      async transport(request) {
        assert.equal(new TextDecoder().decode(await collectBytes(request.body!, { signal: request.signal, maxBytes: 16 })), "a\nb\n");
        return { status: 200, statusText: "OK", headers: [], body: toByteSource("accepted"), async dispose() {} };
      },
    }));
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(reads > 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(backing, "/input")), "a\nb\n");
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input"]);
  });
}

for (const retained of [false, true]) test(`diff uses retained native readers: supported=${retained}`, async context => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, "/input", new TextEncoder().encode("a\nb\n"));
  await writeFuseFile(backing, "/other", new TextEncoder().encode("a\nb\n"));
  let acquisitions = 0, closes = 0;
  const reads: number[] = [];
  const fs = new Proxy(backing, { get(target, property) {
    if (property === "open") return async (...args: Parameters<typeof target.open>) => {
      if (!retained) throw new FsError("ENOTSUP");
      acquisitions++;
      return target.open(...args);
    };
    if (property === "read") return async (...args: Parameters<typeof target.read>) => {
      reads.push(args[3]); assert.ok(args[3] > 0 && args[3] <= 16); return target.read(...args);
    };
    if (property === "release") return async (...args: Parameters<typeof target.release>) => { closes++; await target.release(...args); };
    const member = Reflect.get(target, property);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const shell = new Shell({ fs }).use(agentCommands({ diffPatch: { maxInputBytes: 16 } }));
  context.after(() => shell.dispose());
  const result = await shell.exec("diff /input /other");
  assert.equal(result.exitCode, retained ? 0 : 2, result.stderr);
  assert.equal(result.stdout, "");
  if (retained) assert.equal(result.stderr, ""); else assert.match(result.stderr, /not supported|ENOTSUP/u);
  assert.equal(acquisitions, retained ? 2 : 0);
  assert.equal(closes, acquisitions);
  assert.equal(reads.length, retained ? 2 : 0);
  for (const path of ["/input", "/other"]) assert.equal(new TextDecoder().decode(await readFuseFile(backing, path)), "a\nb\n");
});

test("reserved null replacement and descendants cannot bypass the Shell device view", async context => {
  const { shell, fs } = fixture(context);
  await mkdirFusePath(fs, "/dev");
  await writeFuseFile(fs, "/dev/null", new TextEncoder().encode("historical"));
  await writeFuseFile(fs, "/input", new TextEncoder().encode("ordinary"));
  for (const command of ["rm /dev/null", "mv /input /dev/null", "mv /dev/null /moved", "printf child >/dev/null/child", "rm -r /dev"]) {
    const result = await shell.exec(command);
    assert.notEqual(result.exitCode, 0, command);
    assert.equal((await shell.exec("cat /dev/null")).stdout, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dev/null")), "historical");
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input")), "ordinary");
});

test("null-device traversal is rejected before lexical normalization can publish another path", async context => {
  const { shell, fs } = fixture(context);
  await writeFuseFile(fs, "/input", new TextEncoder().encode("ordinary"));
  await symlinkFusePath(fs, "/dev/null", "/alias");
  for (const path of ["/dev/null/../../escaped", "/alias/../escaped"]) {
    for (const command of [`printf leaked >${path}`, `cp /input ${path}`, `printf leaked | tee ${path}`]) {
      const result = await shell.exec(command);
      assert.notEqual(result.exitCode, 0, command);
      assert.ok(result.stderr.includes("Not a directory") || result.stderr.includes("ENOTDIR"), result.stderr);
      await assert.rejects(statFusePath(fs, "/escaped"), { code: "ENOENT" });
    }
  }
  const read = await shell.exec("cat /alias/../input");
  assert.notEqual(read.exitCode, 0);
  assert.equal(read.stdout, "");
  const predicate = await shell.exec("test -d /dev/null/..");
  assert.equal(predicate.exitCode, 1);
});

test("command-family filesystem operands retain device traversal before reads", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("0\n"));
  await symlinkFusePath(fs, "/dev/null", "/alias");
  const shell = new Shell({ fs: fs }).use(agentCommands());
  context.after(() => shell.dispose());
  for (const path of ["/dev/null/../../input", "/alias/../input"]) {
    for (const source of [`file ${path}`, `du ${path}`, `tree ${path}`, `jq . ${path}`, `yq . ${path}`, `od ${path}`, `nl ${path}`, `join ${path} /input`, `date -r ${path}`, `diff ${path} /input`]) {
      const result = await shell.exec(source);
      assert.notEqual(result.exitCode, 0, source);
    }
  }
  for (const source of ["cat /dev/null/", "cat /alias/.", "cat </dev/null/", "cd /alias/..", "[[ -d /alias/.. ]]"]) {
    assert.notEqual((await shell.exec(source)).exitCode, 0, source);
  }
  await writeFuseFile(fs, "/empty.tar", new Uint8Array(1024));
  assert.notEqual((await shell.exec("tar -xf /empty.tar -C /alias/..")).exitCode, 0);
});

test("virtual directory entries count toward command listing admission", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs: fs }).use(standardCommands({ maxDirectoryEntries: 0 }));
  context.after(() => shell.dispose());
  for (const source of ["ls /", "ls /dev", "find /dev"]) {
    const result = await shell.exec(source);
    assert.notEqual(result.exitCode, 0, source);
    assert.match(result.stderr, /limit|EFBIG/u);
  }
  await assert.rejects(statFusePath(fs, "/dev"), { code: "ENOENT" });
});

test("copying from null creates an ordinary empty destination", async context => {
  const { shell, fs } = fixture(context);
  const result = await shell.exec("cp /dev/null /empty && test -f /empty && test ! -s /empty && cat /empty");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/empty"), new Uint8Array());
  await assert.rejects(statFusePath(fs, "/dev"), { code: "ENOENT" });
});

test("streaming redirect to null cooperatively cancels and retires its producer", { timeout: 3000 }, async context => {
  const { shell, fs } = fixture(context);
  const controller = new AbortController();
  const reason = new Error("cancel null stream");
  let pulls = 0;
  let retired = false;
  const pending = shell.exec("cat >/dev/null", {
    signal: controller.signal,
    stdin: { async *[Symbol.asyncIterator]() {
      const chunk = new Uint8Array(65536);
      try { for (;;) { pulls++; yield chunk; } }
      finally { retired = true; }
    } },
  });
  const rejected = assert.rejects(pending, error => error === reason);
  const timer = setTimeout(() => controller.abort(reason), 0);
  try { await rejected; } finally { clearTimeout(timer); }
  assert.ok(pulls > 0);
  assert.equal(retired, true);
  await assert.rejects(statFusePath(fs, "/dev"), { code: "ENOENT" });
});

for (const failure of [undefined, null, false, 0, ""]) {
  test(`null streaming retains original ${typeof failure} producer failure`, async context => {
    const { shell, fs } = fixture(context);
    const seen: unknown[] = [];
    const result = await shell.exec("cat >/dev/null", {
      onInternalError(error) { seen.push(error); },
      stdin: { async *[Symbol.asyncIterator]() { yield new Uint8Array([1]); throw failure; } },
    });
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(seen, [failure]);
    await assert.rejects(statFusePath(fs, "/dev"), { code: "ENOENT" });
  });
}

test("character metadata consumers work independently of device path routing", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/special", new Uint8Array());
  const entry = await resolveFusePath(fs, "/special");
  const character: FuseStat = { ...entry.attr, type: "character", mode: 0o20666, size: 0n, allocatedBytes: 0n };
  const core = fs;
  const getattr = core.getattr.bind(core), lookup = core.lookup.bind(core);
  context.mock.method(core, "getattr", async (...args: Parameters<typeof core.getattr>) => args[0] === entry.ino ? character : getattr(...args));
  context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
    const found = await lookup(...args); return found.ino === entry.ino ? { ...found, attr: character } : found;
  });
  const native = new Proxy(core, { get(target, key) { const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } });
  const shell = new Shell({ fs: native }).use(standardCommands()).use(metadataCommands()).use(fileCommands());
  shell.register(createDuCommand());
  context.after(() => shell.dispose());
  context.after(() => entry.forget());
  const result = await shell.exec("test -c /special && test ! -f /special && [[ -c /special && ! -f /special ]] && stat -c '%F|%A|%s' /special; find /special -type c; file -b /special; file -b --mime-type /special; du -b /special; ls -l /special");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.startsWith("character special file|crw-rw-rw-|0\n/special\ncharacter special\ninode/chardevice\n0\t/special\n"), result.stdout);
  assert.ok(result.stdout.split("\n").some(line => line.startsWith("crw-rw-rw- ")), result.stdout);
});

test("device identity cannot alias an ordinary file with matching inode numbers", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/ordinary", new Uint8Array());
  await writeFuseFile(fs, "/special", new Uint8Array());
  const ordinary = await statFusePath(fs, "/ordinary");
  const core = fs, lookup = core.lookup.bind(core);
  context.mock.method(core, "lookup", async (...args: Parameters<typeof core.lookup>) => {
    const entry = await lookup(...args);
    return new TextDecoder().decode(args[1]) === "special" ? { ...entry, attr: { ...ordinary, type: "character", mode: 0o20666 } } : entry;
  });
  const result = await predicateCommands()[0]!.execute({
    command: "test", args: ["/special", "-ef", "/ordinary"], fs: fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write() {} }, stderr: { async write() { assert.fail("unexpected predicate diagnostic"); } },
  });
  assert.equal(result.exitCode, 1);
});

for (const [script, expected] of [
  ["for x in a b; do printf %s \"$x\"; done >/dev/null", "ab"],
  ["for x in a b; do printf %s \"$x\" >/dev/null; done", "b"],
  ["while read x; do printf %s \"$x\"; done </dev/null >/copy", "provided\n"],
] as const) test(`provided null remains an ordinary file in loops: ${script}`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/dev");
  await writeFuseFile(fs, "/dev/null", new TextEncoder().encode("provided\n"));
  const shell = new Shell({ fs: fs, deviceView: "provided" }).use(standardCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(script);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/dev/null")), expected);
  if (script.includes("/copy")) assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/copy")), "provided");
});
