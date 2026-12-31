import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each(["1e20", "new Number(1e20)"])("resumes converting the JSON replacer key %s after its string budget fails", async key => {
  const source = `effect();return JSON.stringify({},[${key}]);`;
  const effect = vi.fn();
  const task = run(source, {bindings: {effect}, budget: new Budget({stringLength: 10})});
  await expect(task).rejects.toMatchObject({budget: "stringLength"});
  const snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: "{}"});
  expect(effect).toHaveBeenCalledOnce();
});

it.each([
  {site: "replacer", args: "{},[key]", expected: "{}"},
  {site: "indent", args: "{},undefined,key", expected: "{}"},
  {site: "value", args: "key", expected: '"100000000000000000000"'}
].flatMap(entry => ["Symbol.toPrimitive", '"toString"'].map(hook => ({...entry, hook}))))(
  "retains the $site $hook conversion across repeated string budget failures", async ({args, expected, hook}) => {
    const source = `effect();let reads=0,conversions=0;const key=new String("");
      Object.defineProperty(key,${hook},{get(){reads++;return ()=>{conversions++;return 1e20;};}});
      const text=JSON.stringify(${args});return [text,reads,conversions];`;
    const effect = vi.fn();
    let snapshot: RunSnapshot | undefined;
    for (let failure = 0; failure < 2; failure++) {
      const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
      await expect(task).rejects.toMatchObject({budget: "stringLength"});
      expect(effect).toHaveBeenCalledOnce();
      snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
      expect(snapshot!.execution).toBeDefined();
    }
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [expected, 1, 1]});
    }
    expect(effect).toHaveBeenCalledOnce();
  }
);
