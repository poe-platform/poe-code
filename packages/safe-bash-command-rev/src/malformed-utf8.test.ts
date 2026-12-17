import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createRevCommand } from "./index.js";

// util-linux 2.41 fgetwc_or_err exits before reversing a malformed record.
// Its C.UTF-8 diagnostic uses glibc's EILSEQ message, without a filename.
const failure = "rev: fgetwc() failed: Invalid or incomplete multibyte or wide character\n";

for (const fixture of [
  { name: "invalid byte after a valid prefix", input: [97, 98, 255, 99, 10], output: "" },
  { name: "invalid first byte", input: [255, 10], output: "" },
  { name: "truncated UTF-8 at EOF", input: [97, 226, 130], output: "" },
  { name: "earlier completed records", input: [97, 98, 10, 99, 100, 10, 101, 255, 10], output: "ba\ndc\n" },
]) {
  test(`rev stops on ${fixture.name}`, async () => {
    const values = createCommandArguments([]);
    let stdout = "", stderr = "";
    let closed = false;
    const result = await createRevCommand().execute({
      command: "rev", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" },
      fs: createMemoryFuseFileSystem(),
      stdin: { async *[Symbol.asyncIterator]() {
        try { yield Uint8Array.from(fixture.input); }
        finally { closed = true; }
      } },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 1, stdout: fixture.output, stderr: failure });
    assert.equal(closed, true);
  });
}

test("rev does not open later files after malformed UTF-8", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Uint8Array.from([97, 98, 255, 99, 10]);
  await writeFuseFile(fs, "/bad", input);
  await writeFuseFile(fs, "/later", new TextEncoder().encode("later\n"));
  const values = createCommandArguments(["bad", "later", "missing"]);
  let stdout = "", stderr = "";
  const result = await createRevCommand().execute({
    command: "rev", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" }, fs,
    stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 1, stdout: "", stderr: failure });
  assert.deepEqual(await readFuseFile(fs, "/bad"), input);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/later")), "later\n");
});

test("rev preserves valid split UTF-8 and an unterminated tail", async () => {
  const values = createCommandArguments([]);
  let stdout = "", stderr = "";
  const result = await createRevCommand().execute({
    command: "rev", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C.UTF-8" },
    fs: createMemoryFuseFileSystem(),
    stdin: { async *[Symbol.asyncIterator]() {
      yield Uint8Array.from([97, 195]);
      yield Uint8Array.from([169, 10, 98, 99]);
    } },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: "éa\ncb", stderr: "" });
});
