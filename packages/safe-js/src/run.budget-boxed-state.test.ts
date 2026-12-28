import {expect, it} from "vitest";
import {declareHostOperation, dump, run, restore} from "./index.js";

it.each(["String", "Number", "Boolean"])("validates %s constructor checkpoint values", async name => {
  const source=`const C=new Proxy(${name},{get(t,k,r){if(k==='prototype')mark();return Reflect.get(t,k,r);}});return new C(1).valueOf();`;
  const entered=Promise.withResolvers<void>();
  const task=run(source,{bindings:{mark:declareHostOperation(()=>entered.resolve(),"re-issue")}});
  await entered.promise;
  let snapshot;
  try {await task.pause();snapshot=JSON.parse(await dump(task));}
  finally {task.resume();expect((await task).ok).toBe(true);}
  expect(()=>restore(snapshot,{source})).not.toThrow();
  const heap=snapshot.heap as Record<string,any>;
  const frame=Object.values(heap).find(entry=>entry.kind==="reflection-frame" && entry.operation===`${name}.create`);
  expect(heap[frame.state.id].entries.phase).toBe("prototype");
  for(const entries of [{phase:"prototype",value:name==="String"?123:"wrong"}, {phase:"value",value:1}, {phase:"unknown"}]) {
    const changed=structuredClone(snapshot);
    changed.heap[frame.state.id].entries=entries;
    expect(()=>restore(changed,{source})).toThrow();
  }
});
