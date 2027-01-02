import {expect, it, vi} from "vitest";
import type {ExtensionContext} from "./extensions.js";
import {Budget, createRealm, declareHostOperation, defineExtension, dump} from "./index.js";

it.each([
  {classicScripts: false, repeated: false}, {classicScripts: true, repeated: false},
  {classicScripts: false, repeated: true}, {classicScripts: true, repeated: true}
])("recovers nested source preparation (classic=$classicScripts, repeated=$repeated)", async ({classicScripts, repeated}) => {
  const mark = vi.fn();
  const tail = vi.fn();
  const extension = defineExtension({
    manifest: {version: 1, name: "nested-preparation", capabilities: ["source:nested"], globals: ["nested"]},
    setup(context) {
      return {globals: {nested: declareHostOperation(context.nestedOperation(async () => {
        await context.evaluateNested("mark();");
        await context.evaluateNested("globalThis.answer = /" + "a".repeat(20) + "/.source.length;");
        tail();
      }), "re-issue")}};
    }
  });
  const options = {classicScripts, extensions: [extension], grants: ["source:nested"], bindings: {mark}};
  const realm = createRealm({...options, budget: new Budget({maxSteps: 80})});
  try {
    await expect(realm.evaluate(classicScripts ? "nested();" : "await nested();")).rejects.toMatchObject({budget: "steps"});
    expect(mark).toHaveBeenCalledOnce();
    expect(tail).not.toHaveBeenCalled();
    let snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    let result;
    const checkpoints = new Set<string>();
    for (let slice = 0; slice < 15; slice++) {
      const restored = createRealm({...options, snapshot, ...(repeated ? {budget: new Budget({maxSteps: 80})} : {})});
      try {
        try {result = await restored.evaluate(classicScripts ? "answer;" : "return answer;"); break;}
        catch (error) {expect(error).toMatchObject({budget: "steps"});}
        const saved = await dump(restored, {onFailure: "checkpoint"});
        expect(checkpoints.has(saved), "checkpoint must advance").toBe(false);
        checkpoints.add(saved);
        snapshot = JSON.parse(saved);
      } finally {await restored.close();}
    }
    expect(result).toMatchObject({ok: true, returnValue: 20});
    expect(mark).toHaveBeenCalledOnce();
    expect(tail).toHaveBeenCalledOnce();
    if (!repeated) {
      const independent = createRealm({...options, snapshot});
      try {expect(await independent.evaluate(classicScripts ? "answer;" : "return answer;"))
        .toMatchObject({ok: true, returnValue: 20});}
      finally {await independent.close();}
      expect(mark).toHaveBeenCalledOnce();
      expect(tail).toHaveBeenCalledTimes(2);
    }
  } finally {await realm.close();}
});


it.each(["source", "cursor", "exposure"])("rejects invalid nested compiler %s before host setup", async change => {
  const setup = vi.fn((context: ExtensionContext) => ({globals: {
    nested: declareHostOperation(context.nestedOperation(() => context.evaluateNested("globalThis.answer = /abcdefgh/.source;")), "re-issue")
  }}));
  const extension = defineExtension({manifest: {version: 1, name: "validation", capabilities: ["source:nested"], globals: ["nested"]}, setup});
  const options = {extensions: [extension], grants: ["source:nested"]};
  const realm = createRealm({...options, budget: new Budget({maxSteps: 12})});
  try {
    await expect(realm.evaluate("await nested();")).rejects.toMatchObject({budget: "steps"});
    const snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    const frame = Object.values(snapshot.heap).flatMap((node: any) => node.hostCall?.nested ?? [])
      .find((entry: any) => entry.compilation !== undefined) as any;
    expect(frame).toBeDefined();
    if (change === "source") frame.source += ";";
    else if (change === "cursor") snapshot.heap[frame.compilation.id].index = -1;
    else snapshot.bindings.compiler = frame.compilation;
    setup.mockClear();
    const restored = createRealm({...options, snapshot});
    try {await expect(restored.evaluate("return answer;")).rejects.toThrow();}
    finally {await restored.close();}
    expect(setup).not.toHaveBeenCalled();
  } finally {await realm.close();}
});
