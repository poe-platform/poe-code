import {AsyncLocalStorage} from "node:async_hooks";
import {expect, it, vi} from "vitest";
import {serialize} from "../snapshot/serialize.js";
import {restore} from "../snapshot/restore.js";
import {hashSource} from "../parse/hash.js";
import {Budget} from "./budget.js";
import {HostCallJournal} from "./host-call.js";
import {declareHostOperation, wrapCallerInjectedBindings, type RealmBridge} from "./host-bridge.js";
import {isSandboxClosure, isSandboxPromise} from "./values.js";

it.each([false,true])("keeps the owning realm invocation active through journaled calls (journal=%s)", async journaled => {
  const phase=new AsyncLocalStorage<boolean>();
  const events:string[]=[];
  const budget=new Budget();
  const hostCalls=journaled ? new HostCallJournal("realm-source",[],undefined,undefined,budget) : undefined;
  const realm:RealmBridge={
    owner:{},assertActive(){},awaitResult:()=>false,
    wrapCallback(){throw new Error("No callbacks in this operation")},
    captureArguments(_operation,args,copy){return {args:copy(args),rollback(){}}},
    invoke(_operation,call){
      return phase.run(true,()=>{
        events.push("entered");
        const result=call();
        return Promise.resolve(result).then(value=>{
          events.push(phase.getStore() ? "nested-complete" : "lost-phase");
          return {value,nested:true};
        });
      });
    }
  };
  try {
    const {read}=wrapCallerInjectedBindings({read:()=>{
      events.push(phase.getStore() ? "inside" : "outside");return 7;
    }},{budget,hostCalls,realm});
    if (!isSandboxClosure(read)) throw new Error("Missing host operation");
    const result=read.call([]);
    expect(isSandboxPromise(result)).toBe(true);
    if (!isSandboxPromise(result)) return;
    expect(await result.promise).toEqual({value:7,nested:true});
    expect(events).toEqual(["entered","inside","nested-complete"]);
    if (hostCalls) expect(hostCalls.records[0].asynchronous).toBe(true);
  } finally {hostCalls?.dispose();}
});

it.each([false,true])("rolls back captured arguments on synchronous realm failures (journal=%s)", journaled => {
  const budget=new Budget();
  const hostCalls=journaled ? new HostCallJournal("realm-source",[],undefined,undefined,budget) : undefined;
  const rollback=vi.fn();
  let active=false;
  const observed:boolean[]=[];
  const realm:RealmBridge={
    owner:{},assertActive(){},awaitResult:()=>false,
    wrapCallback(){throw new Error("No callbacks in this operation")},
    captureArguments(_operation,args,copy){return {args:copy(args),rollback}},
    invoke(_operation,call){active=true;try{return call()}finally{active=false}}
  };
  try {
    const {fail}=wrapCallerInjectedBindings({fail:()=>{
      observed.push(active);throw new Error("nested failure");
    }},{budget,hostCalls,realm});
    if (!isSandboxClosure(fail)) throw new Error("Missing host operation");
    expect(()=>fail.call([])).toThrow("nested failure");
    expect(observed).toEqual([true]);
    expect(rollback).toHaveBeenCalledOnce();
    expect(active).toBe(false);
  } finally {hostCalls?.dispose();}
});


it("re-enters the owning realm when restoring a pending host invocation", async () => {
  const source="0";
  const phase=new AsyncLocalStorage<string>();
  const seen:Array<string|undefined>=[];
  const budget=new Budget();
  const journal=new HostCallJournal(hashSource(source),[],undefined,undefined,budget);
  let finish!:(value:number)=>void;
  const realm:RealmBridge={
    owner:{},assertActive(){},awaitResult:()=>false,
    wrapCallback(){throw new Error("No callbacks in this operation")},
    captureArguments(_operation,args,copy){return {args:copy(args),rollback(){}}},
    invoke(_operation,call){return phase.run("original",call)}
  };
  const bindings=wrapCallerInjectedBindings({read:declareHostOperation(()=>{
    seen.push(phase.getStore());return new Promise<number>(resolve=>{finish=resolve});
  },"re-issue")},{budget,hostCalls:journal,realm});
  if (!isSandboxClosure(bindings.read)) throw new Error("Missing host operation");
  const value=bindings.read.call([]);
  if (!isSandboxPromise(value)) throw new Error("Missing pending result");
  let resumedJournal:HostCallJournal|undefined;
  try {
    const wire=serialize({source,currentAstNodeId:1,
      scopeChain:[{id:"module",bindings:{value,read:bindings.read}}],callStack:[],pendingPromises:[],moduleBindings:{}});
    const nextBudget=new Budget();
    resumedJournal=new HostCallJournal(hashSource(source),journal.snapshot(),undefined,journal.snapshotReplay(),nextBudget);
    wrapCallerInjectedBindings({read:declareHostOperation(()=>{
      seen.push(phase.getStore());return Promise.resolve(11);
    },"re-issue")},{budget:nextBudget,hostCalls:resumedJournal,realm:{...realm,owner:{},
      invoke(_operation,call){return phase.run("restored",call)}
    }});
    resumedJournal.resumeExecution();
    const restored=restore(JSON.parse(JSON.stringify(wire)),{source,budget:nextBudget,hostCalls:resumedJournal});
    const resumed=restored.currentScope.lookup("value").value;
    if (!isSandboxPromise(resumed)) throw new Error("Missing restored result");
    expect(await resumed.promise).toBe(11);
    expect(seen).toEqual(["original","restored"]);
  } finally {
    finish(7);await value.promise;journal.dispose();resumedJournal?.dispose();
  }
});

it.each(["missing","cached"])("releases captured arguments when the host operation is skipped (%s)", mode => {
  const budget=new Budget();
  const journal=new HostCallJournal("realm-source",[],undefined,undefined,budget);
  let restoredJournal:HostCallJournal|undefined;
  const rollback=vi.fn();
  const operation=vi.fn(()=>7);
  const realm:RealmBridge={
    owner:{},assertActive(){},awaitResult:()=>false,
    wrapCallback(){throw new Error("No callbacks in this operation")},
    captureArguments(_operation,args,copy){return {args:copy(args),rollback}},
    invoke(_operation,call){return call()}
  };
  try {
    const {read}=wrapCallerInjectedBindings({read:operation},{budget,hostCalls:journal,realm});
    if (!isSandboxClosure(read)) throw new Error("Missing operation");
    if (mode==="cached") {
      expect(read.call([])).toBe(7);
      expect(rollback).not.toHaveBeenCalled();
      restoredJournal=new HostCallJournal("realm-source",journal.snapshot(),undefined,journal.snapshotReplay(),budget);
      const restored=wrapCallerInjectedBindings({read:operation},{budget,hostCalls:restoredJournal,realm}).read;
      if (!isSandboxClosure(restored)) throw new Error("Missing restored operation");
      expect(restored.call([])).toBe(7);
    } else {
      expect(()=>read.call([],{stack:[],thisValue:undefined,restoredHostCall:{
        id:"missing",capability:read,args:[],callbacks:[]
      }})).toThrow("does not match its journal record");
    }
    expect(operation).toHaveBeenCalledTimes(mode==="cached"?1:0);
    expect(rollback).toHaveBeenCalledOnce();
  } finally {journal.dispose();restoredJournal?.dispose();}
});
