import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZdiffCommand } from "./index.js";

async function compare(args: string[], files: Record<string, Uint8Array>, stdin = new Uint8Array(), maxDecodedBytes = 100) {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, name, bytes);
    const carrier = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createZdiffCommand({ maxDecodedBytes }).execute({
      command: "zdiff", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
      stdin: toByteSource(stdin), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    for (const [name, bytes] of Object.entries(files)) {
      assert.deepEqual(await readFuseFile(fs, name), new Uint8Array(bytes));
    }
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// GNU gzip 1.12 zdiff dispatches two operands by *[-.]gz*, *[-.][zZ], *.t[ga]z, or stdin.
// Other names go directly to diff, even when their contents have gzip magic bytes.
for (const name of ["a.bin", "a", "a.GZ", "a.z.backup"]) {
  test(`zdiff compares ${name} as raw bytes`, async () => {
    const plain = new TextEncoder().encode("hi\n");
    const files = { [`/${name}`]: gzipSync(plain), "/b": plain };
    assert.deepEqual(await compare([name, "b"], files), {
      exitCode: 1, stdout: `Binary files ${name} and b differ\n`, stderr: "",
    });
    assert.deepEqual(await compare(["b", name], files), {
      exitCode: 1, stdout: `Binary files b and ${name} differ\n`, stderr: "",
    });
  });
}

for (const suffix of [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz", ".gz.backup", "-gzip"]) {
  test(`zdiff decodes ${suffix} while leaving its other operand raw`, async () => {
    const raw = gzipSync("hi\n");
    const files = { [`/a${suffix}`]: gzipSync(raw), "/b.bin": raw };
    assert.deepEqual(await compare([`./a${suffix}`, "b.bin"], files), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await compare(["b.bin", `./a${suffix}`], files), { exitCode: 0, stdout: "", stderr: "" });
  });
}

test("zdiff decodes stdin and both recognized file operands", async () => {
  const compressed = gzipSync("hi\n");
  const files = { "/a.gz": compressed, "/b.gz": compressed };
  assert.deepEqual(await compare(["a.gz", "b.gz"], files), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await compare(["-", "a.gz"], files, compressed), { exitCode: 0, stdout: "", stderr: "" });
  assert.deepEqual(await compare(["a.gz", "-"], files, compressed), { exitCode: 0, stdout: "", stderr: "" });
});

test("zdiff charges raw gzip bytes to the shared decoded-byte budget", async () => {
  const raw = gzipSync("hi\n");
  const result = await compare(["a.bin", "b.bin"], { "/a.bin": raw, "/b.bin": raw }, undefined, raw.length * 2 - 1);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /decompression decoded byte limit exceeded/);
});
