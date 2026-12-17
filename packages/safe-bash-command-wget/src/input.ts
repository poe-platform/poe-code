import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { pathOf } from "safe-bash-io-engine/internal";
import { CurlError, type NetworkLimits } from "safe-bash-network-engine/types";

const shortOptions: Record<string, string> = {
  q: "quiet", c: "continue", h: "help", r: "recursive", v: "verbose", S: "server-response",
  O: "output-document", P: "directory-prefix", i: "input-file", T: "timeout", t: "tries",
  m: "mirror", p: "page-requisites", k: "convert-links", H: "span-hosts", N: "timestamping",
  l: "level", D: "domains", A: "accept", R: "reject", I: "include-directories", X: "exclude-directories",
  U: "user-agent", o: "output-file", a: "append-output", e: "execute",
};
export const wgetValueOptions = new Set([
  "level", "domains", "exclude-domains", "accept", "reject", "include-directories", "exclude-directories", "warc-file", "warc-header",
  "directory-prefix", "input-file", "output-document", "timeout", "tries", "method",
  "post-data", "post-file", "body-data", "body-file", "header", "user-agent", "referer",
  "load-cookies", "save-cookies", "user", "password", "http-user", "http-password",
  "max-redirect", "ca-certificate", "output-file", "append-output", "config", "execute",
]);
const booleanOptions = new Set([
  "quiet", "verbose", "server-response", "check-certificate", "cookies", "keep-session-cookies",
  "continue", "no-clobber", "content-disposition", "auth-no-challenge", "spider", "recursive",
]);
const key = (name: string): string => name.toLowerCase().split("_").join("").split("-").join("");
const configOptions = new Map([...wgetValueOptions, ...booleanOptions].filter(name => name !== "config" && name !== "execute").map(name => [key(name), name]));
configOptions.set("dirprefix", "directory-prefix");
configOptions.set("logfile", "output-file");

function setting(name: string, value: string): string {
  if (!booleanOptions.has(name)) return `--${name}=${value}`;
  if (["on", "yes", "1"].includes(value.toLowerCase())) return `--${name}`;
  if (["off", "no", "0"].includes(value.toLowerCase())) return `--no-${name}`;
  throw new CurlError(2, `Invalid boolean value for ${name}`);
}

/** Wget startup settings come only from the command's virtual filesystem. */
export async function wgetArguments(context: CommandContext, limits: NetworkLimits): Promise<string[]> {
  const args: string[] = [];
  let config: string | undefined;
  let noConfig = false;
  let ended = false;
  let bytes = 0;
  const append = (target: string[], value: string): void => {
    bytes += new TextEncoder().encode(value).length;
    if (bytes > limits.maxBufferBytes) throw new CurlError(2, "Expanded arguments exceed host buffer limit");
    target.push(value);
  };
  const settings = async (text: string): Promise<string[]> => {
    const result: string[] = [];
    let start = 0, lines = 0;
    for (let index = 0; index <= text.length; index++) {
      if (index % 1024 === 0) await yieldTurn(context.signal);
      if (index !== text.length && text[index] !== "\n") continue;
      if (index === text.length && start === index) break;
      if (++lines > limits.maxInputLines) throw new CurlError(2, "Config exceeds host line limit");
      const line = text.slice(start, index).trim();
      start = index + 1;
      if (!line || line.startsWith("#")) continue;
      const equal = line.indexOf("=");
      const name = configOptions.get(key(line.slice(0, equal).trim()));
      if (equal < 1 || !name) throw new CurlError(2, "Unsupported wgetrc setting");
      append(result, setting(name, line.slice(equal + 1).trim()));
    }
    return result;
  };
  for (let index = 0; index < context.args.length; index++) {
    await yieldTurn(context.signal);
    const argument = context.args[index]!;
    if (ended || argument === "-" || !argument.startsWith("-")) { append(args, argument); continue; }
    if (argument === "--") { ended = true; append(args, argument); continue; }
    const options: [string, string | undefined][] = [];
    if (argument.startsWith("--")) {
      const equal = argument.indexOf("=");
      const name = argument.slice(2, equal < 0 ? undefined : equal);
      const value = equal < 0 ? wgetValueOptions.has(name) ? context.args[++index] : undefined : argument.slice(equal + 1);
      options.push([name, value]);
    } else {
      for (let position = 1; position < argument.length; position++) {
        if (position % 1024 === 0) await yieldTurn(context.signal);
        const flag = argument[position]!;
        if (flag === "n" && ["c", "v", "p", "H"].includes(argument[position + 1]!)) {
          const flags: Record<string, string> = { c: "no-clobber", v: "no-verbose", p: "no-parent", H: "no-host-directories" };
          options.push([flags[argument[++position]!]!, undefined]);
          continue;
        }
        const name = shortOptions[flag];
        if (!name) throw new CurlError(2, `Unsupported option: -${flag}`);
        if (wgetValueOptions.has(name)) {
          options.push([name, position + 1 < argument.length ? argument.slice(position + 1) : context.args[++index]]);
          break;
        }
        options.push([name, undefined]);
      }
    }
    for (const [name, value] of options) {
      if (value === undefined && wgetValueOptions.has(name)) throw new CurlError(2, `--${name} requires an argument`);
      if (name === "config") { config = value; continue; }
      if (name === "no-config") { noConfig = true; continue; }
      if (name === "execute") { args.push(...await settings(value!)); continue; }
      append(args, value === undefined ? `--${name}` : setting(name, value));
    }
  }
  if (noConfig) return args;
  const explicit = config !== undefined || context.env.WGETRC !== undefined;
  config ??= context.env.WGETRC ?? (context.env.HOME ? `${context.env.HOME}/.wgetrc` : undefined);
  if (config === undefined) return args;
  if (!config) throw new CurlError(2, "Config filename must not be empty");
  let content: Uint8Array;
  try {
    content = await readFuseFile(context.fs, pathOf(context, config), { signal: context.signal,
      ...(Number.isFinite(limits.maxBufferBytes) ? { maxBytes: limits.maxBufferBytes } : {}) });
  } catch (error) {
    context.signal.throwIfAborted();
    if (!explicit && error instanceof FsError && error.code === "ENOENT") return args;
    throw new CurlError(2, "Failed reading virtual wgetrc file");
  }
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(content); }
  catch { throw new CurlError(2, "Config must be valid UTF-8"); }
  return [...await settings(text), ...args];
}
