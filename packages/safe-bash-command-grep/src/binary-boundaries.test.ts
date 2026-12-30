import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";
import { createGrepAliases } from "./aliases.js";

// Recorded GNU grep 3.11, LC_ALL=C: NUL separates binary match subjects.
for (const [input, args, stdout, exitCode, report] of [
  ["left\0hit\n", ["-x", "hit"], "", 0, true],
  ["left\0hit\0right\n", ["-E", "^hit$"], "", 0, true],
  ["hit\0right\n", ["-Fx", "hit"], "", 0, true],
  ["hit\0", ["-x", "hit"], "", 0, true],
  ["left\0hit\n", ["-qx", "hit"], "", 0, false],
  ["left\0hit\n", ["-lx", "hit"], "(standard input)\n", 0, false],
  ["left\0hit\n", ["-Lx", "hit"], "", 0, false],
  ["left\0hit\n", ["-cx", "hit"], "1\n", 0, false],
  ["left\0hit\n", ["-ax", "hit"], "", 1, false],
  ["left\0hit\n", ["-Ix", "hit"], "", 1, false],
  ["left\nhit\nright\n", ["-x", "hit"], "hit\n", 0, false],
  ["left hit right\n", ["-x", "hit"], "", 1, false],
  ["left hit right\n", ["-Lx", "hit"], "(standard input)\n", 1, false],
  ["left\0miss\n", ["-x", "hit"], "", 1, false],
  ["left\0hit\n", ["-zx", "hit"], "", 1, false],
  ["left\0hit\0right\n", ["-zx", "hit"], "hit\0", 0, false],
] as const) {
  for (const chunkSize of [1, Infinity]) test(`grep binary boundaries ${JSON.stringify([input, args, chunkSize])}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let out = "", err = "", closed = false;
    try {
      const bytes = Buffer.from(input);
      const result = await createGrepCommand().execute({
        command: "grep", args, cwd: "/", env: { LC_ALL: "C" }, fs,
        stdin: (async function* () {
          try {
            for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
          } finally { closed = true; }
        })(), signal: new AbortController().signal,
        stdout: { async write(bytes) { out += Buffer.from(bytes).toString(); } },
        stderr: { async write(bytes) { err += Buffer.from(bytes).toString(); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout: out, stderr: err, closed }, {
        exitCode, stdout, stderr: report ? "grep: (standard input): binary file matches\n" : "", closed: true,
      });
    } finally { await fs.destroy(); }
  });
}

const grep = createGrepCommand();
for (const command of [grep, ...createGrepAliases(grep)]) test(`${command.name} matches NUL-separated file segments`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/data", Buffer.from("left\0hit\n"));
    let stderr = "";
    const result = await command.execute({
      command: command.name, args: ["-x", "hit", "data"], cwd: "/", env: { LC_ALL: "C" }, fs,
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("binary data must not be printed"); } },
      stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
    });
    assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: `${command.name}: data: binary file matches\n` });
  } finally { await fs.destroy(); }
});
