import { getFuseRuntimeIdentity, readFuseFile, mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, isFsError } from "safe-bash-contracts/errors";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import {
  commandRuntimeIdentity,
  writeText,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";

export interface HostnameLimits {
  readonly maxArgumentBytes: number;
  readonly maxFileBytes: number;
}

export interface HostnameCommandsOptions {
  readonly replace?: boolean | undefined;
  readonly hostname?: string | undefined;
  readonly domain?: string | undefined;
  readonly ipAddress?: string | undefined;
  readonly allowSet?: boolean | undefined;
  readonly limits?: Partial<HostnameLimits> | undefined;
}

export type HostnameOptions = HostnameCommandsOptions;

export function settings(options: HostnameCommandsOptions = {}): HostnameLimits {
  const limits: HostnameLimits = {
    maxArgumentBytes: options.limits?.maxArgumentBytes ?? Infinity,
    maxFileBytes: options.limits?.maxFileBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`${name} must be a positive safe integer or Infinity`);
    }
  }
  return limits;
}

const HELP_TEXT = `Usage: hostname [OPTION...] [NAME]
Show or set the system's host name in the Sandbox VFS-ish/GNU environment.

  -a, --alias, --aliases  alias names
  -A, --all-fqdns         all long host names (FQDNs)
  -b, --boot              keep an existing name or initialize localhost
  -d, --domain            DNS domain name
  -f, --fqdn, --long      long host name (FQDN)
  -F, --file=FILE         read host name or NIS domain name from FILE
  -i, --ip-address, --ip-addresses
                          addresses for the host name
  -I, --all-ip-addresses  all addresses for the host
  -s, --short             short host name
  -y, --yp, --nis         NIS/YP domain name
      --help              give this help list
      --version           print program version
`;

const VERSION_TEXT = `hostname (Sandbox VFS-ish/GNU inetutils) 2.5
Packaged by Safe-Bash (Sandbox VFS-ish/GNU runtime)
`;

const LONG_OPTIONS = {
  alias: "a", aliases: "a", "all-fqdns": "A", boot: "b", domain: "d", fqdn: "f", long: "f",
  file: "F", "ip-address": "i", "ip-addresses": "i", "all-ip-addresses": "I", short: "s",
  yp: "y", nis: "y", help: "h", version: "V",
};

async function readHostnameFile(context: CommandContext, filePath: string, maxBytes: number): Promise<string> {
  if (!filePath) throw new FsError("ENOENT");
  const resolved = filePath.startsWith("/") ? filePath : (context.cwd.endsWith("/") ? context.cwd + filePath : context.cwd + "/" + filePath);
  const bytes = await readFuseFile(context.fs, resolved, { signal: context.signal, maxBytes });
  context.signal.throwIfAborted();
  let start = -1;
  let comment = false;
  for (let i = 0; i < bytes.length; i++) {
    context.signal.throwIfAborted();
    const byte = bytes[i]!;
    if (comment) {
      if (byte === 10) comment = false;
      continue;
    }
    // sscanf("%s") whitespace, plus the existing inline-comment delimiter.
    if (byte === 32 || (byte >= 9 && byte <= 13) || byte === 35) {
      if (start >= 0) return new TextDecoder().decode(bytes.subarray(start, i));
      if (byte === 35) comment = true;
    } else if (start < 0) {
      start = i;
    }
  }
  return start < 0 ? "" : new TextDecoder().decode(bytes.subarray(start));
}

function fileErrorReason(error: unknown): string {
  if (isFsError(error)) {
    const reasons: Partial<Record<FsError["code"], string>> = {
      EFBIG: "hostname file exceeds size limit",
      EACCES: "Permission denied", EISDIR: "Is a directory", ELOOP: "Too many levels of symbolic links",
      ENOENT: "No such file or directory", ENOTDIR: "Not a directory", EPERM: "Operation not permitted",
      EIO: "Input/output error", ENAMETOOLONG: "File name too long",
    };
    const reason = reasons[error.code];
    if (reason) return reason;
  }
  throw error;
}

const sessionHostnames = new WeakMap<object, string>();
const sessionNisDomains = new WeakMap<object, string>();

export function createHostnameCommand(options: HostnameCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "hostname",
    description: "Show or set the Sandbox VFS-ish/GNU hostname",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      const filesystem = getFuseRuntimeIdentity(context.fs);
      if (limits.maxArgumentBytes !== Infinity) {
        let argBytes = 0;
        for (const arg of context.args) {
          for (let i = 0; i < arg.length; i++) {
            context.signal.throwIfAborted();
            const code = arg.codePointAt(i)!;
            argBytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
            if (argBytes > limits.maxArgumentBytes) {
              await writeText(context.stderr, "hostname: argument budget exceeded\n");
              return { exitCode: 1 };
            }
            if (code >= 0x10000) i++;
          }
        }
      }

      let mode: "default" | "short" | "fqdn" | "all-fqdns" | "domain" | "ip" | "all-ips" | "alias" | "nis" = "default";
      let fileSource: string | undefined;
      let boot = false;
      const operands: string[] = [];
      let endOfOptions = false;

      for (let i = 0; i < context.args.length; i++) {
        let arg = context.args[i]!;
        if (!endOfOptions && arg === "--") {
          endOfOptions = true;
          continue;
        }
        if (!endOfOptions && arg.startsWith("--")) {
          const equals = arg.indexOf("=");
          const name = arg.slice(2, equals < 0 ? undefined : equals);
          const matches = Object.entries(LONG_OPTIONS).filter(([option]) => option.startsWith(name));
          const option = matches.find(([option]) => option === name) ?? (matches.every(([, mode]) => mode === matches[0]?.[1]) ? matches[0] : undefined);
          if (!option) {
            await writeText(context.stderr, `hostname: ${matches.length ? "ambiguous" : "unrecognized"} option '${arg}'\n`);
            return { exitCode: 1 };
          }
          if (equals >= 0) {
            if (option[1] !== "F") {
              await writeText(context.stderr, `hostname: option '--${option[0]}' doesn't allow an argument\n`);
              return { exitCode: 1 };
            }
            fileSource = arg.slice(equals + 1);
            continue;
          }
          arg = `-${option[1]}`;
        }
        if (!endOfOptions && arg === "-F") {
          const next = context.args[++i];
          if (next === undefined) {
            await writeText(context.stderr, `hostname: option '${arg}' requires an argument\n`);
            return { exitCode: 1 };
          }
          fileSource = next;
          continue;
        }
        if (!endOfOptions && arg.startsWith("-") && arg.length > 1) {
          for (let j = 1; j < arg.length; j++) {
            const ch = arg[j]!;
            switch (ch) {
              case "h":
              case "?":
                await writeText(context.stdout, HELP_TEXT);
                return { exitCode: 0 };
              case "V":
                await writeText(context.stdout, VERSION_TEXT);
                return { exitCode: 0 };
              case "b":
                boot = true;
                break;
              case "s":
                mode = "short";
                break;
              case "f":
                mode = "fqdn";
                break;
              case "A":
                mode = "all-fqdns";
                break;
              case "d":
                mode = "domain";
                break;
              case "i":
                mode = "ip";
                break;
              case "I":
                mode = "all-ips";
                break;
              case "a":
                mode = "alias";
                break;
              case "y":
                mode = "nis";
                break;
              case "F": {
                const rest = arg.slice(j + 1);
                if (rest) {
                  fileSource = rest;
                } else {
                  const next = context.args[++i];
                  if (next === undefined) {
                    await writeText(context.stderr, "hostname: option requires an argument -- 'F'\n");
                    return { exitCode: 1 };
                  }
                  fileSource = next;
                }
                j = arg.length;
                break;
              }
              default:
                await writeText(context.stderr, `hostname: invalid option -- '${ch}'\n`);
                return { exitCode: 1 };
            }
          }
          continue;
        }
        operands.push(arg);
      }

      if (operands.length > 1 || (fileSource !== undefined && operands.length > 0)) {
        await writeText(context.stderr, "hostname: too many arguments\n");
        return { exitCode: 1 };
      }

      let newHost = operands[0];
      if (fileSource !== undefined) {
        try {
          newHost = await readHostnameFile(context, fileSource, limits.maxFileBytes);
        } catch (error) {
          context.signal.throwIfAborted();
          if (boot && isFsError(error, "ENOENT")) newHost = "";
          else {
            const reason = fileErrorReason(error);
            await writeText(context.stderr, `hostname: ${reason}\n`);
            return { exitCode: 1 };
          }
        }
      }

      if (mode !== "default" && mode !== "nis") {
        newHost = undefined;
        boot = false;
      }

      if (newHost === undefined && mode === "nis" && !boot) {
        await writeText(context.stdout, `${sessionNisDomains.get(filesystem) ?? "(none)"}\n`);
        return { exitCode: 0 };
      }

      let rawHost = "";
      if (newHost === undefined || (boot && !newHost)) {
        let host = sessionHostnames.get(filesystem);
        try {
          host ??= await readHostnameFile(context, "/etc/hostname", limits.maxFileBytes);
        } catch (error) {
          context.signal.throwIfAborted();
          if (!isFsError(error, "ENOENT")) {
            await writeText(context.stderr, `hostname: ${fileErrorReason(error)}\n`);
            return { exitCode: 1 };
          }
        }
        rawHost = host ?? (context.env.HOSTNAME || options.hostname || "sandbox");
        if (boot) {
          if (rawHost && rawHost !== "(none)") return { exitCode: 0 };
          newHost = "localhost";
        }
      }

      if (newHost !== undefined) {
        const isRoot = options.allowSet === true || context.env.EUID === "0" || context.env.UID === "0" || context.env.USER === "root";
        if (!isRoot) {
          await writeText(context.stderr, `hostname: you must be root to change the ${mode === "nis" ? "NIS domain" : "host"} name\n`);
          return { exitCode: 1 };
        }
        if (mode === "nis") {
          sessionNisDomains.set(filesystem, newHost);
          return { exitCode: 0 };
        }
        try {
          await mkdirFusePath(context.fs, "/etc", { recursive: true, signal: context.signal });
          await writeFileOutput(context, new TextEncoder().encode(`${newHost}\n`), data => writeFuseFile(context.fs, "/etc/hostname", data, { signal: context.signal }));
        } catch (error) {
          context.signal.throwIfAborted();
          if (!isFsError(error, "EROFS") && !isFsError(error, "EACCES") && !isFsError(error, "EPERM")) throw error;
        }
        sessionHostnames.set(filesystem, newHost);
        return { exitCode: 0 };
      }

      const dotIdx = rawHost.indexOf(".");
      const shortName = dotIdx >= 0 ? rawHost.slice(0, dotIdx) : rawHost;
      let domainName = dotIdx >= 0 ? rawHost.slice(dotIdx + 1) : (options.domain ?? "vfs.local");
      let fqdn = dotIdx >= 0 ? rawHost : `${shortName}.${domainName}`;
      const ip = options.ipAddress ?? "127.0.0.1";
      let aliases = shortName;
      let allFqdns = `${fqdn} `;

      if (mode === "fqdn" || mode === "domain" || mode === "alias" || mode === "all-fqdns") {
        let hosts: Uint8Array | undefined;
        try {
          hosts = await readFuseFile(context.fs, "/etc/hosts", { signal: context.signal, maxBytes: limits.maxFileBytes });
          context.signal.throwIfAborted();
        } catch (error) {
          context.signal.throwIfAborted();
          if (isFsError(error, "EFBIG")) {
            await writeText(context.stderr, "hostname: hosts file exceeds size limit\n");
            return { exitCode: 1 };
          }
          if (!isFsError(error, "ENOENT")) throw error;
        }
        if (hosts !== undefined) {
          const records = new TextDecoder().decode(hosts).split("\n")
            .map(line => line.split("#", 1)[0]!.trim().split(/\s+/))
            .filter(fields => fields.length >= 2);
          if (mode === "all-fqdns") {
            const names = new Set(records.filter(fields => fields[0] === ip).map(fields => fields[1]!));
            allFqdns = [...names].map(name => `${name} `).join("");
          } else {
            const record = records.find(fields => fields.slice(1).some(name => name.toLowerCase() === rawHost.toLowerCase()));
            if (!record) {
              await writeText(context.stderr, "hostname: Name or service not known\n");
              return { exitCode: 1 };
            }
            fqdn = record[1]!;
            const dot = fqdn.indexOf(".");
            domainName = dot < 0 ? "" : fqdn.slice(dot + 1);
            aliases = record.slice(2).map(name => `${name} `).join("");
          }
        }
      }

      switch (mode) {
        case "short":
          await writeText(context.stdout, `${shortName}\n`);
          break;
        case "fqdn":
          await writeText(context.stdout, `${fqdn}\n`);
          break;
        case "all-fqdns":
          await writeText(context.stdout, `${allFqdns}\n`);
          break;
        case "domain":
          await writeText(context.stdout, `${domainName}\n`);
          break;
        case "ip":
          await writeText(context.stdout, `${ip}\n`);
          break;
        case "all-ips":
          await writeText(context.stdout, `${ip} \n`);
          break;
        case "alias":
          await writeText(context.stdout, `${aliases}\n`);
          break;
        default:
          await writeText(context.stdout, `${rawHost}\n`);
          break;
      }
      return { exitCode: 0 };
    },
  };
}

export function createHostnameCommands(options: HostnameCommandsOptions = {}): readonly CommandDefinition[] {
  return Object.freeze([createHostnameCommand(options)]);
}

export function hostnameCommands(options: HostnameCommandsOptions = {}): VirtualShellPlugin {
  const commands = createHostnameCommands(options);
  return {
    name: "hostname-commands",
    setup(host) {
      if (!options.replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) {
            throw new Error(`Command already registered: ${command.name}`);
          }
        }
      }
      for (const command of commands) {
        host.commands.register(command, { replace: options.replace ?? false });
      }
    },
  };
}
