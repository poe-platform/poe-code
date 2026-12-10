export const NODE_HELP_TEXT = "Usage: node [--check | -e SOURCE | -p EXPRESSION] [FILE | -] [ARG...]\nExecutes with the injected SafeJS interpreter; no native Node.js process.\nSupports --check/-c (inject parseSourceModule), --eval, --print, and --enable-source-maps.\nUse --input-type=module or --input-type=commonjs and -- before operands.\nNo source operand reads stdin. Files and inline source leave stdin for guest data.\nUse async imports from fs or require(\"node:fs/promises\").\nUse fs.readFileSync(path, encoding) for synchronous guest text reads.\nImport or require path or node:path for virtual POSIX path helpers.\nUse --require/-r to preload virtual .cjs, .js or .json modules.\nRequire explicit virtual module paths; native modules and package search are not supported.\n";
import { createHasher, hmac as rustHmac } from "safe-bash-checksum-engine";
import { byteLength, decodeBytes, encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { dirname, resolvePath } from "safe-bash-contracts/path";
import type { CommandDefinition } from "safe-bash-contracts/command";
import type { VirtualShellPlugin } from "safe-bash-contracts/plugin";
import { onlyKeys, record } from "../../integrations/safejs/values.js";
import { nodeInvocation } from "./options.js";
import { bufferBindings, bufferSource } from "./buffer.js";
import { timerBindings, timerSource } from "./timers.js";
import { nodeRequireSource } from "./preload.js";
import { SafeJsCommandLimitError } from "../safejs/types.js";
import { nodeSourceLocation } from "./source-maps.js";
import { nodeReadFile } from "./filesystem.js";
import { createNodePathModule } from "./path.js";
import { createSafeJsCommands } from "../safejs/runtime.js";
import { commandLimits } from "../safejs/options.js";
import type { SafeJsHostFunction, SafeJsModule } from "../safejs/types.js";
import type { NodeSafeJsCommandOptions } from "./types.js";
import { nodeEnvironment } from "./environment.js";
import { defaultNodeCommand } from "./default-runtime.js";
import { createNodeCommand as createEmbeddedNodeCommand, type NodeCommandsOptions as EmbeddedNodeOptions } from "../../index.js";
import { removeFusePath } from "@poe-code/safe-fs/runtime-core";

export type SafeJsNodeCommandsOptions<Budget = unknown> = (NodeSafeJsCommandOptions<Budget> | EmbeddedNodeOptions) & { readonly replace?: boolean };
export type { NodeLibrary } from "../../index.js";

export function createSafeJsNodeCommands<Budget = unknown>(options?: SafeJsNodeCommandsOptions<Budget>): readonly CommandDefinition[] {
  if (options === undefined) return Object.freeze([defaultNodeCommand]);
  const settings = record(options, "node options");
  onlyKeys(settings, ["runtime", "limits", "libraries", "replace"]);
  if (Object.hasOwn(settings, "replace") && typeof settings.replace !== "boolean") throw new TypeError("node replace must be boolean");
  delete settings.replace;
  return Object.freeze([createSafeJsNodeCommand(settings as unknown as NodeSafeJsCommandOptions<Budget>)]);
}

export function safeJsNodeCommands<Budget = unknown>(options?: SafeJsNodeCommandsOptions<Budget>): VirtualShellPlugin {
  const definitions = createSafeJsNodeCommands(options);
  const replace = options?.replace ?? false;
  return { name: "node-commands", setup(host) {
    if (!replace && host.commands.has("node")) throw new Error("Command already registered: node");
    for (const definition of definitions) host.commands.register(definition, { replace });
  } };
}


export function createSafeJsNodeCommand<Budget = unknown>(selectedOptions?: NodeSafeJsCommandOptions<Budget> | EmbeddedNodeOptions): CommandDefinition {
  if (selectedOptions === undefined) return defaultNodeCommand;
  const settings = record(selectedOptions, "node options");
  if (!Object.hasOwn(settings, "runtime")) {
    onlyKeys(settings, ["limits", "libraries"]);
    return createEmbeddedNodeCommand(settings as EmbeddedNodeOptions);
  }
  onlyKeys(settings, ["runtime", "limits"]);
  if (settings.runtime === undefined || settings.runtime === null) throw new TypeError("node requires an injected SafeJS runtime");
  const options = settings as unknown as NodeSafeJsCommandOptions<Budget>;
  const limits = commandLimits(options.limits);
  const suppliedMetadata = options.runtime.node;
  const metadata = suppliedMetadata ? { ...(suppliedMetadata.version !== undefined ? { version: suppliedMetadata.version } : {}), options: Object.freeze({ ...suppliedMetadata.options }) } : undefined;
  if (metadata?.version !== undefined && (typeof metadata.version !== "string" || !metadata.version || metadata.version.includes("\n") || metadata.version.includes("\0"))) throw new TypeError("Invalid runtime.node.version");
  for (const [flag, kind] of Object.entries(metadata?.options ?? {})) {
    if (!flag.startsWith("--") || flag.length < 3 || ![...flag.slice(2)].every(char => "abcdefghijklmnopqrstuvwxyz0123456789-".includes(char)) || (kind !== "boolean" && kind !== "value")) throw new TypeError("Invalid runtime.node.options");
  }
  const definitions = createSafeJsCommands(options, {
    name: "node",
    description: "Execute JavaScript with an injected SafeJS runtime and virtual I/O",
    help: NODE_HELP_TEXT,
    invocation: args => nodeInvocation(args, metadata),
    transformSource(source, selected) {
      if (source.startsWith("#!")) {
        const newline = source.indexOf("\n");
        source = newline < 0 ? "" : source.slice(newline);
      }
      if (selected.inputType !== "commonjs") return source;
      const filename = selected.source === undefined ? "[stdin]" : "[eval]";
      const body = selected.print ? `console.log((\n${source}\n));` : source;
      return `
const __safeBashCommonJs = { exports: {} };
(function(exports, require, module, __filename, __dirname) {
${selected.check ? body : `eval(${JSON.stringify(body)});`}
}).call(globalThis, __safeBashCommonJs.exports, require, __safeBashCommonJs, ${JSON.stringify(filename)}, ".");
`;
    },
    async prepare(source, selected, modules, lifecycle) {
      const command = modules.command!;
      let remainingSourceBytes = limits.maxSourceBytes - lifecycle.sourceBytes;
      const env = await nodeEnvironment(selected.envFiles ?? [], command.env as Record<string, string>, command.cwd as string, async (path, maxBytes) => {
        const value = await lifecycle.readSource(path, maxBytes);
        remainingSourceBytes -= byteLength(value);
        return value;
      }, lifecycle.signal, remainingSourceBytes);
      const directory = selected.inputType === "module" || selected.source === undefined && selected.file.endsWith(".mjs")
        ? undefined : selected.source !== undefined || selected.file === "-" ? "." : dirname(selected.file);
      const stdio = modules.stdio!;
      const fs = modules.fs!;
      const pending = new Set<Promise<void>>();
      const nodeVersion = metadata?.version ?? "v22.0.0";
      const bareNodeVersion = nodeVersion.startsWith("v") ? nodeVersion.slice(1) : nodeVersion;
      const processModule = {
        argv: ["/virtual/bin/node", ...(selected.source === undefined ? [selected.file] : []), ...selected.args],
        argv0: "node",
        execPath: "/virtual/bin/node",
        execArgv: selected.nodeOptions ?? [],
        version: nodeVersion,
        versions: { node: bareNodeVersion },
        platform: "linux",
        arch: "x64",
        pid: 1,
        ppid: 0,
        env,
        cwd: options.runtime.declareHostOperation(() => command.cwd, "read-side-effect"),
        exitCode: 0,
        stdin: { readText: stdio.readText, readBytes: stdio.readBytes },
        stdout: { write: stdio.write },
        stderr: { write: stdio.error },
      };
      const nodeFs = {
        ...fs,
        promises: fs,
        ...Object.fromEntries(["readFile", "writeFile", "appendFile", "mkdir", "readdir", "stat", "lstat", "rm", "rename", "copyFile"].filter(name => typeof fs[name] === "function").map(name => [
          name + "Sync", options.runtime.declareHostOperation((fs[name] as SafeJsHostFunction).bind(undefined), "read-side-effect", { awaitResult: true }),
        ])),
        existsSync: options.runtime.declareHostOperation(async (path: unknown) => {
          try { await (fs.stat as SafeJsHostFunction)(path); return true; }
          catch { lifecycle.signal.throwIfAborted(); return false; }
        }, "read-side-effect", { awaitResult: true }),
        unlinkSync: options.runtime.declareHostOperation(async (path: unknown) => {
          if (typeof path !== "string") throw new TypeError("path must be a string");
          lifecycle.signal.throwIfAborted();
          await removeFusePath(lifecycle.fs, resolvePath(command.cwd as string, path), { signal: lifecycle.signal });
        }, "read-side-effect", { awaitResult: true }),
        ...(typeof fs.readFile === "function" ? {
          readFile: nodeReadFile(options, fs, lifecycle.signal, lifecycle.fail, pending),
        } : {}),
      };
      modules.fs = { ...nodeFs, default: nodeFs };
      const path = createNodePathModule(options.runtime, command.cwd as string);
      const osModule: SafeJsModule = {
        EOL: "\n",
        devNull: "/dev/null",
        platform: options.runtime.declareHostOperation(() => "linux", "read-side-effect"),
        arch: options.runtime.declareHostOperation(() => "x64", "read-side-effect"),
        type: options.runtime.declareHostOperation(() => "Linux", "read-side-effect"),
        release: options.runtime.declareHostOperation(() => "6.1.0", "read-side-effect"),
        hostname: options.runtime.declareHostOperation(() => "localhost", "read-side-effect"),
        endianness: options.runtime.declareHostOperation(() => "LE", "read-side-effect"),
        tmpdir: options.runtime.declareHostOperation(() => (env as Record<string, string>).TMPDIR || "/tmp", "read-side-effect"),
        homedir: options.runtime.declareHostOperation(() => (env as Record<string, string>).HOME || "/home/user", "read-side-effect"),
        cpus: options.runtime.declareHostOperation(() => [{ model: "Virtual CPU", speed: 2400, times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } }], "read-side-effect"),
      };
      const toHostBytes = (data: unknown, encoding?: unknown): Uint8Array => {
        if (typeof data === "string") return encodeBytes(data, typeof encoding === "string" ? encoding as BufferEncoding : "utf8");
        if (data instanceof Uint8Array) return data;
        if (Array.isArray(data)) return Uint8Array.from(data as number[]);
        if (data && typeof data === "object" && "data" in data && Array.isArray((data as { data: number[] }).data)) return Uint8Array.from((data as { data: number[] }).data);
        throw new TypeError("crypto input must be a string or byte array");
      };
      const selectHash = (algorithm: unknown) => {
        const alg = typeof algorithm === "string" ? algorithm.toLowerCase().replace("-", "") : "";
        if (alg === "md5" || alg === "sha1" || alg === "sha256" || alg === "sha384" || alg === "sha512") return alg;
        throw new TypeError(`Unsupported hash algorithm: ${String(algorithm)}`);
      };
      const formatDigest = (digestBytes: Uint8Array, encoding?: unknown): string | number[] => {
        if (encoding === "hex") return decodeBytes(digestBytes, "hex");
        if (encoding === "base64") return decodeBytes(digestBytes, "base64");
        if (encoding === "base64url") return decodeBytes(digestBytes, "base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
        return Array.from(digestBytes);
      };
      const concatChunks = (chunks: readonly Uint8Array[]): Uint8Array => {
        const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
        return out;
      };
      const cryptoModule: SafeJsModule = {
        randomUUID: options.runtime.declareHostOperation(() => globalThis.crypto.randomUUID(), "read-side-effect"),
        randomBytes: options.runtime.declareHostOperation((size: unknown) => {
          if (typeof size !== "number" || !Number.isInteger(size) || size < 0 || size > 65536) throw new RangeError("Invalid randomBytes size");
          const bytes = globalThis.crypto.getRandomValues(new Uint8Array(size));
          return { type: "Buffer", data: Array.from(bytes), hex: decodeBytes(bytes, "hex"), base64: decodeBytes(bytes, "base64") };
        }, "read-side-effect"),
        createHash: options.runtime.declareHostOperation((algorithm: unknown) => {
          const hashFn = createHasher(selectHash(algorithm));
          const chunks: Uint8Array[] = [];
          const hasher: SafeJsModule = {
            update: options.runtime.declareHostOperation((data: unknown, encoding?: unknown) => {
              chunks.push(toHostBytes(data, encoding));
              return hasher;
            }, "read-side-effect"),
            digest: options.runtime.declareHostOperation((encoding?: unknown) => formatDigest(hashFn(concatChunks(chunks)), encoding), "read-side-effect"),
          };
          return hasher;
        }, "read-side-effect"),
        createHmac: options.runtime.declareHostOperation((algorithm: unknown, key: unknown) => {
          const name = selectHash(algorithm);
          const keyBytes = toHostBytes(key);
          const chunks: Uint8Array[] = [];
          const hmac: SafeJsModule = {
            update: options.runtime.declareHostOperation((data: unknown, encoding?: unknown) => {
              chunks.push(toHostBytes(data, encoding));
              return hmac;
            }, "read-side-effect"),
            digest: options.runtime.declareHostOperation((encoding?: unknown) => formatDigest(rustHmac(name, keyBytes, concatChunks(chunks)), encoding), "read-side-effect"),
          };
          return hmac;
        }, "read-side-effect"),
      };
      const formatValue = (v: unknown): string => typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
      const utilModule: SafeJsModule = {
        format: options.runtime.declareHostOperation((fmt: unknown, ...args: unknown[]) => {
          if (typeof fmt !== "string") return [fmt, ...args].map(formatValue).join(" ");
          let i = 0;
          let out = fmt.replace(/%[sdifjoO%]/gu, token => {
            if (token === "%%") return "%";
            if (i >= args.length) return token;
            const val = args[i++];
            if (token === "%s") return String(val);
            if (token === "%d" || token === "%i") return String(Math.trunc(Number(val)));
            if (token === "%f") return String(Number(val));
            return formatValue(val);
          });
          while (i < args.length) out += " " + formatValue(args[i++]);
          return out;
        }, "read-side-effect"),
        inspect: options.runtime.declareHostOperation((val: unknown) => formatValue(val), "read-side-effect"),
      };
      const urlModule: SafeJsModule = {
        fileURLToPath: options.runtime.declareHostOperation((u: unknown) => {
          const href = typeof u === "string" ? u : (u as { href: string }).href;
          if (!href.startsWith("file://")) throw new TypeError("The URL must be of scheme file");
          const raw = href.slice(7);
          return decodeURIComponent(raw.startsWith("localhost/") ? raw.slice(9) : raw);
        }, "read-side-effect"),
        pathToFileURL: options.runtime.declareHostOperation((p: unknown) => ({ href: "file://" + encodeURI(resolvePath(command.cwd as string, String(p))) }), "read-side-effect"),
      };
      const deepEq = (a: unknown, b: unknown): boolean => {
        if (Object.is(a, b)) return true;
        if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
        if (Array.isArray(a) !== Array.isArray(b)) return false;
        const ka = Object.keys(a as Record<string, unknown>);
        const kb = Object.keys(b as Record<string, unknown>);
        return ka.length === kb.length && ka.every(k => Object.hasOwn(b as object, k) && deepEq((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
      };
      const assertFail = (m?: unknown): never => {
        throw Object.assign(new Error(typeof m === "string" && m ? m : "Assertion failed"), { name: "AssertionError", code: "ERR_ASSERTION" });
      };
      const assertModule: SafeJsModule = {
        ok: options.runtime.declareHostOperation((v: unknown, m?: unknown) => { if (!v) assertFail(m); }, "read-side-effect"),
        equal: options.runtime.declareHostOperation((a: unknown, b: unknown, m?: unknown) => { if (a != b) assertFail(m); }, "read-side-effect"),
        strictEqual: options.runtime.declareHostOperation((a: unknown, b: unknown, m?: unknown) => { if (!Object.is(a, b)) assertFail(m); }, "read-side-effect"),
        notEqual: options.runtime.declareHostOperation((a: unknown, b: unknown, m?: unknown) => { if (a == b) assertFail(m); }, "read-side-effect"),
        notStrictEqual: options.runtime.declareHostOperation((a: unknown, b: unknown, m?: unknown) => { if (Object.is(a, b)) assertFail(m); }, "read-side-effect"),
        deepEqual: options.runtime.declareHostOperation((a: unknown, b: unknown, m?: unknown) => { if (!deepEq(a, b)) assertFail(m); }, "read-side-effect"),
        deepStrictEqual: options.runtime.declareHostOperation((a: unknown, b: unknown, m?: unknown) => { if (!deepEq(a, b)) assertFail(m); }, "read-side-effect"),
        fail: options.runtime.declareHostOperation((m?: unknown) => { assertFail(m); }, "read-side-effect"),
      };
      const requiredModules = new Map<string, SafeJsModule>([
        ["fs", nodeFs], ["node:fs", nodeFs],
        ["fs/promises", fs], ["node:fs/promises", fs],
        ["path", path], ["node:path", path],
        ["process", processModule], ["node:process", processModule],
        ["os", osModule], ["node:os", osModule],
        ["crypto", cryptoModule], ["node:crypto", cryptoModule],
        ["util", utilModule], ["node:util", utilModule],
        ["url", urlModule], ["node:url", urlModule],
        ["assert", assertModule], ["node:assert", assertModule],
        ["assert/strict", assertModule], ["node:assert/strict", assertModule],
      ]);
      for (const [name, module] of requiredModules) modules[name] = { ...module, default: module };
      const prefix = bufferSource + timerSource + (directory === undefined ? "" : "let __dirname = __safeBashDirectory;\n") + nodeRequireSource;
      const printing = selected.print && selected.inputType !== "commonjs";
      const sourceLocation = selected.sourceMaps
        ? await nodeSourceLocation(source, selected.file, command.cwd as string, prefix + (printing ? "console.log((\n" : ""), lifecycle.readSource, lifecycle.signal,
          limits) : undefined;
      return {
        ...(sourceLocation ? { sourceLocation } : {}),
        importSpecifiers: [...requiredModules.keys()],
        source: prefix + (printing ? `console.log((\n${source}\n));` : source) + "\n;await __safeBashTimers.drain(); __safeBashSetExitCode(process.exitCode);",
        bindings: {
          ...(directory === undefined ? {} : { __safeBashDirectory: directory }),
          __safeBashBuffer: bufferBindings(options),
          __safeBashTimers: timerBindings(options, lifecycle.signal, lifecycle.fail, pending),
          process: processModule, __safeBashSetExitCode: command.setExitCode,
          __safeBashPreloads: selected.preloads ?? [],
          __safeBashCwd: command.cwd,
          __safeBashEntryDirectory: selected.source === undefined && selected.file !== "-" ? dirname(selected.file) : command.cwd,
          __safeBashModuleRead: options.runtime.declareHostOperation(async (path: unknown) => {
            if (typeof path !== "string") throw new TypeError("module path must be a string");
            const value = await lifecycle.readSource(path, remainingSourceBytes);
            remainingSourceBytes -= byteLength(value);
            if (remainingSourceBytes < 0) {
              const error = new SafeJsCommandLimitError("maxSourceBytes");
              lifecycle.fail(error);
              throw error;
            }
            return value;
          }, "read-side-effect", { awaitResult: true }),
          __safeBashModulePath: options.runtime.declareHostOperation((base: unknown, name: unknown) => {
            if (typeof name !== "string" || typeof base !== "string") throw new TypeError("module name must be a string");
            if (!(name.startsWith("./") || name.startsWith("../") || name.startsWith("/"))) return null;
            if (name.includes("\0") || !(name.endsWith(".json") || name.endsWith(".js") || name.endsWith(".cjs"))) {
              throw new TypeError("Unsupported node module; use an explicit .cjs, .js or .json path");
            }
            return resolvePath(base, name);
          }, "read-side-effect"),
          __safeBashModules: Object.fromEntries(requiredModules),
        },
      };
    },
  });
  return Object.freeze(definitions[0]!);
}
