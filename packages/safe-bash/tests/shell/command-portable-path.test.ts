import { mkdirFusePath, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { CommandRegistry, FsError, pipeBytes } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";
import { agentCommands } from "../../src/plugins/index.js";

for (const [command, expected] of [
  ["dirname /a/file", "/a"],
  ["dirname file", "."],
  ["dirname ///", "/"],
  ["basename /a/file.txt .txt", "file"],
  ["basename ///", "/"],
  ["basename /a/é🌊", "é🌊"],
]) {
  test(`path command substitution: ${command}`, async context => {
    const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(basicCommands()) });
    context.after(() => shell.dispose());
    const result = await shell.exec(`printf '<%s>\\n' "$(${command})"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, `<${expected}>\n`);
  });
}

test("type -t reports Bash command kinds without exposing dispatch kinds", async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec("type -t cat printf echo bash sh command test '['");
  assert.equal(result.stdout, "file\nbuiltin\nbuiltin\nfile\nfile\nbuiltin\nbuiltin\nbuiltin\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  const shadowed = await shell.exec("cat() { true; }; type -t cat; type -ft cat; type -at cat");
  assert.equal(shadowed.stdout, "function\nfile\nfunction\nfile\nfile\nfile\n");
  assert.equal(shadowed.stderr, "");
  assert.equal(shadowed.exitCode, 0);
  const missing = await shell.exec("type -t missing_command");
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
  assert.equal(missing.exitCode, 1);
});

test("type -t classifies custom registry commands as files and respects absent commands", async context => {
  const commands = new CommandRegistry([{ name: "custom", execute: () => ({ exitCode: 0 }) }]);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands });
  context.after(() => shell.dispose());
  const result = await shell.exec("type -t custom bash command printf echo");
  assert.equal(result.stdout, "file\nfile\nbuiltin\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 1);
});

for (const middleware of [false, true]) for (const { source, stdout, status = 0 } of [
  { source: "alias ll='ls -l'; type -t ll", stdout: "alias\n" },
  { source: "alias ll='ls -l'; type ll", stdout: "ll is aliased to `ls -l'\n" },
  { source: "alias ls='ls -a'; type ls", stdout: "ls is aliased to `ls -a'\n" },
  { source: "alias ll='ls -l'; type -t ll; type ll; alias ls='ls -a'; type ls", stdout: "alias\nll is aliased to `ls -l'\nls is aliased to `ls -a'\n" },
  { source: "alias ll='ls -l'; type -a ll", stdout: "ll is aliased to `ls -l'\n" },
  { source: "alias ls='ls -a'; type -a ls", stdout: "ls is aliased to `ls -a'\nls is a registered command\n" },
  { source: "alias ls='ls -a'; type -at ls", stdout: "alias\nfile\n" },
  { source: "true() { :; }; alias true='echo alias'; type -at true; type -aft true", stdout: "alias\nfunction\nbuiltin\nalias\nbuiltin\n" },
  { source: "alias for='echo alias'; type -at for", stdout: "alias\nkeyword\n" },
  { source: "alias empty=''; type -t empty; type empty", stdout: "alias\nempty is aliased to `'\n" },
  { source: "alias ll='ls -l'; type -p ll", stdout: "" },
  { source: "alias ll='ls -l'; type -P ll", stdout: "", status: 1 },
  { source: "alias ll='ls -l'; type -ap ll", stdout: "", status: 1 },
  { source: "alias true='echo alias'; shopt -u expand_aliases; type -t true; type true", stdout: "builtin\ntrue is a shell builtin\n" },
  { source: "alias ll='ls -l'; unalias ll; type -t ll", stdout: "", status: 1 },
  { source: "alias true='echo alias'; for i in 1 2; do type -t true; printf '%s\\n' \"$(type -t true)\"; done", stdout: "alias\nalias\nalias\nalias\n" },
  { source: "alias ll=\"printf 'hello'\"; command -v ll; command -V ll", stdout: "alias ll='printf '\\''hello'\\'''\nll is aliased to `printf 'hello''\n" },
]) test(`alias discovery (middleware: ${middleware}): ${source}`, async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const shell = new Shell({ fs: fs, cwd: "/work", env: { PATH: "" } }).use(agentCommands());
  context.after(() => shell.dispose());
  if (middleware) shell.use((_command, next) => next());
  const result = await shell.exec(`shopt -s expand_aliases; ${source}`);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, status);
});

const cases = [
  { source: "command -p printf hello", stdout: "hello" },
  { source: "command -pV true", stdout: "true is a shell builtin\n" },
  { source: "command -Vp true", stdout: "true is a shell builtin\n" },
  { source: "command -pvVv true", stdout: "true\n" },
  { source: "command -pv -V true", stdout: "true is a shell builtin\n" },
  { source: "command -p; command -pv; command -p --", stdout: "" },
  { source: "printf() { false; }; command -p -- printf hello", stdout: "hello" },
  { source: "command -pV printf", stdout: "printf is a registered command\n" },
  { source: "command -pV bash", stdout: "bash is a virtual shell interpreter\n" },
  { source: "true() { false; }; command -pv true", stdout: "true\n" },
];

for (const { source, stdout } of cases) test(`portable command options: ${source}`, async context => {
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands: new CommandRegistry(basicCommands()) });
  context.after(() => shell.dispose());
  const result = await shell.exec(source);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, stdout);
  assert.equal(result.stderr, "");
});

test("portable lookup searches virtual /bin then /usr/bin without changing PATH bindings", async context => {
  const fs = createMemoryFuseFileSystem();
  for (const directory of ["/bin", "/usr/bin", "/custom"]) {
    await mkdirFusePath(fs, directory, { recursive: true });
    await writeFuseFile(fs, `${directory}/tool`, Buffer.from(`#!/bin/sh\nprintf '${directory}:<%s>\\n' "$PATH"\n`), { mode: 0o755 });
  }
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(basicCommands()), env: { PATH: "/custom" } });
  context.after(() => shell.dispose());
  const result = await shell.exec(`readonly PATH; command -pv tool; command -pV tool; command -p tool; command tool; printf '<%s>\\n' "$PATH"`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "/bin/tool\ntool is /bin/tool\n/bin:</custom>\n/custom:</custom>\n</custom>\n");
  assert.equal(result.stderr, "");
  await removeFusePath(fs, "/bin/tool");
  const fallback = await shell.exec("unset PATH; command -pv tool; command -p tool");
  assert.equal(fallback.exitCode, 0);
  assert.equal(fallback.stdout, "/usr/bin/tool\n/usr/bin:<>\n");
  assert.equal(fallback.stderr, "");
});

test("portable lookup stays scoped to command forwarding", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/tool", Buffer.from("#!/bin/sh\nprintf 'tool\\n'\n"), { mode: 0o755 });
  const shell = new Shell({ fs: fs, commands: new CommandRegistry(basicCommands()), env: { PATH: "/custom" } });
  context.after(() => shell.dispose());
  for (const source of ["command -p command tool", "command command -p tool", "command -p command -pv tool"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 0, source);
    assert.equal(result.stdout, source.endsWith("-pv tool") ? "/bin/tool\n" : "tool\n");
    assert.equal(result.stderr, "");
  }
  for (const source of ["command -p command -v tool", "command -p builtin command -v tool", "command -p eval 'command -v tool'", "command -p sh -c 'command -v tool'"]) {
    const result = await shell.exec(source);
    assert.equal(result.exitCode, 1, source);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  }
  const local = await shell.exec(`probe() { local PATH=/local; command -p tool; printf '<%s>\\n' "$PATH"; }; probe; printf '<%s>\\n' "$PATH"`);
  assert.equal(local.stdout, "tool\n</local>\n</custom>\n");
  assert.equal(local.stderr, "");
  assert.equal(local.exitCode, 0);
});

test("portable command preserves registry middleware, literal arguments, input bytes and environment", async context => {
  const seen: string[] = [];
  const commands = new CommandRegistry([{ name: "custom", async execute(command) {
    assert.deepEqual(command.args, ["", "a b"]);
    assert.equal(command.env.PATH, "/temporary");
    assert.equal(command.stdinIsDefault, false);
    await pipeBytes(command.stdin, command.stdout, command.signal);
    return { exitCode: 31 };
  } }]);
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()), commands, env: { PATH: "/original" } });
  context.after(() => shell.dispose());
  shell.use(async (command, next) => { seen.push(command.command); return next(); });
  const result = await shell.exec('custom() { false; }; PATH=/temporary command -p custom "" "a b"', { stdin: Uint8Array.from([0, 255, 128]) });
  assert.equal(result.exitCode, 31);
  assert.deepEqual(result.stdoutBytes, Uint8Array.from([0, 255, 128]));
  assert.equal(result.stderr, "");
  assert.deepEqual(seen, ["command", "custom"]);
});

test("portable lookup never discovers host tools or user PATH-only scripts", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/custom");
  await writeFuseFile(fs, "/custom/tool", Buffer.from("true\n"), { mode: 0o755 });
  const shell = new Shell({ fs: fs, env: { PATH: "/custom" } });
  context.after(() => shell.dispose());
  const missing = await shell.exec("command -pv tool ls env node");
  assert.equal(missing.exitCode, 1);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "");
  assert.equal((await shell.exec("command -p tool")).exitCode, 127);
  assert.equal((await shell.exec("command -p /custom/tool")).exitCode, 0);
});

test("portable lookup enforces permissions, path and command budgets", async context => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/tool", Buffer.from("true\n"), { mode: 0o644 });
  const shell = new Shell({ fs: fs });
  context.after(() => shell.dispose());
  const discovered = await shell.exec("command -pv tool");
  assert.equal(discovered.exitCode, 0);
  assert.equal(discovered.stdout, "/bin/tool\n");
  assert.equal((await shell.exec("command -p tool")).exitCode, 126);
  for (const [source, limits, limit] of [
    ["command -pv missing", { maxPathComponents: 1 }, "maxPathComponents"],
    ["command -pv missing", { maxFileSystemOperations: 0 }, "maxFileSystemOperations"],
    ["command -p true", { maxCommands: 1 }, "maxCommands"],
    ["command -pV true", { maxOutputBytes: 5 }, "maxOutputBytes"],
  ] as const) {
    await assert.rejects(shell.exec(source, { limits }), error => error instanceof ShellLimitError && error.limit === limit);
  }
});

test("portable lookup preserves cancellation reason identity", async context => {
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { path: "cancelled" });
  const fs = new Proxy(createMemoryFuseFileSystem(), { get(target, key) {
    if (key === "lookup") return async () => { controller.abort(reason); throw reason; };
    const value: unknown = Reflect.get(target, key);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  await assert.rejects(shell.exec("command -pv missing", { signal: controller.signal }), error => error === reason);
});
