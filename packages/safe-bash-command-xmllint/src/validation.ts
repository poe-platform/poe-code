import { loadWasm } from "#validation-wasm";
import createRuntime from "../dist/validation.glue.js";
import { FsError, readBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { parseStoredXml } from "safe-bash-xml-engine";
import { readXmlChunks, type XmlCommandRuntime } from "safe-bash-xml-engine/io";
import { XmlBudget, XmlQueryError, XmlQueryLimitError } from "safe-bash-xml-engine/limits";
import { readFuseFileStream } from "safe-bash-contracts/filesystem";

type NativeExports = {
  asyncify_get_state(): number;
  asyncify_start_unwind(address: number): void;
  asyncify_stop_unwind(): void;
  asyncify_start_rewind(address: number): void;
  asyncify_stop_rewind(): void;
};
type NativeRuntime = {
  _main(argc: number, argv: number): number;
  _malloc(bytes: number): number;
  HEAPU32: Uint32Array;
  HEAPU8: Uint8Array;
  stringToUTF8(text: string, address: number, bytes: number): void;
  lengthBytesUTF8(text: string): number;
  FS: {
    mkdirTree(path: string): void;
    writeFile(path: string, bytes: Uint8Array): void;
    lookupPath(path: string, options?: unknown): unknown;
  };
};

/** libxml2 only sees command-owned MEMFS files; every load goes through SafeFS. */
export async function validateXml(
  context: CommandContext,
  budget: XmlBudget,
  runtime: XmlCommandRuntime,
  schemas: readonly { flag: string; file: string }[],
  xinclude: boolean,
  file: string | undefined,
  expanded?: string,
  valid = false
): Promise<{ text: string; declaration: string | undefined; doctype?: string; prologNodes?: number; exitCode: number; release: () => void }> {
  const memory: (() => void)[] = [];
  const reserve = (size: number) => {
    const release = context.memoryBudget?.reserve(size);
    if (release) memory.push(release);
  };
  const release = () => { for (const free of memory.splice(0)) free(); };
  let completed = false;
  try {
    // Admit the fixed maximum before creating the WASM instance. MEMFS and
    // decoded/output buffers are charged separately as they grow.
    reserve(32 * 1024 * 1024);
    const files = new Map<string, Uint8Array>();
    let admittedDeclaration: string | undefined;
    async function read(file: string | undefined, xml: boolean): Promise<Uint8Array> {
      const source = file === undefined || file === "-" ? context.stdin
        : readFuseFileStream(context.fs, runtime.pathOf(context, file), { signal: context.signal, chunkSize: 16384 });
      const chunks: Uint8Array[] = [];
      let length = 0;
      for await (const chunk of readBytes(source, context.signal)) {
        budget.inputBytes += chunk.byteLength;
        context.inputBudget?.check(budget.inputBytes);
        if (budget.inputBytes > budget.limits.maxInputBytes) throw new XmlQueryLimitError("maxInputBytes");
        reserve(chunk.byteLength * 16 + 128);
        for (let offset = 0; offset < chunk.length; offset += 4096) await budget.tick(Math.min(4096, chunk.length - offset));
        chunks.push(chunk.slice());
        length += chunk.length;
      }
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
      if (xml) {
        // Decoding/parser admission shares the command's work budget, while
        // source bytes and the caller's input budget have already been charged.
        const inputBytes = budget.inputBytes;
        budget.inputBytes = 0;
        const { inputBudget: ignoredBudget, ...parserContext } = context;
        try {
          const root = await parseStoredXml(readXmlChunks({ ...parserContext, stdin: toByteSource(bytes) }, undefined, budget, runtime), context, budget);
          admittedDeclaration = root.declaration ?? '<?xml version="1.0"?>';
        } finally { budget.inputBytes = inputBytes; }
      }
      return bytes;
    }
    if (expanded !== undefined) {
      const root = await parseStoredXml((async function* () { yield expanded; })(), context, budget);
      admittedDeclaration = root.declaration ?? '<?xml version="1.0"?>';
    }
    const inputPath = runtime.pathOf(context, file === undefined || file === "-" ? "-" : file);
    files.set(inputPath, expanded === undefined ? await read(file, !valid) : new TextEncoder().encode(expanded));
    // Preserve the input document's declaration before admitting any schemas.
    // UTF-8 below is only the bridge transport, not the requested output encoding.
    const declaration = admittedDeclaration;
    const args = ["--nonet", "--encode", "UTF-8"];
    if (valid) args.push("--valid", "--noent");
    for (const schema of schemas) {
      const path = runtime.pathOf(context, schema.file);
      try {
        if (!files.has(path)) files.set(path, await read(schema.file, true));
      } catch (error) {
        if (error instanceof SyntaxError || error instanceof FsError)
          throw new XmlQueryError(`cannot compile ${schema.flag} schema ${schema.file}: ${error.message}`, 5);
        throw error;
      }
      args.push(schema.flag, path);
    }
    if (xinclude) args.push("--xinclude");
    args.push(inputPath);
    let exports: NativeExports;
    let running = false;
    let pending: Promise<void> | undefined;
    let stack = 0;
    const checked = new Set(files.keys());
    function suspend(operation: () => Promise<void> | void): void {
      if (!running) return;
      if (exports.asyncify_get_state() === 2) {
        exports.asyncify_stop_rewind();
        return;
      }
      const wait = operation();
      if (wait) {
        pending = wait;
        // Attach rejection immediately; the main loop awaits after unwinding.
        void wait.catch(() => {});
        exports.asyncify_start_unwind(stack);
      }
    }
    const output: number[] = [];
    const parts: string[] = [];
    const decoder = new TextDecoder();
    let diagnostics = "";
    let outputError: unknown;
    const addFile = (native: NativeRuntime, path: string, bytes: Uint8Array) => {
      const staged = "/data" + path;
      native.FS.mkdirTree(staged.slice(0, staged.lastIndexOf("/")));
      native.FS.writeFile(staged, bytes);
    };
    const native = await createRuntime({
      preRun: [(native: NativeRuntime) => { for (const [path, bytes] of files) addFile(native, path, bytes); }],
      noInitialRun: true,
      wasmMemory: new WebAssembly.Memory({ initial: 256, maximum: 512 }),
      instantiateWasm(imports: WebAssembly.Imports, receive: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) {
        const module = loadWasm();
        const instance = new WebAssembly.Instance(module, { ...imports, xml: { work: () => suspend(() => budget.tick()) } });
        exports = instance.exports as unknown as NativeExports;
        receive(instance, module);
        return instance.exports;
      },
      // Reading stdin is never delegated to an ambient browser or host terminal.
      stdin: () => null,
      stdout(byte: number) {
        // Emscripten translates device callback errors into EIO. Retain the
        // caller's original memory-budget error for the outer command.
        try {
          if (output.length === 0) reserve(16384 * 8);
          output.push(byte);
          if (output.length === 16384) {
            parts.push(decoder.decode(Uint8Array.from(output), { stream: true }));
            output.length = 0;
          }
        } catch (error) { outputError = error; throw error; }
      },
      print: () => {},
      printErr(line: string) {
        reserve(line.length * 2 + 2);
        diagnostics += line + "\n";
      },
      onAbort: () => { throw new XmlQueryError("XML validation memory limit exceeded", 5); },
    }) as NativeRuntime;
    const lookup = native.FS.lookupPath;
    native.FS.lookupPath = (path, options) => {
      if (!running) return lookup(path, options);
      const absolute = runtime.pathOf({ cwd: "/" }, path);
      suspend(() => {
        if (checked.has(absolute)) return;
        checked.add(absolute);
        return (async () => {
          let bytes: Uint8Array;
          try { bytes = await read(absolute, false); }
          catch (error) {
            if (error instanceof FsError && ["ENOENT", "ENOTDIR", "EACCES", "EISDIR"].includes(error.code)) return;
            throw error;
          }
          running = false;
          try { addFile(native, absolute, bytes); }
          finally { running = true; }
        })();
      });
      return lookup("/data" + absolute, options);
    };
    const argv = ["xmllint", ...args];
    const pointers = native._malloc((argv.length + 1) * 4);
    if (!pointers) throw new XmlQueryError("XML validation memory limit exceeded", 5);
    for (const [index, value] of argv.entries()) {
      const size = native.lengthBytesUTF8(value) + 1;
      const pointer = native._malloc(size);
      if (!pointer) throw new XmlQueryError("XML validation memory limit exceeded", 5);
      native.stringToUTF8(value, pointer, size);
      native.HEAPU32[(pointers >>> 2) + index] = pointer;
    }
    native.HEAPU32[(pointers >>> 2) + argv.length] = 0;
    stack = native._malloc(1024 * 1024 + 8);
    if (!stack) throw new XmlQueryError("XML validation memory limit exceeded", 5);
    native.HEAPU32[stack >>> 2] = stack + 8;
    native.HEAPU32[(stack + 4) >>> 2] = stack + 8 + 1024 * 1024;
    running = true;
    let exitCode: number;
    for (;;) {
      context.signal.throwIfAborted();
      try { exitCode = native._main(argv.length, pointers); }
      catch (error) {
        if (error instanceof WebAssembly.RuntimeError) throw new XmlQueryError(`XML validation memory or stack limit exceeded: ${error.message}`, 5);
        throw error;
      }
      if (outputError !== undefined) throw outputError;
      if (exports!.asyncify_get_state() !== 1) break;
      exports!.asyncify_stop_unwind();
      await pending;
      pending = undefined;
      context.signal.throwIfAborted();
      exports!.asyncify_start_rewind(stack);
    }
    parts.push(decoder.decode(Uint8Array.from(output)));
    const text = parts.join("");
    budget.inputEncoding = "UTF-8";
    if (diagnostics) await runtime.writeDiagnostic(context.stderr, diagnostics, context.signal);
    if (exitCode !== 0 && exitCode !== 3) throw new XmlQueryError("XML validation failed", exitCode);
    if (!text) throw new XmlQueryError("XML validation produced no document", exitCode || 1);
    const document = valid ? withoutDoctype(text) : { text };
    completed = true;
    return { ...document, declaration, exitCode, release };
  } finally { if (!completed) release(); }
}

// libxml2 has already parsed and validated this serialization. Keep its DTD for
// output, but feed only the document to the strict, quota-aware XML parser.
function withoutDoctype(text: string): { text: string; doctype?: string; prologNodes?: number } {
  let at = 0, prologNodes = 0;
  while (at < text.length) {
    while (" \t\r\n".includes(text[at] ?? "\0")) at++;
    if (text.startsWith("<!--", at) || text.startsWith("<?", at)) {
      const close = text.startsWith("<!--", at) ? "-->" : "?>";
      if (!text.startsWith("<?xml ", at)) prologNodes++;
      const end = text.indexOf(close, at + 2);
      if (end < 0) break;
      at = end + close.length;
    } else break;
  }
  if (!text.startsWith("<!DOCTYPE ", at)) return { text };
  const start = at;
  let quote = "", subset = 0;
  for (; at < text.length; at++) {
    const c = text[at]!;
    if (quote) { if (c === quote) quote = ""; }
    else if (text.startsWith("<!--", at)) { at = text.indexOf("-->", at + 4) + 2; }
    else if (text.startsWith("<?", at)) { at = text.indexOf("?>", at + 2) + 1; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === "[") subset++;
    else if (c === "]") subset--;
    else if (c === ">" && subset === 0) return {
      text: text.slice(0, start) + text.slice(at + 1), doctype: text.slice(start, at + 1), prologNodes
    };
  }
  throw new SyntaxError("Invalid XML: unterminated DOCTYPE");
}
