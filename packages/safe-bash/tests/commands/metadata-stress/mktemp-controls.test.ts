import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, type FuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { FsError } from "../../../src/contracts/index.js";

import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { run, snapshot } from "./helpers.js";

test("mktemp template grammar and quiet diagnostics: 24 controls", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const templates = ["X", "XX", "XXX", "XXXX", "start.XXXX", "start.XXX.ext", "prefixXXXmoreXXXtail", "XXXX.XX", "XXX/foo", "folder/file.XXX", "./file.XXX", "--suffix=X"];
  for (const template of templates) for (const quiet of [false, true]) {
    const args = [...quiet ? ["-q"] : [], "-u", "--", template];
    const actual = await run("mktemp", args, fs);
    const valid = !["X", "XX", "XXXX.XX", "XXX/foo", "--suffix=X"].includes(template);
    assert.equal(actual.exitCode, valid ? 0 : 1, JSON.stringify({ args, actual: actual.stderr }));
    assert.equal(Boolean(actual.stderr), !valid, JSON.stringify(args));
    if (actual.exitCode === 0) {
      assert.equal(actual.stdout.at(-1), 10);
      assert.ok(actual.stdout.length > 3);
    }
  }
  assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
});

test("mktemp 64 concurrent creations reserve distinct names with virtual umasks", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const results = await Promise.all(Array.from({ length: 64 }, async (_unused, index) => {
    const directory = index % 2 === 0;
    const umask = index % 4 === 0 ? 0o200 : 0o022;
    const result = await run("mktemp", [...directory ? ["-d"] : [], "--suffix=.data", "slot.XXXXXX"], fs, { umask });
    assert.equal(result.exitCode, 0, result.stderr);
    const name = result.stdout.toString().trimEnd();
    assert.match(name, /^slot\.[a-zA-Z0-9]{6}\.data$/u);
    const stat = await statFusePath(fs, `/work/${name}`);
    assert.equal(stat.mode! & 0o777, (directory ? 0o700 : 0o600) & ~umask);
    assert.equal(stat.type, directory ? "directory" : "file");
    if (directory) assert.deepEqual(await readFuseDirectory(fs, `/work/${name}`), []);
    else assert.deepEqual(await readFuseFile(fs, `/work/${name}`), new Uint8Array());
    return name;
  }));
  assert.equal(new Set(results).size, 64);
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => Buffer.from(entry.name).toString()).sort(), results.sort());
});

test("mktemp uses unbiased Web Crypto with no native/host filesystem fallback", async context => {
  const syntaxes = await Promise.all(["safe-bash-command-mktemp/src/command.ts", "safe-bash-metadata-engine/src/random.ts"].map(async filename => {
    const source = await readFile(new URL(`../../../../${filename}`, import.meta.url), "utf8");
    return ts.createSourceFile(filename, source, ts.ScriptTarget.Latest, true);
  }));
  const imports: string[] = [];
  const calls: string[] = [];
  const alphabetIndices: ts.Expression[] = [];
  function inspect(node: ts.Node): void {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expression = node.expression;
      const regexExec = ts.isPropertyAccessExpression(expression) && ts.isRegularExpressionLiteral(expression.expression) && expression.name.text === "exec";
      if (!regexExec) calls.push(expression.getText());
    }
    if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "alphabet") alphabetIndices.push(node.argumentExpression);
    ts.forEachChild(node, inspect);
  }
  for (const syntax of syntaxes) inspect(syntax);
  assert.ok(imports.includes("safe-bash-metadata-engine/random"));
  assert.ok(calls.includes("globalThis.crypto.getRandomValues"));
  assert.ok(!calls.some(call => ["random", "eval", "Function", "exec", "execSync", "execFile", "execFileSync", "spawn", "spawnSync", "fork", "require", "createRequire", "getBuiltinModule"].includes(call.split(".").at(-1)!)));
  assert.ok(!imports.some(specifier => specifier.startsWith("node:") || specifier.includes("child_process") || ["fs", "fs/promises", "crypto"].includes(specifier)));
  assert.equal(alphabetIndices.length, 1);
  const index = alphabetIndices[0]!;
  assert.ok(ts.isCallExpression(index));
  assert.equal(index.expression.getText(), "randomInteger");
  assert.deepEqual(index.arguments.map(argument => argument.getText()), ["alphabet.length"]);

  const samples = [4294967295, 4294967292, 62, 25, 26, 51, 52, 61];
  const crypto = globalThis.crypto;
  context.mock.method(crypto, "getRandomValues", function(this: unknown, bytes: Uint32Array) {
    assert.equal(this, crypto);
    assert.ok(bytes instanceof Uint32Array);
    assert.equal(bytes.length, 1);
    assert.ok(samples.length > 0);
    bytes[0] = samples.shift()!;
    return bytes;
  });
  context.mock.method(Math, "random", () => assert.fail("insecure entropy fallback"));
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const result = await run("mktemp", ["private.XXXXXX"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout.toString(), "private.azAZ09\n");
  assert.equal(samples.length, 0);
  assert.equal((await statFusePath(fs, "/work/private.azAZ09")).mode! & 0o777, 0o600);
  assert.deepEqual(await readFuseFile(fs, "/work/private.azAZ09"), new Uint8Array());
});

test("mktemp directory collision retries never delete competing entries", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  const paths: string[] = [];
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "mkdir") return async (...args: Parameters<NonNullable<FuseFileSystem["mkdir"]>>) => {
      const path = `${new TextDecoder().decode((await target.getpath!(args[0])).bytes()).replace(/\/$/u, "")}/${new TextDecoder().decode(args[1])}`;
      assert.equal(args[2], 0o700);
      paths.push(path);
      if (paths.length < 3) {
        await mkdirFusePath(backing, path);
        await writeFuseFile(backing, `${path}/competitor`, Uint8Array.of(paths.length));
        throw new FsError("EEXIST", { path });
      }
      return target.mkdir!(...args);
    };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await run("mktemp", ["-d", "private.XXXXXX"], fs, { limits: { maxAttempts: 3 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(paths.length, 3);
  for (const [index, path] of paths.slice(0, 2).entries()) assert.deepEqual(await readFuseFile(backing, `${path}/competitor`), Uint8Array.of(index + 1));
  assert.deepEqual(await readFuseDirectory(backing, paths[2]!), []);
  assert.equal((await statFusePath(backing, paths[2]!)).mode! & 0o777, 0o700);
  assert.equal((await readFuseDirectory(backing, "/work")).length, 3);
});

test("mktemp post-create cancellation leaves one entry, never unsafe cleanup or retries", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { message: "caller cancelled after creation" });
  let writes = 0;
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => {
      const options = args[2];
      assert.equal(options?.signal, controller.signal);
      writes++;
      const entry = await target.create!(...args);
      controller.abort(reason);
      return entry;
    };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  await assert.rejects(run("mktemp", ["-q", "private.XXXXXX"], fs, {}, { signal: controller.signal }), error => error === reason);
  assert.equal(writes, 1);
  const entries = await readFuseDirectory(backing, "/work");
  assert.equal(entries.length, 1);
  const path = `/work/${Buffer.from(entries[0]!.name).toString()}`;
  assert.equal((await statFusePath(backing, path)).mode! & 0o777, 0o600);
  assert.deepEqual(await readFuseFile(backing, path), new Uint8Array());
});

test("mktemp exclusive file creation cannot follow a competing symlink", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await writeFuseFile(backing, "/work/sentinel", Uint8Array.of(0, 255, 77), { mode: 0o640 });
  let competitor: string | undefined;
  const fs: FuseFileSystem = new Proxy(backing, { get(target, property) {
    if (property === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => {
      const path = `${new TextDecoder().decode((await target.getpath!(args[0])).bytes()).replace(/\/$/u, "")}/${new TextDecoder().decode(args[1])}`;
      const options = args[2];
      assert.equal(options?.flag, "wx");
      if (competitor === undefined) {
        competitor = path;
        await symlinkFusePath(backing, "sentinel", path);
      }
      return target.create!(...args);
    };
    const member: unknown = Reflect.get(target, property, target);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const result = await run("mktemp", ["private.XXXXXX"], fs, { limits: { maxAttempts: 2 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(competitor);
  assert.equal(await readlinkFusePath(backing, competitor), "sentinel");
  assert.deepEqual(await readFuseFile(backing, "/work/sentinel"), Uint8Array.of(0, 255, 77));
  assert.equal((await statFusePath(backing, "/work/sentinel")).mode! & 0o777, 0o640);
  const created = `/work/${result.stdout.toString().trimEnd()}`;
  assert.notEqual(created, competitor);
  assert.deepEqual(await readFuseFile(backing, created), new Uint8Array());
  assert.equal((await readFuseDirectory(backing, "/work")).length, 3);
});

test("mktemp byte-length and absent VFS TMPDIR failures leave the namespace untouched", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const before = await snapshot(fs);
  for (const args of [[`${"é".repeat(127)}XXX`], ["--suffix=/bad", "file.XXXX"], ["-p", "/absent", "file.XXXX"], []]) {
    const result = await run("mktemp", args, fs, {}, { env: { TMPDIR: "/not-a-host-directory" } });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout.length, 0);
    assert.deepEqual(await snapshot(fs), before);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => Buffer.from(entry.name).toString()), ["work"]);
  }
});
