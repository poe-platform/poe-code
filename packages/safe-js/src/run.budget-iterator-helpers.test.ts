import {expect, it} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it("independently restores a helper after a completed callback", async () => {
  const source = "let calls=0;const h=[1,2].values().map(x=>{calls++;return x});return [h.toArray(),calls]";
  let snapshot: RunSnapshot | undefined;
  for (let slice = 0; slice < 60; slice++) {
    const task = run(source, {snapshot, budget:new Budget({maxSteps:2})});
    await expect(task).rejects.toMatchObject({code:"budgetExceeded",budget:"steps"});
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    const heap = snapshot!.heap as Record<string, {kind:string;checkpoint?:true;receiver?:{id:number};index?:number}>;
    if (!Object.values(heap).some(frame => frame.kind === "iterator-helper-frame" && frame.checkpoint && heap[String(frame.receiver?.id)]?.index === 1)) continue;
    for (let restore = 0; restore < 2; restore++)
      expect(await run(source, {snapshot})).toMatchObject({ok:true,returnValue:[[1,2],2]});
    return;
  }
  throw new Error("No checkpoint after the first helper callback");
});

it.each([
  {name: "map", body: "return [1].values().map(x => x * 10).toArray()", expected: [10]},
  {name: "filter", body: "return [1,2].values().filter(x => x === 2).toArray()", expected: [2]},
  {name: "take", body: "return [1,2].values().take(1).toArray()", expected: [1]},
  {name: "drop", body: "return [1,2].values().drop(1).toArray()", expected: [2]},
  {name: "flatMap", body: "return [1].values().flatMap(x => [x,x]).toArray()", expected: [1,1]},
  {name: "return before next", body: "return [1].values().map(x => x).return().done", expected: true},
  {name: "return after next", body: "const h = [1].values().map(x => x); h.next(); return h.return().done", expected: true},
  {name: "for-of break", body: "const h=[1].values().map(x=>x);for(const v of h)break;return h.next().done", expected: true},
  {name: "destructuring", body: "const [x]=[1].values().map(x=>x);return x", expected: 1}
])("retains iterator helper $name across one-step checkpoints", async ({body: source, expected}) => {
  const outcome = {ok: true, returnValue: expected};
  expect(await run(source)).toMatchObject(outcome);
  const checkpoints = new Set<string>();
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 130; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 1})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    const saved = await dump(task, {onFailure: "checkpoint"});
    expect(checkpoints.has(saved), "checkpoint must advance").toBe(false);
    checkpoints.add(saved);
    snapshot = JSON.parse(saved);
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});

it.each([
  {name: "concat", expression: "Iterator.concat([1], [2])", expected: [1,2]},
  {name: "zip shortest", expression: "Iterator.zip([[1,2], [3]])", expected: [[1,3]]},
  {name: "zip longest", expression: "Iterator.zip([[1,2], [3]], {mode:'longest',padding:[0,0]})", expected: [[1,3],[2,0]]},
  {name: "zipKeyed", expression: "Iterator.zipKeyed({a:[1],b:[2]})", expected: [{a:1,b:2}]},
  {name: "chunks", expression: "[1,2,3].values().chunks(2)", expected: [[1,2],[3]]},
  {name: "windows", expression: "[1,2,3].values().windows(2)", expected: [[1,2],[2,3]]}
])("retains $name helper execution after its creation checkpoint", async ({expression, expected}) => {
  const source = `const h=${expression};await 0;return h.toArray()`, outcome = {ok:true,returnValue:expected};
  const initial = run(source);
  let snapshot: RunSnapshot = JSON.parse(await dump(initial)), result;
  expect(await initial).toMatchObject(outcome);
  for (let slice = 0; slice < 100; slice++) {
    const task = run(source, {snapshot, budget:new Budget({maxSteps:2})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code:"budgetExceeded",budget:"steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure:"checkpoint"}));
    expect(snapshot.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});

it.each([
  {name: "callback effects", body: "const h=[1,2].values().map(x=>{log.push(x);return x*10});return [h.toArray(),log]", expected: [[10,20],[1,2]]},
  {name: "filter rejection", body: "const h=[1,2].values().filter(x=>{log.push(x);return x===2});return [h.toArray(),log]", expected: [[2],[1,2]]},
  {name: "inherited result properties", body: `const it=Object.create({next(){return Object.create({
    get done(){log.push('done');return false},get value(){log.push('value');return 7}})},
    get return(){log.push('return');return ()=>{log.push('close');return {}}}});
    const h=Iterator.prototype.take.call(it,1);return [h.toArray(),log]`, expected: [[7],['done','value','return','close']]},
  {name: "callback abrupt completion", body: `const reason={};const it={next(){return {value:1}},
    return(){log.push('close');throw 7}};const h=Iterator.prototype.map.call(it,()=>{log.push('callback');throw reason});
    try{h.next()}catch(e){return [e===reason,log,h.next().done]}`, expected: [true,['callback','close'],true]},
  {name: "flatMap inner acquisition", body: `const h=[1].values().flatMap(x=>({get [Symbol.iterator](){log.push('iterator');
    return ()=>({get next(){log.push('next');return ()=>({done:true})}})}}));return [h.toArray(),log]`, expected: [[],['iterator','next']]},
  {name: "flatMap inner failure", body: `const it={next(){return {value:1}},return(){log.push('close');return {}}};
    const h=Iterator.prototype.flatMap.call(it,()=>({next(){throw 7}}));try{h.next()}catch(e){return [e,log]}`,
    expected: [7,['close']]},
  {name: "return getter once", body: `const it={next(){return {value:1}},get return(){log.push('get');
    return ()=>{log.push('close');return {}}}};const h=Iterator.prototype.map.call(it,x=>x);h.next();h.return();return log`,
    expected: ['get','close']},
  {name: "reentrant next", body: `let h;h=[1].values().map(x=>{try{h.next()}catch(e){log.push(e instanceof TypeError)}return x});
    return [h.toArray(),log]`, expected: [[1],[true]]},
  {name: "indirect next", body: `const h=[1].values().map(x=>{log.push(x);return x});return [Reflect.apply(h.next,h,[]).value,log]`, expected: [1,[1]]}
])("preserves helper $name across repeated restores", async ({body, expected}) => {
  const source = `const log=[];${body}`, outcome = {ok: true, returnValue: expected};
  expect(await run(source)).toMatchObject(outcome);
  let snapshot: RunSnapshot | undefined, result;
  for (let slice = 0; slice < 130; slice++) {
    const task = run(source, {snapshot, budget: new Budget({maxSteps: 3})});
    try {result = await task; break;}
    catch (error) {expect(error).toMatchObject({code: "budgetExceeded", budget: "steps"});}
    snapshot = JSON.parse(await dump(task, {onFailure: "checkpoint"}));
    expect(snapshot?.execution).toBeDefined();
  }
  expect(result).toMatchObject(outcome);
});
