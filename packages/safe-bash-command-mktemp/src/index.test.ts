import { mkdirFusePath, readFuseDirectory, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createMktempCommand, createMktempCommands, mktempCommands } from "./index.js";
test("mktemp exports its command and plugin", () => {
  assert.equal(createMktempCommand().name, "mktemp");
  assert.equal(createMktempCommands().length, 1);
  assert.equal(mktempCommands().name, "mktemp-commands");
});

import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";

async function run(args: string[], fs = createMemoryFuseFileSystem(), env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createMktempCommand().execute({
    command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env, fs: fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

for (const args of [[], ["-d"], ["-t", "myprefix"], ["-d", "-t", "myprefix"], ["-t", "prefixXX"]]) {
  test(`mktemp works on a fresh VFS: ${args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const result = await run(args, fs);
    assert.equal(result.exitCode, 0, result.stderr);
    const path = result.stdout.trim();
    const prefix = args.includes("-t") ? args.at(-1)! : "tmp";
    assert.ok(path.startsWith(`/tmp/${prefix}.`), path);
    const stat = await statFusePath(fs, path);
    assert.equal(stat.type, args.includes("-d") ? "directory" : "file");
    assert.equal(stat.mode! & 0o777, args.includes("-d") ? 0o700 : 0o600);
  });
}

test("mktemp preserves explicit parent and dry-run behavior", async () => {
  for (const [args, env] of [ [["-p", "/missing"], {}], [[], { TMPDIR: "/missing" }], [["-p", "/tmp"], {}] ] as [string[], Record<string, string>][]) {
    const fs = createMemoryFuseFileSystem();
    assert.equal((await run(args, fs, env)).exitCode, 1);
    await assert.rejects(statFusePath(fs, "/tmp"));
  }
  const fs = createMemoryFuseFileSystem();
  assert.equal((await run(["-u"], fs)).exitCode, 0);
  await assert.rejects(statFusePath(fs, "/tmp"));
  assert.equal((await run(["prefix"], fs)).exitCode, 1);
  assert.equal((await run(["-t", "dir/prefix"], fs)).exitCode, 1);
});

for (const permissions of [false, undefined]) for (const directory of [false, true]) for (const existing of [false, true])
test(`mktemp refuses private creation without enforced permissions (${permissions}, directory=${directory}, existing=${existing})`, async () => {
  const owner = createMemoryFuseFileSystem(), native = owner;
  if (existing) await mkdirFusePath(owner, "/parent");
  let effects = 0;
  const fs = new Proxy(native, { get(target, key) {
    if (key === "getattr") return async (...args: Parameters<typeof native.getattr>) => {
      const { permissions: ignoredPermissions, ...attr } = await native.getattr(...args);
      return { ...attr, ...(permissions === undefined ? {} : { permissions }) };
    };
    if (key === "lookup") return async (...args: Parameters<typeof native.lookup>) => {
      const entry = await native.lookup(...args), { permissions: ignoredPermissions, ...attr } = entry.attr;
      return { ...entry, attr: { ...attr, ...(permissions === undefined ? {} : { permissions }) } };
    };
    if (key === "mkdir") return async (...args: Parameters<NonNullable<typeof native.mkdir>>) => { effects++; return native.mkdir!(...args); };
    if (key === "create") return async (...args: Parameters<NonNullable<typeof native.create>>) => { effects++; return native.create!(...args); };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const values = createCommandArguments([...(directory ? ["-d"] : []), ...(existing ? ["-p", "/parent"] : [])]); let diagnostic = "";
  const result = await createMktempCommand().execute({ command: "mktemp", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal, stdout: { async write() {} }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } } });
  assert.equal(result.exitCode, 1);
  assert.match(diagnostic, /permission support/);
  assert.equal(effects, 0);
  assert.deepEqual((await readFuseDirectory(owner, "/")).map(entry => new TextDecoder().decode(entry.name)), existing ? ["parent"] : []);
  if (existing) assert.deepEqual(await readFuseDirectory(owner, "/parent"), []);
});
