import {expect, it} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump} from "./index.js";

it.each(["pause", "abort"])("retains a queued nested evaluation before its first guest node (%s)", async mode => {
  let entered!: () => void;
  const ready = new Promise<void>(resolve => {entered = resolve;});
  const effects: number[] = [], controller = new AbortController();
  const extension = defineExtension({manifest: {version: 1, name: "queued-nested", capabilities: ["source:nested"], globals: ["nested"]},
    setup(context) {return {globals: {nested: declareHostOperation(context.nestedOperation(async () => {
      entered(); await context.evaluateNested("effect(1);globalThis.done=true;");
    }), "re-issue")}};}
  });
  const options = {extensions: [extension], grants: ["source:nested"], bindings: {effect: (i: number) => effects.push(i)}};
  const realm = createRealm({...options, signal: controller.signal});
  const task = realm.evaluate("nested();globalThis.after=true;");
  void task.catch(() => {});
  let snapshot;
  try {
    await ready;
    if (mode === "pause") {await realm.pause(); snapshot = JSON.parse(await dump(realm));}
    else {
      controller.abort(new Error("stop"));
      await expect(task).rejects.toThrow("stop");
      snapshot = JSON.parse(await dump(realm, {onFailure: "checkpoint"}));
    }
    expect(effects).toEqual([]);
  } finally {await realm.close(); await task.catch(() => {});}
  const restored = createRealm({...options, snapshot});
  try {expect(await restored.evaluate("return [done,after];")).toMatchObject({ok: true, returnValue: [true, true]});}
  finally {await restored.close();}
  expect(effects).toEqual([1]);
});
