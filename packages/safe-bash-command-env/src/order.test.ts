import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext, type CommandHandler } from "safe-bash-contracts";
import { createEnvCommand } from "./index.js";

const cases = [
 { assignments: ["2=b", "1=a"], child: [], expected: ["2=b", "1=a"] },
 { assignments: ["Z=z", "2=b", "A=a", "1=one", "__proto__=safe", "constructor=own"], child: [],
  expected: ["Z=z", "2=b", "A=a", "1=one", "__proto__=safe", "constructor=own"] },
 { assignments: ["Z=z", "2=b", "A=a", "1=one", "__proto__=safe", "constructor=own", "2=replaced"],
  child: ["-u", "2", "-u", "__proto__", "-u", "missing", "1=last", "2=again", "__proto__=again", "A=replaced"],
  expected: ["Z=z", "A=replaced", "1=last", "constructor=own", "2=again", "__proto__=again"] },
];

for (const capability of ["execute", "invoke"] as const) {
 for (const delimiter of ["\n", "\0"]) {
  for (const row of cases) {
   test(`env preserves nested ${capability} order ${JSON.stringify([delimiter, row.assignments, row.child])}`, async () => {
    const parent = { KEEP: "parent", constructor: "parent" };
    const values = createCommandArguments(["-i", ...row.assignments, "env", ...(delimiter === "\0" ? ["-0"] : []), ...row.child]);
    let stdout = "", stderr = "", calls = 0, live = 0;
    let forwardedKeys: string[] = [];
    const context: CommandContext = {
     command: "env", args: values.args, argumentValues: values, env: parent, cwd: "/",
     fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
     stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
     stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
     memoryBudget: { reserve(bytes) {
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
     } },
    };
    const child: CommandHandler = async childContext => {
     calls++;
     assert.equal(childContext.command, "env");
     assert.ok(live > 0);
     const retained = live;
     forwardedKeys = Object.keys(childContext.env);
     assert.equal(Object.getPrototypeOf(childContext.env), null);
     const before = Object.getOwnPropertyDescriptors(childContext.env);
     const result = await createEnvCommand().execute(childContext);
     assert.deepEqual(Object.getOwnPropertyDescriptors(childContext.env), before);
     assert.equal(live, retained, "nested metadata is released while the parent's remains admitted");
     return result;
    };
    const invoke: CommandContext["invoke"] = async (command, args, options) => {
     assert.equal(options!.replaceEnv, true);
     return child({ ...context, command, args, argumentValues: options!.argumentValues!, env: options!.env! });
    };
    const result = await createEnvCommand({ execute: child }).execute({ ...context, ...(capability === "invoke" ? { invoke } : {}) });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, row.expected.join(delimiter) + delimiter);
    assert.equal(stderr, "");
    assert.deepEqual(forwardedKeys, [...new Set(row.assignments.map(assignment => assignment.slice(0, assignment.indexOf("="))))]);
    assert.equal(calls, 1);
    assert.equal(live, 0);
    assert.deepEqual(parent, { KEEP: "parent", constructor: "parent" });
   });
  }
 }
}
