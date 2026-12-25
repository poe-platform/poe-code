import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(args: (string | Uint8Array)[], stdin = Buffer.alloc(0), fragment = 0,
  files: Record<string, Uint8Array> = {}, limits: AwkLimits = {}) {
  const fs = createMemoryFuseFileSystem();
  const values = createCommandArguments(args.map(value => typeof value === "string" ? value : shellValueFromBytes(value)));
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  try {
    for (const [path, content] of Object.entries(files)) await writeFuseFile(fs, path, content);
    const result = await createAwkCommand(limits).execute({
      command: "awk", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs,
      signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {
        const chunk = Buffer.alloc(fragment || stdin.length);
        yield Buffer.alloc(0);
        for (let offset = 0; offset < stdin.length; offset += chunk.length) {
          const size = stdin.copy(chunk, 0, offset, offset + chunk.length);
          yield chunk.subarray(0, size);
          yield Buffer.alloc(0);
        }
      } },
      stdout: { async write(chunk) { stdout.push(Buffer.from(chunk)); } },
      stderr: { async write(chunk) { stderr.push(Buffer.from(chunk)); } },
    });
    return { ...result, stdout: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString() };
  } finally { await fs.destroy(); }
}

const join = (...parts: (string | Uint8Array)[]) => Buffer.concat(parts.map(part => Buffer.from(part)));
const success = (stdout: Uint8Array) => ({ exitCode: 0, stdout: Buffer.from(stdout).toString("hex"), stderr: "" });
const spellings = (short: string, long: string, value: Uint8Array): (string | Uint8Array)[][] => [
  [short, value], [join(short, value)], [long, value], [join(long, "=", value)],
];

// Recorded GNU awk 5.2.1, LC_ALL=C: preserve FF/FE and the distinct UTF-8,
// replacement-character and ASCII controls. No native subprocess is needed.
for (const hex of ["ff", "fe", "c3a9", "efbfbd", "3a"]) {
  const value = Buffer.from(hex, "hex");
  const input = join("a", value, "b", value, "c\n");
  const source = join('BEGIN {printf "<%s>","', value, '"}');
  for (const fragment of [0, 1, 3]) {
    test(`argument bytes ${hex}, reused stdin fragments ${fragment || "whole"}`, async () => {
      for (const args of spellings("-F", "--field-separator", value)) {
        assert.deepEqual(await run([...args, "{print $2}"], input, fragment), success(Buffer.from("b\n")));
      }
      for (const args of spellings("-v", "--assign", join("x=", value))) {
        assert.deepEqual(await run([...args, 'BEGIN {printf "<%s>",x}']), success(join("<", value, ">")));
      }
      assert.deepEqual(await run(['{printf "<%s>",x}', join("x=", value)], input, fragment), success(join("<", value, ">")));
      for (const args of [[source], ...spellings("-e", "--source", source)]) {
        assert.deepEqual(await run(args, input, fragment), success(join("<", value, ">")));
      }
    });
  }

  test(`argument bytes ${hex} in the attached-F shortcut and file source`, async () => {
    const files = { "/input": input, "/program": source };
    assert.deepEqual(await run([join("-F", value), "{print $2}", "/input"], undefined, 0, files), success(Buffer.from("b\n")));
    assert.deepEqual(await run(["-F:", source, "/input"], undefined, 0, files), success(join("<", value, ">")));
    assert.deepEqual(await run(["-f", "/program"], undefined, 0, files), success(join("<", value, ">")));
  });

  test(`assignment bytes ${hex} remain deferred between files and visible in ARGV`, async () => {
    const source = 'BEGIN {printf "B<%s><%s>",x,ARGV[2]} {printf "%d/%d/%d<%s>",ARGIND,NR,FNR,x} END {printf "E<%s>",x}';
    const args = ["-v", "x=start", source, "/one", join("x=", value), "/two", "x=end"];
    assert.deepEqual(await run(args, undefined, 0, { "/one": Buffer.from("a\n"), "/two": Buffer.from("b\n") }),
      success(join("B<start><x=", value, ">1/1/1<start>3/2/1<", value, ">E<end>")));
  });
}

test("raw argument values still decode awk escapes", async () => {
  const value = Buffer.from("ff5c6e", "hex");
  for (const args of spellings("-v", "--assign", join("x=", value))) {
    assert.deepEqual(await run([...args, 'BEGIN {printf "%s",x}']), success(Buffer.from("ff0a", "hex")));
  }
  assert.deepEqual(await run(['{printf "%s",x}', join("x=", value)], Buffer.from("a\n")), success(Buffer.from("ff0a", "hex")));
});

test("inline source limits count original bytes", async () => {
  const source = join('#', Buffer.alloc(30, 0xff));
  assert.deepEqual(await run([source], undefined, 0, {}, { maxBufferBytes: source.length }), success(Buffer.alloc(0)));
  const result = await run([source], undefined, 0, {}, { maxBufferBytes: source.length - 1 });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /text buffer limit exceeded/);
});
