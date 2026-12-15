import assert from "node:assert/strict";
import test from "node:test";
import { FsError, readFuseFile, renameFusePath, setattrFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { streamCommands } from "../../src/commands/streams.js";
import { ShellLimitError } from "../../src/shell/index.js";
import { setup } from "../shell/helpers.js";
import { fixture, run } from "./helpers.js";

for (const size of [0, 65_536, 1_048_576, 5_242_880]) {
  test(`wc counts ${size} named-file bytes without reading the payload`, async () => {
    const bytes = new Uint8Array(size).fill(120);
    const fs = await fixture({ input: bytes });
    const read = fs.read.bind(fs), open = fs.open.bind(fs), release = fs.release.bind(fs);
    let reads = 0, opens = 0, releases = 0;
    fs.read = async (...args) => { reads++; return read(...args); };
    fs.open = async (...args) => { opens++; return open(...args); };
    fs.release = async (...args) => { releases++; return release(...args); };
    const result = await run("wc", ["-c", "input"], { fs, commands: streamCommands() });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, `${size} input\n`);
    assert.equal(reads, 0);
    assert.equal(opens, 1);
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(fs, "/work/input"), bytes);
  });
}

for (const capability of ["absent", "unsupported", "nonseekable"] as const) {
  test(`wc streams on the same handle when size is ${capability}`, async () => {
    const fs = await fixture({ input: "aé\n" });
    if (capability === "absent") delete fs.fileInfo;
    else fs.fileInfo = async () => {
      if (capability === "unsupported") throw new FsError("ENOTSUP");
      return { seekable: false };
    };
    const read = fs.read.bind(fs), open = fs.open.bind(fs), release = fs.release.bind(fs);
    let bytes = 0, opens = 0, releases = 0;
    fs.read = async (...args) => { const chunk = await read(...args); bytes += chunk.length; return chunk; };
    fs.open = async (...args) => { opens++; return open(...args); };
    fs.release = async (...args) => { releases++; return release(...args); };
    const result = await run("wc", ["--bytes", "input"], { fs, commands: streamCommands() });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "4 input\n");
    assert.equal(bytes, 4);
    assert.equal(opens, 1);
    assert.equal(releases, 1);
  });
}

test("wc preserves symlinks, totals, empty files and directory diagnostics", async () => {
  const fs = await fixture({ input: "1234567890", empty: "" });
  await symlinkFusePath(fs, "input", "/work/link");
  await symlinkFusePath(fs, "missing", "/work/broken");
  const read = fs.read;
  fs.read = async () => { assert.fail("regular-file byte counts must not read"); };
  for (const [args, stdout] of [
    [["-c", "link", "empty"], "10 link\n 0 empty\n10 total\n"],
    [["--bytes", "--total=only", "input", "link"], "20\n"],
    [["-c", "--total=never", "empty", "link"], " 0 empty\n10 link\n"],
    [["-c", "--total=always", "empty"], "0 empty\n0 total\n"],
  ] as const) {
    const result = await run("wc", args, { fs, commands: streamCommands() });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
  }
  const broken = await run("wc", ["-c", "broken"], { fs, commands: streamCommands() });
  assert.equal(broken.exitCode, 1);
  assert.equal(broken.stdout, "");
  assert.match(broken.stderr, /ENOENT/);
  fs.read = read;
  const directory = await run("wc", ["-c", "."], { fs, commands: streamCommands() });
  assert.equal(directory.exitCode, 1);
  assert.equal(directory.stdout, "0 .\n");
  assert.match(directory.stderr, /EISDIR/);
});

for (const code of ["EACCES", "EIO"] as const) {
  test(`wc preserves ${code} on open without disclosing the size`, async () => {
    const fs = await fixture({ input: "secret" });
    fs.open = async () => { throw new FsError(code); };
    fs.read = async () => { assert.fail("failed open must not read"); };
    const result = await run("wc", ["-c", "input"], { fs, commands: streamCommands() });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(code), result.stderr);
  });
}

test("wc counts current retained metadata after a live update and pathname replacement", async () => {
  const fs = await fixture({ input: "old", other: "new path" });
  const open = fs.open.bind(fs), getattr = fs.getattr.bind(fs);
  let changed = false;
  fs.open = async (...args) => {
    const fh = await open(...args);
    if (!changed) {
      changed = true;
      await writeFuseFile(fs, "/work/input", new TextEncoder().encode("grown input"));
      await renameFusePath(fs, "/work/other", "/work/input");
    }
    return fh;
  };
  fs.getattr = async (ino, fh, options) => {
    if (changed) assert.notEqual(fh, undefined, "count must inspect the retained handle");
    return getattr(ino, fh, options);
  };
  fs.read = async () => { assert.fail("current retained size must not read"); };
  const result = await run("wc", ["-c", "input"], { fs, commands: streamCommands() });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "11 input\n");
});

for (const streaming of [false, true]) {
  test(`wc enforces per-file byte limits with streaming=${streaming}`, async context => {
    const { fs, shell, commands } = setup();
    context.after(() => shell.dispose());
    commands.register(streamCommands().find(command => command.name === "wc")!);
    await writeFuseFile(fs, "/input", new Uint8Array(17));
    if (streaming) delete fs.fileInfo;
    const release = fs.release.bind(fs);
    let releases = 0;
    fs.release = async (...args) => { releases++; return release(...args); };
    const exact = await shell.exec("wc -c /input /input", { limits: { maxInputBytes: 17 } });
    assert.equal(exact.exitCode, 0, exact.stderr);
    assert.equal(exact.stdout, "17 /input\n17 /input\n34 total\n");
    assert.equal(releases, 2);
    await assert.rejects(shell.exec("wc -c /input", { limits: { maxInputBytes: 16 } }),
      error => error instanceof ShellLimitError && error.limit === "maxInputBytes");
    assert.equal(releases, 3);
  });
}

test("wc keeps content counts and redirected stdin streaming", async context => {
  const { fs, shell, commands } = setup();
  context.after(() => shell.dispose());
  commands.register(streamCommands().find(command => command.name === "wc")!);
  const content = new TextEncoder().encode("aé\n");
  await writeFuseFile(fs, "/input", content);
  const read = fs.read.bind(fs);
  let bytes = 0;
  fs.read = async (...args) => { const chunk = await read(...args); bytes += chunk.length; return chunk; };
  for (const [script, expected] of [
    ["wc -cl /input", "1 4 /input\n"], ["wc -cm /input", "3 4 /input\n"],
    ["wc -cw /input", "1 4 /input\n"], ["wc -cL /input", "4 2 /input\n"],
    ["wc -c < /input", "4\n"], ["wc -c - < /input", "4 -\n"],
  ]) {
    bytes = 0;
    const result = await shell.exec(script!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(bytes, content.length);
  }
});

test("wc enforces read permission even when stat exposes the length", async () => {
  const fs = await fixture({ input: "secret" });
  await setattrFusePath(fs, "/work/input", { mode: 0o200 });
  const result = await run("wc", ["-c", "input"], { fs, commands: streamCommands() });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /EACCES/);
});

test("wc streams named descriptor aliases without consuming stdin twice", async context => {
  const { shell, commands } = setup();
  context.after(() => shell.dispose());
  commands.register(streamCommands().find(command => command.name === "wc")!);
  const result = await shell.exec("wc -c /dev/stdin; wc -c -", { stdin: "aé\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "4 /dev/stdin\n0 -\n");
});

for (const stop of ["metadata error", "cancel", "cleanup during acquisition"] as const) {
  test(`wc releases its handle after ${stop}`, async () => {
    const fs = await fixture({ input: "hello" });
    const open = fs.open.bind(fs), release = fs.release.bind(fs), info = fs.fileInfo!.bind(fs);
    const controller = new AbortController();
    const cleanups: Array<() => void | Promise<void>> = [];
    let releases = 0;
    fs.open = async (...args) => {
      const handle = await open(...args);
      if (stop === "cleanup during acquisition") void cleanups[0]!();
      return handle;
    };
    fs.fileInfo = async (...args) => {
      if (stop === "metadata error") throw new FsError("EIO");
      const result = await info(...args);
      if (stop === "cancel") controller.abort(new Error("cancel count"));
      return result;
    };
    fs.release = async (...args) => { releases++; return release(...args); };
    const wc = streamCommands().find(command => command.name === "wc")!;
    const running = run("wc", ["-c", "input"], { fs, signal: controller.signal, commands: [{
      ...wc, execute: context => wc.execute({ ...context, registerCleanup(cleanup) { cleanups.push(cleanup); } }),
    }] });
    if (stop === "cancel") await assert.rejects(running, controller.signal.reason);
    else {
      const result = await running;
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(stop === "metadata error" ? "EIO" : "EBADF"), result.stderr);
    }
    await Promise.allSettled(cleanups.map(cleanup => cleanup()));
    assert.equal(releases, 1);
  });
}
