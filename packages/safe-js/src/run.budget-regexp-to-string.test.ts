import { expect, it } from "vitest";
import { Budget, dump, run, type RunSnapshot } from "./index.js";

it.each([
  {name: "builtin getters", setup: "const target=/a\\/b/gi", expression: "target.toString()", expected: ["/a\\/b/gi", ""]},
  {name: "borrowed coercions", setup: `const target={get source(){log+='s';return {toString(){log+='S';return 'a'}}},get flags(){log+='f';return {toString(){log+='F';return 'g'}}}}`, expression: "RegExp.prototype.toString.call(target)", expected: ["/a/g", "sSfF"]},
  {name: "inherited data", setup: "const target=Object.create(Object.create({source:'a',flags:'i'}))", expression: "RegExp.prototype.toString.call(target)", expected: ["/a/i", ""]}
])("retains RegExp.toString $name through one-step checkpoints", async ({setup, expression, expected}) => {
  const source = `let log='';${setup};await 0;return [${expression},log]`;
  const initial = run(source), outcome = {ok: true, returnValue: expected};
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(outcome);
  for (let slice = 0; slice < 120; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try { result = await task; break; }
    catch (error) { expect(error).toMatchObject({budget: "steps"}); }
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});

it.each([
  {name: "source exception", setup: "const target={get source(){log+='s';throw new TypeError('source')},get flags(){log+='f';return 'g'}}", expected: ["TypeError", "s"]},
  {name: "source symbol", setup: "const target={get source(){log+='s';return Symbol()},get flags(){log+='f';return 'g'}}", expected: ["TypeError", "s"]},
  {name: "flags symbol", setup: "const target={get source(){log+='s';return 'a'},get flags(){log+='f';return Symbol()}}", expected: ["TypeError", "sf"]},
  {name: "reentrant getter", setup: "const other={source:'b',flags:'i'},target={get source(){log+='s';return RegExp.prototype.toString.call(other)},get flags(){log+='f';return 'g'}}", expected: ["//b/i/g", "sf"]},
  {name: "callable receiver", setup: "const target=()=>{};target.source='a';target.flags='m'", expected: ["/a/m", ""]}
])("preserves RegExp.toString $name through a synchronous caller", async ({setup, expected}) => {
  const source = `let log='';${setup};function convert(){try{return RegExp.prototype.toString.call(target)}catch(error){return error.name}}await 0;return [convert(),log]`;
  const initial = run(source), outcome = {ok: true, returnValue: expected};
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(outcome);
  for (let slice = 0; slice < 80; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 3})});
    try { result = await task; break; }
    catch (error) { expect(error).toMatchObject({budget: "steps"}); }
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});

it("independently restores the same unfinished property read", async () => {
  const source = "let log='';const target=Object.create(Object.create({get source(){log+='s';return 'a'},get flags(){log+='f';return 'g'}}));await 0;return [RegExp.prototype.toString.call(target),log]";
  const initial = run(source), expected = {ok: true, returnValue: ["/a/g", "sf"]};
  let snapshot: RunSnapshot = JSON.parse(await dump(initial));
  expect(await initial).toMatchObject(expected);
  for (let slice = 0; slice < 80; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    await expect(task).rejects.toMatchObject({budget: "steps"});
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap as Record<string, any>).find(node => node.kind === "native-string-frame" && node.method === "regexp-to-string" && node.property !== undefined);
    if (frame === undefined) continue;
    const saved = JSON.stringify(snapshot);
    for (let cycle = 0; cycle < 2; cycle++) expect(await run(source, {snapshot})).toMatchObject(expected);
    expect(JSON.stringify(snapshot)).toBe(saved);
    return;
  }
  throw new Error("Missing RegExp.toString property continuation");
});
