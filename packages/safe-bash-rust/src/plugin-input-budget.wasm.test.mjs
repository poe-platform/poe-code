import assert from "node:assert/strict";
import {test} from "node:test";
import {RustWasmBash} from "./index.js";

for (const middleware of [false, true]) test(`JavaScript command input budgets preserve native limits (${middleware ? "middleware" : "handler"})`, async () => {
  const shell = new RustWasmBash({forceNative: true, limits: {maxInputBytes: 4}});
  const maxima = [];
  let cleanup = 0;
  const inspect = context => {
    const budget = context.inputBudget;
    assert.ok(budget, "host supplies the command input budget");
    maxima.push(budget.maxBytes);
    context.registerCleanup(() => {cleanup++;});
    for (const invalid of [-1, 0.5, Infinity, NaN]) assert.throws(() => budget.check(invalid), RangeError);
    budget.check(0);
    budget.check(budget.maxBytes);
    if (context.args[0] === "exceed") {
      assert.throws(() => budget.check(budget.maxBytes + 1), {name: "ShellLimitError", limit: "maxInputBytes"});
      assert.throws(() => budget.check(0), {name: "ShellLimitError", limit: "maxInputBytes"});
    }
  };
  shell.use({name: "input-budget-probe", setup(host) {
    host.commands.register({name: "probe", async execute(context) {
      if (!middleware) inspect(context);
      return {exitCode: 0};
    }});
    if (middleware) host.use((context, next) => {inspect(context); return next();});
  }});
  try {
    for (const maximum of [undefined, 0, 7]) {
      const options = maximum === undefined ? {} : {limits: {maxInputBytes: maximum}};
      assert.equal((await shell.exec("probe", options)).exitCode, 0);
      await assert.rejects(shell.exec("probe exceed", options), {name: "ShellLimitError", limit: "maxInputBytes"});
    }
    assert.deepEqual(maxima, [4, 4, 0, 0, 7, 7]);
    assert.equal(cleanup, 6);
  } finally {await shell.dispose();}
});
