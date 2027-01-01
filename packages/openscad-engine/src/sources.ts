import { ScadSyntaxError, type SourceLocation, type Statement } from "./ast.js";
import { parseScad, type ParseOptions } from "./parser.js";
import { resolvePath, readFileWithSignal } from "./files.js";

export interface SourceOptions extends ParseOptions {
  readFile?: (filename: string) => Promise<Uint8Array>;
  libraryPaths?: readonly string[];
  maxFiles?: number;
  maxIncludeDepth?: number;
}

export interface LoadedSources {
  statements: Statement[];
  imports: Map<Statement, Statement[]>;
  fonts: Map<string, Uint8Array>;
  readFile: (filename: string, location: SourceLocation) => Promise<Uint8Array | undefined>;
}

/** OpenSCAD also treats a standalone legacy Latin-1 NBSP byte as whitespace. */
export function decodeScadSource(bytes: Uint8Array): string {
  let copy: Uint8Array | undefined;
  let trailing = 0;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    if (trailing > 0 && byte >= 0x80 && byte < 0xc0) { trailing--; continue; }
    trailing = byte >= 0xc2 && byte <= 0xdf ? 1 : byte >= 0xe0 && byte <= 0xef ? 2 : byte >= 0xf0 && byte <= 0xf4 ? 3 : 0;
    if (byte === 0xa0) { copy ??= bytes.slice(); copy[i] = 0x20; }
  }
  return new TextDecoder().decode(copy ?? bytes);
}

export async function loadSources(source: string, options: SourceOptions): Promise<LoadedSources> {
  const imports = new Map<Statement, Statement[]>();
  const fonts = new Map<string, Uint8Array>();
  const cache = new Map<string, Statement[]>();
  const files = new Map<string, Uint8Array>();
  const filename = options.filename ?? "<input>";
  let totalBytes = new TextEncoder().encode(source).byteLength;
  const maxBytes = options.maxSourceBytes ?? 16 * 1024 * 1024;
  const maxFiles = options.maxFiles ?? 1024;
  const maxDepth = options.maxIncludeDepth ?? 64;
  for (const [name, value] of [["maxFiles", maxFiles], ["maxIncludeDepth", maxDepth]] as const)
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be a nonnegative safe integer`);
  const statements = parseScad(source, options);
  cache.set(filename, statements);

  async function readFile(path: string, location: SourceLocation): Promise<Uint8Array | undefined> {
    if (files.has(path)) return files.get(path);
    if (!options.readFile) return undefined;
    if (files.size + 1 >= maxFiles) throw new ScadSyntaxError("source file limit exceeded", location);
    let bytes: Uint8Array;
    try { bytes = await readFileWithSignal(options.readFile, path, options.signal); }
    catch (error) {
      options.signal?.throwIfAborted();
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
    options.signal?.throwIfAborted();
    totalBytes += bytes.byteLength;
    if (totalBytes > maxBytes) throw new ScadSyntaxError("source byte limit exceeded", location);
    files.set(path, bytes);
    return bytes;
  }

  async function visit(statements: readonly Statement[], stack: readonly string[]): Promise<void> {
    for (const statement of statements) {
      options.signal?.throwIfAborted();
      if (statement.kind === "include" || statement.kind === "use") {
        if (stack.length > maxDepth) throw new ScadSyntaxError("include depth limit exceeded", statement.location);
        const from = statement.location.file;
        const slash = from.lastIndexOf("/");
        const directory = slash < 0 ? "." : from.slice(0, slash) || "/";
        const candidates = [...new Set([resolvePath(directory, statement.path), ...(options.libraryPaths ?? []).map(path => resolvePath(path, statement.path))])];
        let found = false;
        for (const path of candidates) {
          if (statement.kind === "use" && fonts.has(path)) { found = true; break; }
          let document = cache.get(path);
          if (!document && options.readFile) {
            const bytes = await readFile(path, statement.location);
            if (!bytes) continue;
            if (statement.kind === "use" && [".ttf", ".otf"].some(extension => path.toLowerCase().endsWith(extension))) {
              fonts.set(path, bytes); found = true; break;
            }
            document = parseScad(decodeScadSource(bytes), { ...options, filename: path });
            cache.set(path, document);
            await visit(document, [...stack, path]);
          }
          if (document) { imports.set(statement, document); found = true; break; }
        }
        if (!found) options.onDiagnostic?.({ severity: "warning", message: `Can't open ${statement.kind} file '${statement.path}'`, location: statement.location });
      } else if (statement.kind === "block") await visit(statement.statements, stack);
      else if (statement.kind === "module") await visit([statement.body], stack);
      else if (statement.kind === "call") await visit(statement.children, stack);
      else if (statement.kind === "if") await visit(statement.otherwise ? [statement.then, statement.otherwise] : [statement.then], stack);
    }
  }
  await visit(statements, [filename]);
  return { statements, imports, fonts, readFile };
}
