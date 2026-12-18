import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { basicCommands } from "../../src/commands/basic.js";

test("coalesces output process substitution records without losing bytes", async context => {
  const fs = createMemoryFuseFileSystem();
  let writes = 0;
  let releases = 0;
  const write = fs.write!.bind(fs);
  const release = fs.release.bind(fs);
  fs.write = (...args) => { writes++; return write(...args); };
  fs.release = (...args) => { releases++; return release(...args); };
  const shell = new Shell({ fs, limits: { maxOutputBytes: 100000 } });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  const result = await shell.exec('{ for i in {1..1000}; do echo "$i"; done; } > >(mapfile a; echo "${#a[@]}"; echo "${a[@]}")');

  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `1000\n${Array.from({ length: 1000 }, (_, i) => `${i + 1}\n`).join(" ")}\n`, ""]);
  assert.ok(writes < 20, `expected coalesced spool writes, got ${writes}`);
  assert.equal(releases, 1);
});

test("preserves borrowed bytes across buffer boundaries and short spool writes", async context => {
  const fs = createMemoryFuseFileSystem();
  const write = fs.write!.bind(fs);
  const sizes: number[] = [];
  fs.write = (ino, fh, offset, bytes, options) => {
    sizes.push(bytes.length);
    return write(ino, fh, offset, bytes.subarray(0, 701), options);
  };
  const shell = new Shell({ fs });
  context.after(() => shell.dispose());
  const expected: number[] = [];
  const received: number[] = [];
  shell.register({ name: "produce", async execute(command) {
    for (const length of [16381, 8, 32769]) {
      const bytes = Uint8Array.from({ length }, (_, i) => i % 256);
      expected.push(...bytes);
      await command.stdout.write(bytes);
      bytes.fill(0);
    }
    return { exitCode: 0 };
  } });
  shell.register({ name: "consume", async execute(command) {
    for await (const bytes of command.stdin) received.push(...bytes);
    return { exitCode: 0 };
  } });

  const result = await shell.exec("produce > >(consume)");

  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.deepEqual(received, expected);
  assert.ok(sizes.length < 100);
  assert.ok(sizes.every(size => size <= 16384));
});

test("flushes buffered records only after the last retained descriptor closes", async context => {
  const fs = createMemoryFuseFileSystem();
  let writes = 0;
  const write = fs.write!.bind(fs);
  fs.write = (...args) => { writes++; return write(...args); };
  const shell = new Shell({ fs });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  const result = await shell.exec('f(){ local label=before; exec 3> >(mapfile -t a; echo "$label:${a[*]}"); }; f; label=after; echo first >&3; exec 4>&3; exec 3>&-; echo second >&4; exec 4>&-; echo done');

  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "before:first second\ndone\n", ""]);
  assert.equal(writes, 1);
});

for (const length of [7, 16384]) {
  test(`releases the spool on cancellation with ${length} pending bytes`, async context => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("cancel output substitution");
    let writes = 0;
    let releases = 0;
    let consumed = false;
    const release = fs.release.bind(fs);
    fs.release = (...args) => { releases++; return release(...args); };
    fs.write = async () => {
      writes++;
      controller.abort(reason);
      throw reason;
    };
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    shell.register({ name: "produce", async execute(command) {
      await command.stdout.write(new Uint8Array(length));
      controller.abort(reason);
      command.signal.throwIfAborted();
      return { exitCode: 0 };
    } });
    shell.register({ name: "consume", async execute() {
      consumed = true;
      return { exitCode: 0 };
    } });

    await assert.rejects(shell.exec("produce > >(consume)", { signal: controller.signal }), error => error === reason);

    assert.equal(consumed, false);
    assert.equal(writes, length < 16384 ? 0 : 1);
    assert.equal(releases, 1);
  });
}

for (const maxOutputBytes of [3, 4]) {
  test(`counts buffered producer and consumer output against limit ${maxOutputBytes}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), limits: { maxOutputBytes } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());
    const execution = shell.exec('echo x > >(read first; echo "$first")');
    if (maxOutputBytes === 3) await assert.rejects(execution, { name: "ShellLimitError", limit: "maxOutputBytes" });
    else assert.equal((await execution).stdout, "x\n");
  });
}

test("releases the spool when the final buffered write fails", async context => {
  const fs = createMemoryFuseFileSystem();
  let releases = 0;
  const release = fs.release.bind(fs);
  fs.release = (...args) => { releases++; return release(...args); };
  fs.write = async () => 0;
  const shell = new Shell({ fs });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  await assert.rejects(shell.exec('echo x > >(read first; echo "$first")'), { code: "EIO" });
  assert.equal(releases, 1);
});
