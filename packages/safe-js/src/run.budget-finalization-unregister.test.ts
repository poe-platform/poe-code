import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each(["{}", "Symbol('token')"])("finishes unregistering %s across one-step checkpoints", async token => {
  const source = `
    effect();
    const token=${token}, other={}, targets=[{},{},{}];
    const registry=new FinalizationRegistry(()=>{});
    registry.register(targets[0],1,token);
    registry.register(targets[1],2,other);
    registry.register(targets[2],3,token);
    await 0;
    return [registry.unregister(token),registry.unregister(token),registry.unregister(other),targets.length];
  `;
  let effects=0;
  const bindings={effect:()=>{effects++;}};
  const initial=run(source,{bindings});
  let snapshot:RunSnapshot=JSON.parse(await dump(initial)), result;
  let partial:RunSnapshot|undefined;
  const expected={ok:true,returnValue:[true,false,true,3]};
  expect(await initial).toMatchObject(expected);
  for(let slice=0;slice<70;slice++) {
    const task=run(source,{snapshot,bindings,budget:new Budget({maxSteps:1})});
    try {result=await task;break;}
    catch(error) {expect(error).toMatchObject({budget:"steps"});}
    snapshot=JSON.parse(await dump(task,{onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const heap=snapshot.heap as Record<string,any>;
    const frame=Object.values(heap).find(node=>node.kind==="reflection-frame" && node.operation==="FinalizationRegistry.unregister");
    if(frame && heap[frame.state.id].entries.index===1 && heap[frame.state.id].entries.size===3) partial=snapshot;
  }
  expect(result).toMatchObject(expected);
  expect(partial).toBeDefined();
  for(let cycle=0;cycle<2;cycle++) expect(await run(source,{snapshot:partial,bindings})).toMatchObject(expected);
  expect(effects).toBe(1);
  const heap=partial!.heap as Record<string,any>;
  expect(Object.values(heap).find(node=>node.kind==="guest-finalization-registry").cells).toHaveLength(3);
  for(const patch of [{index:-1},{index:4},{size:0},{size:1.5}]) {
    const invalid=structuredClone(partial!);
    const nodes=invalid.heap as Record<string,any>;
    const frame=Object.values(nodes).find(node=>node.kind==="reflection-frame" && node.operation==="FinalizationRegistry.unregister");
    Object.assign(nodes[frame.state.id].entries,patch);
    expect(()=>restore(invalid,{source})).toThrow();
  }
});
