import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, toByteSource } from "safe-bash-contracts";
import { createChmodCommand, evalSyncChmod, type ChmodCommandsOptions } from "./index.js";

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], options: ChmodCommandsOptions = {}, env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await createChmodCommand(options).execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded GNU coreutils 9.10: --v/--ver match both --verbose and --version.
for (const env of [{}, { POSIXLY_CORRECT: "1" }, { POSIXLY_CORRECT: "" }] as Record<string, string>[]) {
  for (const option of ["--v", "--ver"]) test(`chmod ${option} rejects ambiguity with env ${JSON.stringify(env)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o644 });
    const result = await run(fs, [option, "u+x", "file"], {}, env);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(`option '${option}' is ambiguous; possibilities: '--verbose' '--version'`), result.stderr);
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, 0o644);
  });

  for (const option of ["--verb", "--vers"]) test(`chmod ${option} remains unambiguous with env ${JSON.stringify(env)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", new Uint8Array(), { mode: 0o644 });
    const result = await run(fs, [option, "u+x", "file"], {}, env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    if (option === "--verb") assert.equal(result.stdout, "mode of 'file' changed from 0644 (rw-r--r--) to 0744 (rwxr--r--)\n");
    else assert.equal(result.stdout, "chmod (safe-bash virtual implementation)\n");
    assert.equal((await statFusePath(fs, "/file")).mode! & 0o7777, option === "--verb" ? 0o744 : 0o644);
  });

  test(`chmod treats --ver as a filename after option parsing ends with env ${JSON.stringify(env)}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/--ver", new Uint8Array(), { mode: 0o644 });
    const args = env.POSIXLY_CORRECT === undefined ? ["--", "u+x", "--ver"] : ["u+x", "--ver"];
    assert.deepEqual(await run(fs, args, {}, env), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal((await statFusePath(fs, "/--ver")).mode! & 0o7777, 0o744);
  });
}

for (const option of ["--v", "--ver"]) test(`sync chmod ${option} falls back before accessing files`, () => {
  let calls = 0;
  assert.equal(evalSyncChmod([option, "u+x", "file"], 0, () => {
    calls++;
    return true;
  }), undefined);
  assert.equal(calls, 0);
});

// Recorded GNU coreutils 9.5 chmod.c: V_changes_only/V_high replace each other;
// describe_change uses quoteaf and emits failures only at V_high.
for (const [flags, retained] of [
  [["-vc"], false], [["-cv"], true], [["-vcv"], true], [["-cvc"], false],
  [["--verbose", "--changes"], false], [["--changes", "--verbose"], true],
  [["--verb", "--chang", "--quiet"], false], [["--chang", "--verb", "--silent"], true],
] as const) test(`chmod ${flags.join(" ")} honors the last verbosity option`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/same", new Uint8Array(), { mode: 0o644 });
  await writeFuseFile(fs, "/changed", new Uint8Array(), { mode: 0o600 });
  const args = [...flags, "644", "same", "changed"];
  const stdout = (retained ? "mode of 'same' retained as 0644 (rw-r--r--)\n" : "")
    + "mode of 'changed' changed from 0600 (rw-------) to 0644 (rw-r--r--)\n";
  assert.deepEqual(await run(fs, args), { exitCode: 0, stdout, stderr: "" });
  assert.equal((await statFusePath(fs, "/changed")).mode! & 0o7777, 0o644);
  const modes = new Map([["same", 0o644], ["changed", 0o600]]);
  assert.equal(evalSyncChmod(args, 0, (path, change) => {
    modes.set(path, change({ type: "file", mode: modes.get(path)! }));
    return true;
  }), stdout);
  assert.deepEqual([...modes.values()], [0o644, 0o644]);
});

for (const [name, quoted] of [
  ["plain", "'plain'"], ["two words", "'two words'"], ["it's", '"it\'s"'],
  ["a'\"$b", "'a'\\''\"$b'"], ["line\nbreak", "'line'$'\\n''break'"],
  ["tab\tend", "'tab'$'\\t''end'"], ["é", "''$'\\303\\251'"],
] as const) test(`chmod quotes ${JSON.stringify(name)} in verbose records`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, `/${name}`, new Uint8Array(), { mode: 0o600 });
  const stdout = `mode of ${quoted} changed from 0600 (rw-------) to 0644 (rw-r--r--)\n`;
  assert.deepEqual(await run(fs, ["-v", "644", name]), { exitCode: 0, stdout, stderr: "" });
  assert.equal((await statFusePath(fs, `/${name}`)).mode! & 0o7777, 0o644);
  let mode = 0o600;
  assert.equal(evalSyncChmod(["-v", "644", name], 0, (_path, change) => {
    mode = change({ type: "file", mode });
    return true;
  }), stdout);
  assert.equal(mode, 0o644);
});

test("chmod retains printable UTF-8 names when the locale enables them", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/é", new Uint8Array(), { mode: 0o644 });
  assert.deepEqual(await run(fs, ["-v", "644", "é"], {}, { LC_ALL: "C.UTF-8" }), {
    exitCode: 0, stdout: "mode of 'é' retained as 0644 (rw-r--r--)\n", stderr: "",
  });
});

for (const flag of ["-v", "-vf", "-vc"]) {
  test(`chmod ${flag} reports missing and dangling operands and continues`, async () => {
    const fs = createMemoryFuseFileSystem();
    await symlinkFusePath(fs, "/absent", "/dangling");
    await writeFuseFile(fs, "/later", new Uint8Array(), { mode: 0o600 });
    const result = await run(fs, [flag, "644", "can't", "dangling", "later"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, (flag === "-vc" ? "" : '"can\'t" could not be accessed\n\'dangling\' could not be accessed\n')
      + "mode of 'later' changed from 0600 (rw-------) to 0644 (rw-r--r--)\n");
    if (flag === "-vf") assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("ENOENT"), result.stderr);
    assert.equal((await statFusePath(fs, "/later")).mode! & 0o7777, 0o644);
  });

  test(`chmod ${flag} reports failed mutations, including unchanged requests`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/can't", new Uint8Array(), { mode: 0o600 });
    await writeFuseFile(fs, "/same", new Uint8Array(), { mode: 0o644 });
    fs.setattr = async () => { throw new FsError("EPERM"); };
    const result = await run(fs, [flag, "644", "can't", "same"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, flag === "-vc" ? "" : 'failed to change mode of "can\'t" from 0600 (rw-------) to 0644 (rw-r--r--)\n'
      + "failed to change mode of 'same' from 0644 (rw-r--r--) to 0644 (rw-r--r--)\n");
    if (flag === "-vf") assert.equal(result.stderr, "");
    else assert.ok(result.stderr.includes("EPERM"), result.stderr);
    assert.equal((await statFusePath(fs, "/can't")).mode! & 0o7777, 0o600);
    assert.equal((await statFusePath(fs, "/same")).mode! & 0o7777, 0o644);
  });

  test(`recursive chmod ${flag} reports skipped links without touching their referents`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/tree", { mode: 0o755 });
    await writeFuseFile(fs, "/target", new Uint8Array(), { mode: 0o600 });
    await symlinkFusePath(fs, "/target", "/tree/it's");
    await symlinkFusePath(fs, "/absent", "/tree/dangling");
    assert.deepEqual(await run(fs, ["-R", flag, "755", "tree"]), {
      exitCode: 0, stderr: "", stdout: flag === "-vc" ? "" : "mode of 'tree' retained as 0755 (rwxr-xr-x)\n"
        + 'neither symbolic link "tree/it\'s" nor referent has been changed\n'
        + "neither symbolic link 'tree/dangling' nor referent has been changed\n",
    });
    assert.equal((await statFusePath(fs, "/target")).mode! & 0o7777, 0o600);
    assert.equal((await statFusePath(fs, "/tree/it's", { followFinal: false })).mode! & 0o7777, 0o777);
  });
}

for (const scenario of ["missing", "denied", "skipped"] as const) test(`verbose ${scenario} records obey output quotas before later mutations`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/later", new Uint8Array(), { mode: 0o600 });
  if (scenario === "denied") {
    await writeFuseFile(fs, "/first", new Uint8Array(), { mode: 0o600 });
    const setattr = fs.setattr!.bind(fs);
    let mutations = 0;
    fs.setattr = async (...args) => {
      if (mutations++ === 0) throw new FsError("EPERM");
      return setattr(...args);
    };
  }
  if (scenario === "skipped") {
    await mkdirFusePath(fs, "/first", { mode: 0o755 });
    await symlinkFusePath(fs, "/later", "/first/link");
  }
  const result = await run(fs, ["-v", ...(scenario === "skipped" ? ["-R"] : []), "755", "first", "later"], {
    limits: { maxOutputBytes: scenario === "skipped" ? "mode of 'first' retained as 0755 (rwxr-xr-x)\n".length : 1 },
  });
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("metadata output limit exceeded"), result.stderr);
  assert.equal((await statFusePath(fs, "/later")).mode! & 0o7777, 0o600);
});

for (const failure of ["EPIPE", "EFBIG"] as const) test(`chmod stops after ${failure} while reporting a failed access`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/later", new Uint8Array(), { mode: 0o600 });
  const values = createCommandArguments(["-v", "755", "missing", "later"]);
  let writes = 0;
  const result = await createChmodCommand().execute({
    command: "chmod", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write() { writes++; throw new FsError(failure); } },
    stderr: { async write() {} },
  });
  assert.equal(result.exitCode, failure === "EPIPE" ? 141 : 1);
  assert.equal(writes, 1);
  assert.equal((await statFusePath(fs, "/later")).mode! & 0o7777, 0o600);
});

test("recursive chmod reports a child that disappears after readdir without duplicating other records", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/tree", { mode: 0o755 });
  await writeFuseFile(fs, "/tree/gone", new Uint8Array(), { mode: 0o600 });
  await writeFuseFile(fs, "/tree/later", new Uint8Array(), { mode: 0o600 });
  const lookup = fs.lookup.bind(fs);
  fs.lookup = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "gone") throw new FsError("ENOENT");
    return lookup(...args);
  };
  const result = await run(fs, ["-Rv", "755", "tree"]);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("ENOENT"), result.stderr);
  assert.equal(result.stdout, "mode of 'tree' retained as 0755 (rwxr-xr-x)\n"
    + "'tree/gone' could not be accessed\n"
    + "mode of 'tree/later' changed from 0600 (rw-------) to 0755 (rwxr-xr-x)\n");
  assert.equal((await statFusePath(fs, "/tree/later")).mode! & 0o7777, 0o755);
});
