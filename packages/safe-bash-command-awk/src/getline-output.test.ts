import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";

// Recorded with GNU Awk 5.2.1, LC_ALL=C, ordinary files. No native tool is
// required by these tests, and no particular output buffer size is assumed.
const cases = [
  ...[">", ">>"].flatMap(redirect => ["", "old\n"].flatMap(initial =>
    ["", "fflush(out);", "fflush();", 'fflush("");', "close(out);", 'system(":");'].map(boundary => ({
      name: `${redirect}, initial=${JSON.stringify(initial)}, boundary=${boundary || "none"}`,
      initial,
      program: `BEGIN { print "a" ${redirect} out; ${boundary} print (getline x < out),x }`,
      stdout: redirect === ">>" && initial ? "1 old\n" : boundary ? "1 a\n" : "0 \n",
      file: `${redirect === ">>" ? initial : ""}a\n`,
    })))),
  {
    name: "append exposes existing records without publishing new records",
    initial: "old\n",
    program: 'BEGIN { print "a" >> out; print (getline x < out),x; print (getline x < out),x }',
    stdout: "1 old\n0 old\n",
    file: "old\na\n",
  },
  {
    name: "EOF and its target survive publication",
    initial: "",
    program: 'BEGIN { x="keep"; print "a" > out; print (getline x < out),x; fflush(); print (getline x < out),x }',
    stdout: "0 keep\n0 keep\n",
    file: "a\n",
  },
  {
    name: "closing the newer reader leaves output buffered",
    initial: "",
    program: 'BEGIN { print "a" > out; getline x < out; print close(out); print (getline x < out),x; print close(out),close(out); print (getline x < out),x }',
    stdout: "0\n0 \n0 0\n1 a\n",
    file: "a\n",
  },
  {
    name: "closing the newer writer preserves reader EOF until reader close",
    initial: "",
    program: 'BEGIN { getline x < out; print "a" > out; print close(out); print (getline x < out),x; print close(out); print (getline x < out),x }',
    stdout: "0\n0 \n0\n1 a\n",
    file: "a\n",
  },
];

for (const entry of cases) test(`redirected getline: ${entry.name}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/out", new TextEncoder().encode(entry.initial));
  const argumentValues = createCommandArguments(["-v", "out=out", entry.program]);
  let stdout = "", stderr = "";
  const result = await createAwkCommand().execute({
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    async invoke(command, args) {
      assert.equal(command, "sh");
      assert.deepEqual(args, ["-c", ":"]);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), entry.file);
      return { exitCode: 0 };
    },
  });
  assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: entry.stdout, stderr: "", exitCode: 0 });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), entry.file);
});
