import "../../src/commands/execution.js";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { basicCommands } from "../../src/commands/basic.js";
import { streamCommands } from "../../src/commands/streams.js";
import { ShellLimitError } from "../../src/shell/types.js";

for (const interpreter of ["echo", "head -1", "cat"]) test(`${interpreter} shebang reads stay bounded as the body grows`, async t => {
  const { fs, shell, commands } = setup();
  t.after(() => shell.dispose());
  for (const command of [...basicCommands(), ...streamCommands()]) if (["echo", "cat", "head"].includes(command.name)) commands.register(command);
  const read = fs.read;
  let reads = 0, bytes = 0;
  fs.read = async (...args) => {
    const chunk = await read(...args);
    reads++;
    bytes += chunk.byteLength;
    return chunk;
  };
  for (const size of [4 * 1024 * 1024, 1024 * 1024, 1024]) {
    await writeFuseFile(fs, "/job", new TextEncoder().encode(`#!/bin/${interpreter}\n#${"a".repeat(size)}`), { mode: 0o755 });
    reads = bytes = 0;
    const expected = await shell.exec(`${interpreter} /job`);
    const baseline = { reads, bytes };
    reads = bytes = 0;
    const actual = await shell.exec("/job");
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.equal(expected.stderr, "");
    assert.equal(actual.stdout, expected.stdout);
    assert.ok(reads - baseline.reads <= 1, `${size} byte body added ${reads - baseline.reads} reads`);
    assert.ok(bytes - baseline.bytes <= 65536, `${size} byte body added ${bytes - baseline.bytes} bytes`);
  }
});

for (const header of ["", "#!/bin/bash\n", "#!/usr/bin/env -S sh\n"]) test(`shell source continues from the buffered header: ${JSON.stringify(header)}`, async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  const data = new TextEncoder().encode(`${header}#${"a".repeat(70000)}\nsay é\n`);
  await writeFuseFile(fs, "/job", data, { mode: 0o755 });
  const read = fs.read;
  let transferred = 0;
  fs.read = async (...args) => { const bytes = await read(...args); transferred += bytes.byteLength; return bytes; };
  const maxSourceBytes = data.byteLength + 4;
  const result = await shell.exec("/job", { limits: { maxSourceBytes } });
  assert.equal(result.stdout, "é\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(transferred, data.byteLength);
  await assert.rejects(shell.exec("/job", { limits: { maxSourceBytes: maxSourceBytes - 1 } }),
    error => error instanceof ShellLimitError && error.limit === "maxSourceBytes");
});

for (const header of ["#!/bin/probe two words", "#!/usr/bin/env -S probe 'two words'", `#!${" ".repeat(65536)} /bin/probe two words`]) {
  test(`split header preserves interpreter arguments: ${header.slice(0, 40)}`, async t => {
    const { fs, shell, commands } = setup();
    t.after(() => shell.dispose());
    await writeFuseFile(fs, "/job", new TextEncoder().encode(`${header}\n#${"a".repeat(70000)}`), { mode: 0o755 });
    const read = fs.read;
    let transferred = 0;
    fs.read = async (ino, handle, offset, length, options) => {
      const bytes = await read(ino, handle, offset, Math.min(length, 257), options);
      transferred += bytes.byteLength;
      return bytes;
    };
    commands.register({ name: "probe", execute({ args }) {
      assert.deepEqual(args, ["two words", "/job", "arg"]);
      return { exitCode: 7 };
    } });
    const result = await shell.exec("/job arg");
    assert.equal(result.exitCode, 7, result.stderr);
    assert.equal(result.stderr, "");
    assert.ok(transferred <= header.length + 257);
  });
}

for (const failure of ["none", "header", "body", "unsupported", "interpreter", "cancel", "cancel-body", "release"] as const) test(`script handles close after ${failure}`, async t => {
  const { fs, shell, commands } = setup();
  t.after(() => shell.dispose());
  const controller = new AbortController();
  const reason = new Error("cancel header read");
  const header = failure === "unsupported" ? "#!/missing/interpreter" : (failure === "body" || failure === "cancel-body") ? "#!/bin/bash" : "#!/bin/probe";
  await writeFuseFile(fs, "/job", new TextEncoder().encode(`${header}\n#${"a".repeat(70000)}`), { mode: 0o755 });
  let opened = 0;
  const openSnapshot = fs.openSnapshot!, release = fs.release, read = fs.read;
  fs.openSnapshot = async (...args) => { const handle = await openSnapshot(...args); opened++; return handle; };
  fs.release = async (...args) => {
    opened--;
    await release(...args);
    if (failure === "release") throw new FsError("EIO");
  };
  fs.read = async (...args) => {
    if (failure === "header" || failure === "body" && args[2] > 0n) throw new FsError("EIO");
    const bytes = await read(...args);
    if (failure === "cancel" || failure === "cancel-body" && args[2] > 0n) controller.abort(reason);
    return bytes;
  };
  commands.register({ name: "probe", execute() {
    if (failure === "interpreter") throw new Error("interpreter failed");
    return { exitCode: 0 };
  } });
  const execution = shell.exec("/job", { signal: controller.signal });
  if (failure === "cancel" || failure === "cancel-body") await assert.rejects(execution, error => error === reason);
  else {
    const result = await execution;
    assert.equal(result.exitCode === 0, failure === "none", result.stderr);
    if (failure === "release") assert.equal(result.exitCode, 126);
  }
  assert.equal(opened, 0);
});

test("an unterminated shebang dispatches at EOF", async t => {
  const { fs, shell, commands } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/job", new TextEncoder().encode("#!/bin/probe"), { mode: 0o755 });
  commands.register({ name: "probe", async execute({ fs }) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/job")), "#!/bin/probe");
    return { exitCode: 0 };
  } });
  assert.equal((await shell.exec("/job")).exitCode, 0);
});

for (const header of ["#!/bin/probe\n", "#!/bin/bash\n"]) test(`script reading falls back without snapshots: ${header.trim()}`, async t => {
  const { fs, shell, commands } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/job", new TextEncoder().encode(`${header}#${"a".repeat(70000)}\nsay ok\n`), { mode: 0o755 });
  fs.openSnapshot = async () => { throw new FsError("ENOTSUP"); };
  const open = fs.open, release = fs.release, read = fs.read;
  let opened = 0, reads = 0;
  fs.open = async (...args) => { const handle = await open(...args); opened++; return handle; };
  fs.release = async (...args) => { opened--; return release(...args); };
  fs.read = async (...args) => { reads++; return read(...args); };
  commands.register({ name: "probe", execute: () => ({ exitCode: 0 }) });
  const result = await shell.exec("/job");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, header.includes("bash") ? "ok\n" : "");
  assert.equal(reads, header.includes("bash") ? 3 : 1);
  assert.equal(opened, 0);
});

test("resumed shell source enforces the byte limit even with stale size metadata", async t => {
  const { fs, shell } = setup();
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/job", new TextEncoder().encode(`#!/bin/bash\n#${"a".repeat(70000)}`), { mode: 0o755 });
  const lookup = fs.lookup;
  fs.lookup = async (...args) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, size: 0n } };
  };
  await assert.rejects(shell.exec("/job", { limits: { maxSourceBytes: 65540 } }),
    error => error instanceof ShellLimitError && error.limit === "maxSourceBytes");
});
