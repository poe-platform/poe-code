import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

for (const command of [".q", ".qu", ".qui", ".quit", ".ex", ".exi", ".exit"]) {
  for (const [argument, code] of [["", 0], ["7", 7], ["-1", 255], ["256", 0], ["abc", 0], ["0x10", 16], ["7junk", 7], ["1constructor", 1], ['"7"', 7], ['" 7"', 0], ["1K", 232], ["1KiB", 0], ["9223372036854775808", 255], ["-9223372036854775809", 0], ["0x10000000000000000", 255]] as const) {
    test(`sqlite ${command} ${argument} stops the script and preserves prior writes`, async () => {
      const fs = createMemoryFileSystem();
      const expected = command.startsWith(".q") ? 0 : code;
      const input = `CREATE TABLE t(x); INSERT INTO t VALUES(1); BEGIN; INSERT INTO t VALUES(9);\n${command} ${argument}\nINSERT INTO t VALUES(2);\n.print after\n`;
      let stdout = "", stderr = "";
      const context = {
        command: "sqlite3", ...createCommandArguments(["/db"]), cwd: "/", env: {}, fs: fs.fuse!,
        stdin: toByteSource(input), signal: new AbortController().signal,
        stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}},
      };
      assert.equal((await createSqlite3Command().execute(context)).exitCode, expected);
      assert.equal(stdout, ""); assert.equal(stderr, "");
      const result = await createSqlite3Command().execute({...context, ...createCommandArguments(["/db", "SELECT x FROM t;"]), stdin: toByteSource("")});
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stdout, "1\n");
      const sync = evalSyncSqlite3(new TextEncoder().encode(`${command} ${argument}\nSELECT 2;\n`), [":memory:"]);
      if (expected === 0) assert.equal(sync, "");
      else assert.equal(sync, undefined);
    });
  }
}

for (const [command, code] of [[".quit 7", 1], [".quit 0", 1], [".exit", 1], [".exit 0", 1], [".exit abc", 1], [".exit 7", 7], [".exit -1", 255], [".exit 256", 0], [".exit 4294967296", 1]] as const) {
  test(`sqlite ${command} handles earlier errors`, async () => {
    let stdout = "", stderr = "";
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {}, fs: createMemoryFileSystem().fuse!,
      stdin: toByteSource(`SELECT * FROM absent;\n${command}\n.print after\n`), signal: new AbortController().signal,
      stdout: {async write(bytes) {stdout += new TextDecoder().decode(bytes);}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode, code); assert.equal(stdout, "");
    assert.match(stderr, /no such table/u);
  });
}
