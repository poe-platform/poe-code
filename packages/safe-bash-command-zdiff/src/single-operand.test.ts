import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createZdiffCommand } from "./index.js";

async function compare(args: string[], files: Record<string, Uint8Array>, maxDecodedBytes = 100) {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [name, bytes] of Object.entries(files)) await writeFuseFile(fs, name, bytes);
    const carrier = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createZdiffCommand({ maxDecodedBytes }).execute({
      command: "zdiff", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {},
      stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    for (const [name, bytes] of Object.entries(files)) {
      assert.deepEqual(await readFuseFile(fs, name), new Uint8Array(bytes));
    }
    return { exitCode: result.exitCode, stdout, stderr };
  } finally { await fs.destroy(); }
}

// GNU gzip 1.12 zdiff's single-file branch strips these suffixes and uses gzip -cd.
for (const suffix of [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz"]) {
  test(`zdiff infers the raw counterpart for ${suffix}`, async () => {
    assert.deepEqual(await compare([`./a${suffix}`], {
      [`/a${suffix}`]: gzipSync("hi\n"), "/a": new TextEncoder().encode("hi\n"),
    }), { exitCode: 0, stdout: "", stderr: "" });
  });
}

test("zdiff rejects plain text in single-file mode but accepts it with two operands", async () => {
  const files = { "/a.gz": new TextEncoder().encode("hi\n"), "/a": new TextEncoder().encode("hi\n") };
  const result = await compare(["a.gz"], files);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /not in gzip format/);
  assert.deepEqual(await compare(["a.gz", "a"], files), { exitCode: 0, stdout: "", stderr: "" });
});

test("zdiff leaves the inferred counterpart undecoded", async () => {
  const raw = gzipSync("hi\n");
  assert.deepEqual(await compare(["a.gz"], { "/a.gz": gzipSync(raw), "/a": raw }), {
    exitCode: 0, stdout: "", stderr: "",
  });
});

test("zdiff reports single-file differences in compressed-then-raw order", async () => {
  assert.deepEqual(await compare(["a.tgz"], {
    "/a.tgz": gzipSync("old\n"), "/a": new TextEncoder().encode("new\n"),
  }), { exitCode: 1, stdout: "1c1\n< old\n---\n> new\n", stderr: "" });
});

test("zdiff counts the raw counterpart in its shared decoded-byte budget", async () => {
  const result = await compare(["a.gz"], {
    "/a.gz": gzipSync("hi\n"), "/a": new TextEncoder().encode("hi\n"),
  }, 5);
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /decompression decoded byte limit exceeded/);
});

test("zdiff rejects an unknown single-file suffix", async () => {
  const result = await compare(["a.txt"], { "/a.txt": gzipSync("hi\n") });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /a.txt: unknown compressed file extension/);
});

// GNU diffutils 3.10 quotes control characters in filenames, but copies labels verbatim.
for (const name of ["plain", "a\tb", "a\nb", "a\rb"]) {
  test(`zdiff compares Unix filenames and preserves labels: ${JSON.stringify(name)}`, async () => {
    const files = { [`/${name}.gz`]: gzipSync("old\n"), [`/${name}`]: new TextEncoder().encode("new\n") };
    assert.deepEqual(await compare([`${name}.gz`], files), {
      exitCode: 1, stdout: "1c1\n< old\n---\n> new\n", stderr: "",
    });
    assert.deepEqual(await compare(["-u", "-L", name, "-L", "after", `${name}.gz`, name], files), {
      exitCode: 1, stdout: `--- ${name}\n+++ after\n@@ -1 +1 @@\n-old\n+new\n`, stderr: "",
    });
    const unified = await compare(["-u", `${name}.gz`, name], files);
    assert.equal(unified.exitCode, 1, unified.stderr);
    assert.equal(unified.stderr, "");
    const quoted = name.replaceAll("\t", "\\t").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
    assert.equal(unified.stdout.split("\n")[0]!.split("\t")[0], `--- ${name === "plain" ? `${name}.gz` : `"${quoted}.gz"`}`);
    assert.equal(unified.stdout.split("\n")[1]!.split("\t")[0], `+++ ${name === "plain" ? name : `"${quoted}"`}`);
  });
}
