import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createCsplitCommand, evalSyncCsplit } from "./index.js";

// POSIX BRE in the default C locale: unescaped + and braces are literal,
// escaped operators retain their BRE meaning, and dot consumes one byte.
const cases = [
  { name: "literal plus", input: "aa\na+\nx\n", pattern: "/a+/", pieces: ["aa\n", "a+\nx\n"] },
  { name: "literal braces", input: "aa\na{2}\nx\n", pattern: "/^a{2}$/", pieces: ["aa\n", "a{2}\nx\n"] },
  { name: "byte dot", input: "é\na\nx\n", pattern: "/^.$/", pieces: ["é\n", "a\nx\n"] },
  { name: "BRE repetition", input: "x\naa\ny\n", pattern: "/^a\\{2\\}$/", pieces: ["x\n", "aa\ny\n"] },
  { name: "BRE capture", input: "x\naa\ny\n", pattern: "/^\\(a\\)\\1$/", pieces: ["x\n", "aa\ny\n"] },
  { name: "section marker", input: "one\nChapter\ntwo\n", pattern: "/^Chapter/", pieces: ["one\n", "Chapter\ntwo\n"] },
  { name: "discard pattern", input: "aa\na+\nx\n", pattern: "%a+%", pieces: ["a+\nx\n"] },
];

for (const fixture of cases) {
  test(`sync csplit preserves BRE ${fixture.name}`, () => {
    const files = new Map<string, Uint8Array>();
    const result = evalSyncCsplit(Buffer.from(fixture.input), ["-", fixture.pattern], undefined, (path, bytes) => {
      files.set(path, bytes);
      return true;
    });
    assert.equal(result, fixture.pieces.map(piece => `${Buffer.byteLength(piece)}\n`).join(""));
    assert.deepEqual([...files], fixture.pieces.map((piece, index) => [`xx0${index}`, new Uint8Array(Buffer.from(piece))]));
  });

  test(`command csplit preserves BRE ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const argumentValues = createCommandArguments(["-", fixture.pattern]);
    let stdout = "", stderr = "";
    const result = await createCsplitCommand().execute({
      command: "csplit", args: argumentValues.args, argumentValues, fs, cwd: "/", env: {},
      stdin: toByteSource(fixture.input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(stdout, fixture.pieces.map(piece => `${Buffer.byteLength(piece)}\n`).join(""));
    for (const [index, piece] of fixture.pieces.entries()) {
      assert.deepEqual(await readFuseFile(fs, `/xx0${index}`), new Uint8Array(Buffer.from(piece)));
    }
  });
}

test("sync csplit declines malformed BRE before writing any outputs", () => {
  assert.equal(evalSyncCsplit(Buffer.from("a\nb\n"), ["-", "2", "/a\\{2,1\\}/"], undefined, () => {
    assert.fail("invalid BRE must not write files");
  }), undefined);
});

test("sync csplit retains numeric splitting", () => {
  const files: Uint8Array[] = [];
  assert.equal(evalSyncCsplit(Buffer.from("a\nb\n"), ["-", "2"], undefined, (_path, bytes) => {
    files.push(bytes);
    return true;
  }), "2\n2\n");
  assert.deepEqual(files, [Uint8Array.of(97, 10), Uint8Array.of(98, 10)]);
});

test("sync csplit matches raw bytes and an unterminated final line", () => {
  const files: Uint8Array[] = [];
  assert.equal(evalSyncCsplit(Uint8Array.of(255, 10, 97), ["-", "/^.$/"], undefined, (_path, bytes) => {
    files.push(bytes);
    return true;
  }), "0\n3\n");
  assert.deepEqual(files, [new Uint8Array(), Uint8Array.of(255, 10, 97)]);
});

test("sync csplit defers yielding BRE work without writing partial files", () => {
  assert.equal(evalSyncCsplit(Buffer.from(`a\n${"b".repeat(20_000)}\n`), ["-", "2", "/z/"], undefined, () => {
    assert.fail("deferred BRE work must not write files");
  }), undefined);
});
