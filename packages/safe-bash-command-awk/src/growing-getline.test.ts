import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";

// Recorded GNU awk 5.2.1 results; tests do not require a native executable.
const cases = [
  ...["", '""'].map(argument => ({
    name: `fflush(${argument}) exposes the next record`, initial: "",
    program: `BEGIN { print "a" > out; fflush(${argument}); print (getline x < out),x; print "b" > out; fflush(${argument}); print (getline x < out),x }`,
    stdout: "1 a\n1 b\n", output: "a\nb\n",
  })),
  {
    name: "reader-first named flush", initial: "old\n",
    program: 'BEGIN { print (getline x < out),x; print "new" >> out; fflush(out); print (getline x < out),x }',
    stdout: "1 old\n1 new\n", output: "old\nnew\n",
  },
  {
    name: "observed EOF stays exhausted", initial: "a\n",
    program: 'BEGIN { print (getline x < out),x; print (getline x < out),x; print "b" >> out; fflush(out); print (getline x < out),x }',
    stdout: "1 a\n0 a\n0 a\n", output: "a\nb\n",
  },
  {
    name: "initially empty input stays exhausted", initial: "",
    program: 'BEGIN { x="keep"; print (getline x < out),x; print "b" >> out; fflush(out); print (getline x < out),x }',
    stdout: "0 keep\n0 keep\n", output: "b\n",
  },
  {
    name: "unterminated record observes EOF", initial: "a",
    program: 'BEGIN { print (getline x < out),x; print "b" >> out; fflush(out); print (getline x < out),x }',
    stdout: "1 a\n0 a\n", output: "ab\n",
  },
  {
    name: "close and reopen clears EOF and rewinds", initial: "a\n",
    program: 'BEGIN { print (getline x < out),x; print (getline x < out),x; close(out); print "b" >> out; fflush(); print (getline x < out),x; print (getline x < out),x }',
    stdout: "1 a\n0 a\n1 a\n1 b\n", output: "a\nb\n",
  },
  {
    name: "buffered static records keep their cursor", initial: "a\nb\n",
    program: 'BEGIN { print (getline x < out),x; print "c" >> out; fflush(out); print (getline x < out),x; print (getline x < out),x; print (getline x < out),x }',
    stdout: "1 a\n1 b\n1 c\n0 c\n", output: "a\nb\nc\n",
  },
  {
    name: "target and record assignments preserve counters", initial: "a one\n",
    program: '{ print (getline x < out),x,$0,NF,NR,FNR; print "b two" >> out; fflush(out); print (getline < out),$0,$1,NF,NR,FNR; print (getline < out),$0,NF,NR,FNR }',
    stdin: "main row\n", stdout: "1 a one main row 2 1 1\n1 b two b 2 1 1\n0 b two 2 1 1\n", output: "a one\nb two\n",
  },
  {
    name: "paragraph separator keeps buffered lookahead", initial: "a\n\nb\n",
    program: 'BEGIN { RS=""; print (getline x < out),x,length(RT); printf "\\nc\\n\\nd\\n" >> out; fflush(out); print (getline x < out),x,length(RT); print (getline x < out),x,length(RT); print (getline x < out),x,length(RT) }',
    stdout: "1 a 2\n1 b 2\n1 c 2\n1 d 1\n", output: "a\n\nb\n\nc\n\nd\n",
  },
  {
    name: "regex separator keeps buffered lookahead", initial: "a::b",
    program: 'BEGIN { RS=":+"; print (getline x < out),x,RT; printf "::c::d" >> out; fflush(out); print (getline x < out),x,RT; print (getline x < out),x,RT; print (getline x < out),x,RT }',
    stdout: "1 a ::\n1 b ::\n1 c ::\n1 d \n", output: "a::b::c::d",
  },
  ...[4095, 4096, 4097, 8191, 8192, 8193].map(length => ({
    name: `growth after ${length} bytes`, initial: "a".repeat(length - 1) + "\n",
    program: 'BEGIN { print (getline x < out),length(x); print "tail" >> out; fflush(out); print (getline x < out),x; print (getline x < out),x }',
    stdout: `1 ${length - 1}\n1 tail\n0 tail\n`, output: "a".repeat(length - 1) + "\ntail\n",
  })),
];

for (const entry of cases) test(`redirected getline: ${entry.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/out", Buffer.from(entry.initial));
  const argumentValues = createCommandArguments(["-v", "out=out", entry.program]);
  let stdout = "", stderr = "";
  const result = await createAwkCommand().execute({
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource("stdin" in entry ? entry.stdin : ""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += Buffer.from(bytes).toString(); } },
    stderr: { async write(bytes) { stderr += Buffer.from(bytes).toString(); } },
  });
  assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: entry.stdout, stderr: "" });
  assert.equal(Buffer.from(await readFuseFile(fs, "/out")).toString(), entry.output);
});
