import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import * as entry from "../../src/index.js";

for (const command of ["hexdump -C", "hd"]) {
  test(`${command} offers util-linux counts and preserves partial rows across files`, async () => {
    const fs = entry.createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/one", new TextEncoder().encode("abcdefghijklmnop"));
    await writeFuseFile(fs, "/two", new TextEncoder().encode("abc"));
    const shell = new entry.Shell({ fs: fs }).use(entry.agentCommands({ hexdump: { dialect: "util-linux" } }));
    try {
      const full = "00000000  61 62 63 64 65 66 67 68  69 6a 6b 6c 6d 6e 6f 70  |abcdefghijklmnop|\n";
      const partial = "00000010  61 62 63                                          |abc|\n00000013\n";
      const result = await shell.exec(`${command} -n1KiB /one /two`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, full + partial, ""]);
    } finally { await shell.dispose(); }
  });
}

test("hexdump dialect selection retains explicit BSD count parsing", async () => {
  for (const options of [{}, { dialect: "bsd" as const }]) {
    const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()) }).use(entry.hexdumpCommands(options));
    try {
      assert.equal((await shell.exec("hexdump -C -n0x1", { stdin: "abc" })).stdout,
        options.dialect === "bsd" ? "" : "00000000  61                                                |a|\n00000001\n");
    } finally { await shell.dispose(); }
  }
});

test("the default preset registers hexdump and hd and exposes their public factories", () => {
  const names = entry.createAgentCommands().map(command => command.name);
  assert.deepEqual(names.filter(name => name === "hexdump" || name === "hd"), ["hexdump", "hd"]);
  for (const name of ["createHexdumpCommand", "createHdCommand", "createHexdumpCommands", "hexdumpCommands"]) {
    assert.ok(name in entry, `Missing public export: ${name}`);
  }
});

for (const command of ["hexdump -C", "hd"]) {
  test(`a saved VFS workflow executes ${command} with exact binary-file output`, async () => {
    const fs = entry.createMemoryFuseFileSystem();
    const encoder = new TextEncoder();
    const source = `${command} "$1" > "$2"\n`;
    const input = Uint8Array.of(0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
    const expected = encoder.encode("00000000  00 01 02 03 04 05 06 07  08 09 0a 0b 0c 0d 0e 0f  |................|\n00000010\n");
    await mkdirFusePath(fs, "/work");
    await writeFuseFile(fs, "/work/saved.sh", encoder.encode(source));
    await writeFuseFile(fs, "/work/input.bin", input);
    const shell = new entry.Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(entry.agentCommands());
    try {
      const result = await shell.exec("sh saved.sh input.bin output.txt");
      assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { status: 0, stdout: "", stderr: "" });
      assert.deepEqual(await readFuseFile(fs, "/work/output.txt"), expected);
      assert.deepEqual(await readFuseFile(fs, "/work/input.bin"), input);
      assert.deepEqual(await readFuseFile(fs, "/work/saved.sh"), encoder.encode(source));
    } finally { await shell.dispose(); }
  });
}

for (const command of ["hexdump", "hd"]) {
  test(`the aggregate forwards ${command} limits without consulting nested replacement`, async () => {
    const options = { limits: { maxArguments: 1 } };
    Object.defineProperty(options, "replace", { enumerable: true, get() { throw new Error("Unexpected nested replace"); } });
    const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()), env: { LC_ALL: "C" } })
      .use(entry.agentCommands({ hexdump: options }));
    try {
      const result = await shell.exec(`${command} -v absent`);
      assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        status: 1, stdout: "", stderr: `${command}: argument count limit exceeded\n`,
      });
    } finally { await shell.dispose(); }
  });
}

test("agent commands stream stdin through hexdump", async () => {
  const shell = new entry.Shell({ fs: entry.createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("printf AB | hexdump -o");
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: 0, stdout: `0000000  041101${" ".repeat(56)}\n0000002\n`, stderr: "",
    });
  } finally { await shell.dispose(); }
});
