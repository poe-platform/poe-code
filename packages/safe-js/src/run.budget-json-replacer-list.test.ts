import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {createSandboxBox} from "./interp/boxed.js";
import {stringifyJson} from "./interp/globals/json-stringify.js";
import {createReflectionFrame} from "./interp/reflection-frame.js";
import {createSandboxClosure} from "./interp/values.js";

it.each([{limits: [3, 3]}, {limits: [3, 4]}])("retains completed JSON replacer conversions across $limits list admission failures", async ({limits}) => {
  const source = `effect(); let reads = 0, conversions = 0;
    const key = new String("key");
    key.toString = () => { converted(++conversions); return String(conversions); };
    const replacer = new Proxy([], {get(target, property) {
      if (property === "length") return 5;
      reads++; return key;
    }});
    const text = JSON.stringify({1: "a", 2: "b", 3: "c", 4: "d", 5: "e"}, replacer);
    return [text, reads, conversions];`;
  const effect = vi.fn();
  const converted = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (const arrayLength of limits) {
    const task = run(source, {snapshot, bindings: {effect, converted}, budget: new Budget({arrayLength})});
    await expect(task).rejects.toMatchObject({budget: "arrayLength"});
    expect(effect).toHaveBeenCalledOnce();
    expect(converted.mock.calls).toEqual(Array.from({length: arrayLength + 1}, (_, index) => [index + 1]));
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(await run(source, {snapshot, bindings: {effect, converted}})).toMatchObject({
      ok: true, returnValue: ['{"1":"a","2":"b","3":"c","4":"d","5":"e"}', 5, 5]
    });
  }
  expect(effect).toHaveBeenCalledOnce();
  expect(converted.mock.calls).toEqual(limits[1] === 3 ? [[1], [2], [3], [4], [5], [5]] : [[1], [2], [3], [4], [5]]);
});

it("does not repeat a replacer conversion when retaining its property name exceeds the data budget", async () => {
  let conversions = 0;
  const key = createSandboxBox(1);
  key.toString = createSandboxClosure({call: () => String(++conversions)});
  const replacer = [key, key];
  const input = {1: "a", 2: "b"};
  const reflectionFrame = createReflectionFrame("JSON.stringify");
  const context = {stack: [], thisValue: undefined, reflectionFrame};
  await expect(stringifyJson(input, replacer, undefined, new Budget({dataSize: 4}), context))
    .rejects.toMatchObject({budget: "dataSize"});
  expect(conversions).toBe(2);
  expect(await stringifyJson(input, replacer, undefined, new Budget(), context)).toBe('{"1":"a","2":"b"}');
  expect(conversions).toBe(2);
});
