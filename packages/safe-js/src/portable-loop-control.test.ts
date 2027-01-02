import {afterEach, expect, it, vi} from "vitest";
import {dump, run} from "./index.js";

const host = vi.hoisted(() => ({yieldToHost: vi.fn<() => Promise<void>>()}));
vi.mock("#safe-js-platform", async () => {
  const native = await vi.importActual<typeof import("./platform/node.js")>("#safe-js-platform");
  const {StackContext} = await import("./platform/context.js");
  return {...native, AsyncLocalStorage: StackContext, yieldToHost: host.yieldToHost};
});
afterEach(() => {vi.restoreAllMocks();host.yieldToHost.mockReset();});

it.each(["root", "async-function", "generator", "async-generator", "reaction", "thenable"])(
  "yields a portable %s loop to its host and preserves a requested pause", async mode => {
  // Exercise the node-count yield threshold without depending on wall-clock speed.
  vi.spyOn(Date, "now").mockReturnValue(0);
  const entered = Promise.withResolvers<void>(), resumeHost = Promise.withResolvers<void>();
  host.yieldToHost.mockResolvedValue(undefined).mockImplementationOnce(() => {entered.resolve();return resumeHost.promise;});
  const prefix = vi.fn();
  const body = "prefix();let total=0;for(let i=0;i<700;i++)total+=i;";
  const source = mode === "root" ? `${body}return total;`
    : mode === "async-function" ? `async function f(){${body}return total;}return await f();`
    : mode === "generator" ? `function* values(){${body}yield total;}return values().next().value;`
    : mode === "async-generator" ? `async function* values(){${body}yield total;}return (await values().next()).value;`
    : mode === "reaction" ? `return await Promise.resolve().then(()=>{${body}return total;});`
    : `return await {then(resolve){${body}resolve(total);}};`;
  const task = run(source, {bindings: {prefix}});
  let paused: Promise<void> | undefined;
  try {
    expect(await Promise.race([entered.promise.then(() => "yielded"), task.then(() => "completed")])).toBe("yielded");
    paused = task.pause();
    resumeHost.resolve();
    await paused;
    expect(task.executionState).toBe("paused");
    expect(prefix).toHaveBeenCalledOnce();
    const snapshot = JSON.parse(await dump(task));
    task.resume();
    await expect(task).resolves.toMatchObject({ok: true, returnValue: 244650});
    const repeated = vi.fn();
    await expect(run(source, {snapshot, bindings: {prefix: repeated}})).resolves.toMatchObject({ok: true, returnValue: 244650});
    expect(repeated).not.toHaveBeenCalled();
  } finally {
    resumeHost.resolve();
    await paused?.catch(() => {});
    if (task.executionState === "paused") task.resume();
    await task.catch(() => {});
  }
});
