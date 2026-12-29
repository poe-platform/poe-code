import {expect, it, vi} from "vitest";
import {createRealm, defineExtension} from "./core.js";

it.each([false, true].flatMap(scheduled => ["evaluate", "callback"].flatMap(activeKind =>
  ["evaluate", "callback"].map(operation => ({scheduled, activeKind, operation})))))(
  "rejects $operation reentry while close waits for $activeKind (scheduled: $scheduled)", async ({scheduled, activeKind, operation}) => {
  const entered = Promise.withResolvers<void>();
  const cleanup = vi.fn();
  let callback: unknown;
  const realm = createRealm({...(scheduled ? {callbackScheduling: "after-prefix" as const} : {}), extensions: [defineExtension({
    manifest: {version: 1, name: "closing", globals: ["save", "wait"]},
    setup(context) {
      context.onCleanup(async () => {
        expect(reentry).toBeDefined();
        await expect(reentry).rejects.toThrow(/closed/);
        cleanup();
      });
      return {globals: {
        save: (value: unknown) => {callback = value;},
        wait: () => {entered.resolve(); return new Promise(() => {});}
      }};
    }
  })]});
  await realm.evaluate("save(async () => {await wait();});");
  const active = activeKind === "evaluate" ? realm.evaluate("await wait();") : realm.invokeCallback(callback);
  const rejected = expect(active).rejects.toThrow(/closed/);
  await entered.promise;
  const closing = realm.close();
  const reentry = operation === "evaluate" ? realm.evaluate("return 1;") : realm.invokeCallback(callback);
  void reentry.catch(() => undefined);
  await closing;
  await rejected;
  expect(cleanup).toHaveBeenCalledOnce();
});
