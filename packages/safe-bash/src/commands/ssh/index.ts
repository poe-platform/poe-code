import { sshEd25519PubkeyBlob, parseOpenSshEd25519PrivateKey, parseOpenSshEd25519PublicKey } from "safe-bash-byte-codec-engine/ssh";
import { createHasher } from "safe-bash-checksum-engine";
import { sha256 } from "safe-bash-checksum-engine/sha256";
import { deriveEd25519PublicKey, signEd25519 } from "safe-bash-checksum-engine/ed25519";
import { encodeBase64 } from "safe-bash-byte-codec-engine";
const sha512 = /* @__PURE__ */ createHasher("sha512");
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

const syncSshEncoder = new TextEncoder();
const syncSshDecoder = new TextDecoder();

function writeSshU32(buf: number[], val: number): void {
  buf.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
}

function writeSshString(buf: number[], data: Uint8Array): void {
  writeSshU32(buf, data.byteLength);
  for (let i = 0; i < data.byteLength; i++) buf.push(data[i]!);
}

function computeFingerprintSha256Sync(pubKey: Uint8Array): string {
  const blob = sshEd25519PubkeyBlob(pubKey);
  const digest = sha256(blob);
  return `SHA256:${encodeBase64(digest).replace(/=+$/g, "")}`;
}

export function evalSyncSshKeygen(
  inBytes: Uint8Array | undefined,
  opArgs: readonly string[],
  readFileSync?: (filePath: string) => Uint8Array | undefined,
  writeFileSync?: (filePath: string, bytes: Uint8Array) => boolean,
  ignoredCwd = "/",
): string | undefined {
  try {
    let fileArg: string | undefined;
    let derivePub = false;
    let showFingerprint = false;
    let yAction: string | undefined;
    let namespace = "file";
    const positionalFiles: string[] = [];

    for (let i = 0; i < opArgs.length; i++) {
      const a = opArgs[i]!;
      if (a === "-f" && i + 1 < opArgs.length) fileArg = opArgs[++i];
      else if (a === "-C" && i + 1 < opArgs.length) i++;
      else if (a === "-N" && i + 1 < opArgs.length) i++;
      else if (a === "-t" && i + 1 < opArgs.length) i++;
      else if (a === "-y") derivePub = true;
      else if (a === "-l") showFingerprint = true;
      else if (a === "-F" || a === "-R") return undefined;
      else if (a === "-Y" && i + 1 < opArgs.length) yAction = opArgs[++i];
      else if (a === "-n" && i + 1 < opArgs.length) namespace = opArgs[++i]!;
      else if (a === "-q") continue;
      else if (!a.startsWith("-")) positionalFiles.push(a);
      else return undefined;
    }

    if (yAction !== undefined) {
      if (yAction === "sign") {
        const targetFile = positionalFiles[0];
        if (targetFile !== undefined && !writeFileSync) return undefined;
        const payload = targetFile !== undefined ? readFileSync?.(targetFile) : inBytes;
        if (!payload || payload.byteLength > 65536) return undefined;
        const keyPath = fileArg ?? "/home/user/.ssh/id_ed25519";
        const keyBytes = readFileSync?.(keyPath);
        if (!keyBytes) return undefined;
        const parsed = parseOpenSshEd25519PrivateKey(syncSshDecoder.decode(keyBytes));
        if (!parsed) return undefined;
        const publicKey = deriveEd25519PublicKey(parsed.seed);
        if (!publicKey.every((byte, index) => byte === parsed.pubKey[index])) return undefined;
        const msgHash = sha512(payload);
        const toSign: number[] = [];
        for (const b of syncSshEncoder.encode("SSHSIG")) toSign.push(b);
        writeSshString(toSign, syncSshEncoder.encode(namespace));
        writeSshString(toSign, new Uint8Array(0));
        writeSshString(toSign, syncSshEncoder.encode("sha512"));
        writeSshString(toSign, msgHash);
        const rawSig = signEd25519(new Uint8Array(toSign), parsed.seed);
        const sigBlob: number[] = [];
        writeSshString(sigBlob, syncSshEncoder.encode("ssh-ed25519"));
        writeSshString(sigBlob, rawSig);
        const outer: number[] = [];
        for (const b of syncSshEncoder.encode("SSHSIG")) outer.push(b);
        writeSshU32(outer, 1);
        writeSshString(outer, sshEd25519PubkeyBlob(parsed.pubKey));
        writeSshString(outer, syncSshEncoder.encode(namespace));
        writeSshString(outer, new Uint8Array(0));
        writeSshString(outer, syncSshEncoder.encode("sha512"));
        writeSshString(outer, new Uint8Array(sigBlob));
        const armor = `-----BEGIN SSH SIGNATURE-----\n${encodeBase64(new Uint8Array(outer), 70)}\n-----END SSH SIGNATURE-----\n`;
        if (targetFile !== undefined) {
          if (!writeFileSync!(`${targetFile}.sig`, syncSshEncoder.encode(armor))) return undefined;
          return `Signing file ${targetFile}\nWrite signature to ${targetFile}.sig\n`;
        }
        return armor;
      }

      return undefined;
    }

    if (derivePub) {
      const keyPath = fileArg ?? "/home/user/.ssh/id_ed25519";
      const keyBytes = readFileSync?.(keyPath);
      if (!keyBytes) return undefined;
      const parsed = parseOpenSshEd25519PrivateKey(syncSshDecoder.decode(keyBytes));
      if (!parsed) return undefined;
      return `ssh-ed25519 ${encodeBase64(sshEd25519PubkeyBlob(parsed.pubKey))} ${parsed.comment}\n`;
    }

    if (showFingerprint) {
      const keyPath = fileArg ?? "/home/user/.ssh/id_ed25519.pub";
      const keyBytes = readFileSync?.(keyPath);
      if (!keyBytes) return undefined;
      const content = syncSshDecoder.decode(keyBytes);
      const privParsed = parseOpenSshEd25519PrivateKey(content);
      const pubParsed = privParsed ?? parseOpenSshEd25519PublicKey(content);
      if (!pubParsed) return undefined;
      const fp = computeFingerprintSha256Sync(pubParsed.pubKey);
      return `256 ${fp} ${pubParsed.comment || keyPath} (ED25519)\n`;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

syncCommandEvaluators.evalSyncSsh = evalSyncSsh;
syncCommandEvaluators.evalSyncSshKeygen = evalSyncSshKeygen;
