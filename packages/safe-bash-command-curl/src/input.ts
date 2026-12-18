import { readFuseFileStream, statFusePath } from "safe-bash-contracts/filesystem";
import { writeBytes, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { byteLength,decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { pathOf } from "safe-bash-io-engine/internal";
import { flags,longValues,parseArguments,values,type CurlArguments } from "./args.js";
import { collectNetworkBytes as collectBytes } from "safe-bash-network-engine/shared";
import { CurlError,type NetworkLimits } from "safe-bash-network-engine/types";

function whitespace(character: string): boolean {
  return " \t\r\n\v\f".includes(character);
}

/** curl config is a line-oriented option format, not shell source. */
async function configArguments(text: string, signal: AbortSignal): Promise<string[]> {
  const args: string[] = [];
  let work = 0, lineStart = 0;
  for (let end = 0; end <= text.length; end++) {
    if (++work % 256 === 0) await yieldTurn(signal);
    if (end < text.length && text[end] !== "\n") continue;
    const line = text.slice(lineStart, end);
    lineStart = end + 1;
    let offset = 0;
    while (offset < line.length && whitespace(line[offset]!)) {
      if (++work % 256 === 0) await yieldTurn(signal);
      offset++;
    }
    if (offset === line.length || "#/*".includes(line[offset]!)) continue;
    const start = offset;
    const dashed = line[offset] === "-";
    while (offset < line.length && !whitespace(line[offset]!) && (dashed || !"=:".includes(line[offset]!))) {
      if (++work % 256 === 0) await yieldTurn(signal);
      offset++;
    }
    const option = line.slice(start, offset);
    const argument = dashed ? option : `--${option}`;
    let needsValue = false;
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      const base = name.startsWith("expand-") ? name.slice(7) : name;
      needsValue = equals < 0 && (longValues.has(base) || base === "config" || base === "variable");
    } else {
      for (let index = 1; index < argument.length; index++) {
        if (++work % 256 === 0) await yieldTurn(signal);
        const short = argument[index]!;
        if (short === "K" || values[short]) {
          needsValue = index === argument.length - 1;
          break;
        }
        if (!flags[short]) throw new CurlError(2, "Unsupported curl option");
      }
    }
    while (offset < line.length && (whitespace(line[offset]!) || !dashed && "=:".includes(line[offset]!))) {
      if (++work % 256 === 0) await yieldTurn(signal);
      offset++;
    }
    const hasValue = offset < line.length;
    if (needsValue && !hasValue) throw new CurlError(2, "Config option requires an argument on the same line");
    if (!needsValue && hasValue) throw new CurlError(2, "Unexpected config option argument");
    args.push(argument);
    if (!hasValue) continue;
    let value = "";
    if (line[offset] === '"') {
      offset++;
      while (offset < line.length) {
        if (++work % 256 === 0) await yieldTurn(signal);
        let character = line[offset++]!;
        if (character === '"') break;
        if (character === "\\") {
          if (offset === line.length) break;
          character = line[offset++]!;
          character = ({ n: "\n", r: "\r", t: "\t", v: "\v" } as Record<string, string>)[character] ?? character;
        }
        value += character;
      }
    } else {
      const start = offset;
      while (offset < line.length && !whitespace(line[offset]!)) {
        if (++work % 256 === 0) await yieldTurn(signal);
        offset++;
      }
      value = line.slice(start, offset);
    }
    args.push(value);
  }
  return args;
}

function variableName(name: string): boolean {
  if (name.length === 0 || name.length > 127) return false;
  for (let index = 0; index < name.length; index++) {
    if (!"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".includes(name[index]!)) return false;
  }
  return true;
}

/** Resolve explicit config, variable and -H/--header @VFS-file or @- inputs in option order. */
export async function parseCurlInput(context: CommandContext, limits: NetworkLimits): Promise<CurlArguments> {
  const variables = new Map<string, Uint8Array>();
  const output: string[] = [];
  let inputBytes = 0;
  let outputBytes = 0;
  let optionCount = 0;
  // Share the cadence across options and variable scans, including short options.
  let work = 0;
  const admit = (value: string): string => {
    inputBytes += byteLength(value);
    if (inputBytes > limits.maxBufferBytes) throw new CurlError(2, "Curl input exceeds host buffer limit");
    return value;
  };
  const append = (value: string): void => {
    outputBytes += byteLength(value);
    if (outputBytes > limits.maxBufferBytes) throw new CurlError(2, "Expanded arguments exceed host buffer limit");
    output.push(value);
  };
  const read = async (file: string): Promise<Uint8Array> => {
    try {
      const maxBytes = limits.maxBufferBytes - inputBytes;
      const bytes = file === "-" ? await collectBytes(context.stdin, { signal: context.signal, maxBytes })
        : await collectBytes(readFuseFileStream(context.fs, pathOf(context, file), { signal: context.signal }), { signal: context.signal, maxBytes });
      context.signal.throwIfAborted();
      inputBytes += bytes.length;
      if (inputBytes > limits.maxBufferBytes) throw new CurlError(2, "Curl input exceeds host buffer limit");
      return encodeBytes(bytes);
    } catch (error) {
      context.signal.throwIfAborted();
      if (error instanceof CurlError) throw error;
      throw new CurlError(26, "Failed to read virtual curl input");
    }
  };
  const expand = async (value: string): Promise<string> => {
    let result = "";
    let size = 0;
    let offset = 0;
    let replaced = false;
    const appendPiece = (piece: string): void => {
      size += byteLength(piece);
      if (size > limits.maxBufferBytes) throw new CurlError(2, "Variable expansion exceeds host buffer limit");
      result += piece;
    };
    while (offset < value.length) {
      if (++work % 256 === 0) await yieldTurn(context.signal);
      let start = offset;
      while (start < value.length && !(value[start] === "{" && value[start + 1] === "{")) {
        if (++work % 256 === 0) await yieldTurn(context.signal);
        start++;
      }
      if (start === value.length) { appendPiece(value.slice(offset)); break; }
      if (start > offset && value[start - 1] === "\\") {
        appendPiece(value.slice(offset, start - 1));
        appendPiece("{{");
        offset = start + 2;
        continue;
      }
      appendPiece(value.slice(offset, start));
      let end = start + 2;
      while (end < value.length && !(value[end] === "}" && value[end + 1] === "}")) {
        if (++work % 256 === 0) await yieldTurn(context.signal);
        end++;
      }
      if (end === value.length) { appendPiece(value.slice(start)); break; }
      const [name, ...functions] = value.slice(start + 2, end).split(":");
      if (!variableName(name!)) {
        appendPiece(value.slice(start, end + 2));
        await writeBytes(context.stderr, encodeBytes("Warning: bad variable name\n"), context.signal);
        offset = end + 2;
        continue;
      }
      let bytes = variables.get(name!) ?? new Uint8Array(0);
      for (const functionName of functions) {
        if (++work % 256 === 0) await yieldTurn(context.signal);
        const requireSpace = (length: number): void => {
          if (length > limits.maxBufferBytes) throw new CurlError(2, "Variable transformation exceeds host buffer limit");
        };
        switch (functionName) {
          case "trim": {
            let start = 0, end = bytes.length;
            while (start < end && whitespace(String.fromCharCode(bytes[start]!))) {
              if (++work % 256 === 0) await yieldTurn(context.signal);
              start++;
            }
            while (end > start && whitespace(String.fromCharCode(bytes[end - 1]!))) {
              if (++work % 256 === 0) await yieldTurn(context.signal);
              end--;
            }
            bytes = bytes.subarray(start, end); break;
          }
          case "json": {
            const escapes: Record<number, number> = { 8: 98, 9: 116, 10: 110, 12: 102, 13: 114, 34: 34, 92: 92 };
            let length = 0;
            for (const byte of bytes) {
              if (++work % 256 === 0) await yieldTurn(context.signal);
              length += escapes[byte] !== undefined ? 2 : byte < 32 ? 6 : 1;
              requireSpace(length);
            }
            const encoded = new Uint8Array(length);
            let offset = 0;
            for (const byte of bytes) {
              if (++work % 256 === 0) await yieldTurn(context.signal);
              const escape = escapes[byte];
              if (escape !== undefined) {
                encoded[offset++] = 92;
                encoded[offset++] = escape;
              } else if (byte < 32) {
                encoded[offset++] = 92;
                encoded[offset++] = 117;
                encoded[offset++] = 48;
                encoded[offset++] = 48;
                encoded[offset++] = "0123456789abcdef".charCodeAt(byte >> 4);
                encoded[offset++] = "0123456789abcdef".charCodeAt(byte & 15);
              } else encoded[offset++] = byte;
            }
            bytes = encoded; break;
          }
          case "url": {
            let encoded = "";
            for (const byte of bytes) {
              if (++work % 256 === 0) await yieldTurn(context.signal);
              const character = String.fromCharCode(byte);
              const unreserved = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~".includes(character);
              requireSpace(encoded.length + (unreserved ? 1 : 3));
              encoded += unreserved ? character : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
            }
            bytes = encodeBytes(encoded); break;
          }
          case "b64": requireSpace(Math.ceil(bytes.length / 3) * 4); bytes = encodeBytes(decodeBytes(bytes, "base64")); break;
          default: throw new CurlError(2, "Unsupported variable expansion function");
        }
      }
      let replacement: string;
      try { replacement = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw new CurlError(2, "Binary variable requires url or b64 expansion"); }
      if (replacement.includes("\0")) throw new CurlError(2, "Variable expansion contains NUL");
      appendPiece(replacement);
      replaced = true;
      offset = end + 2;
    }
    // curl retains the original operand when no variable was replaced.
    return replaced ? result : value;
  };
  const define = async (value: string): Promise<void> => {
    const fromEnv = value.startsWith("%");
    const spec = fromEnv ? value.slice(1) : value;
    let delimiter = 0;
    while (delimiter < spec.length &&
      "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".includes(spec[delimiter]!)) {
      if (++work % 256 === 0) await yieldTurn(context.signal);
      delimiter++;
    }
    if (delimiter === 0 || delimiter > 127) {
      await writeBytes(context.stderr, encodeBytes(`Warning: Bad variable name length (${delimiter}), skipping\n`), context.signal);
      return;
    }
    const name = spec.slice(0, delimiter);
    let content: Uint8Array | undefined = fromEnv && context.env[name] !== undefined ? encodeBytes(admit(context.env[name]!)) : undefined;
    if (content === undefined) {
      if (fromEnv && delimiter === spec.length) throw new CurlError(2, "Required environment variable is unset");
      if (spec[delimiter] === "@") content = await read(spec.slice(delimiter + 1));
      else if (spec[delimiter] === "=") content = encodeBytes(admit(spec.slice(delimiter + 1)));
      else {
        await writeBytes(context.stderr, encodeBytes("Warning: Bad --variable syntax, skipping\n"), context.signal);
        return;
      }
    }
    variables.set(name, content);
  };
  let ended = false;
  let information = false;
  const visit = async (args: readonly string[], depth: number): Promise<void> => {
    if (depth > limits.maxConfigDepth) throw new CurlError(2, "Config nesting exceeds host limit");
    for (let index = 0; index < args.length && !information; index++) {
      context.signal.throwIfAborted();
      if (++work % 256 === 0) await yieldTurn(context.signal);
      if (++optionCount > limits.maxBufferBytes) throw new CurlError(2, "Curl option count exceeds host limit");
      const argument = args[index]!;
      if (ended || argument === "-" || !argument.startsWith("-")) { append(argument); continue; }
      if (argument === "--") { ended = true; append(argument); continue; }
      const apply = async (name: string, attached?: string): Promise<void> => {
        const expanded = name.startsWith("expand-");
        const base = expanded ? name.slice(7) : name;
        const takesValue = longValues.has(base) || base === "config" || base === "variable";
        if (expanded && !takesValue) throw new CurlError(2, "Unsupported expand option");
        if (!takesValue && attached !== undefined) throw new CurlError(2, "Unexpected option argument");
        const value = takesValue ? attached ?? args[++index] : undefined;
        if (takesValue && value === undefined) throw new CurlError(2, "Option requires an argument");
        if (base === "random-file" || base === "egd-file" || base === "ntlm-wb") {
          await writeBytes(context.stderr, encodeBytes(`Warning: --${base} is deprecated and has no function anymore\n`), context.signal);
        }
        if (!takesValue) {
          append(`--${name}`);
          information = name === "help" || name === "manual" || name === "version";
          return;
        }
        const resolved = expanded ? await expand(value!) : value!;
        if (base === "config") {
          if (depth + 1 > limits.maxConfigDepth) throw new CurlError(2, "Config nesting exceeds host limit");
          await visit(await configArguments(decodeBytes((await read(resolved)), "utf8"), context.signal), depth + 1);
        }
        else if (base === "variable") await define(resolved);
        else if (base === "header" && resolved.startsWith("@")) {
          const text = decodeBytes((await read(resolved.slice(1))), "utf8");
          for (const raw of text.split("\n")) {
            context.signal.throwIfAborted();
            if (++work % 256 === 0) await yieldTurn(context.signal);
            const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
            if (!line || line.startsWith("#")) continue;
            append("--header");
            append(line);
          }
        }
        else { append(`--${base}`); append(resolved); }
      };
      if (argument.startsWith("--")) {
        const equals = argument.indexOf("=");
        await apply(argument.slice(2, equals < 0 ? undefined : equals), equals < 0 ? undefined : argument.slice(equals + 1));
      } else {
        for (let offset = 1; offset < argument.length && !information; offset++) {
          if (++work % 256 === 0) await yieldTurn(context.signal);
          const short = argument[offset]!;
          const name = short === "K" ? "config" : values[short];
          if (name) { await apply(name, argument.slice(offset + 1) || undefined); break; }
          if (!flags[short]) throw new CurlError(2, "Unsupported curl option");
          await apply(flags[short]);
        }
      }
    }
  };
  const first = context.args[0];
  if (first !== "--disable" && !(first?.startsWith("-") && !first.startsWith("--") && first.includes("q"))) {
    const candidates = [context.env.CURL_HOME && `${context.env.CURL_HOME}/.curlrc`,
      context.env.XDG_CONFIG_HOME && `${context.env.XDG_CONFIG_HOME}/curlrc`, context.env.HOME && `${context.env.HOME}/.curlrc`];
    for (const file of candidates) {
      if (!file) continue;
      try { await statFusePath(context.fs, pathOf(context, file), { signal: context.signal }); }
      catch (error) {
        context.signal.throwIfAborted();
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
        throw error;
      }
      await visit(await configArguments(decodeBytes(await read(file), "utf8"), context.signal), 1);
      break;
    }
  }
  await visit(context.args, 0);
  return parseArguments(output, limits);
}
