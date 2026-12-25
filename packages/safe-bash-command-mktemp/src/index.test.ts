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

// Recorded GNU coreutils 9.7/9.10: POSIX ordering stops at the template.
for (const value of ["1", ""]) {
  for (const trailing of [["-d"], ["--help"], ["--version"], ["-V"], ["-p", "dir"], ["--"], ["--d"]]) {
    test(`mktemp POSIXLY_CORRECT=${JSON.stringify(value)} rejects trailing ${trailing.join(" ")}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/dir");
      const before = await readFuseDirectory(fs, "/");
      const result = await run(["a.XXX", ...trailing], fs, { POSIXLY_CORRECT: value });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /too many templates/);
      assert.deepEqual(await readFuseDirectory(fs, "/"), before);
      assert.deepEqual(await readFuseDirectory(fs, "/dir"), []);
    });
  }
}

test("mktemp preserves GNU permutation and POSIX options before the template", async () => {
  for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }] as Record<string, string>[]) {
    for (const args of [["-d", "a.XXX"], ["-p", "/dir", "a.XXX"], ["-t", "-p", "/dir", "prefix"]]) {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, "/dir");
      const result = await run(args, fs, env);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal((await statFusePath(fs, `/${result.stdout.trim()}`)).type, args.includes("-d") ? "directory" : "file");
      if (args.includes("-t")) assert.match(result.stdout, /^\/dir\/prefix\.[A-Za-z0-9]{10}\n$/);
    }
  }
  for (const trailing of [["-d"], ["-p", "/dir"]]) {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/dir");
    const result = await run(["a.XXX", ...trailing], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((await statFusePath(fs, `/${result.stdout.trim()}`)).type, trailing[0] === "-d" ? "directory" : "file");
  }
  for (const option of ["--help", "--version"]) {
    const fs = createMemoryFuseFileSystem();
    assert.deepEqual(await run(["a.XXX", option], fs), await run([option], fs, { POSIXLY_CORRECT: "1" }));
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});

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

// GNU coreutils 9.5: unique long prefixes preserve the corresponding option's effects.
test("mktemp accepts unique long prefixes and preserves creation modes", async () => {
  for (const option of ["--directory", "--dir", "--di"]) {
    const fs = createMemoryFuseFileSystem();
    const result = await run([option, "--tmp=/", "--su=.txt", "item.XXX"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, /^\/item\.[A-Za-z0-9]{3}\.txt\n$/);
    const stat = await statFusePath(fs, result.stdout.trim());
    assert.equal(stat.type, "directory");
    assert.equal(stat.mode! & 0o777, 0o700);
  }
});

test("mktemp abbreviated dry-run and quiet retain their filesystem effects", async () => {
  const fs = createMemoryFuseFileSystem();
  const result = await run(["--dr", "--tmp", "item.XXX"], fs);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^\/tmp\/item\.[A-Za-z0-9]{3}\n$/);
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  assert.deepEqual(await run(["--q", "--tmp=/missing"], fs), { exitCode: 1, stdout: "", stderr: "" });
});

test("mktemp version aliases and help prefixes exit without creating files", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const args of [["--version"], ["-V"], ["-dV"], ["--v"], ["--dir", "--ver"], ["-t", "-V"]]) {
    assert.deepEqual(await run(args, fs), { exitCode: 0, stdout: "mktemp (safe-bash virtual implementation)\n", stderr: "" });
  }
  const help = await run(["--h"], fs);
  assert.equal(help.exitCode, 0, help.stderr);
  assert.match(help.stdout, /^Usage: mktemp /);
  assert.equal(help.stderr, "");
  assert.deepEqual(await readFuseDirectory(fs, "/"), []);
});

test("mktemp rejects ambiguous prefixes and respects option values and terminators", async () => {
  for (const args of [["--d"], ["--di=yes"], ["--su"], ["--unknown"], ["--d", "-V"], ["--", "-V"], ["-p", "-V"]]) {
    const fs = createMemoryFuseFileSystem();
    const result = await run(args, fs);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
  }
});


test("mktemp consumes information-looking suffixes as values", async () => {
  for (const suffix of ["-V", "--version"]) {
    const fs = createMemoryFuseFileSystem();
    const result = await run(["--su", suffix, "item.XXX"], fs);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(result.stdout.startsWith("item."));
    assert.ok(result.stdout.endsWith(`${suffix}\n`));
    assert.equal(result.stderr, "");
    assert.equal((await statFusePath(fs, `/${result.stdout.trim()}`)).type, "file");
  }
});
