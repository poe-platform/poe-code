import { sshEd25519PubkeyBlob, parseOpenSshEd25519PrivateKey } from "safe-bash-byte-codec-engine/ssh";
import { encodeBase64 } from "safe-bash-byte-codec-engine";
import { builtInDirectContextExecutors, syncCommandEvaluators } from "../internal.js";
import type { CommandDefinition, VirtualShellPlugin } from "../../contracts/index.js";
import {
  createSshCommand as createRawSshCommand,
  evalSyncSsh,
  createSshKeygenCommand as createRawSshKeygenCommand,
  createSshCommands as createRawSshCommands,
  type SshCommandsOptions,
} from "safe-bash-command-ssh";

export * from "safe-bash-command-ssh";

function isDefaultSshOptions(options?: SshCommandsOptions): boolean {
  if (!options) return true;
  return options.limits === undefined && options.maxBufferedBytes === undefined;
}

export function createSshCommand(options: SshCommandsOptions = {}): CommandDefinition {
  const def = createRawSshCommand(options);
  if (isDefaultSshOptions(options)) builtInDirectContextExecutors.add(def.execute);
  return def;
}

export function createSshKeygenCommand(options: SshCommandsOptions = {}): CommandDefinition {
  const def = createRawSshKeygenCommand(options);
  if (isDefaultSshOptions(options)) builtInDirectContextExecutors.add(def.execute);
  return def;
}

export function createSshCommands(options: SshCommandsOptions = {}): readonly CommandDefinition[] {
  const defs = createRawSshCommands(options);
  if (isDefaultSshOptions(options)) {
    for (let i = 0; i < defs.length; i++) builtInDirectContextExecutors.add(defs[i]!.execute);
  }
  return defs;
}

export function sshCommands(options: SshCommandsOptions = {}): VirtualShellPlugin {
  const commands = createSshCommands(options);
  const replace = options.replace ?? false;
  return {
    name: "ssh-commands",
    setup(host) {
      if (!replace) {
        for (const command of commands) {
          if (host.commands.has(command.name)) throw new Error(`Command already registered: ${command.name}`);
        }
      }
      for (const command of commands) host.commands.register(command, { replace });
    },
  };
}

const syncSshDecoder = new TextDecoder();

export function evalSyncSshKeygen(
  ignoredInBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
  ignoredWriteFileSync?: (filePath: string, bytes: Uint8Array) => boolean,
  _cwd = "/",
): string | undefined {
  try {
    let fileArg: string | undefined;
    let derivePub = false;
    let yAction: string | undefined;

    for (let i = 0; i < opArgs.length; i++) {
      const a = opArgs[i]!;
      if (a === "-f" && i + 1 < opArgs.length) fileArg = opArgs[++i];
      else if (a === "-C" && i + 1 < opArgs.length) i++;
      else if (a === "-N" && i + 1 < opArgs.length) i++;
      else if (a === "-t" && i + 1 < opArgs.length) i++;
      else if (a === "-y") derivePub = true;
      else if (a === "-l") return undefined;
      else if (a === "-F" || a === "-R") return undefined;
      else if (a === "-Y" && i + 1 < opArgs.length) yAction = opArgs[++i];
      else if (a === "-n" && i + 1 < opArgs.length) i++;
      else if (a === "-q") continue;
      else if (!a.startsWith("-")) continue;
      else return undefined;
    }

    if (yAction !== undefined) return undefined;

    if (derivePub) {
      const keyPath = fileArg ?? "/home/user/.ssh/id_ed25519";
      const keyBytes = readFileSync?.(keyPath);
      if (!keyBytes) return undefined;
      const parsed = parseOpenSshEd25519PrivateKey(syncSshDecoder.decode(keyBytes));
      if (!parsed) return undefined;
      return `ssh-ed25519 ${encodeBase64(sshEd25519PubkeyBlob(parsed.pubKey))} ${parsed.comment}\n`;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

syncCommandEvaluators.evalSyncSsh = evalSyncSsh;
syncCommandEvaluators.evalSyncSshKeygen = evalSyncSshKeygen;
