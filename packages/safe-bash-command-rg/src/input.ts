import { BytePath, readFuseFileStream } from "@poe-code/safe-fs/core";
import { assertCommandRequirements } from "safe-bash-contracts";
import { searchRequirements } from "safe-bash-io-engine/commands/search/requirements";
import { pathBytes } from "./paths.js";
import { concatBytes } from "safe-bash-byte-engine";
import { createCommandArguments, shellValueFromBytes, readBytes, toByteSource, type ByteSource, type CommandContext } from "safe-bash-contracts";
import type { RegexSession } from "safe-bash-regex-engine/execution/portable";
import { Glob } from "./glob.js";
import { SearchError, type Arguments } from "./options.js";
import type { Limits } from "./shared.js";

export async function* fileInput(context: CommandContext, path: string, limits: Limits): AsyncGenerator<Uint8Array> {
  assertCommandRequirements(context, searchRequirements, ["file"]);
  let stream: ReturnType<typeof readFuseFileStream> | undefined = readFuseFileStream(context.fs, new BytePath(pathBytes(path)), { signal: context.signal });
  const cleanup = async () => { await stream?.return(undefined); };
  const register = (context as CommandContext & { registerScopeCleanup?: (cleanup: () => Promise<void>) => () => void }).registerScopeCleanup;
  const unregister = register?.call(context, cleanup);
  if (!register) context.registerCleanup?.(cleanup);
  let bytes = 0;
  try {
    for await (const chunk of readBytes(stream, context.signal)) {
      const pending = limits.tick();
      if (pending) await pending;
      bytes += chunk.length;
      context.inputBudget?.check(bytes);
      if (bytes > limits.maxFileBytes) throw new SearchError("input file byte limit exceeded (maxBytes)");
      yield chunk;
    }
  } finally {
    // An aborted read can still be closing asynchronously.
    if (!context.signal.aborted) {
      stream = undefined;
      unregister?.();
    }
  }
}

export async function* decodeInput(source: ByteSource, encoding: string, limits: Limits): AsyncGenerator<Uint8Array> {
  let prefix = new Uint8Array(0);
  let started = encoding === "none";
  let decoder: TextDecoder | undefined;
  const encoder = new TextEncoder();
  let bytesRead = 0;
  let bytesDecoded = 0;
  for await (let chunk of readBytes(source, limits.signal)) {
    const pending = limits.tick();
    if (pending) await pending;
    bytesRead += chunk.length;
    if (bytesRead > limits.maxFileBytes) throw new SearchError("input file byte limit exceeded (maxBytes)");
    if (!started) {
      if (prefix.length) chunk = concatBytes([prefix, chunk]);
      if (!chunk.length) continue;
      const incompleteBom = (chunk[0] === 255 || chunk[0] === 254) && chunk.length < 2
        || chunk[0] === 239 && (chunk.length === 1 || chunk[1] === 187 && chunk.length < 3);
      if (incompleteBom) { prefix = chunk.slice(); continue; }
      if (chunk[0] === 255 && chunk[1] === 254) { encoding = "utf-16le"; chunk = chunk.subarray(2); }
      else if (chunk[0] === 254 && chunk[1] === 255) { encoding = "utf-16be"; chunk = chunk.subarray(2); }
      else if (chunk[0] === 239 && chunk[1] === 187 && chunk[2] === 191) chunk = chunk.subarray(3);
      if (encoding !== "auto") decoder = new TextDecoder(encoding, { ignoreBOM: true });
      prefix = new Uint8Array(0);
      started = true;
    }
    if (!decoder) {
      bytesDecoded += chunk.length;
      if (chunk.length) yield chunk;
      continue;
    }
    // Bound the transient decoder strings even if a source yields a large chunk.
    for (let offset = 0; offset < chunk.length; offset += 16 * 1024) {
      const pending = limits.tick();
      if (pending) await pending;
      const part = chunk.subarray(offset, offset + 16 * 1024);
      const output = encoder.encode(decoder.decode(part, { stream: true }));
      bytesDecoded += output.length;
      if (bytesDecoded > limits.maxFileBytes) throw new SearchError("decoded file byte limit exceeded");
      if (output.length) yield output;
    }
  }
  if (!started) {
    if (encoding !== "auto") decoder = new TextDecoder(encoding, { ignoreBOM: true });
  }
  const tail = decoder ? encoder.encode(decoder.decode(prefix)) : prefix;
  if (bytesDecoded + tail.length > limits.maxFileBytes) throw new SearchError("decoded file byte limit exceeded");
  if (tail.length) yield tail;
}

// Match ripgrep's filename-based decompressor selection; each command is
// resolved by the caller's virtual shell, never by the host operating system.
const decompressors: Readonly<Record<string, string>> = {
  gz: "gzip", tgz: "gzip", bz2: "bzip2", tbz2: "bzip2", xz: "xz", txz: "xz",
  lz4: "lz4", lzma: "xz", br: "brotli", zst: "zstd", zstd: "zstd", Z: "uncompress",
};

export async function transformInput(source: ByteSource, path: string, context: CommandContext, args: Arguments, limits: Limits, session: RegexSession): Promise<ByteSource> {
  if (path === "-") return source;
  let command = args.pre;
  if (command && args.preGlobs.length) {
    let selected = args.preGlobs.every(glob => glob.startsWith("!"));
    const candidate = path.startsWith(`${context.cwd}/`) ? path.slice(context.cwd.length + 1) : path.startsWith("/") ? path.slice(1) : path;
    for (const pattern of args.preGlobs) {
      const negative = pattern.startsWith("!");
      if (await new Glob(negative ? pattern.slice(1) : pattern).matches(candidate, false, session)) selected = !negative;
    }
    if (!selected) command = "";
  }
  const pre = command.length > 0;
  if (!args.pre && args.searchZip) {
    const extension = path.slice(path.lastIndexOf(".") + 1);
    command = Object.hasOwn(decompressors, extension) ? decompressors[extension]! : "";
  }
  if (!command) return source;
  if (!context.invoke) throw new SearchError("input transformation requires virtual command invocation");
  const chunks: Uint8Array[] = [];
  let length = 0;
  const invocationArgs = createCommandArguments(pre ? [shellValueFromBytes(pathBytes(path))] : command === "uncompress" ? ["-c"] : ["-d", "-c"]);
  const result = await context.invoke(command, invocationArgs.args, {
    argumentValues: invocationArgs,
    stdin: source, stdinIsDefault: false, signal: limits.signal, cwd: context.cwd, env: context.env,
    stdout: { async write(chunk) {
      limits.signal.throwIfAborted();
      length += chunk.length;
      if (length > limits.maxFileBytes) throw new SearchError("transformed file byte limit exceeded");
      chunks.push(chunk.slice());
    } },
    stderr: args.messages ? context.stderr : { async write() {} },
  });
  limits.signal.throwIfAborted();
  if (result.exitCode !== 0) throw new SearchError(`${command}: input transformation exited with status ${result.exitCode}`);
  return toByteSource(concatBytes(chunks));
}
