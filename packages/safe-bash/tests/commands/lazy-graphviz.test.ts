import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandDefinition } from "safe-bash-contracts";
import { createDotCommand, createNeatoCommand, createSvgoCommand, createGraphvizCommands, graphvizCommands, Shell } from "../../src/core.js";

test("root Graphviz factories validate and snapshot limits before engine loading", async () => {
  for (const create of [createDotCommand, createNeatoCommand, createSvgoCommand, createGraphvizCommands]) {
    assert.throws(() => create({ limits: { maxInputBytes: -1 } }), RangeError);
  }
  assert.throws(() => createSvgoCommand({ limits: { maxEntries: -1 } }), RangeError);
  const options = { limits: { maxInputBytes: 1024 } };
  const command = createDotCommand(options);
  options.limits.maxInputBytes = 0;
  const result = await run(command, ["-Tcanon"], "digraph { a -> b }");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /"a" -> "b"/);
});

async function run(command: CommandDefinition, args: string[], input: string) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await command.execute({ command: command.name, args, cwd: "/", env: {}, fs,
      stdin: toByteSource(input), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test("root factories keep direct Graphviz and SVGO command outputs", async () => {
  const direct = await import("../../src/commands/graphviz/index.js");
  const eager = direct.createGraphvizCommands();
  const lazy = createGraphvizCommands();
  assert.deepEqual(lazy.map(({ name, description }) => ({ name, description })), eager.map(({ name, description }) => ({ name, description })));
  for (const [index, args, input] of [
    [0, ["-Tcanon"], "digraph { a -> b }"],
    [1, ["-Tcanon"], "graph { a -- b }"],
    [2, ["--quiet", "-", "-o", "-"], '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>']
  ] as const) {
    const expected = await run(eager[index]!, [...args], input);
    assert.equal(expected.exitCode, 0, expected.stderr);
    assert.deepEqual(await run(lazy[index]!, [...args], input), expected);
    assert.deepEqual(await run(lazy[index]!, [...args], input), expected);
  }
});

test("root Graphviz plugin retains all commands and registration collision behavior", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: {} }).use(graphvizCommands());
  try {
    for (const name of ["dot", "neato", "svgo"]) {
      const result = await shell.exec(`${name} --help`);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    shell.use(graphvizCommands({ replace: true }));
    assert.equal((await shell.exec("dot -Tcanon", { stdin: "digraph { a }" })).exitCode, 0);
    shell.use(graphvizCommands());
    await assert.rejects(shell.exec("true"), /already registered/);
  } finally { await shell.dispose(); await fs.destroy(); }
});
