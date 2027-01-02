import {wasmBase64} from "./wasm.js";

export const vegaStyles=Object.freeze(["native","default","light","dark","forest","neutral","base","handwritten","sketch"]);
let module,nextSvgNamespace=0;
const tupleIds=new WeakMap();
const accessorDescriptors=new WeakMap();
const selectionGetter=Symbol("vega_selection_getter");
class InternSet extends Set {
  constructor(values){
    super();
    Object.defineProperties(this,{_intern:{value:new Map()},_key:{value:value=>value!==null&&typeof value==="object"?value.valueOf():value}});
    if(values!=null)for(const value of values)this.add(value);
  }
  has(value){const key=this._key(value);return super.has(this._intern.has(key)?this._intern.get(key):value);}
  add(value){const key=this._key(value);if(this._intern.has(key))value=this._intern.get(key);else this._intern.set(key,value);return super.add(value);}
  delete(value){const key=this._key(value);if(this._intern.has(key)){value=this._intern.get(key);this._intern.delete(key);}return super.delete(value);}
}
export function tupleid(value){return tupleIds.get(value);}
export function isTuple(value){return tupleIds.has(value);}

function encodeGraph(root,limits,transport,submitted){
  const nodes=[],seen=new Map(),pending=[];
  let size=0;
  const charge=count=>{size+=count;if(size>limits.maxItems||size>limits.maxOperations)throw new RangeError("Vega runtime graph limit exceeded");};
  const atom=value=>{
    charge(1);
    if(value===undefined)return {type:"undefined"};
    if(typeof value==="number")return Number.isFinite(value)&&!Object.is(value,-0)?value:{type:"number",value:Object.is(value,-0)?"-0":String(value)};
    if(typeof value==="string"){charge(value.length);return value;}
    if(value===null||typeof value==="boolean")return value;
    if(typeof value!=="object"&&!accessorDescriptors.has(value))throw new TypeError("Unsupported Vega runtime value");
    if(seen.has(value))return {ref:seen.get(value)};
    const id=nodes.length;seen.set(value,id);nodes.push(null);pending.push(value);submitted?.push(value);return {ref:id};
  };
  const result={version:1,root:atom(root),nodes};
  for(let i=0;i<pending.length;i++){
    const value=pending[i];
    if(accessorDescriptors.has(value)){
      const descriptor=accessorDescriptors.get(value);
      if(descriptor.kind==="selection-field"){charge(descriptor.path.length+1);for(const key of descriptor.path)charge(key.length);}
      else charge(descriptor.field.length+5);
      nodes[i]={type:"accessor",descriptor,entries:Object.entries(value).map(([key,value])=>{charge(key.length);return [key,atom(value)];})};
      if(descriptor.kind==="selection-field"&&!value[selectionGetter])nodes[i].selectionGetter=false;
    }
    else if(value instanceof Date)nodes[i]={type:"date",value:atom(value.getTime())};
    else if(value instanceof RegExp)nodes[i]={type:"regexp",source:value.source,flags:value.flags,lastIndex:atom(value.lastIndex)};
    else if(value instanceof Set){
      const count=Object.getOwnPropertyDescriptor(Set.prototype,"size").get.call(value);charge(count);
      const values=[];for(const member of Set.prototype.values.call(value))values.push(atom(member));
      const entries=Object.entries(value).map(([key,value])=>{charge(key.length);return [key,atom(value)];});
      nodes[i]={type:value instanceof InternSet?"internset":"set",values,entries};
      if(value instanceof InternSet){
        charge(value._intern.size*2);const intern=[];
        for(const [key,member] of Map.prototype.entries.call(value._intern))intern.push([atom(key),atom(member)]);
        nodes[i].intern=intern;
      }
    }
    else if(Array.isArray(value)){
      if(value.length>limits.maxItems-size||value.length>limits.maxOperations-size)throw new RangeError("Vega runtime graph limit exceeded");
      const values=[],holes=[],entries=[];
      for(let index=0;index<value.length;index++){
        values.push(atom(value[index]));
        if(!Object.hasOwn(value,index)){charge(1);holes.push(index);}
      }
      for(const key of Object.keys(value)){
        const index=Number(key);
        if(Number.isInteger(index)&&index>=0&&index<value.length&&String(index)===key)continue;
        charge(key.length);entries.push([key,atom(value[key])]);
      }
      nodes[i]={type:"array",values,...(entries.length?{entries}:{}),...(holes.length?{holes}:{})};
    }
    else if(value[Symbol.toStringTag]==="VegaColor")nodes[i]={type:"color",space:value.space,channels:value.channels.map(atom),opacity:atom(value.opacity)};
    else {
      const proto=Object.getPrototypeOf(value);
      if(proto!==null&&proto!==Object.prototype)throw new TypeError("Unsupported Vega runtime object");
      nodes[i]={type:"object",entries:Object.entries(value).map(([key,value])=>{charge(key.length);return [key,atom(value)];})};
    }
    const stable=transport?.ids.get(value);
    if(stable!==undefined&&transport.live?.has(stable))nodes[i].id=stable;
    const tuple=tupleIds.get(value);if(tuple!==undefined)nodes[i].tupleId=tuple;
    if(value[Symbol.for('vega_scenegraph_item')])nodes[i].scene=true;
  }
  return result;
}
function decodeGraph(graph,transport,limits,invoke=transport?.invoke){
  if(graph?.version!==1||!Array.isArray(graph.nodes))throw new TypeError("Invalid Vega runtime graph");
  const number=value=>{switch(value){case "NaN":return NaN;case "Infinity":return Infinity;case "-Infinity":return -Infinity;case "-0":return -0;default:throw new TypeError("Invalid Vega runtime number");}};
  const scalar=value=>value!==null&&typeof value==="object"?(value.type==="undefined"?undefined:number(value.value)):value;
  if(transport){
    const current=new Set(graph.nodes.map(node=>node.id));
    for(const [id,reference] of transport.values)if((!transport.live.has(id)&&!current.has(id))||!reference.deref())transport.values.delete(id);
    let count=transport.values.size;
    for(const id of current)if(!transport.values.has(id))count++;
    if(count>limits.maxItems)throw new RangeError("Vega runtime graph limit exceeded");
  }
  const nodes=graph.nodes.map(node=>{
    let value=transport?.values.get(node.id)?.deref();
    switch(node.type){
      case "object":value??={};break;
      case "array":value??=[];break;
      case "set":value??=new Set();break;
      case "internset":value??=new InternSet();break;
      case "accessor":
        value??=function f(datum){if(!invoke)throw new Error("Vega accessor requires an initialized runtime");return invoke(value,[datum]);};
        if(node.descriptor.kind==="selection-field"){
          Object.defineProperty(value,"name",{value:"",configurable:true});
          if(node.selectionGetter===false)delete value[selectionGetter];
          else Object.defineProperty(value,selectionGetter,{value:true,writable:true,configurable:true,enumerable:true});
        }
        accessorDescriptors.set(value,Object.freeze({...node.descriptor,...(node.descriptor.path?{path:Object.freeze([...node.descriptor.path])}:{})}));break;
      case "date":value??=new Date();value.setTime(scalar(node.value));break;
      case "regexp":value??=new RegExp(node.source,node.flags);value.lastIndex=scalar(node.lastIndex);break;
      case "color":value??=Object.defineProperty({},Symbol.toStringTag,{value:"VegaColor"});Object.assign(value,{space:node.space,channels:node.channels.map(scalar),opacity:scalar(node.opacity)});break;
      default:throw new TypeError("Invalid Vega runtime node");
    }
    if(node.tupleId!==undefined)tupleIds.set(value,node.tupleId);
    if(node.scene)Object.defineProperty(value,Symbol.for('vega_scenegraph_item'),{value:true});
    if(transport&&node.id!==undefined){transport.values.set(node.id,new WeakRef(value));transport.ids.set(value,node.id);}
    return value;
  });
  const atom=value=>{
    if(value!==null&&typeof value==="object"&&Object.hasOwn(value,"ref")){
      if(!Number.isSafeInteger(value.ref)||value.ref<0||value.ref>=nodes.length)throw new TypeError("Invalid Vega runtime reference");
      return nodes[value.ref];
    }
    return scalar(value);
  };
  graph.nodes.forEach((node,i)=>{
    if(node.type==="set"||node.type==="internset"){
      const set=nodes[i];Set.prototype.clear.call(set);
      for(const value of node.values)Set.prototype.add.call(set,atom(value));
      for(const key of Object.keys(set))delete set[key];
      for(const [key,value] of node.entries)Object.defineProperty(set,key,{value:atom(value),enumerable:true,writable:true,configurable:true});
      if(node.type==="internset"){
        Map.prototype.clear.call(set._intern);
        for(const [key,value] of node.intern)Map.prototype.set.call(set._intern,atom(key),atom(value));
      }
    }
    if(node.type==="object"||node.type==="accessor"){
      for(const key of Object.keys(nodes[i]))delete nodes[i][key];
      for(const [key,value] of node.entries)Object.defineProperty(nodes[i],key,{value:atom(value),enumerable:true,writable:true,configurable:true});
    }
    if(node.type==="array"){
      for(const key of Object.keys(nodes[i]))delete nodes[i][key];
      nodes[i].length=node.values.length;
      node.values.forEach((value,index)=>{nodes[i][index]=atom(value);});
      for(const index of node.holes??[])delete nodes[i][index];
      for(const [key,value] of node.entries??[])Object.defineProperty(nodes[i],key,{value:atom(value),enumerable:true,writable:true,configurable:true});
    }
  });
  return atom(graph.root);
}

function execute(runtime,request,limits,acceptance){
  const {instance,boundary}=runtime,wasm=instance.exports;
  boundary.check();
  boundary.failed=false;boundary.error=undefined;
  const input=new TextEncoder().encode(JSON.stringify(request));
  if(input.length>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
  let pointer,response,trapped=false;
  try{
    pointer=wasm.vega_alloc(input.length);
    new Uint8Array(wasm.memory.buffer,pointer,input.length).set(input);
    response=wasm.vega_render(pointer,input.length);
    if(!request.action){runtime.inputAccepted=Boolean(wasm.vega_input_accepted());if(acceptance)acceptance.accepted=runtime.inputAccepted;runtime.needsRecovery=true;}
    if(boundary.failed)throw boundary.error;
    const status=wasm.vega_response_status(response),length=wasm.vega_response_length(response);
    if(length>limits.maxOutputBytes-(request.action?0:boundary.diagnosticBytes??0))throw new RangeError("Vega output byte limit exceeded");
    const bytes=new Uint8Array(new Uint8Array(wasm.memory.buffer,wasm.vega_response_data(response),length));
    let sync;
    if(status===1){
      const size=wasm.vega_response_sync_length(response);
      if(size&&size<=limits.maxOutputBytes-(boundary.diagnosticBytes??0)-length)sync=new Uint8Array(new Uint8Array(wasm.memory.buffer,wasm.vega_response_sync_data(response),size));
    }
    if(boundary.failed)throw boundary.error;
    boundary.check();
    return {status,bytes,sync};
  }catch(error){
    if(error instanceof WebAssembly.RuntimeError){
      trapped=true;delete runtime.instance;delete runtime.transport;runtime.initialized=false;runtime.needsRecovery=false;runtime.lastSubmitted=undefined;runtime.lastInputGraph=undefined;
      throw new Error(`Vega WebAssembly execution failed (512 MiB memory limit): ${error.message}`,{cause:error});
    }
    throw error;
  }finally{
    if(!trapped){
      if(response)wasm.vega_response_free(response);
      if(pointer!==undefined)wasm.vega_free(pointer,input.length);
    }
  }
}

/** Render through the independent Rust engine. All data access is caller-owned. */
export async function renderVega(spec,options={}) {
  if(options.runtime)options.runtime.busy=true;
  if(options.acceptance)options.acceptance.accepted=false;
  try{
  const check=()=>{options.signal?.throwIfAborted();options.checkBudget?.();};
  check();
  if (!spec || typeof spec!=="object" || Array.isArray(spec)) throw new TypeError("Vega specification must be an object");
  const encoder=new TextEncoder(),decoder=new TextDecoder("utf-8",{fatal:true});
  const limits={maxInputBytes:16*1024*1024,maxOutputBytes:64*1024*1024,maxPixels:16_777_216,maxOperations:10_000_000,maxItems:1_000_000,...options.limits};
  for(const [key,value] of Object.entries(limits)) if(!Number.isSafeInteger(value)||value<0) throw new RangeError(`${key} must be a nonnegative safe integer`);
  const serialized=JSON.stringify(spec);
  let inputBytes=encoder.encode(serialized).length;
  if(inputBytes>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
  module??=WebAssembly.compile(Uint8Array.from(atob(wasmBase64),c=>c.charCodeAt(0)));
  const boundary=options.runtime?.boundary??{};
  boundary.check=check;boundary.failed=false;boundary.error=undefined;
  const levels=["error","warn","info","debug"],loglevel=levels.indexOf(options.loglevel??"warn")+1;
  if(!loglevel)throw new RangeError("Invalid Vega loglevel");
  const diagnostics=[];
  boundary.diagnosticBytes=0;
  boundary.diagnostic=(level,pointer,length)=>{
    try{
      boundary.check();
      if(level>loglevel||!options.onDiagnostic)return 0;
      if(level<1||level>levels.length)throw new Error("Invalid Vega diagnostic level");
      const prefix=levels[level-1].toUpperCase()+" ";
      if(diagnostics.length>=limits.maxItems)throw new RangeError("Vega diagnostic item limit exceeded");
      if(length+prefix.length+1>limits.maxOutputBytes-boundary.diagnosticBytes)throw new RangeError("Vega output byte limit exceeded");
      const message=decoder.decode(new Uint8Array(instance.exports.memory.buffer,pointer,length));
      boundary.diagnosticBytes+=length+prefix.length+1;
      diagnostics.push(prefix+message);
      return 0;
    }catch(error){boundary.failed=true;boundary.error=error;return 1;}
  };
  if(options.runtime)options.runtime.boundary=boundary;
  const instance=options.runtime?.instance??await WebAssembly.instantiate(await module,{env:{check:()=>{
    try{boundary.check();return 0;}catch(error){boundary.failed=true;boundary.error=error;return 1;}
  },diagnostic:(level,pointer,length)=>boundary.diagnostic(level,pointer,length)}});
  if(options.runtime)options.runtime.instance=instance;
  const runtime=options.runtime??{instance,boundary};
  const files=options.runtime?.files??Object.create(null);
  const resourceBytes=value=>encoder.encode(typeof value==="string"?value:JSON.stringify(value)).length;
  if(runtime.inputBytes===undefined){
    for(const resources of [files,runtime.embeddedFiles??{}])for(const [key,value] of Object.entries(resources)){
      inputBytes+=encoder.encode(key).length+resourceBytes(value);
      if(inputBytes>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
    }
  }
  if(options.runtime){options.runtime.files=files;inputBytes=options.runtime.inputBytes??inputBytes;options.runtime.inputBytes=inputBytes;}
  const interactive=options.format==="html"||options.interactive;
  if((interactive||(options.format??"svg")==="svg")&&runtime.svgNamespace===undefined){
    if(nextSvgNamespace===Number.MAX_SAFE_INTEGER)throw new RangeError("Vega SVG namespace limit exceeded");
    runtime.svgNamespace=++nextSvgNamespace;
  }
  const transport=options.runtime?.transport??{values:new Map(),ids:new WeakMap()};
  if(options.runtime)options.runtime.transport=transport;
  const resourceWork=count=>{
    try{check();}catch(error){boundary.failed=true;boundary.error=error;throw error;}
    if(count>limits.maxOperations)throw new RangeError("Vega resource operation limit exceeded");
    limits.maxOperations-=count;
  };
  const reconcileImages=(result,prune=false)=>{
    const entries=result.imageResources??[],keys=Object.keys(files);
    if(entries.length>limits.maxItems||keys.length>limits.maxItems)throw new RangeError("Vega resource item limit exceeded");
    resourceWork(entries.length+keys.length);
    const active=new Set(),owners=new Map();
    for(const key of keys)if(key.startsWith("\0image:")){
      resourceWork(key.length);const saved=JSON.parse(key.slice(7));
      if(saved.item!==undefined)owners.set(saved.item,key);
    }
    for(const entry of entries){
      resourceWork(entry.key.length+entry.path.length);
      const saved=JSON.parse(entry.key.slice(7));
      const portable="\0image:"+JSON.stringify({path:entry.path,url:saved.url});
      let value=typeof files[saved.url]==="string"?files[saved.url]:files[entry.key];
      if(value===undefined)value=files[portable];
      if(value===undefined&&(saved.url.startsWith("data:image/")||saved.url.startsWith("#")))value=saved.url;
      if(value===undefined)throw new Error("Missing native Vega image receipt source");
      const previous=owners.get(saved.item),removed=new Set([previous,portable,entry.key].filter(key=>key!==undefined&&Object.hasOwn(files,key)));
      resourceWork(entry.key.length+resourceBytes(value));
      let nextBytes=inputBytes+encoder.encode(entry.key).length+resourceBytes(value);
      for(const key of removed)nextBytes-=encoder.encode(key).length+resourceBytes(files[key]);
      if(nextBytes>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
      for(const key of removed)delete files[key];
      files[entry.key]=value;inputBytes=nextBytes;active.add(entry.key);
      if(options.runtime)options.runtime.inputBytes=inputBytes;
    }
    if(prune)for(const key of Object.keys(files))if(key.startsWith("\0image:")&&!active.has(key)){
      resourceWork(key.length);inputBytes-=encoder.encode(key).length+resourceBytes(files[key]);delete files[key];
    }
    if(options.runtime)options.runtime.inputBytes=inputBytes;
  };
  const recover=recovered=>{
    limits.maxOperations=Math.min(limits.maxOperations,recovered.remainingOperations);
    const previous=runtime.lastSubmitted,graph=runtime.lastInputGraph,edits=[];
    let work=0;
    const charge=count=>{work+=count;if(work>limits.maxOperations||work>limits.maxItems)throw new RangeError("Vega recovery graph limit exceeded");};
    if(runtime.inputAccepted&&graph&&previous?.length===graph.nodes.length){
      const atom=value=>{
        if(value===null||typeof value!=="object")return value;
        if(Object.hasOwn(value,"ref"))return previous[value.ref];
        return value.type==="undefined"?undefined:Number(value.value);
      };
      for(let i=0;i<graph.nodes.length;i++){
        charge(1);const node=graph.nodes[i],value=previous[i];
        if(node.type==="object"||node.type==="array"||node.type==="accessor"||node.type==="set"||node.type==="internset"){
          const old=new Map(),set=[],remove=[];
          for(const [key,entry] of node.entries??[]){charge(key.length+1);old.set(key,atom(entry));}
          if(node.type==="array"){
            charge(node.values.length+(node.holes?.length??0));const holes=new Set(node.holes??[]);
            node.values.forEach((entry,index)=>{if(!holes.has(index))old.set(String(index),atom(entry));});
          }
          const keys=Object.keys(value);charge(keys.length);
          for(const key of keys){charge(key.length);if(!old.has(key)||!Object.is(old.get(key),value[key]))set.push([key,value[key]]);}
          for(const key of old.keys())if(!Object.hasOwn(value,key))remove.push(key);
          const length=node.type==="array"&&value.length!==node.values.length?value.length:undefined;
          const selection=node.type==="accessor"&&node.descriptor.kind==="selection-field"&&Boolean(value[selectionGetter])!==(node.selectionGetter!==false)?Boolean(value[selectionGetter]):undefined;
          if(set.length||remove.length||length!==undefined||selection!==undefined)edits.push({value,set,remove,length,selection});
          if(node.type==="set"||node.type==="internset"){
            charge(node.values.length+Object.getOwnPropertyDescriptor(Set.prototype,"size").get.call(value));
            const oldValues=node.values.map(atom),current=[...Set.prototype.values.call(value)],currentSet=new Set(current);
            // Retain the longest current prefix already in insertion order. Re-add
            // the suffix to preserve host delete/add ordering after recovery.
            let prefix=0;for(const member of oldValues)if(prefix<current.length&&(Object.is(member,current[prefix])||(member===0&&current[prefix]===0)))prefix++;
            const retained=new Set(current.slice(0,prefix));
            const removeValues=oldValues.filter(member=>!currentSet.has(member)||!retained.has(member));
            const addValues=current.slice(prefix);
            let intern;
            if(node.type==="internset"){
              charge(node.intern.length*2+value._intern.size*2);
              const old=new Map(node.intern.map(([key,value])=>[atom(key),atom(value)])),set=[],remove=[];
              for(const [key,member] of Map.prototype.entries.call(value._intern))if(!old.has(key)||!Object.is(old.get(key),member))set.push([key,member]);
              for(const key of old.keys())if(!Map.prototype.has.call(value._intern,key))remove.push(key);
              intern={set,remove};
            }
            if(removeValues.length||addValues.length||intern?.set.length||intern?.remove.length)edits.push({value,removeValues,addValues,intern});
          }
        }else if(node.type==="date"){
          const time=value.getTime();if(!Object.is(time,atom(node.value)))edits.push({value,time});
        }else if(node.type==="regexp"){
          if(!Object.is(value.lastIndex,atom(node.lastIndex)))edits.push({value,set:[["lastIndex",value.lastIndex]],remove:[]});
        }else if(node.type==="color"){
          charge(node.channels.length+value.channels.length);const set=[];
          if(value.space!==node.space)set.push(["space",value.space]);
          if(!Object.is(value.opacity,atom(node.opacity)))set.push(["opacity",value.opacity]);
          if(value.channels.length!==node.channels.length||value.channels.some((v,index)=>!Object.is(v,atom(node.channels[index]))))set.push(["channels",value.channels]);
          if(set.length)edits.push({value,set,remove:[]});
        }
      }
    }
    charge(transport.values.size*3);
    limits.maxOperations-=work;
    transport.live=new Set(recovered.liveIds);
    if(recovered.inputAccepted&&previous?.length===recovered.inputIds.length){
      recovered.inputIds.forEach((id,i)=>{transport.ids.set(previous[i],id);transport.values.set(id,new WeakRef(previous[i]));});
    }
    for(const [id,reference] of transport.values)if(!transport.live.has(id)||!reference.deref())transport.values.delete(id);
    if(recovered.liveGraph)decodeGraph(recovered.liveGraph,transport,limits);
    if(options.state&&recovered.signalsGraph)options.state.signals=decodeGraph(recovered.signalsGraph,transport,limits);
    for(const edit of edits){
      if(Object.hasOwn(edit,"time"))edit.value.setTime(edit.time);
      else if(edit.removeValues){
        for(const value of edit.removeValues)Set.prototype.delete.call(edit.value,value);
        for(const value of edit.addValues)Set.prototype.add.call(edit.value,value);
        if(edit.intern){
          for(const key of edit.intern.remove)Map.prototype.delete.call(edit.value._intern,key);
          for(const [key,value] of edit.intern.set)Map.prototype.set.call(edit.value._intern,key,value);
        }
      }
      else{
        for(const key of edit.remove)delete edit.value[key];
        for(const [key,value] of edit.set)Object.defineProperty(edit.value,key,{value,enumerable:key!=="lastIndex"||!(edit.value instanceof RegExp),writable:true,configurable:key!=="lastIndex"||!(edit.value instanceof RegExp)});
        if(edit.length!==undefined)edit.value.length=edit.length;
        if(edit.selection!==undefined){if(edit.selection)Object.defineProperty(edit.value,selectionGetter,{value:true,writable:true,configurable:true,enumerable:true});else delete edit.value[selectionGetter];}
      }
    }
    reconcileImages(recovered);
    runtime.initialized=recovered.initialized;
    runtime.lastSubmitted=undefined;
    runtime.lastInputGraph=undefined;
    runtime.needsRecovery=false;
  };
  if(runtime.needsRecovery){
    const {status,bytes}=execute(runtime,{action:"recover",values:runtime.inputAccepted,options:{limits}},limits);
    if(status!==0)throw new Error(decoder.decode(bytes));
    recover(JSON.parse(decoder.decode(bytes)));
  }
  if(runtime.present&&options.event?.inView&&["pointermove","mouseout"].includes(options.event.type)){
    const {status,bytes}=execute(runtime,{action:"presentation",item:options.event.item?.id,options:{limits}},limits);
    if(status!==0)throw new Error(decoder.decode(bytes));
    const result=JSON.parse(decoder.decode(bytes));
    const fields=decodeGraph(result.graph,undefined,limits);
    limits.maxOperations=result.remainingOperations;
    runtime.present(options.event,fields);
  }
  transport.invoke=(value,args)=>{
    if(!runtime.instance)throw new Error("Vega accessor requires an initialized runtime");
    const submitted=[];
    const {status,bytes}=execute(runtime,{action:"invoke",graph:encodeGraph([value,...args],limits,undefined,submitted),options:{limits}},limits);
    if(status!==0)throw new Error(decoder.decode(bytes));
    const result=JSON.parse(decoder.decode(bytes));
    if(Object.hasOwn(result,"inputRef")){
      if(!Number.isSafeInteger(result.inputRef)||result.inputRef<0||result.inputRef>=submitted.length)throw new TypeError("Invalid Vega invocation input reference");
      return submitted[result.inputRef];
    }
    return decodeGraph(result,undefined,limits,transport.invoke);
  };
  const submitted=[];
  const liveValues=()=>{
    if(transport.values.size>limits.maxItems||transport.values.size>limits.maxOperations)throw new RangeError("Vega runtime graph limit exceeded");
    const values=[];
    for(const [id,reference] of transport.values){
      if(!transport.live?.has(id))continue;
      const value=reference.deref();
      if(value!==undefined)values.push(value);
    }
    return values;
  };
  const synchronize=result=>{
    transport.live=new Set(result.liveIds);
    if(result.inputIds?.length===submitted.length){
      result.inputIds.forEach((id,i)=>{transport.ids.set(submitted[i],id);transport.values.set(id,new WeakRef(submitted[i]));});
    }
    decodeGraph(result.liveGraph,transport,limits);
  };
  const renderOptions={baseURL:options.baseURL,format:interactive?"view":options.format??"svg",interactive,state:options.runtime?.initialized?undefined:options.state?{...options.state,signals:undefined,signalsGraph:encodeGraph(options.state.signalsGraph?decodeGraph(options.state.signalsGraph):options.state.signals??{},limits,undefined,submitted)}:undefined,event:options.event,forceSignals:options.forceSignals,signalsGraph:options.runtime?.initialized?undefined:encodeGraph(options.changes??{},limits),inputGraph:options.runtime?.initialized?encodeGraph({changes:options.changes??{},live:liveValues()},limits,transport,submitted):undefined,style:options.style??"native",config:options.config,locale:options.locale,scale:options.scale,ppi:options.ppi,seed:options.seed,test:options.test,limits};
  let imageResources=[];
  for(;;){
    check();
    runtime.lastSubmitted=submitted;
    runtime.lastInputGraph=renderOptions.resume?renderOptions.resumeGraph:renderOptions.inputGraph??renderOptions.state?.signalsGraph??renderOptions.signalsGraph;
    const host=typeof window!=="undefined"&&window;
    const display=host?.screen,orientation=display?.orientation,container=runtime.container;
    renderOptions.environment={
      window:host?{width:host.innerWidth,height:host.innerHeight}:undefined,
      container:container?{width:container.clientWidth,height:container.clientHeight}:undefined,
      screen:display?{width:display.width,height:display.height,availWidth:display.availWidth,availHeight:display.availHeight,availLeft:display.availLeft,availTop:display.availTop,colorDepth:display.colorDepth,pixelDepth:display.pixelDepth,orientation:orientation&&{type:orientation.type,angle:orientation.angle}}:undefined,
    };
    const resize=runtime.resizeRequest,acceptance={accepted:false};
    let response;
    try{
      response=execute(runtime,{spec:options.runtime?.initialized?undefined:spec,options:renderOptions,files,resize:Boolean(resize),svgNamespace:runtime.svgNamespace},limits,acceptance);
    }finally{
      if(acceptance.accepted){
        if(options.acceptance)options.acceptance.accepted=true;
        if(runtime.resizeRequest===resize)delete runtime.resizeRequest;
      }
    }
    let {status,bytes}=response;
    if(status===0){
      delete renderOptions.resume;
      delete renderOptions.resumeGraph;
      if(options.runtime)options.runtime.initialized=true;
      if(interactive){
        const result=JSON.parse(decoder.decode(bytes));
        renderOptions.state=result.state;
        synchronize(result);
        if(result.remainingOperations!==undefined)limits.maxOperations=Math.min(limits.maxOperations,result.remainingOperations);
        reconcileImages(result,true);
        imageResources=result.imageResources??[];
        const activeResources=new Set(result.dataResources??[]);
        for(const key of Object.keys(files))if(key.startsWith("\0data:")&&!activeResources.has(key)){
          inputBytes-=encoder.encode(key).length+resourceBytes(files[key]);delete files[key];
        }
        if(options.runtime)options.runtime.inputBytes=inputBytes;
        if(options.state){for(const key of Object.keys(options.state))delete options.state[key];Object.assign(options.state,{...result.state,signals:decodeGraph(result.state.signalsGraph,transport,limits)});delete options.state.signalsGraph;}
        const callbacks=runtime.eventCallbacks,current=callbacks?.get(options.event?.__vegaEventId);
        if(current)current.pending=false;
        try{
          if(callbacks&&result.state.consumedEvents){
            for(const id of result.state.consumedEvents){const event=callbacks.get(id)?.event;event?.preventDefault?.();event?.stopPropagation?.();}
          }else if(result.state.streams?.consume){options.event?.preventDefault?.();options.event?.stopPropagation?.();}
        }finally{
          if(callbacks){
            const retained=new Set((result.state.debounce??[]).map(entry=>entry.eventId));
            for(const [id,entry] of callbacks)if(!entry.pending&&!retained.has(id))callbacks.delete(id);
            if(!callbacks.size)options.signal?.removeEventListener("abort",runtime.abortEvents);
          }
        }
        bytes=encoder.encode(result.svg);
      }
      runtime.needsRecovery=false;runtime.lastSubmitted=undefined;runtime.lastInputGraph=undefined;
      for(const message of diagnostics){check();options.onDiagnostic(message);}diagnostics.length=0;
      if(options.format!=="html")return bytes;
      const snapshot={...files};
      for(const entry of imageResources){
        resourceWork(entry.key.length+entry.path.length);
        const saved=JSON.parse(entry.key.slice(7));
        const key="\0image:"+JSON.stringify({path:entry.path,url:saved.url});
        snapshot[key]=snapshot[entry.key];delete snapshot[entry.key];
      }
      const html=exportHtml(decoder.decode(bytes),spec,renderOptions,snapshot,Boolean(options.state));
      if(html.length>limits.maxOutputBytes-boundary.diagnosticBytes)throw new RangeError("Vega output byte limit exceeded");
      return html;
    }
    let message=decoder.decode(bytes);
    if(status!==2){
      if(response.sync){
        try{recover(JSON.parse(decoder.decode(response.sync)));}
        catch{
          if(boundary.failed)throw boundary.error;
          // A refused snapshot must not replace the pulse error; retain deferred recovery.
        }
      }
      for(const diagnostic of diagnostics){check();options.onDiagnostic(diagnostic);}
      throw new Error(message);
    }
    const resource=JSON.parse(message);
    synchronize(resource);message=resource.url;
    if(resource.remainingOperations!==undefined)limits.maxOperations=Math.min(limits.maxOperations,resource.remainingOperations);
    reconcileImages(resource);
    if(options.state&&resource.signalsGraph)options.state.signals=decodeGraph(resource.signalsGraph,transport,limits);
    const resourceKey=resource.key??message;
    if(Object.hasOwn(files,resourceKey))throw new Error("Repeated unresolved Vega resource");
    const base=options.baseURL??"/";
    let url;
    try {url=new URL(message,base.startsWith("file:")?base:new URL(base.endsWith("/")?base:base+"/","file:///"));}
    catch {throw new Error(`Invalid Vega resource URL: ${message}`);}
    const external=url.protocol==="http:"||url.protocol==="https:";
    if(!external&&(url.protocol!=="file:"||(url.hostname&&url.hostname!=="localhost")))throw new Error("External network URLs are not supported; use SafeFS resources");
    if(!external&&(url.search||url.hash))throw new Error("File resource URLs must not contain queries or fragments");
    let embedded;
    if(resource.key?.startsWith("\0data:")&&runtime.embeddedFiles){
      for(const key of Object.keys(runtime.embeddedFiles))if(key.startsWith("\0data:")){
        const saved=JSON.parse(key.slice(6));if(saved.dataset===resource.dataset&&saved.url===message){embedded=runtime.embeddedFiles[key];break;}
      }
    }
    if(embedded===undefined&&typeof options.readFile!=="function")throw new Error(`No file capability for ${external?"external ":""}Vega resource: ${message}`);
    let loaded,contents;
    if(embedded!==undefined){
      if(typeof embedded==="string")loaded=encoder.encode(embedded);
      else contents=embedded;
    }else{
      try{loaded=await options.readFile(external?url.href:decodeURIComponent(url.pathname));}
      catch(error){
        check();
        if(!resource.key)throw error;
        const reason=error instanceof Error&&typeof error.message==="string"?error.message:typeof error==="string"?error:"Resource callback rejected";
        if(reason.length>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
        contents={error:reason};
      }
    }
    check();
    if(contents===undefined){
    if(Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype),Symbol.toStringTag).get.call(loaded)!=="Uint8Array")throw new TypeError("Vega readFile must return Uint8Array");
    if(loaded.byteLength>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
    const mime=loaded[0]===137&&loaded[1]===80&&loaded[2]===78&&loaded[3]===71?"image/png":
      loaded[0]===255&&loaded[1]===216?"image/jpeg":
      loaded[0]===71&&loaded[1]===73&&loaded[2]===70?"image/gif":
      loaded[0]===66&&loaded[1]===77?"image/bmp":null;
    if(mime){
      let binary="";
      for(let i=0;i<loaded.length;i+=32768)binary+=String.fromCharCode(...loaded.subarray(i,i+32768));
      contents=`data:${mime};base64,${btoa(binary)}`;
    }else contents=decoder.decode(loaded);
    }
    const replaced=[];
    let nextBytes=inputBytes+encoder.encode(resourceKey).length+resourceBytes(contents);
    if(resource.key)for(const key of Object.keys(files)){
      const sameData=resource.key.startsWith("\0data:")&&key.startsWith("\0data:")&&JSON.parse(key.slice(6)).dataset===resource.dataset;
      const sameImage=resource.key.startsWith("\0image:")&&key.startsWith("\0image:")&&JSON.parse(key.slice(7)).item===resource.item;
      if(sameData||sameImage){nextBytes-=encoder.encode(key).length+resourceBytes(files[key]);replaced.push(key);}
    }
    if(resource.key?.startsWith("\0image:"))resourceWork(resourceKey.length+resourceBytes(contents));
    if(nextBytes>limits.maxInputBytes)throw new RangeError("Vega input byte limit exceeded");
    for(const key of replaced)delete files[key];
    files[resourceKey]=contents;inputBytes=nextBytes;
    if(options.runtime)options.runtime.inputBytes=inputBytes;
    renderOptions.resume=true;
    submitted.length=0;
    renderOptions.resumeGraph=encodeGraph(liveValues(),limits,transport,submitted);
  }
  }finally{if(options.runtime)options.runtime.busy=false;}
}

/** Retain signals and ordered event streams while the Rust engine evaluates updates. */
export function createVegaView(spec,options={}){
  const state=options.state??{},runtime=options.runtime??{eventCallbacks:new Map()},changes=Object.create(null),latest=Object.create(null);
  runtime.eventCallbacks??=new Map();
  runtime.abortEvents=runtime.eventCallbacks.clear.bind(runtime.eventCallbacks);
  if(state.signalsGraph){state.signals=decodeGraph(state.signalsGraph);delete state.signalsGraph;}
  let pending=Promise.resolve(),queued=0,initializing=false,eventId=0;
  const update=event=>{
    const entries={...changes},values=Object.fromEntries(Object.entries(entries).map(([name,entry])=>[name,entry.value])),forceSignals=Object.keys(entries).filter(name=>entries[name].force);
    for(const key of Object.keys(changes))delete changes[key];
    const run=async()=>{
      const acceptance={accepted:false};
      try{
      if(event&&!runtime.initialized){
        initializing=true;
        try{await renderVega(spec,{...options,format:"svg",interactive:true,state,runtime,event:undefined,changes:undefined});}
        finally{initializing=false;}
      }
      return await renderVega(spec,{...options,format:"svg",interactive:true,state,runtime,event,changes:values,forceSignals,acceptance});
      }catch(error){
        // A native failure snapshot must not hide setters queued during a load.
        for(const [name,entry] of Object.entries(latest))if(!acceptance.accepted||entry!==entries[name]){
          state.signals??={};state.signals.$??={};state.signals.$[name]=entry.value;
        }
        if(!acceptance.accepted)for(const [name,entry] of Object.entries(entries))if(latest[name]===entry&&!Object.hasOwn(changes,name))changes[name]=entry;
        runtime.eventCallbacks.delete(event?.__vegaEventId);
        if(!runtime.instance)for(const [id,entry] of runtime.eventCallbacks)if(!entry.pending)runtime.eventCallbacks.delete(id);
        if(!runtime.eventCallbacks.size)options.signal?.removeEventListener("abort",runtime.abortEvents);
        throw error;
      }finally{
        if(acceptance.accepted)for(const [name,entry] of Object.entries(entries))if(latest[name]===entry)delete latest[name];
      }
    };
    if(runtime.busy||initializing||queued){
      queued++;
      pending=pending.catch(()=>{}).then(()=>{queued--;return run();});
    }else pending=run();
    return pending;
  };
  const view={
    render:()=>update(undefined),
    resize(){runtime.resizeRequest={};return view;},
    dispatch(event){
      const payload={...event,now:event.now??Date.now()};delete payload.__vegaEventId;
      if(typeof event.preventDefault==="function"||typeof event.stopPropagation==="function"){
        if(options.signal?.aborted)return Promise.reject(options.signal.reason);
        if(runtime.eventCallbacks.size>=(options.limits?.maxItems??1_000_000)||eventId===Number.MAX_SAFE_INTEGER)return Promise.reject(new RangeError("Vega retained event limit exceeded"));
        if(!runtime.eventCallbacks.size)options.signal?.addEventListener("abort",runtime.abortEvents,{once:true});
        payload.__vegaEventId=++eventId;runtime.eventCallbacks.set(eventId,{event,pending:true});
        delete payload.preventDefault;delete payload.stopPropagation;
      }
      return update(payload);
    },
    signal(name,...value){
      if(!value.length)return state.signals?.["$"]?.[name];
      state.signals??={};state.signals["$"]??={};state.signals["$"][name]=value[0];changes[name]=latest[name]={value:value[0],force:Boolean(value[1]?.force)||Boolean(changes[name]?.force)};return view;
    },
    getState:()=>decodeGraph(encodeGraph(state,{maxItems:options.limits?.maxItems??1_000_000,maxOperations:options.limits?.maxOperations??10_000_000}),undefined,undefined,runtime.transport?.invoke),
  };
  return view;
}

function exportHtml(svg,spec,options,files,restoreState){
  const encode=value=>JSON.stringify(value).replaceAll("<","\\u003c");
  const source=`const wasmBase64=${encode(wasmBase64)};let module,nextSvgNamespace=0;const tupleIds=new WeakMap();const accessorDescriptors=new WeakMap();const selectionGetter=Symbol("vega_selection_getter");const InternSet=${InternSet.toString()};const execute=${execute.toString()};const tupleid=${tupleid.toString()};const isTuple=${isTuple.toString()};const vegaStyles=${encode(vegaStyles)};const encodeGraph=${encodeGraph.toString()};const decodeGraph=${decodeGraph.toString()};const renderVega=${renderVega.toString()};const createVegaView=${createVegaView.toString()};const exportHtml=${exportHtml.toString()};\n(${interactive.toString()})(${encode(spec)},${encode(options)},${encode(files)},${Boolean(restoreState)});`;
  const utf8=new TextEncoder().encode(source);
  let binary="";
  for(let i=0;i<utf8.length;i+=32768)binary+=String.fromCharCode(...utf8.subarray(i,i+32768));
  return new TextEncoder().encode(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vega chart</title><style>body{margin:0;padding:24px;font:14px system-ui;background:#f8fafc;color:#1e293b}main{max-width:max-content;margin:auto}#chart{overflow:auto}#chart>svg{max-width:100%;height:auto}form{display:flex;flex-wrap:wrap;gap:16px;margin:20px 0}label{display:flex;gap:8px;align-items:center}output{min-width:3ch}#error{color:#b91c1c;white-space:pre-wrap}</style><main><div id="chart">${svg}</div><form id="controls"></form><p id="error" role="alert"></p></main><script type="module" src="data:text/javascript;base64,${btoa(binary)}"></script></html>`);
}

async function interactive(spec,options,files,restoreState){
  const chart=document.getElementById("chart"),controls=document.getElementById("controls"),error=document.getElementById("error");
  const controller=new AbortController(),imageSeeds=Object.create(null);
  for(const key of Object.keys(files))if(key.startsWith("\0image:")){imageSeeds[key]=files[key];delete files[key];}
  let itemCursor=null;
  const updateCursor=()=>{
    const value=view.signal("cursor"),user=typeof value==="string"?value:value?.user??"default";
    const fallback=value&&typeof value==="object"?value.item:itemCursor;
    const cursor=user&&user!=="default"?user:fallback||user;
    if(cursor==null)chart.style.removeProperty("cursor");else chart.style.cursor=cursor;
  };
  const view=createVegaView(spec,{...options,state:restoreState?options.state:undefined,runtime:{files:imageSeeds,embeddedFiles:files,container:chart,present(event,[tooltip,cursor]){
    if(!event.inView)return;
    if(event.type==="pointermove"){itemCursor=cursor||null;updateCursor();}
    if(!["pointermove","mouseout"].includes(event.type)||tooltip==null)return;
    const value=event.type==="pointermove"&&tooltip||null;
    const scalar=value=>Array.isArray(value)?"[…]":value!==null&&typeof value==="object"&&!(value instanceof Date)?"{…}":value;
    const array=value=>"["+value.map(scalar).join(", ")+"]";
    const title=value==null?"":Array.isArray(value)?array(value):typeof value==="object"&&!(value instanceof Date)?Object.keys(value).map(key=>key+": "+(Array.isArray(value[key])?array(value[key]):scalar(value[key]))).join("\n"):String(value);
    chart.setAttribute("title",title);
  }},signal:controller.signal,readFile:async path=>{
    const base=options.baseURL??"/";
    const name=Object.keys(files).find(name=>{
      if(name.startsWith("\0data:")||name.startsWith("\0image:"))return false;
      const url=new URL(name,base.startsWith("file:")?base:new URL(base.endsWith("/")?base:base+"/","file:///"));
      return (url.protocol==="file:"?decodeURIComponent(url.pathname):url.href)===path;
    });
    if(name===undefined)throw new Error(`Resource is not embedded: ${path}`);
    const value=files[name];
    if(value.startsWith("data:image/"))return Uint8Array.from(atob(value.slice(value.indexOf(",")+1)),c=>c.charCodeAt(0));
    return new TextEncoder().encode(value);
  }});
  const publish=source=>{
    const next=new DOMParser().parseFromString(source,"image/svg+xml").documentElement;
    const patch=(current,next)=>{
      if(current.nodeType!==next.nodeType||current.nodeName!==next.nodeName){current.replaceWith(next.cloneNode(true));return;}
      if(current.nodeType!==Node.ELEMENT_NODE){if(current.nodeValue!==next.nodeValue)current.nodeValue=next.nodeValue;return;}
      for(const attribute of [...current.attributes])if(!next.hasAttributeNS(attribute.namespaceURI,attribute.localName))current.removeAttributeNS(attribute.namespaceURI,attribute.localName);
      for(const attribute of next.attributes)if(current.getAttributeNS(attribute.namespaceURI,attribute.localName)!==attribute.value)current.setAttributeNS(attribute.namespaceURI,attribute.name,attribute.value);
      const children=[...current.childNodes],incoming=[...next.childNodes];
      for(let i=0;i<incoming.length;i++){if(children[i])patch(children[i],incoming[i]);else current.append(incoming[i].cloneNode(true));}
      for(let i=incoming.length;i<children.length;i++)children[i].remove();
    };
    if(chart.firstElementChild)patch(chart.firstElementChild,next);else chart.append(next);
  };
  const debounceTimers=new Map();
  let revision=0,forceFrame=0,forceRunning=false,forceActive=Boolean(options.state?.forceActive),forcePaused=false,disposed=false;
  const scheduleForce=()=>{
    if(disposed||forceFrame||forceRunning||!forceActive||forcePaused)return;
    forceFrame=requestAnimationFrame(async timeStamp=>{
      forceFrame=0;forceRunning=true;
      try{await refresh({type:"__vega_force",timeStamp});}
      finally{forceRunning=false;scheduleForce();}
    });
  };
  const refresh=async event=>{
    const current=++revision;
    try{
      const bytes=await (event?view.dispatch(event):view.render());
      if(current!==revision)return;
      publish(new TextDecoder().decode(bytes));error.textContent="";
      const state=view.getState();forceActive=Boolean(state.forceActive);forcePaused=false;scheduleForce();
      const deadlines=state.debounce??[];
      const active=new Set(deadlines.map(entry=>entry.id));
      for(const [id,entry] of debounceTimers)if(!active.has(id)){clearTimeout(entry.timer);debounceTimers.delete(id);}
      for(const {id,due} of deadlines){
        const previous=debounceTimers.get(id);
        if(previous?.due===due)continue;
        if(previous)clearTimeout(previous.timer);
        const timer=setTimeout(()=>{debounceTimers.delete(id);void refresh({type:"__vega_debounce",stream:id,timeStamp:Math.max(due,performance.now())});},Math.max(0,due-performance.now()));
        debounceTimers.set(id,{due,timer});
      }
      return {listeners:state.listeners,timers:state.timers,containerResize:state.containerResize};
    }catch(reason){forcePaused=true;if(current===revision)error.textContent=String(reason);}
    finally{if(current===revision)updateCursor();}
  };
  const initial=await refresh()??options.state;
  let observer;
  if(initial?.containerResize&&typeof ResizeObserver!=="undefined"){
    let width=chart.clientWidth,height=chart.clientHeight;
    observer=new ResizeObserver(()=>{
      const nextWidth=chart.clientWidth,nextHeight=chart.clientHeight;
      if(nextWidth===width&&nextHeight===height)return;
      width=nextWidth;height=nextHeight;
      if(!width&&!height)return;
      void refresh({type:"resize",source:"container",inView:true,scope:"$",timeStamp:performance.now()});
    });
    observer.observe(chart);
  }
  const timers=[];
  for(const interval of initial?.timers??[]){
    let running=false;
    timers.push(setInterval(()=>{
      if(running)return;
      running=true;
      void refresh({type:"timer",source:"timer",interval,timeStamp:performance.now()}).finally(()=>{running=false;});
    },Math.max(1,interval)));
  }
  window.addEventListener("pagehide",()=>{disposed=true;observer?.disconnect();controller.abort();cancelAnimationFrame(forceFrame);for(const timer of timers)clearInterval(timer);for(const {timer} of debounceTimers.values())clearTimeout(timer);},{once:true});
  scheduleForce();
  const listeners={pointermove:false,mouseout:false,...initial?.listeners};
  for(const [type,consume] of Object.entries(listeners)) {
    const receive=event=>{
      const target=event.target instanceof Element?event.target:null;
      const inView=Boolean(target&&chart.contains(target));
      const element=target?.closest("[data-vega-item]");
      const item=element?JSON.parse(element.getAttribute("data-vega-item")):null;
      const svg=chart.querySelector("svg"),root=svg?.querySelector(":scope > g");
      const positions={};
      const pointAt=node=>{
        if(!svg||!node?.getScreenCTM())return [0,0];
        const point=new DOMPoint(event.clientX??0,event.clientY??0).matrixTransform(node.getScreenCTM().inverse());
        return [point.x,point.y];
      };
      positions.$=pointAt(root);
      for(const node of chart.querySelectorAll("[data-vega-scope]"))positions[node.getAttribute("data-vega-scope")]=pointAt(node);
      const payload={type,source:"window",inView,scope:item?.scope??"$",item,positions,x:positions.$[0],y:positions.$[1],timeStamp:event.timeStamp,preventDefault:()=>event.preventDefault(),stopPropagation:()=>event.stopPropagation()};
      for(const key of ["button","buttons","clientX","clientY","pageX","pageY","screenX","screenY","key","code","keyCode","which","altKey","ctrlKey","metaKey","shiftKey","deltaX","deltaY","deltaMode","pointerId","pointerType"]){if(event[key]!==undefined)payload[key]=event[key];}
      void refresh(payload);
    };
    chart.addEventListener(type,receive,{passive:!consume});
    window.addEventListener(type,event=>{if(!(event.target instanceof Node)||!chart.contains(event.target))receive(event);},{passive:!consume});
  }
  const signals=spec.signals??[],names=new Set(signals.map(signal=>signal.name));
  const defaults=(spec.config?.signals??options.config?.signals??[]).filter(signal=>!names.has(signal.name)&&!["width","height","padding","background","autosize"].includes(signal.name));
  for(const signal of [...signals,...defaults]){
    if(!signal.bind||typeof signal.bind!=="object")continue;
    const binding=signal.bind,label=document.createElement("label");
    const title=document.createElement("span");title.textContent=binding.name??signal.name;label.append(title);
    const input=document.createElement(binding.input==="select"?"select":"input");
    if(input.tagName==="INPUT")input.type=binding.input??"text";
    for(const key of ["min","max","step","placeholder"])if(binding[key]!==undefined)input.setAttribute(key,String(binding[key]));
    if(binding.input==="select")for(let i=0;i<(binding.options??[]).length;i++){
      const option=document.createElement("option");option.value=String(i);option.textContent=String(binding.labels?.[i]??binding.options[i]);input.append(option);
    }
    const value=view.signal(signal.name);
    if(binding.input==="checkbox")input.checked=Boolean(value);
    else if(binding.input==="select")input.value=String(Math.max(0,binding.options.findIndex(option=>option===value||String(option)===String(value))));
    else input.value=String(value??"");
    const output=document.createElement("output");output.textContent=String(value??"");
    input.addEventListener(binding.input==="select"?"change":"input",()=>{
      signal.value=binding.input==="checkbox"?input.checked:binding.input==="select"?binding.options[Number(input.value)]:["range","number"].includes(binding.input)?Number(input.value):input.value;
      view.signal(signal.name,signal.value);output.textContent=String(signal.value);void refresh();
    });
    label.append(input,output);controls.append(label);
  }
  controls.addEventListener("submit",event=>event.preventDefault());
}
