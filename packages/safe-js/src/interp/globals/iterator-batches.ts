import {isFatalSandboxError, type Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {createDataCheckpoint} from "../data-checkpoint.js";
import {createThrowCompletion} from "../exceptions.js";
import {HostCallResumabilityError} from "../host-call.js";
import {intrinsicRealmContexts, getFunctionRealm} from "../function-realm.js";
import {createIteratorHelperFrame, iteratorHelperMethods, iteratorHelperExecutions} from "../iterator-helper-frame.js";
import {iteratorHelperStates, type IteratorHelperState} from "../iterator-helper.js";
import {createIteratorResult} from "../iterator-result.js";
import {getSandboxPrototype, setSandboxPrototype} from "../object-model.js";
import {retainValues} from "../resources.js";
import {createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxObject, type SandboxValue} from "../values.js";

export function installIteratorBatches(common:SandboxObject, prototype:SandboxObject, realmBudget:Budget,
  callContext:(context?:SandboxCallContext)=>SandboxCallContext):void {
  for(const method of ["chunks","windows"] as const){
    const closure=createSandboxClosure({guest:true,sandbox:true,name:method,length:1,call:async(args,context)=>{
      const budget=realmBudget.forExecution(context?.execution?.budget??realmBudget);
      context=callContext(context);
      const receiver=context.thisValue;
      if(receiver===null || typeof receiver!=="object")throw new TypeError("Iterator helper requires an object.");
      const frame=context.iteratorHelperFrame??createIteratorHelperFrame(method,receiver);
      const size=args[0], undersized=args[1]===undefined?"only-full":args[1];
      if(frame.phase==="init"){
        const error=typeof size!=="number" || !Number.isInteger(size)?new TypeError("Iterator size must be an integral number.")
          :size<1 || size>0xffffffff?new RangeError("Iterator size must be between 1 and 4294967295.")
          :method==="windows" && undersized!=="only-full" && undersized!=="allow-partial"?new TypeError("Invalid undersized window mode."):undefined;
        if(error!==undefined){frame.error=createThrowCompletion(error,budget,context.stack).value;frame.phase="close-method";}
        else frame.phase="next-method";
      }
      if(frame.phase!=="next-method")return closeBatchIterator(frame,receiver,budget,context);
      const next=await context.getProperty!(receiver,"next");
      const helper:SandboxObject=Object.create(null);
      iteratorHelperStates.set(helper,{method,status:"start",outer:{iterator:receiver,next},callback:undefined,remaining:0,index:0,
        batch:{size:size as number,partial:method==="chunks" || undersized==="allow-partial",buffer:[],exhausted:false,
          creator:closure}});
      setSandboxPrototype(helper,prototype,budget);
      createDataCheckpoint(budget,context)(helper,0,true);
      return helper;
    }});
    iteratorHelperMethods.set(closure,method);
    Object.defineProperty(common,method,{value:closure,writable:true,configurable:true});
  }
}

export async function stepIteratorBatch(state:IteratorHelperState, operation:"next"|"return", realmBudget:Budget, context:SandboxCallContext):Promise<SandboxValue>{
  const budget=realmBudget.forExecution(context.execution?.budget??realmBudget);
  const frame=context.iteratorHelperFrame??createIteratorHelperFrame(operation,context.thisValue);
  if(frame.phase==="init"){
    if(state.status==="executing")throw new TypeError("Iterator helper is already executing.");
    if(state.status==="done")return createIteratorResult(undefined,true,budget);
    state.status=operation==="return" && state.status==="start"?"done":"executing";
    frame.phase=operation==="return"?"close-method":"next";
  }
  const batch=state.batch!;
  const realm=getFunctionRealm(batch.creator);
  const owner=realm===undefined?undefined:intrinsicRealmContexts.get(realm);
  const bodyBudget=state.status==="done"?budget:(owner?.budget.forExecution(budget)??budget);
  iteratorHelperExecutions.set(frame.receiver as object,frame);
  const finish=()=>{state.status="done";state.outer=undefined;state.batch=undefined;};
  const release=retainValues(budget,()=>[frame as unknown as SandboxValue]);
  const checkpoint=createDataCheckpoint(budget,context);
  const yieldBuffer=()=>{
    const values=[...batch.buffer];
    setSandboxPrototype(values,getSandboxPrototype(values,bodyBudget),bodyBudget);
    if(state.method==="chunks" || batch.exhausted)batch.buffer=[];
    state.status="yield";
    checkpoint(values,0,true);
    return createIteratorResult(values,false,bodyBudget);
  };
  try{
    if(batch.exhausted){finish();return createIteratorResult(undefined,true,budget);}
    for(;;){
      budget.visitNode();
      switch(frame.phase){
        case "next":
          if(!isSandboxClosure(state.outer!.next))throw new TypeError("Iterator next must be callable.");
          frame.result=await invokeBuiltinClosure(state.outer!.next,[],budget,context,state.outer!.iterator);
          if(frame.result===null || typeof frame.result!=="object")throw new TypeError("Iterator result must be an object.");
          frame.phase="done";
          break;
        case "done":
          if(await context.getProperty!(frame.result,"done")){
            batch.exhausted=true;
            if(batch.partial && batch.buffer.length>0 && (state.method==="chunks" || batch.buffer.length<batch.size))return yieldBuffer();
            finish();return createIteratorResult(undefined,true,budget);
          }
          frame.phase="value";
          break;
        case "value":{
          const value=await context.getProperty!(frame.result,"value");
          if(batch.buffer.length===batch.size)batch.buffer.shift();
          budget.allocateArrayLength(batch.buffer.length+1);
          batch.buffer.push(value);
          checkpoint(frame.receiver,0,true);
          frame.result=undefined;
          frame.phase="next";
          if(batch.buffer.length===batch.size)return yieldBuffer();
          break;
        }
        case "close-method":case "close":
          await closeBatchIterator(frame,state.outer!.iterator,budget,context);
          finish();return createIteratorResult(undefined,true,budget);
        default:throw new TypeError("Invalid iterator helper phase.");
      }
    }
  }catch(error){
    finish();
    if(isFatalSandboxError(error) || error instanceof HostCallResumabilityError)throw error;
    throw createThrowCompletion(error,bodyBudget,context.stack).value;
  }finally{iteratorHelperExecutions.delete(frame.receiver as object);release();}
}

async function closeBatchIterator(frame:import("../iterator-helper-frame.js").IteratorHelperFrame,receiver:SandboxValue,budget:Budget,context:SandboxCallContext):Promise<undefined>{
  try{
    if(frame.phase==="close-method"){
      frame.closeMethod=await context.getProperty!(receiver,"return");
      frame.phase="close";
    }
    if(frame.closeMethod!==undefined && frame.closeMethod!==null){
      if(!isSandboxClosure(frame.closeMethod))throw new TypeError("Iterator return must be callable.");
      const result=await invokeBuiltinClosure(frame.closeMethod,[],budget,context,receiver);
      if(result===null || typeof result!=="object")throw new TypeError("Iterator return must return an object.");
    }
  }catch(error){if(frame.error===undefined || isFatalSandboxError(error) || error instanceof HostCallResumabilityError)throw error;}
  if(frame.error!==undefined)throw frame.error;
}
