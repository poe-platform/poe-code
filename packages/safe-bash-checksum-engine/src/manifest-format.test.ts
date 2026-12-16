import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { command, evalSyncChecksum } from "./index.js";

const hash = "d41d8cd98f00b204e9800998ecf8427e";
// GNU coreutils 9.7 digest.c: the first untagged record selects the
// manifest's format; tagged records and invalid digests do not select it.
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
        stderr: malformed ? "md5sum: WARNING: 1 improperly formatted checksum line(s)\n" : "",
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

test("manifest format resets for each operand", async () => {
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
    const expected = operands.map(name => name === "reversed" ? "f: OK\n*f: OK\n" : "f: OK\nf: OK\n").join("");
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
    assert.equal(evalSyncChecksum("md5sum", new Uint8Array(), args, name => files.get(name)), expected);
  }
});
