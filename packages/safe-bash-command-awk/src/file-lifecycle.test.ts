import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand } from "./index.js";

// GNU awk 5.2.1 file lifecycle and RT contracts; expected output is recorded, never
// obtained by running a native reference command in the test suite.
const cases = [
  {
    name: "file hooks include empty files and use ARGV indexes",
    program: 'BEGIN { print "begin", ARGIND } BEGINFILE { print "open", ARGIND, FILENAME, FNR, NF } { print "row", NR, FNR, $0 } ENDFILE { print "close", ARGIND, FNR } END { print "end", NR }',
    args: ["/a", "x=1", "/empty", "/b"],
    stdout: "begin 0\nopen 1 /a 0 0\nrow 1 1 one\nrow 2 2 two\nclose 1 2\nopen 3 /empty 0 0\nclose 3 0\nopen 4 /b 0 0\nrow 3 1 three\nclose 4 1\nend 3\n",
  },
  {
    name: "hooks alone consume files and nextfile in BEGINFILE runs ENDFILE",
    program: 'BEGINFILE { print "open", ARGIND; if (ARGIND == 1) nextfile } ENDFILE { print "close", ARGIND, FNR }',
    args: ["/a", "/empty", "/b"],
    stdout: "open 1\nclose 1 0\nopen 2\nclose 2 0\nopen 3\nclose 3 1\n",
  },
  {
    name: "nextfile in a record runs ENDFILE",
    program: 'BEGINFILE { print "open", ARGIND } { print $0; nextfile } ENDFILE { print "close", FNR }',
    args: ["/a", "/b"],
    stdout: "open 1\none\nclose 1\nopen 2\nthree\nclose 1\n",
  },
  {
    name: "exit in BEGINFILE runs END without ENDFILE",
    program: 'BEGINFILE { print "open"; exit 7 } ENDFILE { print "close" } END { print "end" }',
    args: ["/a"], stdout: "open\nend\n", exitCode: 7,
  },
  {
    name: "main getline runs hooks and preserves its destination",
    program: 'BEGIN { while ((getline line) > 0) print "line", line, ARGIND } BEGINFILE { print "open", ARGIND } ENDFILE { print "close", ARGIND }',
    args: ["/a", "/b"], stdout: "open 1\nline one 1\nline two 1\nclose 1\nopen 2\nline three 2\nclose 2\n",
  },
  {
    name: "implicit stdin has lifecycle hooks and ARGIND zero",
    program: 'BEGINFILE { print "open", FILENAME, ARGIND } { printf "[%s][%s]", $0, RT } ENDFILE { print "close", FNR }',
    args: [], stdin: "a\nb", stdout: "open - 0\n[a][\n][b][]close 2\n",
  },
  {
    name: "regex RS retains the exact delimiter and clears RT for the final record",
    program: 'BEGIN { RS="[,:]+" } { printf "[%s][%s]", $0, RT }',
    args: [], stdin: "a,,b:c", stdout: "[a][,,][b][:][c][]",
  },
  {
    name: "paragraph RS excludes leading newlines and retains trailing newlines",
    program: 'BEGIN { RS="" } { printf "[%s][%d]", $0, length(RT) }',
    args: [], stdin: "\n\na\n\n\nb\n", stdout: "[a][3][b][1]",
  },
  {
    name: "redirected getline updates RT without file hooks or counters",
    program: 'BEGIN { RS="[,:]+"; while ((getline line < "/delimited") > 0) printf "[%s][%s]", line, RT; print NR, ARGIND } BEGINFILE { print "unexpected" }',
    args: ["/empty"], stdout: "[a][,,][b][:][c][]0 0\nunexpected\n",
  },
  {
    name: "pipe getline retains RT and EOF preserves its last value",
    program: 'BEGIN { RS=":+"; while (("producer" | getline line) > 0) printf "[%s][%s]", line, RT; print close("producer") }',
    args: [], stdout: "[p][::][q][:]0\n",
  },
  {
    name: "ARGIND is maintained without file hooks and ignores operand assignments",
    program: '{ print ARGIND, FILENAME, FNR; ARGIND=99 }',
    args: ["/a", "x=1", "/b"], stdout: "1 /a 1\n99 /a 2\n3 /b 1\n",
  },
  {
    name: "exit in ENDFILE stops before opening the next file",
    program: 'ENDFILE { print ARGIND, FNR; exit 3 } END { print "end" }',
    args: ["/a", "/b"], stdout: "1 2\nend\n", exitCode: 3,
  },
  {
    name: "ordinary BEGIN record END behavior remains intact",
    program: 'BEGIN { print "begin" } { print NR, FNR, $1 } END { print "end", NR }',
    args: ["/a", "/b"], stdout: "begin\n1 1 one\n2 2 two\n3 1 three\nend 3\n",
  },
];

for (const entry of cases) test(entry.name, async () => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, data] of Object.entries({ "/a": "one\ntwo\n", "/empty": "", "/b": "three", "/delimited": "a,,b:c" })) {
    await writeFuseFile(fs, path, new TextEncoder().encode(data));
  }
  const argumentValues = createCommandArguments([entry.program, ...entry.args]);
  let stdout = "", stderr = "";
  const result = await createAwkCommand().execute({
    command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: { LC_ALL: "C" }, fs,
    stdin: toByteSource(entry.stdin ?? ""),
    async invoke(_command, _args, options) {
      await options!.stdout!.write(new TextEncoder().encode("p::q:"));
      return { exitCode: 0 };
    },
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, { stdout: entry.stdout, stderr: "", exitCode: entry.exitCode ?? 0 });
});
