import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./helpers.js";

for (const observe of [false, true]) {
  test(`pass-through middleware does not enumerate the exported environment (observe=${observe})`, async t => {
    const env = Object.fromEntries(Array.from({ length: 64 }, (_, index) => [`unused${index}`, "v"]));
    const { shell } = setup({ env });
    t.after(() => shell.dispose());
    let calls = 0;
    if (observe) shell.use((_context, next) => { calls++; return next(); });
    const keys = Object.keys;
    let enumerations = 0;
    Object.keys = object => {
      if (Object.hasOwn(object, "unused0")) enumerations++;
      return keys(object);
    };
    try {
      const result = await shell.exec('for i in {1..8}; do let i; done; envget unused0');
      assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["v", "", 0]);
      assert.equal(calls, observe ? 9 : 0);
      // Shell setup enumerates the configured environment once.
      assert.equal(enumerations, 1);
    } finally { Object.keys = keys; }
  });
}

for (const change of ["update", "remove", "replace"] as const) {
  test(`middleware environment ${change} is scoped to the command`, async t => {
    const { shell } = setup({ env: { value: "outer", keep: "kept" } });
    t.after(() => shell.dispose());
    shell.use((context, next) => {
      if (context.command === "f") {
        if (change === "update") context.env.value = "overlay";
        else if (change === "remove") delete context.env.value;
        else context.env = { value: "replacement" };
      }
      return next();
    });
    const result = await shell.exec('f() { envget value keep; }; f; say ":$value:$keep"');
    const expected = { update: "overlay|kept", remove: "<unset>|kept", replace: "replacement|<unset>" }[change];
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [`${expected}:outer:kept\n`, "", 0]);
  });
}

test("nested middleware next calls share environment edits and restore them after failure", async t => {
  const { shell, commands } = setup({ env: { value: "outer" } });
  t.after(() => shell.dispose());
  const failure = new Error("command failed");
  const observed: string[] = [];
  commands.register({ name: "fail", execute(context) {
    observed.push(context.env.value!);
    throw failure;
  } });
  shell.use(async (context, next) => {
    if (context.command !== "f") return next();
    context.env.value = "first";
    try { return await next(); }
    finally { observed.push(context.env.value!); }
  });
  shell.use((context, next) => {
    if (context.command === "f") context.env.value += ":second";
    return next();
  });
  const result = await shell.exec('f() { fail; }; f; envget value');
  assert.equal(result.stdout, "outer");
  assert.equal(result.stderr, "shell: line 1: internal error\n");
  assert.deepEqual(observed, ["first:second", "first:second"]);
});

for (const fail of [false, true]) {
  test(`middleware restores typed bindings after dispatch (failure=${fail})`, async t => {
    const { shell, commands } = setup();
    t.after(() => shell.dispose());
    commands.register({ name: "fail", execute() { throw new Error("typed failure"); } });
    shell.use((context, next) => {
      if (context.command === "f") context.env.values = "overlay";
      return next();
    });
    const result = await shell.exec(`values=(first second); f() { envget values; ${fail ? "fail" : ":"}; }; f; say ":\${values[0]}:\${values[1]}"`);
    assert.equal(result.stdout, "overlay:first:second\n");
    assert.equal(result.exitCode, 0);
    if (fail) assert.equal(result.stderr, "shell: line 1: internal error\n");
    else assert.equal(result.stderr, "");
  });
}
