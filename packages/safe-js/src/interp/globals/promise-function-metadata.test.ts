import { expect, it } from "vitest";
import { run } from "../../run.js";
import { dump } from "../../dump.js";
import { restore } from "../../restore.js";

it("exposes native descriptors for Promise methods", async () => {
  const methods = [
    ["Promise.all", "all", 1],
    ["Promise.race", "race", 1],
    ["Promise.allSettled", "allSettled", 1],
    ["Promise.any", "any", 1],
    ["Promise.resolve", "resolve", 1],
    ["Promise.reject", "reject", 1],
    ["Promise.prototype.then", "then", 2],
    ["Promise.prototype.catch", "catch", 1],
    ["Promise.prototype.finally", "finally", 1]
  ];
  const source = `return [${methods.map(([expression]) => {
    const name = `Object.getOwnPropertyDescriptor(${expression},"name")`;
    const length = `Object.getOwnPropertyDescriptor(${expression},"length")`;
    return `[${expression}.name,${expression}.length,${name}?.writable,${name}?.enumerable,${name}?.configurable,${length}?.writable,${length}?.enumerable,${length}?.configurable,Object.hasOwn(${expression},"prototype")]`;
  }).join(",")}]`;
  const expected = methods.map(([, name, length]) =>
    [name, length, false, false, true, false, false, true, false]
  );
  const result = await run(source);
  if (!result.ok) throw result.error;
  expect(result.returnValue).toEqual(expected);
});

it.each(["Promise.resolve", "Promise.prototype.then"])("allows metadata redefinition without changing %s behavior", async expression => {
  const source = `const method=${expression};
    Object.defineProperty(method,"length",{value:42});
    Object.defineProperty(method,"name",{value:"custom"});
    const value=await Promise.resolve(1).then(x=>x+1);
    return [method.length,method.name,value]`;
  expect(await run(source)).toMatchObject({ ok: true, returnValue: [42, "custom", 2] });
});

it.each(["pending", "completed"])("preserves method metadata across %s checkpoints", async mode => {
  const source = `Object.defineProperty(Promise.resolve,"length",{value:42});
    Object.defineProperty(Promise.prototype.then,"name",{value:"custom"});
    await 0;
    return [Promise.resolve.length,Promise.prototype.then.name,await Promise.resolve(1).then(x=>x+1)]`;
  const pending = run(source);
  const completed = pending.catch(error => error);
  try {
    if (mode === "completed") await completed;
    const snapshot = restore(JSON.parse(await dump(pending)), { source });
    expect(await completed).toMatchObject({ ok: true, returnValue: [42, "custom", 2] });
    expect(await run(source, { snapshot })).toMatchObject({ ok: true, returnValue: [42, "custom", 2] });
  } finally { await completed; }
});
