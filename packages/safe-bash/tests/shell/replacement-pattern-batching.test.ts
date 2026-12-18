import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget, resolveLimits, Runtime, type State } from "../../src/shell/runtime.js";
import { ValueScope } from "../../src/shell/value-state.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { registerYieldCheckpoint } from "../../src/contracts/yield.js";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const operator of ["/", "//", "/#", "/%"]) {
  for (const pattern of ["needle", "n[ae]edle", "*", ""]) {
    for (const values of [["", "", ""], ["needle", "needleneedle", "other"], ["", "needle", "", "other"]]) {
      test(`replacement prepares once: ${operator} ${JSON.stringify(pattern)} ${JSON.stringify(values)}`, async context => {
        const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { PATTERN: pattern } });
        const observed: string[][] = [];
        shell.register({ name: "observe", execute(command) { observed.push([...command.args]); return { exitCode: 0 }; } });
        const from = Array.from;
        let tokenizations = 0;
        context.mock.method(Array, "from", function(...args: Parameters<typeof Array.from>) {
          if (typeof args[0] === "string" && args[0] === pattern) tokenizations++;
          return Reflect.apply(from, Array, args);
        });
        try {
          const result = await shell.exec(`a=(${values.map(value => `'${value}'`).join(" ")}); observe "\${a[@]${operator}$PATTERN/X}"`);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          const expected = values.map(value => {
            if (pattern === "*") return "X";
            if (!pattern) return operator === "/#" ? `X${value}` : operator === "/%" ? `${value}X` : value;
            if (operator === "//") return value.replaceAll("needle", "X");
            if (operator === "/#") return value.startsWith("needle") ? `X${value.slice(6)}` : value;
            if (operator === "/%") return value.endsWith("needle") ? `${value.slice(0, -6)}X` : value;
            return value.replace("needle", "X");
          });
          assert.deepEqual(observed, [expected]);
          assert.ok(tokenizations <= 1, `pattern tokenized ${tokenizations} times for ${values.length} members`);
        } finally { await shell.dispose(); }
      });
    }
  }
}

for (const cancel of [false, true]) test(`replacement batch releases scopes after ${cancel ? "cancellation" : "per-member work exhaustion"}`, async context => {
  const controller = new AbortController();
  const reason = Object.freeze({ cancelled: "second replacement member" });
  const budget = new Budget(resolveLimits({ maxExpansionBytes: 65536 }), controller.signal);
  const runtime = Object.assign(Object.create(Runtime.prototype) as Runtime, { budget, signal: budget.signal });
  const state: State = {
    cwd: "/", variables: {}, exported: new Set(), functions: new Map(), positional: Array(32).fill("a".repeat(64)),
    status: 0, substitutionStatus: 0, depth: 0, loopDepth: 0, functionDepth: 0, locals: [], pipefail: false,
  };
  const word = { offset: 0, parts: [{
    kind: "variable" as const, name: "@", quoted: true, operator: "//",
    alternate: { offset: 0, parts: [{ kind: "text" as const, value: "b".repeat(256), quoted: false }] },
    replacement: { offset: 0, parts: [{ kind: "text" as const, value: "X", quoted: false }] },
  }] };
  const io = {} as Parameters<Runtime["word"]>[2];
  let members = 0;
  let tokenScope: ValueScope | undefined;
  const reserve = ValueScope.prototype.reserve;
  context.mock.method(ValueScope.prototype, "reserve", function(this: ValueScope, bytes: number, slots: number) {
    if (bytes === 128 + 256 * 64) tokenScope = this;
    if (bytes === 64 + 65 * 8) {
      assert.ok(tokenScope);
      tokenScope.assertOpen();
      assert.notEqual(this, tokenScope, "per-member tables must not accumulate in the pattern's scope");
    }
    return reserve.call(this, bytes, slots);
  });
  const nativeArray = Float64Array;
  context.mock.method(globalThis, "Float64Array", new Proxy(nativeArray, { construct(target, args) {
    if (args[0] === 65) members++;
    return Reflect.construct(target, args);
  } }));
  registerYieldCheckpoint(budget.signal, () => {
    if (cancel && members === 2) controller.abort(reason);
    budget.cpuCheckpoint();
  });
  try {
    if (cancel) {
      await assert.rejects(runtime.word(word, state, io), error => error === reason);
      assert.equal(members, 2);
    } else {
      assert.deepEqual(await runtime.word(word, state, io), state.positional);
      assert.equal(members, state.positional.length, "each member retains its own match table and work allowance");
      assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
      state.positional = ["a".repeat(2048)];
      await assert.rejects(runtime.word(word, state, io), error => error instanceof ShellLimitError && error.limit === "maxExpansionBytes");
    }
    assert.deepEqual(budget.values.usage, { bytes: 0, slots: 0 });
  } finally { budget.close(); budget.values.close(); }
});

for (const locale of ["C", "C.UTF-8"]) test(`replacement reuses projected Unicode patterns in ${locale}`, async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: locale, PATTERN: "é" } });
  const observed: string[][] = [];
  shell.register({ name: "observe", execute(command) { observed.push([...command.args]); return { exitCode: 0 }; } });
  try {
    const result = await shell.exec('a=("" é éé z); observe "${a[@]//$PATTERN/X}"; PATTERN=z; observe "${a[@]//$PATTERN/Y}"; shopt -s extglob nocasematch; PATTERN="@(É|z)"; LC_ALL=C.UTF-8; observe "${a[@]/#$PATTERN/Q}"');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(observed, [["", "X", "XX", "z"], ["", "é", "éé", "Y"], ["", "Q", "Qé", "Q"]]);
  } finally { await shell.dispose(); }
});
