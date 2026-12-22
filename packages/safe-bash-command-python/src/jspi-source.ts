import {sha256} from 'safe-bash-checksum-engine/sha256';
import {bytesToHex} from 'safe-bash-io-engine/byte-encoding';

/** Prepare the pinned Pyodide 314.0.6 glue for native I/O across JSPI FFI and dynamic linking. */
export function preparePythonJspiSource(source: string): string {
  if (bytesToHex(sha256(new TextEncoder().encode(source))) !== '2ac5eba365ec12839c75c03b39b3be1dd63b798852cc460b014b52238be042f7') throw new TypeError('Expected Pyodide 314.0.6 JavaScript glue');
  // Drain each resumed FFI microtask chain before another Python task resumes.
  source = source.replace("return await(x??y)","return await Module.safeBashResume(x??y)");
  // Both directions of libffi must preserve the suspending Wasm call chain.
  source = source.replace("function ffi_call_js(","async function ffi_call_js(");
  source = source.replace("var result=(0,getWasmTableEntry(fn).apply(null,args));","var result=await WebAssembly.promising(getWasmTableEntry(fn))(...args);");
  source = source.replace("ffi_call_js,ffi_closure_alloc_js,","ffi_call_js:new WebAssembly.Suspending(ffi_call_js),ffi_closure_alloc_js,");
  source = source.replace("function trampoline(){var args=Array.prototype.slice.call(arguments);var size=0;","async function trampoline(){var args=Array.prototype.slice.call(arguments);var size=0;");
  source = source.replace("getWasmTableEntry(HEAPU32[(closure>>2)+2>>>0])(HEAPU32[(closure>>2)+1>>>0],ret_ptr,args_ptr,HEAPU32[(closure>>2)+3>>>0]);","await WebAssembly.promising(getWasmTableEntry(HEAPU32[(closure>>2)+2>>>0]))(HEAPU32[(closure>>2)+1>>>0],ret_ptr,args_ptr,HEAPU32[(closure>>2)+3>>>0]);");
  source = source.replace("convertJsFunctionToWasm(trampoline,sig)","convertJsFunctionToWasm(new WebAssembly.Suspending(trampoline),sig)");
  // A resolved native export must be called directly, without a JavaScript forwarding stub.
  source = source.replace("if(!(prop in stubs))","if(localScope&&localScope[prop])return localScope[prop];if(!(prop in stubs))");
  // Native dependency searches and constructors can access virtual files too.
  // Bootstrap and completed executors cannot suspend a synchronous dlopen.
  source = source.replace("function __dlopen_js(handle){handle>>>=0;return dlopenInternal(handle,{loadAsync:false})}","function __dlopen_js(handle){dlSetError('Native library loading requires an active JSPI executor');return 0}__dlopen_js.safeBashAsync=async function(handle){handle>>>=0;const filename=UTF8ToString(handle+36);try{return await dlopenInternal(handle,{loadAsync:true})}catch(e){dlSetError(`could not load dynamic lib: ${filename}\\n${e}`);return 0}};");
  source = source.replace("function loadDynamicLibrary(libName,flags={global:true,nodelete:true},localScope,handle){","function loadDynamicLibrary(libName,flags={global:true,nodelete:true},localScope,handle){flags={...flags,loadAsync:true};");
  // A dependency cycle reuses its loading ancestor; an independent caller waits for completion.
  source = source.replace('flags={...flags,rpath:', 'flags={...flags,safeBashLoadChain:[...(flags.safeBashLoadChain??[]),libName],rpath:');
  source = source.replace('if(dso){if(!flags.global)', 'if(dso){if(dso.exports==="loading"&&dso.promise&&!flags.safeBashLoadChain?.includes(libName))return dso.promise.then(()=>loadDynamicLibrary(libName,flags,localScope,handle));if(!flags.global)');
  source = source.replace("return getExports().then(exports=>{moduleLoaded(exports);return true})","return dso.promise=getExports().then(exports=>{moduleLoaded(exports);return true},error=>{delete LDSO.loadedLibsByName[libName];if(handle)delete LDSO.loadedLibsByHandle[handle];throw error})");
  source = source.replace("findLibraryFS=(libName,rpath)=>","findLibraryFS=async(libName,rpath)=>");
  source = source.replace('return withStackSave(()=>{var bufSize=2*255+2;var buf=stackAlloc(bufSize);var rpathC=stringToUTF8OnStack(rpathResolved.join(":"));var libNameC=stringToUTF8OnStack(libName);','var bufSize=2*255+2;var buf=_malloc(bufSize);var rpathC=stringToNewUTF8(rpathResolved.join(":"));var libNameC=stringToNewUTF8(libName);try{');
  source = source.replace("var resLibNameC=__emscripten_find_dylib(buf,rpathC,libNameC,bufSize);return resLibNameC?UTF8ToString(resLibNameC):undefined})","var resLibNameC=await Module.safeBashNativeCall(__emscripten_find_dylib,buf,rpathC,libNameC,bufSize);return resLibNameC?UTF8ToString(resLibNameC>>>0):undefined}finally{_free(libNameC);_free(rpathC);_free(buf)}");
  source = source.replace("wasmExports[\"_emscripten_find_dylib\"]=makeWrapper_ppppp(wasmExports[\"_emscripten_find_dylib\"]);","");
  source = source.replace("function loadLibData(){","async function loadLibData(){");
  source = source.replace("var f=findLibraryFS(libName,flags.rpath);","var f=await findLibraryFS(libName,flags.rpath);");
  source = source.replace("chain.then(()=>{needed=findLibraryFS(needed,flags.rpath)??needed;","chain.then(async()=>{needed=await findLibraryFS(needed,flags.rpath)??needed;");
  source = source.replace("function postInstantiation(module,instance){","async function postInstantiation(module,instance){");
  source = source.replace("if(runtimeInitialized){init()}else{addOnPostCtor(init)}","if(runtimeInitialized){await Module.safeBashNativeCall(init)}else{addOnPostCtor(init)}");
  return source;
}
