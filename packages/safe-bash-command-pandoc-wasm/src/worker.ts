import { createPandocWasi } from './wasi.js';
import { receiveReply } from './transport.js';

export async function run(start: {
  module: WebAssembly.Module; shared: SharedArrayBuffer; args: string[]; cwd: string;
  env: Record<string, string>; operations: number; openFiles: number;
}, port: { postMessage(value: unknown): void; close(): void }): Promise<void> {
  const control = new Int32Array(start.shared, 0, 4), payload = new Uint8Array(start.shared, 16);
  try {
    // GHC changes to PWD on startup. WASI libc treats a '.' preopen as '/',
    // so use the virtual cwd here instead of aliasing it over the root preopen.
    const runtime = createPandocWasi({ args: ['pandoc', ...start.args],
      env: Object.entries({ ...start.env, PWD: start.cwd }).map(([name, value]) => `${name}=${value}`),
      operations: start.operations, openFiles: start.openFiles,
      call(op, ...args) {
        if (Atomics.load(control, 1)) throw new Error('Pandoc execution cancelled');
        Atomics.store(control, 0, 0);
        port.postMessage({ op, args });
        const reply = receiveReply(control, payload);
        if (reply.error) throw Object.assign(new Error(reply.error.message), { code: reply.error.code });
        return reply.value;
      },
    });
    const clockResolution = runtime.wasiImport.clock_res_get!;
    runtime.wasiImport.clock_res_get = (clock, pointer) => {
      if (Atomics.load(control, 1)) throw new Error('Pandoc execution cancelled');
      if (clock === -1 && pointer === 0) return 0;
      return clockResolution(clock, pointer);
    };
    const instance = await WebAssembly.instantiate(start.module, { wasi_snapshot_preview1: runtime.wasiImport });
    const exitCode = runtime.start(instance as unknown as Parameters<typeof runtime.start>[0]);
    port.postMessage({ exitCode });
  } catch (error) {
    port.postMessage({ error: error instanceof Error ? error.message : String(error) });
  } finally { port.close(); }
}
