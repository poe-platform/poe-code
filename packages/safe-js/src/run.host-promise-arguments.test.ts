import {expect, it, vi} from "vitest";
import {declareHostOperation, dump, run} from "./index.js";

it.each([false, true])("restores pending Promise arguments with settlement back-references (rejected=%s)", async rejected => {
  const source = `mark();let complete;const sibling=Promise.resolve(3);
    const p=new Promise((resolve,reject)=>complete=${rejected ? "reject" : "resolve"});
    const value=new TypeError('kept');value.promise=p;value.sibling=sibling;
    const result=consume(p,p,sibling);await gate();complete(value);return await result;`;
  const consume = async (promise: Promise<any>, alias: Promise<any>, sibling: Promise<unknown>) => {
    const value = await promise.catch(reason => reason);
    return [promise === alias, value.promise === promise, value.sibling === sibling, value instanceof TypeError, value.message];
  };
  const expected = {ok: true, returnValue: [true, true, true, true, "kept"]};
  let finish!: () => void;
  const mark = vi.fn();
  const initial = run(source, {bindings: {mark, consume: declareHostOperation(consume, "re-issue"),
    gate: declareHostOperation(() => new Promise<void>(resolve => {finish = resolve;}), "re-issue")}});
  void initial.catch(() => undefined);
  try {
    const snapshot = JSON.parse(await dump(initial));
    expect(snapshot.execution).toBeDefined();
    finish();
    expect(await initial).toMatchObject(expected);
    expect(mark).toHaveBeenCalledTimes(1);
    for (let cycle = 0; cycle < 2; cycle++) {
      const repeated = vi.fn();
      const reissued = vi.fn(consume);
      expect(await run(source, {snapshot, bindings: {mark: repeated,
        consume: declareHostOperation(reissued, "re-issue"),
        gate: declareHostOperation(() => Promise.resolve(), "re-issue")}})).toMatchObject(expected);
      expect(repeated).not.toHaveBeenCalled();
      expect(reissued).toHaveBeenCalledTimes(1);
    }
  } finally {
    finish?.();
    await initial.catch(() => undefined);
  }
});
