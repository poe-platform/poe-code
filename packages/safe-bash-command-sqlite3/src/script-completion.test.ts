import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {createCommandArguments} from "safe-bash-contracts";
import {createSqlite3Command, evalSyncSqlite3} from "./index.js";

const setup = "CREATE TABLE t(n); CREATE TABLE audit(n);";
const trigger = "CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO audit VALUES(CASE WHEN NEW.n=7 THEN 'END; BEGIN;' ELSE 'other' END); END;";
const check = "INSERT INTO t VALUES(7); SELECT n FROM audit;";
const scripts = [
  `${setup}${trigger}${check}\n.print ready\n`,
  `${setup}\n${trigger.replace(" BEGIN ", " BEGIN\n").replace("; END;", ";\nEND;")}\n${check}\n.print ready\n`,
  `${setup}${trigger}${check} -- trailing comment\n.print ready\n`,
  `${setup}${trigger}${check} /* trailing comment */\n.print ready\n`,
  `${setup}${trigger}${check} /* multiline\ncomment */\n.print ready\n`,
  `${setup}${trigger}${check}\n.schema absent\n.print ready\n`,
];

for (const [index, script] of scripts.entries()) test(`sqlite script completion ${index}`, async () => {
  const expected = "END; BEGIN;\nready\n";
  assert.equal(evalSyncSqlite3(new TextEncoder().encode(script), [":memory:"]), expected);
  for (const chunkSize of [1, script.length]) {
    let stdout = "", stderr = "";
    const bytes = new TextEncoder().encode(script);
    const result = await createSqlite3Command().execute({
      command: "sqlite3", ...createCommandArguments([":memory:"]), cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () {
        for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.slice(offset, offset + chunkSize);
      })(),
      stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
      stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}},
    });
    assert.deepEqual({code: result.exitCode, stdout, stderr}, {code: 0, stdout: expected, stderr: ""});
  }
});
