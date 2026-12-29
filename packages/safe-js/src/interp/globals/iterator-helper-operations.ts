import {isFatalSandboxError, type Budget} from "../budget.js";
import {invokeBuiltinClosure} from "../builtin-call.js";
import {createDataCheckpoint} from "../data-checkpoint.js";
import {createThrowCompletion} from "../exceptions.js";
import {isFatalHostError} from "../host-call.js";
import {intrinsicRealmContexts, getFunctionRealm} from "../function-realm.js";
import {createIteratorHelperFrame, iteratorHelperMethods, iteratorHelperExecutions, type IteratorHelperFrame} from "../iterator-helper-frame.js";
import {iteratorHelperStates, type IteratorHelperState} from "../iterator-helper.js";
import {createIteratorResult} from "../iterator-result.js";
import {getSandboxPrototype, setSandboxPrototype, storePrototype} from "../object-model.js";
import {retainValues} from "../resources.js";
import {sandboxNumber} from "../string-coercion.js";
import {createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxObject, type SandboxValue} from "../values.js";

export function installIteratorHelpers(common:SandboxObject, prototype:SandboxObject, realmBudget:Budget,
  callContext:(context?:SandboxCallContext)=>SandboxCallContext):void {
  for(const method of ["map","filter","take","drop","flatMap","chunks","windows"] as const){
    const closure=createSandboxClosure({guest:true,sandbox:true,name:method,length:1,call:async(args,context)=>{
      const budget=realmBudget.forExecution(context?.execution?.budget??realmBudget);
      context=callContext(context);
      const receiver=context.thisValue;
      if(receiver===null || typeof receiver!=="object")throw new TypeError("Iterator helper requires an object.");
      const frame=context.iteratorHelperFrame??createIteratorHelperFrame(method,receiver);
      const batched=method==="chunks" || method==="windows", limited=method==="take" || method==="drop";
      const size=args[0], undersized=args[1]===undefined?"only-full":args[1];
      let originalError:unknown;
      const close=(error:unknown)=>{
        if(isFatalSandboxError(error) || isFatalHostError(error))throw error;
        originalError=error;
        frame.error=createThrowCompletion(error,budget,context.stack).value;frame.throwing=true;frame.phase="close-method";
      };
      if(frame.phase==="init"){
        if(limited)frame.phase="limit";
        else{
          const error=batched
            ?typeof size!=="number" || !Number.isInteger(size)?new TypeError("Iterator size must be an integral number.")
              :size<1 || size>0xffffffff?new RangeError("Iterator size must be between 1 and 4294967295.")
              :method==="windows" && undersized!=="only-full" && undersized!=="allow-partial"?new TypeError("Invalid undersized window mode."):undefined
            :!isSandboxClosure(args[0])?new TypeError("Iterator callback must be callable."):undefined;
          if(error!==undefined)close(error);
          else frame.phase="next-method";
        }
      }
      if(frame.phase==="limit"){
        try{
          const number=await sandboxNumber(args[0],budget,context,false,frame.conversion??={phase:"exotic-get",index:0,hook:undefined});
          if(Number.isNaN(number))throw new RangeError("Iterator limit must not be NaN.");
          if(Number.isFinite(number) && number>Number.MAX_SAFE_INTEGER)throw new RangeError("Iterator limit must not exceed the maximum safe integer.");
          frame.value=Math.trunc(number);
          if(frame.value<0)throw new RangeError("Iterator limit must not be negative.");
          frame.phase="next-method";
        }catch(error){close(error);}finally{if(frame.phase!=="limit")delete frame.conversion;}
      }
      if(frame.phase!=="next-method"){
        try{return await closeHelperIterator(frame,receiver,budget,context);}
        catch(error){
          // Direct SDK calls expose the original exception; saved guest calls retain its portable value.
          if(context.iteratorHelperFrame===undefined && error===frame.error)throw originalError;
          throw error;
        }
      }
      const next=await context.getProperty!(receiver,"next",context.sourceReference,
        (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
      delete frame.property;
      const helper:SandboxObject=Object.create(null);
      iteratorHelperStates.set(helper,{method,status:"start",outer:{iterator:receiver,next},callback:batched||limited?undefined:args[0],
        remaining:limited?frame.value as number:0,index:0,
        ...(batched?{batch:{size:size as number,partial:method==="chunks" || undersized==="allow-partial",buffer:[],exhausted:false,creator:closure}}:{creator:closure})});
      storePrototype(helper,prototype);
      createDataCheckpoint(budget,context)(helper,0,true);
      return helper;
    }});
    iteratorHelperMethods.set(closure,method);
    Object.defineProperty(common,method,{value:closure,writable:true,configurable:true});
  }
}

export async function stepIteratorHelper(state:IteratorHelperState, operation:"next"|"return", realmBudget:Budget, context:SandboxCallContext):Promise<SandboxValue>{
  const budget=realmBudget.forExecution(context.execution?.budget??realmBudget);
  const frame=context.iteratorHelperFrame??createIteratorHelperFrame(operation,context.thisValue);
  delete frame.checkpoint;
  const joint=state.joint;
  if(frame.phase==="init"){
    if(state.status==="executing")throw new TypeError("Iterator helper is already executing.");
    if(state.status==="done")return createIteratorResult(undefined,true,budget);
    state.status=operation==="return" && state.status==="start"?"done":"executing";
    if(state.status==="done")state.callback=undefined;
    if(joint!==undefined){frame.position=operation==="return"?joint.cursors.length-1:0;frame.value=[];}
    frame.inner=state.inner!==undefined;
    frame.phase=operation==="return"?"close-method":"prepare";
  }
  const batch=state.batch;
  const realm=getFunctionRealm(batch?.creator??state.creator);
  const owner=realm===undefined?undefined:intrinsicRealmContexts.get(realm);
  const bodyBudget=state.status==="done"?budget:(owner?.budget.forExecution(budget)??budget);
  iteratorHelperExecutions.set(frame.receiver as object,frame);
  const finish=()=>{state.status="done";state.outer=undefined;state.inner=undefined;state.batch=undefined;state.creator=undefined;state.callback=undefined;state.iterables=undefined;state.joint=undefined;};
  const release=retainValues(budget,()=>[frame as unknown as SandboxValue]);
  const checkpoint=createDataCheckpoint(budget,context);
  const yieldValue=(value:SandboxValue)=>{state.status="yield";return createIteratorResult(value,false,bodyBudget);};
  const yieldBuffer=()=>{
    const values=[...batch!.buffer];
    setSandboxPrototype(values,getSandboxPrototype(values,bodyBudget),bodyBudget);
    if(state.method==="chunks" || batch!.exhausted)batch!.buffer=[];
    checkpoint(values,0,true);
    return yieldValue(values);
  };
  const close=(error:unknown)=>{
    if(isFatalSandboxError(error) || isFatalHostError(error))throw error;
    frame.error=createThrowCompletion(error,bodyBudget,context.stack).value;frame.throwing=true;
    frame.inner=false;frame.closeMethod=undefined;frame.phase="close-method";
  };
  try{
    if(batch?.exhausted){finish();return createIteratorResult(undefined,true,budget);}
    for(;;){
      if(joint!==undefined && frame.phase==="close-method" && frame.position!<0){
        if(frame.throwing)throw frame.error;
        finish();return createIteratorResult(undefined,true,budget);
      }
      if (!frame.visited) {budget.visitNode(); frame.visited = true;}
      const cursor=joint!==undefined?joint.cursors[frame.position!]:(frame.inner?state.inner:state.outer);
      try{
        switch(frame.phase){
          case "prepare":
            if(joint!==undefined){
              const values=frame.value as SandboxValue[];
              if(frame.position===joint.cursors.length){
                if(frame.checking || joint.cursors.length===0){finish();return createIteratorResult(undefined,true,budget);}
                let row:SandboxValue;
                if(joint.keys===undefined){
                  budget.allocateArrayLength(values.length);row=values;
                  setSandboxPrototype(row,joint.arrayPrototype as SandboxObject,budget);
                }else{
                  const keyed:SandboxObject=Object.create(null);setSandboxPrototype(keyed,null,budget);row=keyed;
                  for(let index=0;index<joint.keys.length;index++)Object.defineProperty(keyed,joint.keys[index],{value:values[index],writable:true,enumerable:true,configurable:true});
                }
                checkpoint(row,0,true);return yieldValue(row);
              }
              if(cursor===null){values.push(joint.padding[frame.position!]);frame.position!++;break;}
              frame.phase="next";break;
            }
            if(state.method==="concat" && state.outer===undefined){
              if(state.iterables!.length===0){finish();return createIteratorResult(undefined,true,budget);}
              frame.phase="concat-open";break;
            }
            frame.inner=state.inner!==undefined;
            if(!frame.inner && state.method==="take" && state.remaining===0){frame.phase="close-method";break;}
            frame.skipping=!frame.inner && state.method==="drop" && state.remaining>0;
            if((state.method==="take" || frame.skipping) && state.remaining!==Infinity)state.remaining--;
            frame.phase="next";
            break;
          case "concat-open":{
            const input=state.iterables![0];
            const iterator=await invokeBuiltinClosure(input.open,[],budget,context,input.iterable);
            if(iterator===null || typeof iterator!=="object")throw new TypeError("Iterator must be an object.");
            state.outer={iterator,next:undefined};frame.phase="concat-next";
            break;
          }
          case "concat-next":
            state.outer!.next=await context.getProperty!(state.outer!.iterator,"next",context.sourceReference,
              (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
            state.iterables!.shift();frame.phase="prepare";
            break;
          case "next":
            if(!isSandboxClosure(cursor!.next))throw new TypeError("Iterator next must be callable.");
            frame.result=await invokeBuiltinClosure(cursor!.next,[],budget,context,cursor!.iterator);
            if(frame.result===null || typeof frame.result!=="object")throw new TypeError("Iterator result must be an object.");
            frame.phase="done";
            break;
          case "done":
            if(await context.getProperty!(frame.result,"done",context.sourceReference,
              (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState)){
              if(joint!==undefined){
                joint.cursors[frame.position!]=null;frame.result=undefined;
                if(joint.mode==="shortest"){frame.position=joint.cursors.length-1;frame.phase="close-method";}
                else if(joint.mode==="strict"){
                  if(frame.position!>0 && !frame.checking){close(new TypeError("Joint iterators have different lengths."));frame.position=joint.cursors.length-1;}
                  else{frame.checking=true;frame.position!++;frame.phase="prepare";}
                }else{
                  if(joint.cursors.every(cursor=>cursor===null)){finish();return createIteratorResult(undefined,true,budget);}
                  (frame.value as SandboxValue[]).push(joint.padding[frame.position!]);frame.position!++;frame.phase="prepare";
                }
                break;
              }
              if(frame.inner){state.inner=undefined;frame.inner=false;frame.result=undefined;frame.phase="prepare";break;}
              if(state.method==="concat"){state.outer=undefined;frame.result=undefined;frame.phase="prepare";break;}
              if(batch!==undefined){
                batch.exhausted=true;
                if(batch.partial && batch.buffer.length>0 && (state.method==="chunks" || batch.buffer.length<batch.size))return yieldBuffer();
              }
              finish();return createIteratorResult(undefined,true,budget);
            }
            if(joint!==undefined && frame.checking){
              close(new TypeError("Joint iterators have different lengths."));frame.position=joint.cursors.length-1;break;
            }
            if(frame.skipping){frame.result=undefined;frame.phase="prepare";}
            else frame.phase="value";
            break;
          case "value":{
            if(joint!==undefined){
              (frame.value as SandboxValue[]).push(await context.getProperty!(frame.result,"value",context.sourceReference,
              (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState));
              frame.result=undefined;frame.position!++;frame.phase="prepare";break;
            }
            frame.value=await context.getProperty!(frame.result,"value",context.sourceReference,
              (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
            if(frame.inner || state.method==="take" || state.method==="drop" || state.method==="concat")return yieldValue(frame.value);
            if(batch!==undefined){
              if(batch.buffer.length===batch.size)batch.buffer.shift();
              budget.allocateArrayLength(batch.buffer.length+1);
              batch.buffer.push(frame.value);
              checkpoint(frame.receiver,0,true);
              frame.result=frame.value=undefined;frame.phase="prepare";
              if(batch.buffer.length===batch.size)return yieldBuffer();
            }else{state.index++;frame.phase="callback";}
            break;
          }
          case "callback":{
            const mapped=await invokeBuiltinClosure(state.callback as import("../values.js").SandboxClosure,[frame.value,state.index-1],budget,context,undefined);
            if(state.method==="map")return yieldValue(mapped);
            if(state.method==="filter"){
              if(mapped)return yieldValue(frame.value);
              frame.result=frame.value=undefined;frame.phase="prepare";
            }else{
              if(mapped===null || typeof mapped!=="object")throw new TypeError("flatMap callback must return an object.");
              state.inner={iterator:mapped,next:undefined};frame.value=undefined;frame.phase="inner-method";
            }
            break;
          }
          case "inner-method":
            frame.result=await context.getProperty!(state.inner!.iterator,Symbol.iterator,context.sourceReference,
              (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
            frame.phase=frame.result===undefined || frame.result===null?"inner-next":"inner-call";
            break;
          case "inner-call":{
            if(!isSandboxClosure(frame.result))throw new TypeError("Symbol.iterator must be callable.");
            const iterator=await invokeBuiltinClosure(frame.result,[],budget,context,state.inner!.iterator);
            if(iterator===null || typeof iterator!=="object")throw new TypeError("Inner iterator must be an object.");
            state.inner!.iterator=iterator;frame.phase="inner-next";
            break;
          }
          case "inner-next":
            state.inner!.next=await context.getProperty!(state.inner!.iterator,"next",context.sourceReference,
              (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
            frame.result=undefined;frame.phase="prepare";
            break;
          case "close-method":case "close":
            if(joint!==undefined && cursor===null){frame.position!--;break;}
            if(state.method==="concat" && state.outer===undefined){finish();return createIteratorResult(undefined,true,budget);}
            await closeHelperIterator(frame,cursor!.iterator,budget,context);
            if(joint!==undefined){joint.cursors[frame.position!]=null;frame.position!--;frame.closeMethod=undefined;frame.phase="close-method";break;}
            if(frame.inner){state.inner=undefined;frame.inner=false;frame.closeMethod=undefined;frame.phase="close-method";break;}
            finish();return createIteratorResult(undefined,true,budget);
          default:throw new TypeError("Invalid iterator helper phase.");
        }
      }catch(error){
        if(joint!==undefined){
          if(isFatalSandboxError(error) || isFatalHostError(error))throw error;
          const closing=frame.phase==="close-method" || frame.phase==="close";
          joint.cursors[frame.position!]=null;
          if(!frame.throwing)close(error);
          frame.position=closing?frame.position!-1:joint.cursors.length-1;
          frame.closeMethod=undefined;frame.phase="close-method";
          delete frame.visited;delete frame.property;
          continue;
        }
        if(frame.inner || ["callback","inner-method","inner-call","inner-next"].includes(frame.phase)){close(error);delete frame.visited;delete frame.property;continue;}
        throw error;
      }
      delete frame.visited;delete frame.property;
    }
  }catch(error){
    if (isFatalSandboxError(error) && error.budget === "steps" && context.iteratorHelperFrame !== undefined) frame.checkpoint = true;
    else finish();
    if(isFatalSandboxError(error) || isFatalHostError(error))throw error;
    throw createThrowCompletion(error,bodyBudget,context.stack).value;
  }finally{if (!frame.checkpoint) iteratorHelperExecutions.delete(frame.receiver as object);release();}
}

async function closeHelperIterator(frame:IteratorHelperFrame,receiver:SandboxValue,budget:Budget,context:SandboxCallContext):Promise<undefined>{
  try{
    if(frame.phase==="close-method"){
      frame.closeMethod=await context.getProperty!(receiver,"return",context.sourceReference,
        (frame.property??={phase:"init"}) as import("../property-operation-state.js").PropertyOperationState);
      delete frame.property;
      frame.phase="close";
    }
    if(frame.closeMethod!==undefined && frame.closeMethod!==null){
      if(!isSandboxClosure(frame.closeMethod))throw new TypeError("Iterator return must be callable.");
      const result=await invokeBuiltinClosure(frame.closeMethod,[],budget,context,receiver);
      if(result===null || typeof result!=="object")throw new TypeError("Iterator return must return an object.");
    }
  }catch(error){if(!frame.throwing && frame.error===undefined || isFatalSandboxError(error) || isFatalHostError(error))throw error;}
  if(frame.throwing || frame.error!==undefined)throw frame.error;
}
