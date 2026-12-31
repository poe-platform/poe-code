import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  "Reflect.ownKeys(proxy)", "Object.keys(proxy)", "Object.keys(Object.assign({},proxy))"
].flatMap(operation => [false, true].map(extension => ({operation, extension}))))(
  "retains proxy key length admission for $operation (extension=$extension)", async ({operation, extension}) => {
    const source = `let traps=0,lengths=0,conversions=0,reads=0;
      const keys={get length(){lengths++;return {valueOf(){conversions++;converted();return 4;}};},
        get 0(){reads++;return 'a';},get 1(){reads++;return 'b';},get 2(){reads++;return 'c';},get 3(){reads++;return 'd';}};
      const proxy=new Proxy({a:1,b:2,c:3,d:4},{ownKeys(){traps++;entered();return keys;}});
      const result=${operation};return {keys:result.join(','),traps,lengths,conversions,reads};`;
    const entered = vi.fn(), converted = vi.fn();
    let snapshot: RunSnapshot | undefined;
    for (let cycle = 0; cycle < 2; cycle++) {
      const execution = run(source, {snapshot, extensions: extension ? [] : undefined,
        budget: new Budget({arrayLength: 3}), bindings: {entered, converted}});
      await expect(execution).rejects.toMatchObject({code: "budgetExceeded", budget: "arrayLength", current: 4});
      expect(entered).toHaveBeenCalledOnce();
      expect(converted).toHaveBeenCalledOnce();
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot?.execution).toBeDefined();
    }
    expect(await run(source, {snapshot, extensions: extension ? [] : undefined,
      budget: new Budget({arrayLength: 16}), bindings: {entered, converted}})).toMatchObject({ok: true, returnValue: {
        keys: "a,b,c,d", traps: 1, lengths: 1, conversions: 1, reads: 4
      }});
    expect(entered).toHaveBeenCalledOnce();
    expect(converted).toHaveBeenCalledOnce();
  }
);
