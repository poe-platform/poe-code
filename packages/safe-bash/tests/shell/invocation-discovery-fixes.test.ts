import { mkdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CommandRegistry, FsError, pipeBytes } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { discoveryFixCases, discoveryFixFiles, discoveryFixFileText } from "./invocation-discovery-fixes-cases.js";

const quote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`;
interface NativeRow {
  name: string;
  mode: "bash" | "sh";
  cwd: string;
  source: string;
  result: { stdoutHex: string; stderrHex: string; status: number };
}
const profile = JSON.parse(readFileSync(new URL("./invocation-discovery-fixes-native.json", import.meta.url), "utf8")) as { name: string; observations: NativeRow[] };
for (const row of profile.observations) test(`${profile.name}/${row.mode}/${row.name}`, async () => {
  assert.equal(row.source, discoveryFixCases.find(fixture => fixture.name === row.name)?.source);
  const fs = createMemoryFuseFileSystem();
  for (const file of discoveryFixFiles) {
    const path = `${row.cwd}/${file}`;
    await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")), { recursive: true });
    await writeFuseFile(fs, path, Buffer.from(discoveryFixFileText), { mode: 0o755 });
  }
  await symlinkFusePath(fs, "closuretool", `${row.cwd}/tools/linktool`);
  const forbidden = new Set(["read", "write", "append", "create", "createAnonymous", "publish", "mkdir", "unlink", "rmdir", "rename", "symlink", "link", "setattr"]);
  const guarded = new Proxy(fs, { get(target, key) {
    if (forbidden.has(String(key))) return () => { assert.fail(`discovery must not perform ${String(key)}`); };
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs: guarded, cwd: row.cwd, env: { PATH: "", LC_ALL: "C", LANG: "C", HOME: row.cwd, TZ: "UTC" } });
  const result = await shell.exec(row.mode === "bash" ? row.source : `sh -c ${quote(row.source)} shell`);
  assert.deepEqual({ stdoutHex: Buffer.from(result.stdoutBytes).toString("hex"), stderrHex: Buffer.from(result.stderrBytes).toString("hex"), status: result.exitCode }, row.result);
});

test("verbose discovery retains dispatch labels while type -t uses Bash kinds", async () => {
  const commands = new CommandRegistry([{ name: "custom", execute: () => ({ exitCode: 31 }) }]);
  const result = await new Shell({ fs: (createMemoryFuseFileSystem()), commands }).exec("PATH=; command -V true custom bash sh; type -t true custom bash sh");
  assert.equal(result.stdout, "true is a shell builtin\ncustom is a registered command\nbash is a virtual shell interpreter\nsh is a virtual shell interpreter\nbuiltin\nfile\nfile\nfile\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("portable command lookup never supplies host tools", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  for (const source of ["command -p true", "command -Vp true", "command -pV true"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, source === "command -p true" ? "" : "true is a shell builtin\n");
    assert.equal(result.stderr, "");
  }
  const missing = await shell.exec("PATH=; command -pv ls env node");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
});

test("invalid options reject before registry dispatch or input consumption", async () => {
  let pulled = false;
  const commands = new CommandRegistry([{ name: "custom", execute: () => { assert.fail("must not dispatch"); } }]);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands });
  const result = await shell.exec("command -z custom", { stdin: { async *[Symbol.asyncIterator]() { pulled = true; yield Buffer.from("input"); } } });
  assert.equal(pulled, false);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "shell: line 1: command: -z: invalid option\ncommand: usage: command [-pVv] command [arg ...]\n");
});

test("command dispatch still bypasses functions through middleware and origin", async () => {
  const calls: string[] = [];
  const commands = new CommandRegistry([{ name: "custom", async execute(context) {
    assert.equal(context.stdinIsDefault, false);
    assert.deepEqual(context.args, ["", "a b"]);
    await pipeBytes(context.stdin, context.stdout, context.signal);
    return { exitCode: 31 };
  } }]);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands });
  shell.use(async (context, next) => { calls.push(context.command); return next(); });
  const result = await shell.exec('custom() { false; }; command custom "" "a b"', { stdin: Uint8Array.from([0, 255, 239, 187, 191]) });
  assert.equal(result.exitCode, 31);
  assert.deepEqual(result.stdoutBytes, Uint8Array.from([0, 255, 239, 187, 191]));
  assert.deepEqual(calls, ["command", "custom"]);
});

test("verbose lookup remains cancellable with typed reason identity", async () => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { path: "cancelled" });
  const fs = createMemoryFuseFileSystem();
  const wrapped = new Proxy(fs, { get(target, key) {
    if (key === "lookup") return async () => { controller.abort(reason); throw reason; };
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  await assert.rejects(new Shell({ fs: wrapped }).exec("PATH=tools; command -V closuretool", { signal: controller.signal }), error => error === reason);
});

test("verbose output and invalid diagnostics retain output budget", async () => {
  for (const source of ["command -V true", "command -z true"]) {
    await assert.rejects(new Shell({ fs: (createMemoryFuseFileSystem()) }).exec(source, { limits: { maxOutputBytes: 5 } }), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
  }
});

test("discovery retains command budget through nested command", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  assert.equal((await shell.exec("command command -V true", { limits: { maxCommands: 2 } })).exitCode, 0);
  await assert.rejects(shell.exec("command command -V true", { limits: { maxCommands: 1 } }), error => error instanceof ShellLimitError && error.limit === "maxCommands");
});

test("middleware diagnostic sink retains the command invocation name", async () => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  let text = "";
  shell.use(async (context, next) => {
    if (context.command === "command") Object.defineProperty(context, "stderr", { value: { async write(chunk: Uint8Array) { text += Buffer.from(chunk).toString(); } } });
    return next();
  });
  const result = await shell.exec("bash -c 'command -z true' named");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "");
  assert.equal(text, "named: line 1: command: -z: invalid option\ncommand: usage: command [-pVv] command [arg ...]\n");
});
