import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, evalSyncChecksum } from "./index.js";

const hash = "d41d8cd98f00b204e9800998ecf8427e";
// GNU coreutils 9.7 digest.c: the first untagged record selects the
// invocation's format; tagged records and invalid digests do not select it.
for (const [name, records, names, malformed] of [
  ["reversed filenames retain space and star", [`${hash} f`, `${hash}  f`, `${hash} *f`], ["f", " f", "*f"], false],
  ["standard text and binary markers", [`${hash}  f`, `${hash} *f`], ["f", "f"], false],
  ["standard then reversed is malformed", [`${hash}  f`, `${hash} f`], ["f"], true],
  ["single star filename selects reversed", [`${hash} *`, `${hash} *f`], ["*", "*f"], false],
  ["single space filename selects reversed", [`${hash}  `, `${hash}  f`], [" ", " f"], false],
  ["tagged record does not select standard", [`MD5 (f) = ${hash}`, `${hash} f`, `${hash} *f`], ["f", "f", "*f"], false],
  ["tagged record does not reset reversed", [`${hash} f`, `MD5 (f) = ${hash}`, `${hash}  f`], ["f", "f", " f"], false],
  ["invalid digest does not select standard", ["bad  f", `${hash} f`, `${hash} *f`], ["f", "*f"], true],
  ["invalid digest does not select reversed", ["bad f", `${hash}  f`, `${hash} *f`], ["f", "f"], true],
  ["escaped reversed filename", [`${hash} f`, `\\${hash} *line\\nname`], ["f", "*line\nname"], false],
] as const) {
  test(`manifest format: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const filename of new Set(names)) await writeFuseFile(fs, `/${filename}`, new Uint8Array());
    const manifest = records.join("\n") + "\n";
    const expected = names.map(filename => filename.includes("\n")
      ? `\\${filename.replaceAll("\n", "\\n")}: OK\n` : `${filename}: OK\n`).join("");
    for (const strict of [false, true]) {
      const args = ["-c", ...(strict ? ["--strict"] : [])];
      let stdout = "", stderr = "";
      const result = await command("md5sum", "md5", Infinity).execute({
        command: "md5sum", args, cwd: "/", env: {}, fs, stdin: toByteSource(manifest),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
        exitCode: strict && malformed ? 1 : 0,
        stdout: expected,
        stderr: malformed ? "md5sum: WARNING: 1 line is improperly formatted\n" : "",
      });
      const reads: string[] = [];
      assert.equal(evalSyncChecksum("md5sum", new TextEncoder().encode(manifest), args, filename => {
        reads.push(filename);
        return new Uint8Array();
      }), malformed ? undefined : expected);
      if (!malformed) assert.deepEqual(reads, names);
    }
  });
}

test("manifest format persists across operands", async () => {
  const files = new Map([
    ["reversed", `${hash} f\n${hash} *f\n`],
    ["standard", `${hash}  f\n${hash} *f\n`],
    ["f", ""], ["*f", ""],
  ].map(([name, text]) => [name!, new TextEncoder().encode(text)]));
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  for (const operands of [["reversed", "standard"], ["standard", "reversed"]]) {
    const args = ["-c", "--strict", ...operands];
    let stdout = "", stderr = "";
    const result = await command("md5sum", "md5", Infinity).execute({
      command: "md5sum", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    const reversed = operands[0] === "reversed";
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 1,
      stdout: reversed ? "f: OK\n*f: OK\n f: FAILED open or read\n*f: OK\n" : "f: OK\nf: OK\nf: OK\n",
      stderr: reversed
        ? "md5sum: ' f': No such file or directory\nmd5sum: WARNING: 1 listed file could not be read\n"
        : "md5sum: WARNING: 1 line is improperly formatted\n",
    });
    assert.equal(evalSyncChecksum("md5sum", new Uint8Array(), args, name => files.get(name)), undefined);
  }
});

test("manifest format persists for verification and resets on the next execution", async () => {
  // Recorded GNU coreutils 9.4 output: the second manifest addresses " f".
  const digest = "9f9f90dbe3e5ee1218c86b8839db1995";
  const files = new Map([
    ["f", "alpha\n"],
    ["checks", `${digest} f\n`],
    ["second", `${digest}  f\n`],
  ].map(([name, text]) => [name!, new TextEncoder().encode(text)]));
  const fs = createMemoryFuseFileSystem();
  for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
  const definition = command("md5sum", "md5", Infinity);
  for (const operands of [["checks", "second"], ["second"]]) {
    const args = ["-c", "--strict", ...operands];
    let stdout = "", stderr = "";
    const result = await definition.execute({
      command: "md5sum", args, cwd: "/", env: {}, fs, stdin: toByteSource(""),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    const separateManifests = operands.length === 2;
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, separateManifests ? {
      exitCode: 1,
      stdout: "f: OK\n f: FAILED open or read\n",
      stderr: "md5sum: ' f': No such file or directory\nmd5sum: WARNING: 1 listed file could not be read\n",
    } : { exitCode: 0, stdout: "f: OK\n", stderr: "" });
    const reads: string[] = [];
    assert.equal(evalSyncChecksum("md5sum", new Uint8Array(), args, name => {
      reads.push(name);
      return files.get(name);
    }), separateManifests ? undefined : "f: OK\n");
    assert.deepEqual(reads, separateManifests ? ["checks", "f", "second", " f"] : ["second", "f"]);
  }
  for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(fs, `/${name}`), bytes);
});
