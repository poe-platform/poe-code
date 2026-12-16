import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { Shell, agentCommands, createMemoryFuseFileSystem, writeText } from "../../dist/index.js";

const scenario = process.argv[2];
assert.equal(scenario, "unsupported-before-chdir");
assert.equal(process.argv.length, 3);

for (const [command, expected, expectedCalls, missingStats] of [
  ["env -C /missing -S '--unsupported-option report'",
    [125, "", "env: unrecognized option '--unsupported-option'\n"], ["env"], 0],
  // Retain the historical input with its current supported-option behavior.
  ["env -C /missing -S '--argv0=unsafe report'",
    [125, "", "env: ENOENT: no such file or directory, lookup '/missing'\n"], ["env"], 1],
  ["env -C /other -S '--argv0=chosen report'",
    [0, '{"argv0":"chosen","cwd":"/other","args":[]}\n', ""], ["env", "report"], 0],
]) {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  await mkdirFusePath(fs, "/other");
  let missingStatCalls = 0;
  const core = fs;
  const lookup = core.lookup.bind(core);
  core.lookup = (...args) => {
    if (new TextDecoder().decode(args[1]) === "missing") missingStatCalls++;
    return lookup(...args);
  };
  const shell = new Shell({ fs: core, cwd: "/work", env: { PATH: "" } }).use(agentCommands());
  const calls = [];
  shell.use(async (context, next) => { calls.push(context.command); return next(); });
  shell.register({ name: "report", async execute(context) {
    await writeText(context.stdout, JSON.stringify({ argv0: context.argv0, cwd: context.cwd, args: context.args }) + "\n");
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec(command);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], expected);
    assert.deepEqual(calls, expectedCalls);
    assert.equal(missingStatCalls, missingStats);
    assert.deepEqual(await readFuseDirectory(fs, "/work"), []);
    assert.deepEqual(await readFuseDirectory(fs, "/other"), []);
  } finally { await shell.dispose(); }
}
console.log(JSON.stringify({ scenario, passed: true }));
