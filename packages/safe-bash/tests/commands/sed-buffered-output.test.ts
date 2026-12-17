import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, type FuseFileHandle } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSedCommand } from "safe-bash-command-sed";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell, ShellLimitError } from "../../src/shell/index.js";

for (const program of ["w /output", "s/./&/w /output"]) for (const limit of [0, 3, 4, 5, 7, 8, 12]) {
  test(`buffered sed ${program} retains admitted records with output limit ${limit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("one\ntwo\ntri\n"));
    const handles = new Set<FuseFileHandle>();
    const open = fs.open.bind(fs), snapshot = fs.openSnapshot!.bind(fs), create = fs.create!.bind(fs), release = fs.release.bind(fs);
    fs.open = async (...args) => { const handle = await open(...args); handles.add(handle); return handle; };
    fs.openSnapshot = async (...args) => { const handle = await snapshot(...args); handles.add(handle); return handle; };
    fs.create = async (...args) => { const entry = await create(...args); handles.add(entry.fh); return entry; };
    fs.release = async (...args) => { assert.ok(handles.delete(args[1])); await release(...args); };
    const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]), limits: { maxOutputBytes: limit } });
    try {
      if (limit < 12) await assert.rejects(shell.exec(`sed -n '${program}' /input`), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      else assert.equal((await shell.exec(`sed -n '${program}' /input`)).exitCode, 0);
      assert.equal(handles.size, 0);
      fs.open = open; fs.openSnapshot = snapshot; fs.create = create; fs.release = release;
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "one\ntwo\ntri\n".slice(0, Math.floor(limit / 4) * 4));
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const maxOutputBytes of [2400, Infinity]) for (const program of ["w /output", "s/alpha/omega/w /output"]) {
  test(`shell coalesces sed ${program} with allowance ${maxOutputBytes}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = "line 000000: alpha beta\n".repeat(100);
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const writes: number[] = [];
    const write = fs.write!.bind(fs);
    fs.write = async (...args) => { writes.push(args[3].length); return write(...args); };
    const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]), limits: { maxOutputBytes } });
    try {
      assert.equal((await shell.exec(`sed -n '${program}' /input`)).exitCode, 0);
      assert.deepEqual(writes, [input.length]);
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), program.startsWith("s") ? input.replaceAll("alpha", "omega") : input);
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

for (const unbuffered of [false, true]) {
  test(`sed preserves write/read visibility with unbuffered=${unbuffered}`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", Buffer.from("one\ntwo\n"));
    const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
    try {
      const result = await shell.exec(`sed -n ${unbuffered ? "-u" : ""} -e 'w /output' -e 'r /output' /input`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stdout, unbuffered ? "one\none\ntwo\n" : "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "one\ntwo\n");
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}

test("sed shares record admission with prior stdout writes", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", Buffer.from("one\ntwo\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]), limits: { maxOutputBytes: 12 } });
  try {
    await assert.rejects(shell.exec("sed -e 's/o/O/w /output' -e p /input"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), "One\n");
  } finally { await shell.dispose(); await fs.destroy(); }
});

test("sed exposes a full buffer to a later script read at the existing flush boundary", async () => {
  const fs = createMemoryFuseFileSystem();
  const first = "a".repeat(4095) + "\n";
  await writeFuseFile(fs, "/input", Buffer.from(first + "b\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  try {
    const result = await shell.exec("sed -n -e 'w /output' -e 'r /output' /input");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, first);
    assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), first + "b\n");
  } finally { await shell.dispose(); await fs.destroy(); }
});

for (const [limit, retained] of [[4079, 4056], [4080, 4080], [4095, 4080], [4096, 4096], [4103, 4096], [4104, 4104]] as const) {
  test(`sed preserves split-record admission at the flush boundary with limit ${limit}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = "line 000000: alpha beta\n".repeat(1000);
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]), limits: { maxOutputBytes: limit } });
    try {
      await assert.rejects(shell.exec("sed -n 'w /output' /input"), error => error instanceof ShellLimitError && error.limit === "maxOutputBytes");
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), input.slice(0, retained));
    } finally { await shell.dispose(); await fs.destroy(); }
  });
}
