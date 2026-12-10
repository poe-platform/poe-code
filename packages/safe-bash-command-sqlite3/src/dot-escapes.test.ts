import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

// Byte expectations checked against the native SQLite shell.
const cases = [
  [String.raw`.print '\n'`, "5c6e0a"],
  [String.raw`.print "\r" "\a" "\b" "\v" "\f" "\t" "\n"`, "0d20072008200b200c2009200a0a"],
  [String.raw`.print "\x41" "\101"`, "4120410a"],
  [String.raw`.print "\xC3\xA9"`, "c3a90a"],
  [String.raw`.print "\777"`, "ff0a"],
  [String.raw`.print "\x00tail" after`, "2061667465720a"],
  [String.raw`.print "a\0tail" after`, "612061667465720a"],
  [String.raw`.print "\x" "\xG1" after`, "202061667465720a"],
  [String.raw`.print "\x4Z" "\x414" "\1234" "\400" "\8" "\s"`, "045a20413420533420203820730a"],
  [String.raw`.print 'a\'b' tail`, "615c206227207461696c0a"],
  [String.raw`.print a"b c" "a"tail "" end`, "6122622063222061207461696c2020656e640a"],
  [String.raw`.print a\ b "a\"b" "a\\b"`, "615c20622061226220615c620a"],
  [`.print "a b" 'c d' "unterminated `, "6120622063206420756e7465726d696e617465640a"],
  [".print a\u00a0b\u00a0", "61c2a062c2a00a"],
  [".print hello;   ", "68656c6c6f0a"],
  ['.print "hello;";', "68656c6c6f3b0a"],
  ['.print "tail\\', "7461696c5c0a"],
  [String.raw`.print "😀\xC3\xA9"`, "f09f9880c3a90a"],
  [String.raw`.separator "\xFF" "\n"` + "\nSELECT 1,2;", "31ff320a"],
  [String.raw`.nullvalue '\n'` + "\nSELECT NULL;", "5c6e0a"],
  [String.raw`.nullvalue "\xC3\xA9"` + "\nSELECT NULL;", "c3a90a"],
  [String.raw`.nullvalue "\xFF"` + "\nSELECT NULL;", "ff0a"],
] as const;

for (const [script, hex] of cases) {
  for (const route of ["stdout", "once", "output"] as const) {
    test(`sqlite dot escapes through ${route}: ${JSON.stringify(script)}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const lines = script.split("\n");
      const command = lines.pop()!;
      const input = route === "stdout" ? script : `${lines.join("\n")}\n.${route} "/escaped\\x20name"\n${command}\n.output stdout`;
      const stdout: Buffer[] = [];
      let stderr = "";
      const result = await createSqlite3Command().execute({
        command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: fs,
        stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: {async write(bytes) {stdout.push(Buffer.from(bytes));}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.concat(stdout);
      if (route === "stdout") assert.equal(output.toString("hex"), hex);
      else {
        assert.equal(output.length, 0);
        assert.equal(Buffer.from(await readFuseFile(fs, "/escaped name")).toString("hex"), hex);
      }
      const expected = Buffer.from(hex, "hex");
      const validUtf8 = Buffer.from(expected.toString("utf8")).equals(expected);
      assert.equal(evalSyncSqlite3(Buffer.from(input), [":memory:"]),
        route === "stdout" && validUtf8 ? expected.toString("utf8") : undefined);
    });
  }
}

test("sqlite counts escaped output bytes and preserves streamed UTF-8 boundaries", async () => {
  for (const [script, expected] of [
    [String.raw`.print "\777"`, Buffer.from([255, 10])],
    [`.print "${"a".repeat(4095)}😀\\xFF"`, Buffer.concat([Buffer.from("a".repeat(4095) + "😀"), Buffer.from([255, 10])])],
  ] as const) {
    for (const maxOutputBytes of [expected.length - 1, expected.length]) {
      const output: Buffer[] = [];
      let stderr = "";
      const result = await createSqlite3Command({limits: {maxOutputBytes}}).execute({
        command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
        fs: createMemoryFuseFileSystem(), stdin: toByteSource(script), signal: new AbortController().signal,
        stdout: {async write(bytes) {output.push(Buffer.from(bytes));}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
      });
      if (maxOutputBytes === expected.length) {
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(Buffer.concat(output), expected);
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(Buffer.concat(output).length, 0);
        assert.match(stderr, /maxOutputBytes/);
      }
    }
  }
});
