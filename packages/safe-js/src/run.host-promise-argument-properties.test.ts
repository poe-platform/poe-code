import {expect, it, vi} from "vitest";
import {createRealm, declareHostOperation, defineExtension, dump, run} from "./index.js";

it.each([false, true].flatMap(pending => [false, true].flatMap(changed =>
  [false, true].map(promiseFirst => ({pending, changed, promiseFirst})))))(
  "restores invocation-time Promise properties (pending=$pending, changed=$changed, promiseFirst=$promiseFirst)",
  async ({pending, changed, promiseFirst}) => {
    const source = `mark();const value={tag:'kept'};let resolve;
      const p=${pending ? "new Promise(r=>resolve=r)" : "Promise.resolve(1)"};p.extra=value;
      const result=consume(${promiseFirst ? "p,value" : "value,p"});
      ${changed ? "value.tag='changed';p.extra={tag:'replacement'};" : ""}
      await gate();${pending ? "resolve(1);" : ""}return await result;`;
    const inspect = (...args: any[]) => {
      const [promise, value] = promiseFirst ? args : [args[1], args[0]];
      return [promise.extra === value, promise.extra.tag, value.tag];
    };
    let finishConsume!: () => void;
    let finishGate!: () => void;
    const mark = vi.fn();
    const initial = run(source, {bindings: {mark,
      consume: declareHostOperation((...args: unknown[]) => {
        const result = inspect(...args);
        return new Promise(resolve => {finishConsume = () => resolve(result);});
      }, "re-issue"),
      gate: declareHostOperation(() => new Promise<void>(resolve => {finishGate = resolve;}), "re-issue")}});
    void initial.catch(() => undefined);
    try {
      const snapshot = JSON.parse(await dump(initial));
      expect(snapshot.execution).toBeDefined();
      finishConsume();finishGate();
      const expected = {ok: true, returnValue: [true, "kept", "kept"]};
      expect(await initial).toMatchObject(expected);
      expect(mark).toHaveBeenCalledTimes(1);
      for (let cycle = 0; cycle < 2; cycle++) {
        const repeated = vi.fn();
        expect(await run(source, {snapshot, bindings: {mark: repeated,
          consume: declareHostOperation((...args: unknown[]) => Promise.resolve(inspect(...args)), "re-issue"),
          gate: declareHostOperation(() => Promise.resolve(), "re-issue")}})).toMatchObject(expected);
        expect(repeated).not.toHaveBeenCalled();
      }
    } finally {
      finishConsume?.();finishGate?.();
      await initial.catch(() => undefined);
    }
  }
);

it("keeps descriptor and Error aliases through repeated pending checkpoints", async () => {
  const source = `mark();let resolve;const p=new Promise(r=>resolve=r);
    const e=new TypeError('kept',{cause:{code:7}});e.promise=p;
    Object.defineProperty(p,'hidden',{value:e,enumerable:false,writable:false,configurable:false});
    p[Symbol.for('key')]=e;Object.preventExtensions(p);
    const result=consume(p,e);e.message='changed';await gate();resolve(e);return await result;`;
  let snapshot;
  for (let cycle=0;cycle<3;cycle++) {
    const finish = Promise.withResolvers<void>();
    const mark = vi.fn();
    const consume = vi.fn(async (p: any, e: any) => {
      const descriptor=Object.getOwnPropertyDescriptor(p,'hidden')!;
      expect(p.hidden).toBe(e);
      const key=Reflect.ownKeys(p).find(key=>typeof key==='symbol' && key.description==='key')!;
      expect(p[key]).toBe(e);
      expect(e).toBeInstanceOf(TypeError);
      expect(e.message).toBe('kept');
      expect(e.cause).toEqual({code:7});
      expect(e.promise).toBe(p);
      expect(descriptor).toMatchObject({enumerable:false,writable:false,configurable:false});
      expect(Object.isExtensible(p)).toBe(false);
      const settled=await p;
      expect(settled).not.toBe(e);
      expect(settled.promise).toBe(p);
      expect(settled.message).toBe('changed');
      return 'done';
    });
    const task=run(source,{snapshot,bindings:{mark,
      consume:declareHostOperation(consume,'re-issue'),
      gate:declareHostOperation(()=>finish.promise,'re-issue')}});
    try {snapshot=JSON.parse(await dump(task));}
    finally {finish.resolve();}
    expect(await task).toMatchObject({ok:true,returnValue:'done'});
    expect(mark).toHaveBeenCalledTimes(cycle===0?1:0);
    expect(consume).toHaveBeenCalledOnce();
  }
});

it("captures separate property graphs for separate invocations of the same Promise", async () => {
  const source=`mark();const p=Promise.resolve(1);const value={tag:'first'};p.extra=value;
    const a=consume(p,value);value.tag='second';const b=consume(p,value);
    value.tag='changed';p.extra=null;await gate();return [await a,await b];`;
  let snapshot;
  for (let cycle=0;cycle<3;cycle++) {
    const finish=Promise.withResolvers<void>();
    const mark=vi.fn();
    const consume=vi.fn(async(p:any,value:any)=>{
      const result=[p.extra===value,value.tag];await finish.promise;return result;
    });
    const task=run(source,{snapshot,bindings:{mark,
      consume:declareHostOperation(consume,'re-issue'),gate:declareHostOperation(()=>finish.promise,'re-issue')}});
    try {snapshot=JSON.parse(await dump(task));}
    finally {finish.resolve();}
    expect(await task).toMatchObject({ok:true,returnValue:[[true,'first'],[true,'second']]});
    expect(mark).toHaveBeenCalledTimes(cycle===0?1:0);
    expect(consume).toHaveBeenCalledTimes(2);
  }
});

it("rejects malformed Promise property projections before reissuing host calls", async () => {
  const source="const p=Promise.resolve(1);p.extra={};return await consume(p);";
  const finish=Promise.withResolvers<number>();
  const task=run(source,{bindings:{consume:declareHostOperation(()=>finish.promise,'re-issue')}});
  let snapshot;
  try {snapshot=JSON.parse(await dump(task));}
  finally {finish.resolve(1);await task;}
  for (const malformed of ['pair','promise','properties','duplicate']) {
    const invalid=structuredClone(snapshot);
    const nodes=Object.values(invalid.heap) as any[];
    const invocation=nodes.find(node=>node.hostCall?.promiseProperties!==undefined).hostCall;
    const pair=invocation.promiseProperties[0];
    if(malformed==='pair') pair.push(pair[1]);
    if(malformed==='promise') pair[0]=pair[1];
    if(malformed==='properties') pair[1]=pair[0];
    if(malformed==='duplicate') invocation.promiseProperties.push([...pair]);
    const consume=vi.fn();
    await expect(run(source,{snapshot:invalid,bindings:{consume:declareHostOperation(consume,'re-issue')}})).rejects.toThrow();
    expect(consume).not.toHaveBeenCalled();
  }
});

it.each([false,true])("restores properties for a completed host registration (null prototype=%s)", async nullPrototype => {
  let snapshot;
  for (let cycle=0;cycle<3;cycle++) {
    const inspect=vi.fn((p:any,value:any)=>{
      expect(p.extra).toBe(value);expect(value.tag).toBe('kept');
      expect(Object.getPrototypeOf(p)).toBe(nullPrototype?null:Promise.prototype);
    });
    const register=vi.fn((p:any,value:any)=>inspect(p,value));
    const reconnect=vi.fn((args:readonly unknown[])=>inspect(args[0],args[1]));
    const extension=defineExtension({manifest:{version:1,name:'properties',globals:['register']},setup(){
      return {globals:{register:declareHostOperation(register,'read-side-effect',{onReplay:reconnect})}};
    }});
    const realm=createRealm({snapshot,extensions:[extension]});
    try {
      expect(await realm.evaluate(cycle===0
        ? `var value={tag:'kept'};var p=Promise.resolve(1);p.extra=value;${nullPrototype?'Object.setPrototypeOf(p,null);':''}register(p,value);value.tag='changed';p.extra=null;return 1;`
        : "return 1;")).toMatchObject({ok:true,returnValue:1});
      expect(register).toHaveBeenCalledTimes(cycle===0?1:0);
      expect(reconnect).toHaveBeenCalledTimes(cycle===0?0:1);
      snapshot=JSON.parse(await dump(realm));
      if (cycle===0) {
        const invalid=structuredClone(snapshot);
        const projections=invalid.hostBindings[0].promiseProperties;
        projections.push(projections[0]);
        const restored=createRealm({snapshot:invalid,extensions:[extension]});
        try {await expect(restored.evaluate('return 1;')).rejects.toThrow('Duplicate host Promise properties.');}
        finally {await restored.close();}
        expect(reconnect).not.toHaveBeenCalled();
      }
    } finally {await realm.close();}
  }
});

it.each([false,true])("captures the invocation-time null prototype flag (%s)", async nullPrototype => {
  const source=`const p=Promise.resolve(1);${nullPrototype?'Object.setPrototypeOf(p,null);':''}
    const result=consume(p);Object.setPrototypeOf(p,${nullPrototype?'Promise.prototype':'null'});await gate();return await result;`;
  let snapshot;
  for (let cycle=0;cycle<2;cycle++) {
    const finish=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{
      consume:declareHostOperation(async(p:unknown)=>{const flag=Object.getPrototypeOf(p)===null;await finish.promise;return flag;},'re-issue'),
      gate:declareHostOperation(()=>finish.promise,'re-issue')}});
    try {snapshot=JSON.parse(await dump(task));}finally{finish.resolve();}
    expect(await task).toMatchObject({ok:true,returnValue:nullPrototype});
  }
});

it("preserves non-extensibility without any custom descriptors", async () => {
  const source="const p=Promise.resolve(1);p.extra=1;Object.preventExtensions(p);return await consume(p);";
  let snapshot;
  for(let cycle=0;cycle<2;cycle++) {
    const finish=Promise.withResolvers<void>();
    const task=run(source,{snapshot,bindings:{consume:declareHostOperation(async(p:unknown)=>{
      const extensible=Object.isExtensible(p);await finish.promise;return extensible;
    },'re-issue')}});
    try{snapshot=JSON.parse(await dump(task));}finally{finish.resolve();}
    expect(await task).toMatchObject({ok:true,returnValue:false});
  }
});
