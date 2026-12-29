import { isFatalSandboxError, type Budget } from "../budget.js";
import { invokeBuiltinClosure } from "../builtin-call.js";
import { createDataCheckpoint } from "../data-checkpoint.js";
import { createThrowCompletion } from "../exceptions.js";
import { sandboxGetOwnPropertyDescriptor } from "../guest-proxy-descriptor.js";
import { sandboxGetProperty } from "../guest-proxy-get.js";
import { sandboxOwnKeys } from "../guest-proxy-own-keys.js";
import { isFatalHostError } from "../host-call.js";
import { createIteratorHelperFrame, iteratorHelperMethods } from "../iterator-helper-frame.js";
import { iteratorHelperStates, type IteratorHelperState } from "../iterator-helper.js";
import type { IteratorWrapperState } from "../iterator-wrapper.js";
import { getSandboxPrototype, materializeFunctionProperties, storePrototype } from "../object-model.js";
import type { PropertyOperationState } from "../property-operation-state.js";
import { retainValues } from "../resources.js";
import { createSandboxClosure, isSandboxClosure, type SandboxCallContext, type SandboxClosure, type SandboxObject, type SandboxValue } from "../values.js";

type Creation = {
  joint?: NonNullable<IteratorHelperState["joint"]>; padding: SandboxValue; input: SandboxValue;
  mode?: "shortest" | "longest" | "strict";
  outer?: IteratorWrapperState; cursor?: IteratorWrapperState; paddingIterator?: IteratorWrapperState;
  target: "outer" | "input" | "padding"; index: number;
  keys?: Array<string | symbol>; property?: PropertyOperationState;
};

export function installJointIteratorHelpers(
  prototype: SandboxObject, constructor: SandboxClosure, realmBudget: Budget,
  callContext: (context?: SandboxCallContext) => SandboxCallContext
): void {
  for (const method of ["zip", "zipKeyed"] as const) {
    const closure = createSandboxClosure({ guest: true, sandbox: true, name: method, length: 1, call: async ([inputs, options], caller) => {
      const budget = realmBudget.forExecution(caller?.execution?.budget ?? realmBudget);
      const context = callContext(caller);
      const frame = context.iteratorHelperFrame ?? createIteratorHelperFrame(method, context.thisValue);
      delete frame.checkpoint;
      if(frame.phase==="init") {
        if(inputs===null || typeof inputs!=="object")throw new TypeError("Joint iteration inputs must be objects.");
        if(options!==undefined && (options===null || typeof options!=="object"))throw new TypeError("Iterator options must be an object.");
        frame.creation={padding:undefined,input:inputs,target:"outer",index:0};frame.phase="zip-mode";
      }
      const creation=frame.creation as Creation;
      const read=async(value:SandboxValue,key:PropertyKey)=>{
        const result=await sandboxGetProperty(value,key,value,budget,context,undefined,creation.property ??= {phase:"init"});
        delete creation.property;return result;
      };
      const release=retainValues(budget,()=>[frame as unknown as SandboxValue]);
      const checkpoint=createDataCheckpoint(budget,context);
      let originalError:unknown;
      try {
        for(;;) {
          if(!frame.visited){budget.visitNode();frame.visited=true;}
          const joint=creation.joint;
          try {
            switch(frame.phase) {
              case "zip-mode": {
                const selected=options===undefined?undefined:await read(options,"mode");
                const mode=selected===undefined?"shortest":selected;
                if(mode!=="shortest" && mode!=="longest" && mode!=="strict")throw new TypeError("Invalid joint iteration mode.");
                creation.mode=mode;frame.phase="zip-padding";break;
              }
              case "zip-padding": {
                creation.padding=creation.mode==="longest" && options!==undefined?await read(options,"padding"):undefined;
                if(creation.padding!==undefined && (creation.padding===null || typeof creation.padding!=="object"))throw new TypeError("Iterator padding must be an object.");
                creation.joint={mode:creation.mode!,cursors:[],padding:[],
                  ...(method==="zipKeyed"?{keys:[]}:{arrayPrototype:getSandboxPrototype([],budget) as SandboxObject})};
                frame.phase=method==="zip"?"acquire-method":"zip-keys";break;
              }
              case "zip-keys":
                creation.keys=await sandboxOwnKeys(inputs,budget,context,creation.property ??= {phase:"init"});
                delete creation.property;frame.phase="zip-descriptor";break;
              case "zip-descriptor": {
                if(creation.index===creation.keys!.length){creation.index=0;frame.phase="zip-padding-prepare";break;}
                const descriptor=await sandboxGetOwnPropertyDescriptor(inputs,creation.keys![creation.index],budget,context,creation.property ??= {phase:"init"});
                delete creation.property;
                if(!descriptor?.enumerable){creation.index++;break;}
                frame.phase="zip-input";break;
              }
              case "zip-input":
                creation.input=await read(inputs,creation.keys![creation.index]);
                if(creation.input===undefined){creation.index++;frame.phase="zip-descriptor";break;}
                creation.target="input";frame.phase="acquire-method";break;
              case "acquire-method":
                if(creation.input===null || typeof creation.input!=="object")throw new TypeError("Joint iteration inputs must be objects.");
                frame.value=await read(creation.input,Symbol.iterator);
                if(creation.target==="input" && (frame.value===undefined || frame.value===null)) {
                  creation.cursor={iterator:creation.input,next:undefined};frame.phase="acquire-next";
                }else frame.phase="acquire-call";
                break;
              case "acquire-call": {
                if(!isSandboxClosure(frame.value))throw new TypeError("Input must be iterable.");
                const iterator=await invokeBuiltinClosure(frame.value,[],budget,context,creation.input);
                if(iterator===null || typeof iterator!=="object")throw new TypeError("Iterator must be an object.");
                creation.cursor={iterator,next:undefined};frame.phase="acquire-next";break;
              }
              case "acquire-next":
                creation.cursor!.next=await read(creation.cursor!.iterator,"next");
                if(creation.target==="outer") {creation.outer=creation.cursor;frame.phase="next";}
                else if(creation.target==="padding") {creation.paddingIterator=creation.cursor;frame.phase="zip-padding-value";}
                else {
                  joint!.cursors.push(creation.cursor!);
                  if(method==="zipKeyed"){joint!.keys!.push(creation.keys![creation.index++]);frame.phase="zip-descriptor";}
                  else frame.phase="next";
                  checkpoint(frame.creation,0,true);
                }
                delete creation.cursor;frame.value=undefined;break;
              case "next": {
                const cursor=creation.target==="padding"?creation.paddingIterator!:creation.outer!;
                if(!isSandboxClosure(cursor.next))throw new TypeError("Iterator next must be callable.");
                frame.result=await invokeBuiltinClosure(cursor.next,[],budget,context,cursor.iterator);
                if(frame.result===null || typeof frame.result!=="object")throw new TypeError("Iterator result must be an object.");
                frame.phase="done";break;
              }
              case "done":
                if(await read(frame.result,"done")) {
                  frame.result=undefined;
                  if(creation.target==="padding") {delete creation.paddingIterator;joint!.padding.push(undefined);creation.index++;frame.phase="zip-padding-value";}
                  else {delete creation.outer;creation.index=0;frame.phase="zip-padding-prepare";}
                }else frame.phase="value";
                break;
              case "value":
                creation.input=await read(frame.result,"value");frame.result=undefined;
                if(creation.target==="padding") {joint!.padding.push(creation.input);creation.index++;frame.phase="zip-padding-value";checkpoint(frame.creation,0,true);}
                else {creation.target="input";frame.phase="acquire-method";}
                break;
              case "zip-padding-prepare":
                if(creation.mode!=="longest"){frame.phase="zip-finish";break;}
                creation.target="padding";
                if(method==="zip" && creation.padding!==undefined){creation.input=creation.padding;frame.phase="acquire-method";}
                else frame.phase="zip-padding-value";
                break;
              case "zip-padding-value":
                if(creation.index===joint!.cursors.length){frame.phase=creation.paddingIterator===undefined?"zip-finish":"close-method";break;}
                if(method==="zipKeyed") {
                  joint!.padding.push(creation.padding===undefined?undefined:await read(creation.padding,joint!.keys![creation.index]));creation.index++;
                }else if(creation.paddingIterator!==undefined)frame.phase="next";
                else {joint!.padding.push(undefined);creation.index++;}
                checkpoint(frame.creation,0,true);break;
              case "close-method":case "close": {
                const cursor=frame.throwing?frame.position!>=0?joint!.cursors[frame.position!]:creation.outer:creation.paddingIterator;
                if(cursor!==undefined && cursor!==null) {
                  if(frame.phase==="close-method") {frame.closeMethod=await read(cursor.iterator,"return");frame.phase="close";}
                  if(frame.closeMethod!==undefined && frame.closeMethod!==null) {
                    if(!isSandboxClosure(frame.closeMethod))throw new TypeError("Iterator return must be callable.");
                    const result=await invokeBuiltinClosure(frame.closeMethod,[],budget,context,cursor.iterator);
                    if(result===null || typeof result!=="object")throw new TypeError("Iterator return must return an object.");
                  }
                }
                if(!frame.throwing){delete creation.paddingIterator;frame.phase="zip-finish";break;}
                if(frame.position!>=0)joint!.cursors[frame.position!]=null;
                else {delete creation.outer;frame.phase="zip-finish";break;}
                frame.position!--;frame.closeMethod=undefined;frame.phase="close-method";break;
              }
              case "zip-finish": {
                if(frame.throwing)throw context.iteratorHelperFrame===undefined?originalError:frame.error;
                const helper:SandboxObject=Object.create(null);
                iteratorHelperStates.set(helper,{method,status:"start",joint:joint!,creator:closure,callback:undefined,remaining:0,index:0});
                storePrototype(helper,prototype);
                checkpoint(helper,0,true);return helper;
              }
              default:throw new TypeError("Invalid joint iterator construction phase.");
            }
          } catch(error) {
            if(isFatalSandboxError(error) || isFatalHostError(error) || joint===undefined || frame.phase==="zip-finish")throw error;
            delete frame.visited;
            delete creation.property;
            if(frame.throwing) {
              if(frame.position!>=0)joint.cursors[frame.position!]=null;
              else {delete creation.outer;frame.phase="zip-finish";continue;}
              frame.position!--;
            }else {
              if(creation.target!=="padding" && ["next","done","value"].includes(frame.phase))delete creation.outer;
              originalError=error;frame.error=createThrowCompletion(error,budget,context.stack).value;frame.throwing=true;
              frame.position=joint.cursors.length-1;
            }
            frame.closeMethod=undefined;frame.phase="close-method";
          }
          delete frame.visited;
        }
      } catch(error){
        if(isFatalSandboxError(error) && error.budget==="steps" && context.iteratorHelperFrame!==undefined)frame.checkpoint=true;
        throw error;
      } finally {release();}
    } });
    iteratorHelperMethods.set(closure,method);
    Object.defineProperty(materializeFunctionProperties(constructor), method, { value: closure, writable: true, configurable: true });
  }
}
