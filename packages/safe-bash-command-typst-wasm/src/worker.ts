import { createImports, initialize, TypstCompilerBuilder } from 'typst-compiler-runtime';
import { createImports as rendererImports, initialize as initializeRenderer, TypstRenderer } from 'typst-renderer-runtime';
import { createImports as rasterImports, initialize as initializeRaster, Rasterizer } from 'typst-raster-runtime';
import { receiveReply } from './transport.js';
import { limitTypstMemory } from './wasm.js';
import type { TypstArguments } from './args.js';

export async function run(start: {
  wasm: Uint8Array | WebAssembly.Module; memoryBytes: number; shared: SharedArrayBuffer; args: TypstArguments;
  fonts: Uint8Array[]; input?: Uint8Array; outputBytes: number; renderer?: Uint8Array; raster?: Uint8Array;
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
  try {
    for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
      console[method] = (...values: unknown[]) => emit('stderr', new TextEncoder().encode(values.map(String).join(' ') + '\n'));
    }
    const instantiate = async (bytes: Uint8Array | WebAssembly.Module, imports: WebAssembly.Imports,
      initialize: (instance: WebAssembly.Instance, module: WebAssembly.Module) => unknown,
      checkName = '__wbg___wbindgen_is_undefined_f6b95eab589e0269') => {
      const original = imports.wbg![checkName] as (value: number) => number;
      imports.wbg![checkName] = (value: number) => {
        if (Atomics.load(control, 1)) throw new Error('Typst execution cancelled');
        return value === -1 ? 0 : original(value);
      };
      const module = bytes instanceof WebAssembly.Module ? bytes
        : await WebAssembly.compile(limitTypstMemory(bytes, start.memoryBytes));
      if (Atomics.load(control, 1)) throw new Error('Typst execution cancelled');
      initialize(new WebAssembly.Instance(module, imports), module);
      return module;
    };
    const module = await instantiate(start.wasm, createImports(), initialize);
    if (start.wasm instanceof Uint8Array) port.postMessage({ module });
    const builder = new TypstCompilerBuilder();
    await builder.set_access_model({},
      (path: string) => Number(request('stat', path).mtimeNs) / 1000000,
      (path: string) => { try { return request('stat', path).type === 'file'; } catch (error) { if ((error as { code?: string }).code === 'ENOENT') return false; throw error; } },
      (path: string) => request('realpath', path),
      (path: string) => request('read', path));
    await builder.set_package_registry({}, () => { throw new Error('Remote Typst packages are unavailable; use local imports'); });
    for (const font of start.fonts) await builder.add_raw_font(font);
    for (const path of request('fonts')) await builder.add_raw_font(request('read', path));
    const compiler = await builder.build();
    if (start.input && !compiler.map_shadow(start.args.input, start.input)) throw new Error('Cannot provide Typst stdin');
    const world = compiler.snapshot(start.args.root, start.args.input, start.args.inputs);
    const diagnostics = world.compile(0, 2);
    if (diagnostics?.diagnostics?.length) emit('stderr', new TextEncoder().encode(diagnostics.diagnostics.join('\n') + '\n'));
    if (diagnostics?.hasError) { port.postMessage({ exitCode: 1 }); return; }
    if (start.args.action === 'compile') {
      const result = world.get_artifact(start.args.format === 'pdf' ? 1 : 0, 2);
      if (!(result?.result instanceof Uint8Array)) throw new Error('Typst did not produce a document');
      if (start.args.format === 'pdf') emit('output', result.result);
      else {
        await instantiate(start.renderer!, rendererImports(), initializeRenderer);
        const renderer = new TypstRenderer();
        const session = renderer.session_from_artifact(result.result, 'vector');
        const pages = session.pages_info;
        let width: number, height: number;
        try {
          if (pages.page_count !== 1) throw new Error('Image export requires a single-page document');
          const page = pages.page(0);
          try { width = page.width_pt; height = page.height_pt; }
          finally { page.free(); }
        } finally { pages.free(); }
        const pixelWidth = Math.ceil(width * 2), pixelHeight = Math.ceil(height * 2);
        // Bound the raster before allocating pixels. Linear memory also caps
        // SVG parsing, embedded images, filters and PNG encoder allocations.
        if (start.args.format === 'png' && (!Number.isSafeInteger(pixelWidth * pixelHeight)
          || pixelWidth <= 0 || pixelHeight <= 0 || pixelWidth * pixelHeight * 4 > start.memoryBytes)) {
          throw new Error('Typst raster memory limit exceeded');
        }
        let svg = renderer.svg_data(session, 7);
        if (start.args.format === 'svg') {
          // The web renderer rounds its viewport up and uses pixel dimensions.
          // Restore the native page size and point units without scaling content.
          for (const [name, value] of [['width', `${width}pt`], ['height', `${height}pt`], ['viewBox', `0 0 ${width} ${height}`]] as const) {
            const begin = svg.indexOf(` ${name}="`) + name.length + 3;
            const end = svg.indexOf('"', begin);
            svg = svg.slice(0, begin) + value + svg.slice(end);
          }
          if (svg.length > start.outputBytes) throw new Error('Typst output limit exceeded');
          emit('output', new TextEncoder().encode(svg));
        }
        else {
          await instantiate(start.raster!, rasterImports(), initializeRaster, '__wbg_instanceof_Uint8Array_2b3bbecd033d19f6');
          // The vector renderer rounds its viewport up to whole points. Keep
          // the native 2 px/pt scale and clip to ceil(page size * 2), instead
          // of rescaling that rounded viewport (which distorts the page).
          const canvas = `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelWidth}" height="${pixelHeight}"><g transform="scale(2)">${svg}</g></svg>`;
          const raster = new Rasterizer(canvas, JSON.stringify({ font: { loadSystemFonts: false } }));
          const image = raster.render();
          emit('output', image.asPng());
        }
      }
    } else {
      if (start.args.one && start.args.field !== undefined) {
        // Missing fields must not hide additional selected elements from --one.
        const count = JSON.parse(world.query(0, start.args.selector!, undefined)).length;
        if (count !== 1) throw new Error(`Expected exactly one query result, found ${count}`);
      }
      // Compact the engine's JSON without rounding Typst's 64-bit integers or
      // changing whitespace and escapes inside string values.
      let result = '', quoted = false, escaped = false;
      for (const char of world.query(0, start.args.selector!, start.args.field)) {
        if (!quoted && (char === ' ' || char === '\n' || char === '\r' || char === '\t')) continue;
        result += char;
        if (escaped) escaped = false;
        else if (quoted && char === '\\') escaped = true;
        else if (char === '"') quoted = !quoted;
      }
      if (start.args.one) {
        const values = JSON.parse(result);
        if (values.length !== 1) throw new Error(`Expected exactly one query result, found ${values.length}`);
        result = result.slice(1, -1);
      }
      emit('stdout', new TextEncoder().encode(result + '\n'));
    }
    port.postMessage({ exitCode: 0 });
  } catch (error) { port.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
  // Retiring the disposable worker frees every WASM instance, including Rust
  // objects whose borrows were interrupted and cannot safely call free().
  finally { port.close(); }
}
