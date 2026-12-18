import assert from "node:assert/strict";
import test from "node:test";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bzip2 applies environment long options after command-line short options", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bzip2Commands());
  t.after(() => shell.dispose());
  const input = "mixed environment selectors\n";
  const encoded = await shell.exec("BZIP2='--fast --compress' bzip2 -9dc", { stdin: input });
  assert.equal(encoded.exitCode, 0, encoded.stderr);
  assert.equal(encoded.stdout.slice(0, 4), "BZh1");
  const result = await shell.exec("BZIP2=--fast bzip2 --compress -9dc | bzip2 --decompress -zc", { stdin: input });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, input);
});

test("bundled bzip2 preserves informational and verbose stderr through shell execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bzip2Commands());
  t.after(() => shell.dispose());
  const version = await shell.exec("bzip2 --version");
  assert.equal(version.exitCode, 0, version.stderr);
  assert.equal(version.stdout, "");
  assert.ok(version.stderr.includes("libbz2-rs-sys-0.2.7"), version.stderr);
  const result = await shell.exec("bzip2 --repetitive-fast -vvc | bzcat", { stdin: "hello world\n".repeat(20) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "hello world\n".repeat(20));
  assert.ok(result.stderr.includes("--repetitive-fast is redundant"), result.stderr);
  assert.ok(result.stderr.includes("block 1: crc = 0xdb774737"), result.stderr);
  assert.ok(result.stderr.includes("240 in, 62 out."), result.stderr);
});
