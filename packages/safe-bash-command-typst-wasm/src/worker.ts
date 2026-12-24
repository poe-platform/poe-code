import { createImports, initialize, TypstCompilerBuilder } from 'typst-compiler-runtime';
import { receiveReply } from './transport.js';
import { limitTypstMemory } from './wasm.js';
import type { TypstArguments } from './args.js';

export async function run(start: {
  wasm: Uint8Array; memoryBytes: number; shared: SharedArrayBuffer; args: TypstArguments;
  fonts: Uint8Array[]; input?: Uint8Array; outputBytes: number;
}, port: { postMessage(value: unknown): void; close(): void }): Promise<void> {
  const control = new Int32Array(start.shared, 0, 4), payload = new Uint8Array(start.shared, 16);
  const request = (op: string, ...args: unknown[]): any => {
    if (Atomics.load(control, 1)) throw new Error('Typst execution cancelled');
    Atomics.store(control, 0, 0);
    port.postMessage({ op, args });
    const reply = receiveReply(control, payload);
    if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
    return reply.value;
  };
  const emit = (op: 'stdout' | 'stderr' | 'output', bytes: Uint8Array) => {
    if (bytes.length > start.outputBytes) throw new Error('Typst output limit exceeded');
    for (let offset = 0; offset < bytes.length;) offset += request(op, bytes.subarray(offset, offset + 65536));
  };
  let compiler: any, world: any;
  try {
    for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
      console[method] = (...values: unknown[]) => emit('stderr', new TextEncoder().encode(values.map(String).join(' ') + '\n'));
    }
    const imports = createImports();
    const checkName = '__wbg___wbindgen_is_undefined_f6b95eab589e0269';
    const original = imports.wbg![checkName] as (value: number) => number;
    imports.wbg![checkName] = (value: number) => {
      if (Atomics.load(control, 1)) throw new Error('Typst execution cancelled');
      return value === -1 ? 0 : original(value);
    };
    const module = await WebAssembly.compile(limitTypstMemory(start.wasm, start.memoryBytes));
    if (Atomics.load(control, 1)) throw new Error('Typst execution cancelled');
    initialize(new WebAssembly.Instance(module, imports), module);
    const builder = new TypstCompilerBuilder();
    await builder.set_access_model({},
      (path: string) => Number(request('stat', path).mtimeNs) / 1000000,
      (path: string) => { try { return request('stat', path).type === 'file'; } catch (error) { if ((error as { code?: string }).code === 'ENOENT') return false; throw error; } },
      (path: string) => request('realpath', path),
      (path: string) => request('read', path));
    await builder.set_package_registry({}, () => { throw new Error('Remote Typst packages are unavailable; use local imports'); });
    for (const font of start.fonts) await builder.add_raw_font(font);
    for (const path of request('fonts')) await builder.add_raw_font(request('read', path));
    compiler = await builder.build();
    if (start.input && !compiler.map_shadow(start.args.input, start.input)) throw new Error('Cannot provide Typst stdin');
    world = compiler.snapshot(start.args.root, start.args.input, start.args.inputs);
    const diagnostics = world.compile(0, 2);
    if (diagnostics?.diagnostics?.length) emit('stderr', new TextEncoder().encode(diagnostics.diagnostics.join('\n') + '\n'));
    if (diagnostics?.hasError) { port.postMessage({ exitCode: 1 }); return; }
    if (start.args.action === 'compile') {
      const result = world.get_artifact(1, 2);
      if (!(result?.result instanceof Uint8Array)) throw new Error('Typst did not produce a PDF');
      emit('output', result.result);
    } else {
      let result = world.query(0, start.args.selector!, start.args.field);
      if (start.args.one) {
        const values = JSON.parse(result);
        if (values.length !== 1) throw new Error(`Expected exactly one query result, found ${values.length}`);
        result = JSON.stringify(values[0], null, 2);
      }
      emit('stdout', new TextEncoder().encode(result + '\n'));
    }
    port.postMessage({ exitCode: 0 });
  } catch (error) { port.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
  finally { world?.free(); compiler?.free(); port.close(); }
}
