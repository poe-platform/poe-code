import {expect, it, vi} from "vitest";
import {createRealm, defineExtension} from "./core.js";

it.each(["callback", "reference"].flatMap(kind => ["close", "abort", "failure"].map(reason => ({kind, reason}))))(
  "releases an owned $kind during cleanup after $reason", async ({kind, reason}) => {
    let handle: unknown;
    const cleanup = vi.fn();
    const controller = new AbortController();
    const realm = createRealm({signal: controller.signal, grants: ["guest:retain"], extensions: [defineExtension({
      manifest: {version: 1, name: "cleanup-handles", globals: ["save"], capabilities: ["guest:retain"]},
      setup(context) {
        context.onCleanup(async () => {
          await Promise.resolve();
          await expect(realm.evaluate("return 42;")).rejects.toThrow();
          if (kind === "callback") {
            await expect(context.invokeCallback(handle)).rejects.toThrow();
            context.releaseCallback(handle);
          }
          else context.releaseGuestReference(handle);
          cleanup();
        });
        const save = (value: unknown) => {handle = value;};
        return {globals: {save: kind === "callback"
          ? context.retainCallbackArguments(save) : context.retainGuestArguments(save, 0)}};
      }
    })]});
    const execution = realm.evaluate(`save(${kind === "callback" ? "() => 42" : "({value: 42})"});
      ${reason === "failure" ? 'throw new Error("guest failed");' : "return 7;"}`);
    if (reason === "failure") await expect(execution).rejects.toThrow("guest failed");
    else expect(await execution).toMatchObject({ok: true, returnValue: 7});
    if (reason === "abort") controller.abort(new Error("stop"));
    await expect(realm.close()).resolves.toBeUndefined();
    await expect(realm.close()).resolves.toBeUndefined();
    expect(cleanup).toHaveBeenCalledOnce();
    if (kind === "callback") await expect(realm.invokeCallback(handle)).rejects.toThrow();
    else expect(() => realm.releaseGuestReference(handle)).toThrow();
  }
);

it.each(["callback", "reference"])("rejects releasing a foreign %s during cleanup and continues other cleanup", async kind => {
  let handle: unknown;
  const owner = createRealm({grants: ["guest:retain"], extensions: [defineExtension({
    manifest: {version: 1, name: "owner", globals: ["save", "read"], capabilities: ["guest:retain"]},
    setup(context) {
      const save = (value: unknown) => {handle = value;};
      return {globals: {read: () => handle, save: kind === "callback"
        ? context.retainCallbackArguments(save) : context.retainGuestArguments(save, 0)}};
    }
  })]});
  const cleanup = vi.fn();
  const other = createRealm({extensions: [defineExtension({
    manifest: {version: 1, name: "other"},
    setup(context) {
      context.onCleanup(cleanup);
      context.onCleanup(() => {
        if (kind === "callback") context.releaseCallback(handle);
        else context.releaseGuestReference(handle);
      });
      return {};
    }
  })]});
  try {
    await owner.evaluate(`const value = ${kind === "callback" ? "() => 42" : "({value: 42})"}; save(value);`);
    await other.evaluate("return 1;");
    await expect(other.close()).rejects.toMatchObject({errors: [expect.objectContaining({message: expect.stringContaining("Foreign")})]});
    expect(cleanup).toHaveBeenCalledOnce();
    if (kind === "callback") expect(await owner.invokeCallback(handle)).toBe(42);
    else expect(await owner.evaluate("return read() === value;")).toMatchObject({ok: true, returnValue: true});
  } finally {
    await owner.close();
    await other.close().catch(() => undefined);
  }
});
