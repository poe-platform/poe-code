import {expect, it, vi} from "vitest";
import {Budget, dump, run, type RunSnapshot} from "./index.js";

it.each([false, true].flatMap(extensions => ["a", ""].map(key => ({extensions, key}))))(
  "restores JSON reviver changes after deadline expiry at key '$key' (extensions=$extensions)", async ({extensions, key}) => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const source = `let calls='';const result=JSON.parse('{"a":1,"b":2}',function(key,value){
    calls+=key+',';if(key===${JSON.stringify(key)})trip();if(key==='a')return 9;return value;});return [result.a,result.b,calls];`;
  const trip = vi.fn(() => {clock.mockReturnValue(3000);});
  const options = {...(extensions ? {extensions: []} : {}), bindings: {trip}};
  let snapshot: RunSnapshot | undefined;
  try {
    for (let cycle = 0; cycle < 2; cycle++) {
      const execution = run(source, {...options, snapshot, budget: new Budget({deadline: 2000})});
      await expect(execution).rejects.toMatchObject({budget: "deadline"});
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot!.execution).toBeDefined();
      expect(trip).toHaveBeenCalledOnce();
    }
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(await run(source, {...options, snapshot, budget: new Budget({deadline: 4000})}))
        .toMatchObject({ok: true, returnValue: [9, 2, "a,b,,"]});
    }
    expect(trip).toHaveBeenCalledOnce();
  } finally {clock.mockRestore();}
});

it.each([false, true])("preserves completed proxy mutations across a reviver deadline (remove=%s)", async remove => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const source = `let changes=0;const result=JSON.parse('{"a":0,"b":1}',function(key,value){
    if(key==='a')this.b=new Proxy({x:2},{
      ${remove ? "deleteProperty(t,k){changes++;const result=Reflect.deleteProperty(t,k);trip();return result;}" :
        "defineProperty(t,k,d){changes++;const result=Reflect.defineProperty(t,k,d);trip();return result;}"}
    });if(key==='x')return ${remove ? "undefined" : "9"};return value;});
    return [changes,Object.hasOwn(result.b,'x'),result.b.x];`;
  const trip = vi.fn(() => {clock.mockReturnValue(3000);});
  try {
    let snapshot: RunSnapshot | undefined;
    for (let cycle = 0; cycle < 2; cycle++) {
      const execution = run(source, {snapshot, bindings: {trip}, budget: new Budget({deadline: 2000})});
      await expect(execution).rejects.toMatchObject({budget: "deadline"});
      snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
      expect(snapshot!.execution).toBeDefined();
    }
    expect(await run(source, {snapshot, bindings: {trip}, budget: new Budget({deadline: 4000})}))
      .toMatchObject({ok: true, returnValue: [1, !remove, remove ? undefined : 9]});
    expect(trip).toHaveBeenCalledOnce();
  } finally {clock.mockRestore();}
});

it.each(["undefined", "-0", "NaN"])("retains the completed root reviver result %s", async value => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
  const source = `return JSON.parse('1',()=>{trip();return ${value};});`;
  const trip = vi.fn(() => {clock.mockReturnValue(3000);});
  try {
    const execution = run(source, {bindings: {trip}, budget: new Budget({deadline: 2000})});
    await expect(execution).rejects.toMatchObject({budget: "deadline"});
    const snapshot = JSON.parse(await dump(execution, {onFailure: "checkpoint"}));
    expect(snapshot.execution).toBeDefined();
    const result = await run(source, {snapshot, bindings: {trip}, budget: new Budget({deadline: 4000})});
    expect(result.ok).toBe(true);
    expect(result.returnValue).toBe(value === "undefined" ? undefined : value === "-0" ? -0 : NaN);
    expect(trip).toHaveBeenCalledOnce();
  } finally {clock.mockRestore();}
});
