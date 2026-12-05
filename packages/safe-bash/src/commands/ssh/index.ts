import { createHasher } from "safe-bash-checksum-engine";
import { sha256 } from "safe-bash-checksum-engine/sha256";
import { signEd25519 } from "safe-bash-checksum-engine/ed25519";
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

function base64ToBytes(input: string): Uint8Array {
  let clean = input.replace(/-/g, "+").replace(/_/g, "/").replace(/[^A-Za-z0-9+/=]/g, "");
  while (clean.length % 4 !== 0) clean += "=";
  const out: number[] = [];
  const val = (ch: string): number => {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) return c - 65;
    if (c >= 97 && c <= 122) return c - 71;
    if (c >= 48 && c <= 57) return c + 4;
    if (c === 43) return 62;
    if (c === 47) return 63;
    return -1;
  };
  for (let i = 0; i + 3 < clean.length; i += 4) {
    const v0 = val(clean[i]!);
    const v1 = val(clean[i + 1]!);
    if (v0 < 0 || v1 < 0) break;
    out.push(((v0 << 2) | (v1 >> 4)) & 0xff);
    if (clean[i + 2] !== "=") {
      const v2 = val(clean[i + 2]!);
      if (v2 < 0) break;
      out.push(((v1 & 0x0f) << 4) | (v2 >> 2));
      if (clean[i + 3] !== "=") {
        const v3 = val(clean[i + 3]!);
        if (v3 < 0) break;
        out.push(((v2 & 0x03) << 6) | v3);
      }
    }
  }
  return new Uint8Array(out);
}

function writeSshU32(buf: number[], val: number): void {
  buf.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
}

function writeSshString(buf: number[], data: Uint8Array): void {
  writeSshU32(buf, data.byteLength);
  for (let i = 0; i < data.byteLength; i++) buf.push(data[i]!);
}

function readSshU32(bytes: Uint8Array, pos: { offset: number }): number | undefined {
  if (pos.offset + 4 > bytes.byteLength) return undefined;
  const v =
    ((bytes[pos.offset]! << 24) |
      (bytes[pos.offset + 1]! << 16) |
      (bytes[pos.offset + 2]! << 8) |
      bytes[pos.offset + 3]!) >>> 0;
  pos.offset += 4;
  return v;
}

function readSshString(bytes: Uint8Array, pos: { offset: number }): Uint8Array | undefined {
  const len = readSshU32(bytes, pos);
  if (len === undefined || pos.offset + len > bytes.byteLength) return undefined;
  const slice = bytes.slice(pos.offset, pos.offset + len);
  pos.offset += len;
  return slice;
}

function sshEd25519PubkeyBlob(pubKey: Uint8Array): Uint8Array {
  const out: number[] = [];
  writeSshString(out, syncSshEncoder.encode("ssh-ed25519"));
  writeSshString(out, pubKey);
  return new Uint8Array(out);
}

function parseOpenSshEd25519PrivateKey(pem: string): { seed: Uint8Array; pubKey: Uint8Array; comment: string } | undefined {
  const b64 = pem.split("\n").map(l => l.trim()).filter(l => !l.startsWith("-----") && l.length > 0).join("");
  const raw = base64ToBytes(b64);
  if (raw.byteLength < 30 || syncSshDecoder.decode(raw.slice(0, 15)) !== "openssh-key-v1\0") return undefined;
  const pos = { offset: 15 };
  readSshString(raw, pos);
  readSshString(raw, pos);
  readSshString(raw, pos);
  readSshU32(raw, pos);
  readSshString(raw, pos);
  const privBlob = readSshString(raw, pos);
  if (!privBlob) return undefined;
  const ppos = { offset: 8 };
  readSshString(privBlob, ppos);
  const pubKey = readSshString(privBlob, ppos);
  const keypair = readSshString(privBlob, ppos);
  const commentBytes = readSshString(privBlob, ppos);
  if (!pubKey || !keypair || keypair.byteLength < 64) return undefined;
  return {
    seed: keypair.slice(0, 32),
    pubKey: pubKey.slice(0, 32),
    comment: commentBytes ? syncSshDecoder.decode(commentBytes) : "",
  };
}

function parseOpenSshEd25519PublicKey(line: string): { pubKey: Uint8Array; comment: string } | undefined {
  const parts = line.trim().split(/\s+/);
  let idx = parts.findIndex(p => p === "ssh-ed25519");
  if (idx < 0) idx = 0;
  const b64 = parts[idx + 1];
  if (!b64) return undefined;
  const blob = base64ToBytes(b64);
  const pos = { offset: 0 };
  const ktype = readSshString(blob, pos);
  if (!ktype || syncSshDecoder.decode(ktype) !== "ssh-ed25519") return undefined;
  const pk = readSshString(blob, pos);
  if (!pk || pk.byteLength !== 32) return undefined;
  return {
    pubKey: pk,
    comment: parts.slice(idx + 2).join(" "),
  };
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
