import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";
import {restore} from "./restore.js";

it.each(["Map", "Set"])("recovers %s construction after exhausting retained data", async name => {
  let effects = 0;
  const source = `effect();function* values(){for(let i=0;i<400;i++)yield ${name === "Map" ? "[i,i]" : "i"};}return new ${name}(values()).size;`;
  const bindings = {effect: () => {effects++;}};
  const task = run(source, {bindings, budget:new Budget({dataSize:1000})});
  await expect(task).rejects.toMatchObject({budget:"dataSize"});
  const snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
  expect(snapshot.execution).toBeDefined();
  for (let cycle = 0; cycle < 2; cycle++)
    expect(await run(source, {snapshot, bindings, budget:new Budget({dataSize:100000})}))
      .toMatchObject({ok:true, returnValue:400});
  expect(effects).toBe(1);
});

it.each(["Map", "Set", "WeakMap", "WeakSet"].flatMap(name => ["acquired", "check", "finish"].map(phase => ({name, phase}))))(
  "preserves $name $phase accounting across repeated failures without repeating effects or closing the iterator", async ({name, phase}) => {
    const map = name.endsWith("Map");
    const method = map ? "set" : "add";
    const source = `let log='',closed=0;const keys=[{},{},{}];
      class C extends ${name}{${method}(...args){log+='a';super.${method}(...args);${phase === "check" ? "if(args[0]===keys[0])mark();" : ""}return this;}}
      const input={[Symbol.iterator](){log+='i';${phase === "acquired" ? "mark();" : ""}let i=0;return {
        next(){log+='n';if(i===3){${phase === "finish" ? "mark();" : ""}return {done:true};}return {value:${map ? "[keys[i],i++]" : "keys[i++]"},done:false};},
        return(){closed++;return {}}}}};
      const result=new C(input);return [log,closed,...keys.map(key=>result.has(key))];`;
    let snapshot: RunSnapshot | undefined;
    let calls = 0;
    const original = Budget.prototype.reconcileCompileData;
    const usage = Object.getOwnPropertyDescriptor(Budget.prototype, "currentDataSize")!.get!;
    for (let failure = 0; failure < 2; failure++) {
      let armed = snapshot !== undefined;
      const size = vi.spyOn(Budget.prototype, "currentDataSize", "get").mockImplementation(function() {
        return armed && new Error().stack?.includes("data-checkpoint.") ? 1e9 : usage.call(this);
      });
      const check = vi.spyOn(Budget.prototype, "reconcileCompileData").mockImplementation(function(value, ...args) {
        if (armed && new Error().stack?.includes("data-checkpoint.")) {
          armed = false;
          return original.call(this, 1e9, ...args);
        }
        return original.call(this, value, ...args);
      });
      const task = run(source, {snapshot, budget:new Budget({dataSize:100000}), bindings:{mark: () => {calls++; armed = true;}}});
      try {await expect(task).rejects.toMatchObject({budget:"dataSize"});}
      finally {check.mockRestore(); size.mockRestore();}
      snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
      expect(snapshot!.execution).toBeDefined();
      const heap = snapshot!.heap as Record<string, any>;
      const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `${name}.create`);
      expect(heap[frame.state.id].entries.phase).toBe(phase);
      expect(calls).toBe(1);
    }
    for (let cycle = 0; cycle < 2; cycle++)
      expect(await run(source, {snapshot, bindings:{mark: () => {throw new Error("Repeated callback");}}, budget:new Budget({dataSize:100000})}))
        .toMatchObject({ok:true, returnValue:["inananan",0,true,true,true]});
    const invalid = structuredClone(snapshot!);
    const heap = invalid.heap as Record<string, any>;
    const frame = Object.values(heap).find(node => node.kind === "reflection-frame" && node.operation === `${name}.create`);
    if (phase === "check") heap[frame.state.id].entries.growth = -1;
    else heap[frame.state.id].entries.entry = 7;
    expect(() => restore(invalid, {source})).toThrow();
  }
);

it.each(["Map", "Set"])("recovers %s entry admission without closing its iterator", async name => {
  const source = `effect();let closed=0;function* values(){try{for(let i=0;i<4;i++)yield ${name === "Map" ? "[i,i]" : "i"};}finally{closed++;}}const result=new ${name}(values());return [result.size,closed];`;
  let effects = 0;
  const bindings = {effect: () => {effects++;}};
  let snapshot: RunSnapshot | undefined;
  for (let cycle = 0; cycle < 2; cycle++) {
    const task = run(source, {snapshot, bindings, budget:new Budget({arrayLength:2})});
    await expect(task).rejects.toMatchObject({budget:"arrayLength"});
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    expect(snapshot!.execution).toBeDefined();
  }
  expect(await run(source, {snapshot, bindings, budget:new Budget({arrayLength:1000})}))
    .toMatchObject({ok:true, returnValue:[4,1]});
  expect(effects).toBe(1);
});
