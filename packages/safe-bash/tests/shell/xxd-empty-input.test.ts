import assert from "node:assert/strict";
import test from "node:test";
import { createXxdCommand } from "../../src/commands/xxd/index.js";
import { cancelTurn, scheduleTurn, type TurnHandle } from "../../src/contracts/yield.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

for (const [script, text, expected] of [
  ["xxd -p", "abc", "616263\n"],
  ["xxd -r -p", "616263\n", "abc"],
  ["xxd -r", "00000000: 6162 63\n", "abc"],
] as const) {
  test(`${script} accepts empty SDK stdin fragments`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    shell.commands.register(createXxdCommand());
    try {
      for (const emptyFragments of [false, true]) {
        let retired = 0;
        const stdin = (async function* () {
          try {
            for (const byte of new TextEncoder().encode(text)) {
              if (emptyFragments) for (let index = 0; index < 65; index++) yield new Uint8Array();
              yield Uint8Array.of(byte);
            }
            if (emptyFragments) yield new Uint8Array();
          } finally { retired++; }
        })();
        const result = await shell.exec(script, { stdin });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
        assert.equal(retired, 1);
      }
    } finally { await shell.dispose(); }
  });
}

test("xxd bounded SDK reads retain the rest of stdin across empty fragments", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.commands.register(createXxdCommand());
  let pulls = 0, retired = 0;
  const stdin = (async function* () {
    try {
      for (const fragment of ["", "a", "", "bc", "", "def"]) {
        pulls++;
        yield new TextEncoder().encode(fragment);
      }
    } finally { retired++; }
  })();
  shell.commands.register({ name: "inspect", execute(context) {
    assert.equal(pulls, 4);
    assert.equal(context.stdinInput!.position, 2);
    assert.equal(retired, 0);
    return { exitCode: 0 };
  } });
  try {
    const result = await shell.exec("xxd -p -s 1 -l 1; inspect; xxd -p", { stdin });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "62\n63646566\n", ""]);
    assert.equal(retired, 1);
  } finally { await shell.dispose(); }
});

for (const reason of [new Error("stop empty SDK input"), false]) {
  test(`xxd cancels empty SDK stdin and retires its iterator: ${String(reason)}`, async () => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    shell.commands.register(createXxdCommand());
    const controller = new AbortController();
    let pulls = 0, pullsAtAbort = 0, retired = 0;
    let turn: TurnHandle | undefined;
    const stdin = (async function* () {
      try {
        turn = scheduleTurn(() => { pullsAtAbort = pulls; controller.abort(reason); });
        for (; pulls < 1024;) { pulls++; yield new Uint8Array(); }
      } finally { retired++; }
    })();
    try {
      await assert.rejects(shell.exec("xxd -p", { stdin, signal: controller.signal }), error => error === reason);
      await new Promise<void>(resolve => scheduleTurn(resolve));
      assert.ok(pulls > 0 && pulls <= 32, `consumed ${pulls} empty fragments`);
      assert.equal(pulls, pullsAtAbort);
      assert.equal(retired, 1);
    } finally { cancelTurn(turn); await shell.dispose(); }
  });
}
