import {sha256} from 'safe-bash-checksum-engine/sha256';
import {bytesToHex} from 'safe-bash-io-engine/byte-encoding';

export interface PythonJspiAssetsOptions {
  readonly main: object;
  readonly stdlib: Uint8Array;
  /** Omit module to compile authenticated bytes on first use in hosts that allow runtime compilation. */
  readonly modules: readonly ({readonly bytes: Uint8Array; readonly module: object} |
    {readonly sha256: string; readonly module?: object})[];
}

export function createPythonJspiAssets(options: PythonJspiAssetsOptions): {
  readonly WebAssembly: any;
  readonly location: string;
  fetch(url: string | URL): Promise<Response>;
} {
  const engine = (globalThis as any).WebAssembly;
  const main = options.main;
  if (!(main instanceof engine.Module)) throw new TypeError('Expected a precompiled Python main module');
  const registry = options.modules.map(entry => {
    if ((entry.module !== undefined || 'bytes' in entry) && !(entry.module instanceof engine.Module)) throw new TypeError('Expected precompiled Python Wasm modules');
    if ('bytes' in entry) return {module:entry.module,bytes:Uint8Array.from(entry.bytes)};
    if (typeof entry.sha256 !== 'string' || entry.sha256.length !== 64 || [...entry.sha256].some(char => !'0123456789abcdef'.includes(char))) throw new TypeError('Expected a lowercase Wasm SHA-256 digest');
    return {module:entry.module,sha256:entry.sha256};
  });
  const stdlib = Uint8Array.from(options.stdlib);
  const responses = new WeakMap<Response, object>();
  const approved = new Set([main, ...registry.flatMap(entry => entry.module ? [entry.module] : [])]);
  const select = (source: ArrayBuffer | ArrayBufferView): object => {
    let bytes = ArrayBuffer.isView(source) ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
    // A guest can pass shared memory. Compile exactly the private snapshot we authenticate.
    if (registry.some(entry => entry.module === undefined)) bytes = bytes.slice();
    let entry = registry.find(candidate => candidate.bytes?.length === bytes.length && candidate.bytes.every((byte, index) => byte === bytes[index]));
    if (!entry && registry.some(candidate => candidate.sha256 !== undefined)) {
      const digest = bytesToHex(sha256(bytes));
      entry = registry.find(candidate => candidate.sha256 === digest);
    }
    if (!entry) throw new engine.CompileError('Unapproved Python runtime Wasm bytes');
    if (!entry.module) {
      entry.module = new engine.Module(bytes);
      approved.add(entry.module!);
    }
    return entry.module!;
  };
  const WebAssembly = Object.create(engine);
  WebAssembly.Module = function (source: ArrayBuffer | ArrayBufferView) { return select(source); };
  Object.setPrototypeOf(WebAssembly.Module, engine.Module);
  WebAssembly.Module.prototype = engine.Module.prototype;
  WebAssembly.compile = async (source: ArrayBuffer | ArrayBufferView) => select(source);
  WebAssembly.compileStreaming = async () => { throw new engine.CompileError('Unapproved Python streaming compilation'); };
  WebAssembly.instantiate = async (source: object, imports: unknown) => {
    if (source instanceof engine.Module) {
      if (!approved.has(source)) throw new engine.CompileError('Unapproved Python Wasm module');
      return new engine.Instance(source, imports);
    }
    const module = select(source as ArrayBuffer);
    return {module, instance:new engine.Instance(module, imports)};
  };
  WebAssembly.instantiateStreaming = async (response: Response | Promise<Response>, imports: unknown) => {
    const module = responses.get(await response);
    if (!module) throw new engine.CompileError('Unapproved Python Wasm response');
    return {module, instance:new engine.Instance(module, imports)};
  };
  const location = 'https://safe-python.invalid/';
  return {WebAssembly, location, async fetch(url) {
    const target = new URL(url, location).href;
    if (target === location + 'python_stdlib.zip') return new Response(stdlib);
    if (target === location + 'pyodide.asm.wasm') {
      const response = new Response(null, {headers:{'Content-Type':'application/wasm'}});
      responses.set(response, main);
      return response;
    }
    throw new Error('Unapproved Python runtime asset');
  }};
}
