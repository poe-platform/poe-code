import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createQpdfCommand, runQpdfCli, runQpdfCliSync} from "./index.js";

const {cases} = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/attachment-inspection.json", import.meta.url), "utf8"));
const input = Buffer.from(cases.sorted.pdf, "base64");
const listing = "alpha -> 4,0\nbeta -> 8,0\n";

for (const route of ["sync", "async", "command"]) for (const key of ["alpha", "missing"]) for (const reverse of [false, true]) {
  test(`qpdf preserves the listing on stderr while extracting ${key} through ${route}, reverse=${reverse}`, async () => {
    const options = ["--list-attachments", `--show-attachment=${key}`];
    const args = ["in.pdf", ...(reverse ? options.reverse() : options)];
    const expected = key === "alpha" ? [0, "ABC", listing] : [2, "", listing + "qpdf: attachment missing not found\n"];
    if (route !== "command") {
      const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, new Map([["in.pdf", input]]));
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], expected);
      return;
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/in.pdf", input);
    const argumentValues = createCommandArguments(args);
    let stdout = "", stderr = "";
    const result = await createQpdfCommand().execute({command: "qpdf", args: argumentValues.args, argumentValues,
      cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.deepEqual([result.exitCode, stdout, stderr], expected);
    assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(input));
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

test("qpdf bounds the attachment listing before writing stderr", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.pdf", input);
  const argumentValues = createCommandArguments(["in.pdf", "--list-attachments", "--show-attachment=alpha"]);
  let stdout = "", stderr = "";
  await assert.rejects(async () => createQpdfCommand({limits: {maxOutputBytes: listing.length - 1}}).execute({command: "qpdf", args: argumentValues.args, argumentValues,
    cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}}), /Output byte limit exceeded/);
  assert.deepEqual([stdout, stderr], ["", ""]);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
