import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createYqCommand} from "./index.js";

// Expected output captured from Mike yq 4.54.3.
for (const [expression, evaluated, all, secondFile = false] of [
  ["(.b += 1) | .b", "1\n11\n", "1\n11\n"],
  ["(.b,.b) += 1 | .b", "2\n12\n", "2\n12\n"],
  ["(.b -= 2) | .b", "-2\n8\n", "-2\n8\n"],
  ["(.b *= 2) | .b", "0\n20\n", "0\n20\n"],
  ["(.b += .x) | .b", "2\n13\n", "3\n13\n"],
  ["(.b += .b) | .b", "0\n20\n", "10\n20\n"],
  ["(.b += (1,2)) | .b", "2\n12\n", "2\n12\n"],
  ["(.b -= (1,2)) | .b", "-2\n8\n", "-2\n8\n"],
  ["(.b *= (2,3)) | .b", "0\n30\n", "0\n30\n"],
  ["(.b += select(false)) | .b", "0\n10\n", "0\n10\n"],
  ["(.b -= select(false)) | .b", "0\n10\n", "0\n10\n"],
  ["(.b *= select(false)) | .b", "0\n10\n", "0\n10\n"],
  ["(.b += documentIndex) | .b", "0\n11\n", "1\n11\n"],
  ["((select(documentIndex == 1) | .b) += 1) | .b", "0\n11\n", "0\n11\n"],
  ["(.b += (select(documentIndex == 1) | .x)) | .b", "0\n13\n", "3\n13\n"],
  ["(.b += (select(documentIndex == 0) | .x)) | .b", "2\n10\n", "2\n12\n"],
  ["(.b += (.x // 1)) | .b", "2\n13\n", "3\n13\n"],
  ["((.b,.x) += 1) | [.b,.x]", "[1,3]\n[11,4]\n", "[1,3,11,4]\n"],
  ["(.flag or (.b += 1)), .b", "true\n1\ntrue\n11\n", "true\ntrue\ntrue\ntrue\n2\n12\n"],
  ["(true and (.b += 1)), .b", "true\n1\ntrue\n11\n", "true\ntrue\ntrue\ntrue\n2\n12\n"],
  ["(true or (.b += 1)), .b", "true\n0\ntrue\n10\n", "true\ntrue\n0\n10\n"],
  ["(false and (.b += 1)), .b", "false\n0\nfalse\n10\n", "false\nfalse\n0\n10\n"],
  ["(.b |= . + 1) | .b", "1\n11\n", "1\n11\n"],
  ["(.b = .x) | .b", "2\n3\n", "3\n3\n"],
  [".b | . += 1", "1\n11\n", "1\n11\n"],
  [".b | . += .", "0\n20\n", "10\n30\n"],
  ["(.b += (.b += 1 | .b)) | .b", "1\n21\n", "12\n23\n"],
  ["(.b += fileIndex) | .b", "0\n10\n21\n", "1\n11\n21\n", true],
  ["((select(fileIndex == 1) | .b) += 1) | .b", "0\n10\n21\n", "0\n10\n21\n", true],
  ["(.b += (select(fileIndex == 1) | .x)) | .b", "0\n10\n24\n", "4\n14\n24\n", true],
  ["(select(fileIndex == 0) | .b += 1) | .b", "1\n11\n", "1\n11\n", true],
] as const) for (const mode of ["eval", "eval-all"]) test(`yq ${mode} compound context: ${expression}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a.yml", new TextEncoder().encode("flag: false\nb: 0\nx: 2\n---\nflag: false\nb: 10\nx: 3\n"));
  if (secondFile) await writeFuseFile(fs, "/b.yml", new TextEncoder().encode("flag: false\nb: 20\nx: 4\n"));
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", expression, "/a.yml", ...(secondFile ? ["/b.yml"] : [])]),
    cwd: "/", env: {}, fs: fs, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: mode === "eval" ? evaluated : all, stderr: ""});
});

for (const mode of ["eval", "eval-all"]) test(`yq ${mode} checks every compound RHS result`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", ".b += (true,1)"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource("b: 0\n---\nb: 10\n"), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout}, {code: 1, stdout: ""});
  assert.match(stderr, /!!int.*!!bool/u);
});

for (const [expression, input, evaluated, all] of [
  ["(.b += .x) | .b", "b: [1]\nx: [2]\n---\nb: [10]\nx: [3]\n", "[1,2]\n[10,3]\n", "[1,3]\n[10,3]\n"],
  ["(.b -= .x) | .b", "b: [1,2,3]\nx: [2]\n---\nb: [1,2,3]\nx: [3]\n", "[1,3]\n[1,2]\n", "[1,2]\n[1,2]\n"],
  ["(.b *= .x) | .b", "b: {old: 1}\nx: {new: 2}\n---\nb: {old: 10}\nx: {new: 3}\n", '{"old":1,"new":2}\n{"old":10,"new":3}\n', '{"old":1,"new":3}\n{"old":10,"new":3}\n'],
  ['.b += ("x","y") | .b', "b: a\n---\nb: b\n", '"ay"\n"by"\n', '"ay"\n"by"\n'],
] as const) for (const mode of ["eval", "eval-all"]) test(`yq ${mode} compound collection or string: ${expression}`, async () => {
  let stdout = "", stderr = "";
  const result = await createYqCommand().execute({
    command: "yq", ...createCommandArguments([mode, "-ojson", "-I0", expression]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
  });
  assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: mode === "eval" ? evaluated : all, stderr: ""});
});
