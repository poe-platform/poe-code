import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it("retains Array.from progress when retained data exceeds its budget", async () => {
  let effects = 0;
  let escapes = 0;
  const bindings = {effect: () => {effects++; return "done";}, escaped: () => {escapes++;}};
  const source = "effect();try{return Array.from({length:300},(_,index)=>index).length}catch(error){escaped()}";
  const execution = run(source, {bindings, budget:new Budget({dataSize:1000})});
  await expect(execution).rejects.toMatchObject({code:"budgetExceeded", budget:"dataSize"});
  expect(effects).toBe(1);
  const snapshot = JSON.parse(await dump(execution, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings, budget:new Budget({dataSize:10000})}))
      .toMatchObject({ok:true, returnValue:300});
  expect(effects).toBe(1);
  expect(escapes).toBe(0);
});


it.each(["constructed", "check", "finish"].flatMap(phase => [false, true].map(iterable => ({phase, iterable}))))(
  "preserves Array.from $phase accounting without repeating callbacks or closing the iterator (iterable=$iterable)", async ({phase, iterable}) => {
    const source = `let log='',closed=0;
      function C(){log+='c';${phase === "constructed" ? "mark();" : ""}
        const result=function(){};Object.defineProperty(result,'length',{set(n){log+='l';${phase === "finish" ? "mark();" : ""}}});return result;}
      const input=${iterable ? `{[Symbol.iterator](){log+='i';let i=0;return {next(){log+='n';return {value:i++,done:i>3}},return(){closed++;return {}}}}}` : "{length:3,0:0,1:1,2:2}"};
      const result=Array.from.call(C,input,value=>{log+='m'+value;${phase === "check" ? "if(value===0)mark();" : ""}return value});
      return [log,closed,result[0],result[1],result[2]];`;
    let snapshot: RunSnapshot | undefined;
    let calls = 0;
    const original = Budget.prototype.reconcileCompileData;
    for (let failure = 0; failure < 2; failure++) {
      let armed = snapshot !== undefined;
      const check = vi.spyOn(Budget.prototype, "reconcileCompileData").mockImplementation(function(usage, ...args) {
        if (armed && new Error().stack?.includes("data-checkpoint.")) {
          armed = false;
          return original.call(this, 1e9, ...args);
        }
        return original.call(this, usage, ...args);
      });
      const execution = run(source, {snapshot, budget:new Budget({dataSize:100000}), bindings:{mark: () => {calls++; armed = true;}}});
      try {await expect(execution).rejects.toMatchObject({budget:"dataSize"});}
      finally {check.mockRestore();}
      snapshot = JSON.parse(await dump(execution, {onFailure:"checkpoint"}));
      expect(snapshot!.execution).toBeDefined();
      const heap = snapshot!.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === "Array.from");
      expect(heap[frame.state.id].entries.phase).toBe(phase);
      expect(calls).toBe(1);
    }
    const mark = vi.fn(() => {throw new Error("Completed callback repeated");});
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot, bindings:{mark}, budget:new Budget({dataSize:100000})}))
        .toMatchObject({ok:true,returnValue:[iterable ? "cinm0nm1nm2nl" : "cm0m1m2l",0,0,1,2]});
    expect(mark).not.toHaveBeenCalled();
  }
);
