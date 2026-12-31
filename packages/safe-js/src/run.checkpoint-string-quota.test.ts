import {expect, it, vi} from "vitest";
import {Budget, createRealm, declareHostOperation, dump, run, SandboxError, type RunSnapshot} from "./index.js";

it.each([
  {expression: "false.toString()", limit: 3, expected: "false"},
  {expression: "new Date(0).toISOString()", limit: 10, expected: "1970-01-01T00:00:00.000Z"},
  {expression: "(1e20).toString()", limit: 3, expected: "100000000000000000000"},
  {expression: "String(1e20)", limit: 3, expected: "100000000000000000000"},
  {expression: "[1,2,3].join()", limit: 3, expected: "1,2,3"},
  {expression: "/abc/.toString()", limit: 3, expected: "/abc/"}
])("retries $expression at string admission without repeating completed work", async ({expression, limit, expected}) => {
  const source = `effect();return ${expression};`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: limit})});
    await expect(task).rejects.toBeInstanceOf(SandboxError);
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: expected});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([
  {input: "x".repeat(20), expression: "input.length", expected: 20},
  {input: {value: "x".repeat(20)}, expression: "input.value.length", expected: 20},
  {input: Symbol("x".repeat(20)), expression: "input.description.length", expected: 20},
  {input: "x".repeat(20), expression: "input", expected: "x".repeat(20)}
])("preserves admitted input strings when restoring $expression", async ({input, expression, expected}) => {
  const source = `await 0;return ${expression};`;
  const original = run(source, {bindings: {input}});
  const snapshot = JSON.parse(await dump(original));
  expect(await original).toMatchObject({ok: true, returnValue: expected});
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot: structuredClone(snapshot), budget: new Budget({stringLength: 8})}))
      .toMatchObject({ok: true, returnValue: expected});
});

it("checks newly supplied host results after checkpoint restoration", async () => {
  const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<string>();
  const source = "return await read();";
  const original = run(source, {bindings: {read: declareHostOperation(() => {ready.resolve();return gate.promise;}, "re-issue")}});
  let snapshot;
  try {
    await ready.promise;
    await original.pause();
    snapshot = JSON.parse(await dump(original));
  } finally {gate.resolve("old");original.resume();await original;}
  const read = vi.fn(async () => "x".repeat(20));
  await expect(run(source, {snapshot, budget: new Budget({stringLength: 8}), bindings: {read: declareHostOperation(read, "re-issue")}}))
    .rejects.toMatchObject({budget: "stringLength"});
  expect(read).toHaveBeenCalledOnce();
});

it.each((["plain", "extension", "module", "realm"] as const).flatMap(mode => [
  {mode, regex: false}, {mode, regex: true}
]))("preserves admitted guest data across $mode restoration (regex=$regex)", async ({mode, regex}) => {
  const text = "x".repeat(20);
  const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const bindings = {wait: declareHostOperation(() => {ready.resolve();return gate.promise;}, "re-issue")};
  const value = regex ? `/${text}/` : `'${text}'`;
  const result = regex ? "saved.test('a')" : "saved";
  const expected = regex ? false : text;
  const source = mode === "realm" ? `globalThis.saved=${value};await wait();`
    : `const saved=${value};await wait();${mode === "module" ? `const result=${result};export {result};` : `return ${result};`}`;
  const options = mode === "module" ? {sourceType: "module" as const} : mode === "extension" ? {extensions: []} : {};
  const realm = mode === "realm" ? createRealm({bindings}) : undefined;
  const original = realm === undefined ? run(source, {...options, bindings}) : realm.evaluate(source);
  const control = realm ?? original as ReturnType<typeof run>;
  let snapshot;
  try {await ready.promise;await control.pause();snapshot = JSON.parse(await dump(control));}
  finally {gate.resolve();control.resume();await original;await realm?.close();}
  for (let cycle = 0; cycle < 2; cycle++) {
    const budget = new Budget({stringLength: 8});
    const bindings = {wait: declareHostOperation(async () => {}, "re-issue")};
    if (mode === "realm") {
      const restored = createRealm({snapshot: structuredClone(snapshot), budget, bindings});
      try {expect(await restored.evaluate(`return ${result};`)).toMatchObject({ok: true, returnValue: expected});}
      finally {await restored.close();}
    } else expect(await run(source, {...options, snapshot: structuredClone(snapshot), budget, bindings}))
      .toMatchObject({ok: true, returnValue: mode === "module" ? {result: expected} : expected});
  }
});

it.each([
  {creation: 'const saved = /abcdefghijklmnopqrst/;', expression: 'saved.test("a")'},
  {creation: 'const saved = eval("(function () { return /abcdefghijklmnopqrst/; })");', expression: 'typeof saved'},
  {creation: 'const saved = Function("return /abcdefghijklmnopqrst/;");', expression: 'typeof saved'}
])("restores admitted source containing a RegExp literal: $creation", async ({creation, expression}) => {
  const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const source = `${creation} await wait(); return ${expression};`;
  const original = run(source, {bindings: {wait: declareHostOperation(() => {ready.resolve();return gate.promise;}, "re-issue")}});
  let snapshot;
  try {await ready.promise;await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {gate.resolve();original.resume();await original;}
  expect(await run(source, {snapshot, budget: new Budget({stringLength: 8}), bindings: {wait: declareHostOperation(async () => {}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: expression === "typeof saved" ? "function" : false});
});

it.each(['"abcdefghijklmnopqrst"', '/abcdefghijklmnopqrst/', 'eval("1234567890")', 'Function("return 1234567890")'])(
  "checks new string admission after restoring completed compilation: %s", async expression => {
    const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
    const source = `await wait();return ${expression};`;
    const original = run(source, {bindings: {wait: declareHostOperation(() => {ready.resolve();return gate.promise;}, "re-issue")}});
    let snapshot;
    try {await ready.promise;await original.pause();snapshot = JSON.parse(await dump(original));}
    finally {gate.resolve();original.resume();await original;}
    await expect(run(source, {snapshot, budget: new Budget({stringLength: 8}), bindings: {wait: declareHostOperation(async () => {}, "re-issue")}}))
      .rejects.toMatchObject({budget: "stringLength"});
  }
);

it.each(["function", "module"])("keeps pending %s compilation subject to string admission", async kind => {
  const source = kind === "module" ? "export const value = /abcdefghijklmnopqrst/;" : "return /abcdefghijklmnopqrst/;";
  const options = kind === "module" ? {sourceType: "module" as const} : {};
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 3; cycle++) {
    const task = run(source, {...options, snapshot, budget: new Budget({stringLength: 8})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  }
  expect(await run(source, {...options, snapshot})).toMatchObject({ok: true});
});

it.each(["javascript", "text"])("restores admitted %s module dependencies without resolving them again", async kind => {
  const text = "x".repeat(20);
  const ready = Promise.withResolvers<void>(), gate = Promise.withResolvers<void>();
  const source = `import saved from 'dep'${kind === "text" ? ' with {type:"text"}' : ''};await wait();export const result=${kind === "text" ? "saved" : "saved.test('a')"};`;
  const sourceResolver = vi.fn(() => kind === "text" ? {id: "dep", source: text, type: "text" as const}
    : {id: "dep", source: `export default /${text}/;`});
  const original = run(source, {sourceType: "module", sourceResolver,
    bindings: {wait: declareHostOperation(() => {ready.resolve();return gate.promise;}, "re-issue")}});
  let snapshot;
  try {await ready.promise;await original.pause();snapshot = JSON.parse(await dump(original));}
  finally {gate.resolve();original.resume();await original;}
  expect(sourceResolver).toHaveBeenCalledOnce();
  sourceResolver.mockClear();
  expect(await run(source, {snapshot, sourceResolver, budget: new Budget({stringLength: 8}),
    bindings: {wait: declareHostOperation(async () => {}, "re-issue")}}))
    .toMatchObject({ok: true, returnValue: {result: kind === "text" ? text : false}});
  expect(sourceResolver).not.toHaveBeenCalled();
});
