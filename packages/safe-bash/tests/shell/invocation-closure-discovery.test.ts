import { mkdirFusePath, removeFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { basicCommands } from "../../src/commands/basic.js";
import { FsError, writeText } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { setup } from "./helpers.js";
import { discoveryCases } from "./invocation-closure-cases.js";
import { sourceHashes, virtualObservation } from "./invocation-closure-native.js";
import type { Observation } from "./invocation-closure-native.js";

const before = await sourceHashes();
after(async () => assert.deepEqual(await sourceHashes(), before));
const reference = JSON.parse(await readFile(new URL("./invocation-closure-discovery-reference.json", import.meta.url), "utf8")) as { profiles: { observations: { name: string; mode: "bash" | "sh"; cwd: string; observation: Observation }[] }[] };
for (const entry of reference.profiles[0]!.observations) test(`discovery native primary ${entry.mode}: ${entry.name}`, async () => {
  assert.deepEqual(await virtualObservation(discoveryCases.find(fixture => fixture.name === entry.name)!, entry.mode, entry.cwd), entry.observation);
});

test("registry and virtual interpreters are real, not imaginary native builtins", async () => {
  const { shell, commands } = setup();
  const result = await shell.exec("type say bash sh; type -t say bash sh; command -v say bash sh printf cat; command say ok");
  assert.equal(result.stdout, "say is a registered command\nbash is a virtual shell interpreter\nsh is a virtual shell interpreter\nfile\nfile\nfile\nsay\nbash\nsh\nok\n");
  assert.equal(result.stderr, "");
  commands.unregister("say");
  assert.equal((await shell.exec("command -v say")).exitCode, 1);
});

test("command bypasses functions but not registry, middleware or input origin", async () => {
  const { shell, commands } = setup();
  const seen: string[] = [];
  shell.use(async (context, next) => { seen.push(context.command); return next(); });
  commands.register({ name: "origin", async execute(context) { assert.equal(context.stdinIsDefault, false); await writeText(context.stdout, context.args.join("|")); return { exitCode: 19 }; } });
  const result = await shell.exec('origin() { say bad; }; command origin "" "a b"', { stdin: "" });
  assert.equal(result.stdout, "|a b");
  assert.equal(result.exitCode, 19);
  assert.deepEqual(seen, ["command", "origin"]);
});

test("discovery and dispatch refresh permissions, symlinks and cwd", async () => {
  const { shell, fs } = setup();
  await mkdirFusePath(fs, "/bin");
  await writeFuseFile(fs, "/bin/tool", Buffer.from("#!/bin/bash\nsay live\n"), { mode: 0o755 });
  await symlinkFusePath(fs, "tool", "/bin/link");
  assert.equal((await shell.exec("PATH=/bin; command -v link; command link")).stdout, "/bin/link\nlive\n");
  await setattrFusePath(fs, "/bin/tool", { mode: 0o644 });
  const denied = await shell.exec("PATH=/bin; command -v link; type -ap link");
  assert.equal(denied.stdout, "/bin/link\n");
  assert.equal(denied.exitCode, 1);
  assert.equal((await shell.exec("PATH=/bin; command link")).exitCode, 126);
  await removeFusePath(fs, "/bin/tool");
  assert.equal((await shell.exec("PATH=/bin; command -v link")).exitCode, 1);
});

test("unsupported native permission checks never advertise executable availability", async () => {
  const { fs, commands } = setup();
  await writeFuseFile(fs, "/tool", Buffer.from("#!/bin/bash\ntrue\n"), { mode: 0o755 });
  const wrapped = { ...fs, async access(...args: Parameters<NonNullable<typeof fs>["access"]>) {
    if (args[1] === 1 && (await fs.getattr(args[0])).type === "file") throw new FsError("ENOTSUP");
    return fs.access!(...args);
  } };
  const shell = new Shell({ fs: wrapped, commands });
  const result = await shell.exec("PATH=/; command -v tool; type -t tool");
  assert.equal(result.stdout, "");
  assert.notEqual(result.exitCode, 0);
});

test("unsupported discovery options do not silently dispatch", async () => {
  for (const source of ["command -x say bad", "type -x say"]) {
    const result = await setup().shell.exec(source);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    if (source === "command -x say bad") {
      assert.equal(result.stderr, "shell: line 1: command: -x: invalid option\ncommand: usage: command [-pVv] command [arg ...]\n");
    } else assert.match(result.stderr, /unsupported option/u);
  }
});

test("resolver cancellation retains errno-shaped reason identity", async () => {
  const { fs, commands } = setup();
  const controller = new AbortController();
  const reason = new FsError("ENOENT", { path: "stop lookup" });
  const wrapped = { ...fs, async lookup() { controller.abort(reason); throw reason; } };
  await assert.rejects(new Shell({ fs: wrapped, commands }).exec("command -v absent", { signal: controller.signal }), error => error === reason);
});

for (const name of ["command-depth", "command-count", "command-output", "command-loop", "command-source", "lookup-late-rejection"]) test(`bounded discovery probe: ${name}`, () => {
  const result = spawnSync(process.execPath, ["--unhandled-rejections=strict", "--import", "tsx", fileURLToPath(new URL("./invocation-closure-probe.ts", import.meta.url)), name], { timeout: 5000, maxBuffer: 256 * 1024 });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stdout.toString(), `PASS ${name}\n`);
});

for (const declaration of ["export", "declare", "typeset", "local", "readonly"]) {
  for (const prefix of ["", "command ", "command -- ", "command -p ", "builtin "]) {
    for (const quoted of [false, true]) {
      for (const redirect of ["", " 2>/diagnostics"]) {
        test(`${prefix}${declaration} ${quoted ? "quoted" : "unquoted"} assignment expansion${redirect}`, async () => {
          const value = quoted ? '"$v"' : "$v";
          const result = await setup().shell.exec(`
            check() {
              v='first second=OK'
              ${prefix}${declaration} x=${value}${redirect}
              args "$x" "\${second-unset}"
            }
            check
          `);
          assert.equal(result.stdout, prefix && !quoted ? '["first","OK"]' : '["first second=OK","unset"]');
          assert.equal(result.stderr, "");
          assert.equal(result.exitCode, 0);
        });
      }
    }
  }
}

for (const prefix of ["command", "builtin"]) for (const shadow of [false, true]) test(`${prefix} declarations in synchronous compounds split operands (function override: ${shadow})`, async () => {
  const { shell } = setup();
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec(`
    ${shadow ? "declare() { printf wrong; }" : ""}
    check() {
      v='first second=OK'
      for item in once twice; do
        ${prefix} declare x=$v
        printf '<%s><%s>\\n' "$x" "$second"
      done
    }
    check
  `);
  assert.equal(result.stdout, "<first><OK>\n<first><OK>\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("type -ap requires a real file even when a builtin exists", async () => {
  const result = await setup().shell.exec("PATH=; type -ap true");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
});
