import assert from "node:assert/strict";
import { test } from "node:test";
import { Shell, agentCommands, createMemoryFuseFileSystem } from "../../src/index.js";

test("complete session turns do not enumerate discarded constructor environment entries", async () => {
  for (const size of [10, 512]) {
    const env = Object.fromEntries(Array.from({ length: size }, (_, index) => [`item${index}`, "ok"]));
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env }).use(agentCommands());
    const session = shell.createSession();
    try {
      const setup = await session.exec(`unset ${Object.keys(env).join(" ")}`);
      assert.equal(setup.exitCode, 0, setup.stderr);
      assert.equal(session.state?.variablesComplete, true);
      assert.equal(session.state?.variables?.item0, undefined);
      let visits = 0;
      const keys = Object.keys;
      Object.keys = object => {
        const result = keys(object);
        if ("item0" in object && object.item0 === "ok") visits += result.length;
        return result;
      };
      try {
        for (let turn = 0; turn < 3; turn++) {
          const result = await session.exec(":", turn === 1 ? { env: { ADDED: "override" } } : {});
          assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["", "", 0]);
        }
      } finally { Object.keys = keys; }
      assert.equal(visits, 0, `${size} discarded defaults were enumerated`);
      const read = await session.exec(`echo "\${item0-absent} \${item${size - 1}-absent} $ADDED"`);
      assert.deepEqual([read.stdout, read.stderr, read.exitCode], ["absent absent override\n", "", 0]);
      assert.ok(session.state?.exported?.includes("ADDED"));
    } finally {
      await session.dispose();
      await shell.dispose();
    }
  }
});

test("complete snapshots still validate explicit environment overrides", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { DEFAULT: "old" } }).use(agentCommands());
  try {
    const state = { cwd: "/", variablesComplete: true, variables: {} };
    for (const env of [{ "BAD=NAME": "value" }, { "BAD\0NAME": "value" }, { BAD: "value\0" }]) {
      await assert.rejects(shell.exec(":", { state, env }), { message: "Invalid environment entry" });
    }
  } finally { await shell.dispose(); }
});
