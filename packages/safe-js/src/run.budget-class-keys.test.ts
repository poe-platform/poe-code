import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([
  {name: "method", element: "abcdefghijkl(){return 7}", value: "c.abcdefghijkl()"},
  {name: "accessor", element: "get abcdefghijkl(){return 7}", value: "c.abcdefghijkl"},
  {name: "instance field", element: "abcdefghijkl=7", value: "c.abcdefghijkl"},
  {name: "static field", element: "static abcdefghijkl=7", value: "C.abcdefghijkl"},
  {name: "private field", element: "#abcdefghijkl=7;m(){return this.#abcdefghijkl}", value: "c.m()"},
  {name: "private method", element: "#abcdefghijkl(){return 7}m(){return this.#abcdefghijkl()}", value: "c.m()"},
  {name: "numeric literal", element: "1e20(){return 7}", value: "c[1e20]()"},
  {name: "computed number", element: "[(reads++,1e20)](){return 7}", value: "c[1e20]()", reads: 1},
  {name: "ordinary computed conversion", element: "[{get toString(){reads++;return ()=>{reads++;return 1e20}}}](){return 7}", value: "c[1e20]()", reads: 2},
  {name: "exotic computed conversion", element: "[{[Symbol.toPrimitive](hint){reads++;if(hint!==\"string\")throw 1;return 1e20}}](){return 7}", value: "c[1e20]()", reads: 1},
  {name: "nested class", element: "[{toString(){class Inner{abcdefghijkl(){return 1}}reads+=new Inner().abcdefghijkl();return 1e20}}](){return 7}", value: "c[1e20]()", reads: 1}
])("retains class $name admission across repeated string-budget failures", async ({name, element, value, reads = 0}) => {
  const source = `effect();let heritage=0,keys=0,reads=0,init=0;
    const C=class C extends (heritage++,Object){[(keys++,"a")](){return C}${element};static{init++}};
    const c=new C();return [${value},heritage,keys,reads,init,c.a()===C];`;
  const effect = vi.fn();
  let snapshot: RunSnapshot | undefined;
  for (let failure = 0; failure < 2; failure++) {
    const task = run(source, {snapshot, bindings: {effect}, budget: new Budget({stringLength: 10})});
    await expect(task).rejects.toMatchObject({budget: "stringLength"});
    expect(effect).toHaveBeenCalledOnce();
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [7, 1, 1, reads, 1, true]});
  expect(effect).toHaveBeenCalledOnce();
  if (name === "ordinary computed conversion") {
    const frame = Object.values(snapshot!.heap as Record<string, any>).find(node => node.kind === "reflection-frame" && node.operation === "Class.key");
    frame.key = 42;
    await expect(run(source, {snapshot, bindings: {effect}})).rejects.toMatchObject({name: "SnapshotValidationError"});
  }
});

it("does not readmit completed names when resuming a static initializer", async () => {
  const source = `effect();let calls=0;class C{abcdefghijkl(){return 7}static{calls++;for(let i=0;i<100;i++){}}}return [new C().abcdefghijkl(),calls];`;
  const effect = vi.fn();
  const task = run(source, {budget: new Budget({maxSteps: 30}), bindings: {effect}});
  await expect(task).rejects.toMatchObject({budget: "steps"});
  const snapshot: RunSnapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
  expect(Object.values(snapshot.heap as Record<string, any>).some(node =>
    Object.values(node.expressionStates ?? {}).some((state: any) => state.kind === "class" && state.phase === "static"))).toBe(true);
  const allocations = vi.spyOn(Budget.prototype, "allocateString");
  try {
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot, bindings: {effect}})).toMatchObject({ok: true, returnValue: [7, 1]});
    expect(allocations).not.toHaveBeenCalledWith("abcdefghijkl");
  } finally {allocations.mockRestore();}
  expect(effect).toHaveBeenCalledOnce();
});
