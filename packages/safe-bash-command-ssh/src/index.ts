import {configLine, matchesSshPattern as matchesGlob, querySsh, resolveSshConfig, setSshOption, type SshConfig} from "./config.js";
import {inspectKeys} from "./key-inspection.js";
import { parseAllowedSigner, verificationTime } from "./allowed-signers.js";
import { fingerprint, publicKeys } from "./key-material.js";
import { decodeSignature, encodeSignature, isRevoked } from "./signature.js";
import {sshKey} from "./keys.js";
import { resolveFuseParent, resolveFusePath, type FuseRevision } from "safe-bash-contracts/filesystem";
import { readFuseFile, statFusePath, writeFuseFile, mkdirFusePath } from "safe-bash-contracts/filesystem";
import { hmac } from "safe-bash-checksum-engine/hash";
import { decodeBase64 as base64ToBytes, encodeBase64 } from "safe-bash-byte-codec-engine";
import {
  FsError,
  commandRuntimeIdentity,
  getCommandArguments,
  readBytes,
  toByteSource,
  writeText,
  writeBytes,
  type ByteSource,
  type CommandContext,
  type CommandDefinition,
  type CommandResult,
  type VirtualShellPlugin,
} from "safe-bash-contracts";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import { yieldTurn } from "safe-bash-contracts/yield";

export interface SshLimits {
  readonly maxBufferedBytes: number;
}

export interface SshCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<SshLimits>;
  readonly maxBufferedBytes?: number;
}

export type SshOptions = SshCommandsOptions;

export function settings(options: SshCommandsOptions = {}): SshLimits {
  const limits: SshLimits = {
    maxBufferedBytes: options.limits?.maxBufferedBytes ?? options.maxBufferedBytes ?? Infinity,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) {
      throw new RangeError(`Invalid ssh limit: ${name}`);
    }
  }
  return Object.freeze(limits);
}

const pathPosix = {
  resolve(context: CommandContext, target: string): string {
    const cwd = context.cwd;
    const expanded = target.startsWith("~/") ? `${context.env.HOME || "/home/user"}/${target.slice(2)}` : target;
    const raw = expanded.startsWith("/") ? expanded : cwd.endsWith("/") ? cwd + expanded : `${cwd}/${expanded}`;
    const parts = raw.split("/");
    const stack: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
    return `/${stack.join("/")}`;
  },
  dirname(p: string): string {
    const idx = p.lastIndexOf("/");
    if (idx <= 0) return "/";
    return p.slice(0, idx);
  },
};

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// ssh-keygen prints raw records for -F, but escapes non-printable fingerprint labels.
function fingerprintLabel(bytes: Uint8Array, utf8: boolean): string {
  let label = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i]!;
    if (b === 9 || b === 13 || (b >= 32 && b < 127)) { label += String.fromCharCode(b); continue; }
    if (utf8 && b >= 0xc2 && b <= 0xf4) {
      const width = b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
      const chunk = bytes.subarray(i, i + width);
      const ch = textDecoder.decode(chunk);
      if (chunk.length === width && [...ch].length === 1 && !/\p{C}/u.test(ch)
        && (ch !== "\uFFFD" || (b === 0xef && chunk[1] === 0xbf && chunk[2] === 0xbd))) {
        label += ch; i += width - 1; continue;
      }
    }
    label += "\\" + b.toString(8).padStart(3, "0");
  }
  return label;
}

const keygenUsage = `usage: ssh-keygen [-q] [-a rounds] [-b bits] [-C comment] [-f output_keyfile]
                  [-m format] [-N new_passphrase] [-O option]
                  [-t dsa | ecdsa | ecdsa-sk | ed25519 | ed25519-sk | rsa]
                  [-w provider] [-Z cipher]
       ssh-keygen -p [-a rounds] [-f keyfile] [-m format] [-N new_passphrase]
                   [-P old_passphrase] [-Z cipher]
       ssh-keygen -i [-f input_keyfile] [-m key_format]
       ssh-keygen -e [-f input_keyfile] [-m key_format]
       ssh-keygen -y [-f input_keyfile]
       ssh-keygen -c [-a rounds] [-C comment] [-f keyfile] [-P passphrase]
       ssh-keygen -l [-v] [-E fingerprint_hash] [-f input_keyfile]
       ssh-keygen -B [-f input_keyfile]
       ssh-keygen -D pkcs11
       ssh-keygen -F hostname [-lv] [-f known_hosts_file]
       ssh-keygen -H [-f known_hosts_file]
       ssh-keygen -K [-a rounds] [-w provider]
       ssh-keygen -R hostname [-f known_hosts_file]
       ssh-keygen -r hostname [-g] [-f input_keyfile]
       ssh-keygen -M generate [-O option] output_file
       ssh-keygen -M screen [-f input_file] [-O option] output_file
       ssh-keygen -I certificate_identity -s ca_key [-hU] [-D pkcs11_provider]
                  [-n principals] [-O option] [-V validity_interval]
                  [-z serial_number] file ...
       ssh-keygen -L [-f input_keyfile]
       ssh-keygen -A [-a rounds] [-f prefix_path]
       ssh-keygen -k -f krl_file [-u] [-s ca_public] [-z version_number]
                  file ...
       ssh-keygen -Q [-l] -f krl_file [file ...]
       ssh-keygen -Y find-principals -s signature_file -f allowed_signers_file
       ssh-keygen -Y match-principals -I signer_identity -f allowed_signers_file
       ssh-keygen -Y check-novalidate -n namespace -s signature_file
       ssh-keygen -Y sign -f key_file -n namespace file [-O option] ...
       ssh-keygen -Y verify -f allowed_signers_file -I signer_identity
                  -n namespace -s signature_file [-r krl_file] [-O option]
`;

const asciiFold = (s: string) => s.replace(/[A-Z]/g, c => c.toLowerCase());

function knownHostMatch(text: string, query: Uint8Array | undefined, host: string, onlyMatching: boolean) {
  const fields = /^[ \t]*(?:(@[^ \t]+)[ \t]+)?([^ \t]+)(?:[ \t]+([^ \t]+)[ \t]+([^ \t\r]+)(?:[ \t]+([\s\S]*))?)?/u.exec(text);
  if (!fields) return undefined;
  const [, marker, hosts, type] = fields;
  if (marker && marker !== "@cert-authority" && marker !== "@revoked") return onlyMatching ? false : undefined;
  let matched: boolean;
  if (hosts!.startsWith("|")) {
    const parts = hosts!.split("|");
    if (parts.length !== 4 || parts[1] !== "1" || parts[2]!.length !== 28) return undefined;
    const salt = base64ToBytes(parts[2]!);
    if (salt.length !== 20 || encodeBase64(salt) !== parts[2]) return undefined;
    matched = query === undefined || parts[3] === encodeBase64(hmac("sha1", salt, query));
  } else matched = query === undefined || matchesPatterns(host, asciiFold(hosts!));
  if (!matched && onlyMatching) return false;
  if (!type) return undefined;
  if (!/^(?:(?:ssh-(?:rsa|ed25519|dss)|rsa-sha2-(?:256|512)|ecdsa-sha2-nistp(?:256|384|521))(?:-cert-v01@openssh\.com)?|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)(?:-cert-v01)?@openssh\.com)$/u.test(type)) return undefined;
  return matched && fields;
}

function matchesPatterns(value: string, patterns: string): boolean {
  let matched = false;
  for (const pattern of patterns.split(",")) {
    const negative = pattern.startsWith("!");
    if (matchesGlob(value, negative ? pattern.slice(1) : pattern)) {
      if (negative) return false;
      matched = true;
    }
  }
  return matched;
}

async function collectSourceBytes(source: ByteSource, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let quantum = 0;
  let chunksRead = 0;
  for await (const chunk of readBytes(source, signal)) {
    total += chunk.byteLength;
    signal.throwIfAborted();
    quantum += Math.max(1, chunk.byteLength);
    if (quantum >= 16384 || ++chunksRead >= 128) {
      quantum = 0;
      chunksRead = 0;
      await yieldTurn(signal);
    }
    if (total > maxBytes) {
      throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    }
    if (chunk.byteLength > 0) chunks.push(chunk);
  }
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0]!;
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function readLimitedFile(context: CommandContext, path: string, maxBytes: number): Promise<Uint8Array> {
  try {
    const bytes = await readFuseFile(context.fs, path, { ...(maxBytes === Infinity ? {} : { maxBytes }), signal: context.signal });
    if (bytes.byteLength > maxBytes) {
      throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    }
    return bytes;
  } catch (error) {
    if (error instanceof FsError && error.code === "EFBIG") {
      throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
    }
    throw error;
  }
}

export function createSshKeygenCommand(options: SshCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "ssh-keygen",
    description: "OpenSSH authentication key and SSHSIG signature utility",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      const argv = getCommandArguments(context);
      const args = argv.args;
      const maxBytes = Math.min(
        limits.maxBufferedBytes,
        (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? limits.maxBufferedBytes,
      );

      const inspection = await inspectKeys(context, args, maxBytes);
      if (inspection) return inspection;

      let fileArg: string | undefined;
      let comment = `${context.env.USER || context.env.LOGNAME || "user"}@${context.env.HOSTNAME || "safe-bash"}`;
      let derivePub = false;
      let quiet = false;
      let showFingerprint = false;
      let password = "";
      let newPassword: string | undefined;
      let bits = 0, rounds = 16;
      let changePassphrase = false, changeComment = false, hostKeys = false;
      let commentProvided = false;
      let keyType = "ed25519";
      let findHost: Uint8Array<ArrayBuffer> | undefined;
      let removing = false, finding = false, hashing = false;
      let yAction: string | undefined;
      let namespace = "";
      const signatureOptions: string[] = [];
      let namespaceProvided = false;
      let allowedSignersFile: string | undefined;
      let signerIdentity: string | undefined;
      let signatureFile: string | undefined;
      let revocationFile: string | undefined;
      const positionalFiles: string[] = [];

      for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (arg === "--") { positionalFiles.push(...args.slice(i + 1)); break; }
        if (arg === "-" || !arg.startsWith("-")) { positionalFiles.push(arg); continue; }
        for (let j = 1; j < arg.length; j++) {
          const flag = arg[j]!;
          const takesValue = "fCNPbatFRYnIsrO".includes(flag);
          const offset = j + 1 < arg.length ? j + 1 : 0;
          const value = takesValue ? offset ? arg.slice(offset) : args[++i] : "";
          if (value === undefined || !"fCNPbatFRYnIsrOpcylHAq".includes(flag)) {
            await writeText(context.stderr, `ssh-keygen: unsupported option: -${flag}\n`);
            return { exitCode: 1 };
          }
          if (flag === "f") fileArg = value;
          else if (flag === "C") { comment = value; commentProvided = true; }
          else if (flag === "N") newPassword = value;
          else if (flag === "P") password = value;
          else if (flag === "b") bits = Number(value);
          else if (flag === "a") rounds = Number(value);
          else if (flag === "p") changePassphrase = true;
          else if (flag === "c") changeComment = true;
          else if (flag === "A") hostKeys = true;
          else if (flag === "t") keyType = value;
          else if (flag === "y") derivePub = true;
          else if (flag === "l") showFingerprint = true;
          else if (flag === "H") hashing = true;
          else if (flag === "F" || flag === "R") {
            finding ||= flag === "F";
            removing ||= flag === "R";
            findHost = Uint8Array.from(argv.bytes(i)!.subarray(offset));
          }
          else if (flag === "Y") yAction = value;
          else if (flag === "n") { namespace = value; namespaceProvided = true; }
          else if (flag === "I") signerIdentity = value;
          else if (flag === "s") signatureFile = value;
          else if (flag === "r") revocationFile = value;
          else if (flag === "O") signatureOptions.push(value);
          else if (flag === "q") quiet = true;
          if (takesValue) break;
        }
      }

      try {
        if ((removing || hashing) && showFingerprint) {
          await writeText(context.stderr, "Cannot use -l with -H or -R.\r\n" + keygenUsage);
          return { exitCode: 1 };
        }
        if (findHost !== undefined || hashing) {
          const file = fileArg ?? `${context.env.HOME || "/home/user"}/.ssh/known_hosts`;
          const path = !file || file.startsWith("/") ? file : file.startsWith("~/") ? (context.env.HOME || "/home/user") + "/" + file.slice(2) : context.cwd.replace(/\/$/, "") + "/" + file;
          let bytes: Uint8Array;
          try { bytes = await readLimitedFile(context, path, maxBytes); }
          catch (error) {
            context.signal.throwIfAborted();
            if (!(error instanceof FsError)) throw error;
            if (error.code === "EISDIR") {
              if (!removing && !hashing) return { exitCode: 1 };
              bytes = new Uint8Array();
            } else {
              if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
              await writeText(context.stderr, `Cannot stat ${file}: ${error.code === "ENOENT" ? "No such file or directory" : "Not a directory"}\r\n`);
              return { exitCode: 255 };
            }
          }
          const byteText = new TextDecoder("latin1");
          const host = asciiFold(byteText.decode(findHost));
          const utf8 = /utf-?8/i.test(context.env.LC_ALL || context.env.LC_CTYPE || context.env.LANG || "C");
          let found = false, invalid = false, retained = 0;
          let remaining = removing && !finding ? new Uint8Array(bytes.length + 1) : undefined;
          const hashedLines: Uint8Array[] = [];
          let hashedSize = 0, unhashed = false;
          const hashOutput = async (line: Uint8Array) => {
            if (finding) { await context.stdout.write(line); await writeText(context.stdout, "\n"); }
            else {
              hashedSize += line.length + 1;
              if (hashedSize > maxBytes) throw new PublicDiagnostic(`output exceeds maximum buffered size of ${maxBytes} bytes`);
              hashedLines.push(line);
            }
          };
          const removedLines: number[] = [];
          const printRemovedLines = async () => {
            for (const number of removedLines) {
              await writeText(context.stdout, "# Host ");
              await context.stdout.write(findHost!);
              await writeText(context.stdout, ` found: line ${number}\n`);
            }
          };
          for (let start = 0, number = 1; start < bytes.length; number++) {
            if (number % 128 === 0) await yieldTurn(context.signal);
            context.signal.throwIfAborted();
            const lf = bytes.indexOf(10, start);
            const end = lf < 0 ? bytes.length : lf;
            let line = bytes.subarray(start, end);
            const nul = line.indexOf(0);
            if (nul >= 0) line = line.subarray(0, nul);
            start = end + 1;
            const before = retained;
            if (remaining) { remaining.set(line, retained); retained += line.length; remaining[retained++] = 10; }
            const text = byteText.decode(line);
            if (/^[ \t]*(?:#|$)/u.test(text)) {
              if (hashing && !finding && !removing) await hashOutput(line);
              continue;
            }
            const fields = knownHostMatch(text, findHost, host, finding);
            if (fields === undefined && (removing || hashing)) {
              if (finding) { await context.stdout.write(line); await writeText(context.stdout, "\n"); }
              invalid = true;
              await writeText(context.stderr, `${file}:${number}: invalid line\r\n`);
            }
            if (!fields) continue;
            const [, marker, hosts, type, key, comment] = fields;
            if (hashing) {
              if (removing) continue;
              if (finding && !quiet) {
                await writeText(context.stdout, "# Host ");
                await context.stdout.write(findHost!);
                await writeText(context.stdout, ` found: line ${number} ${marker === "@revoked" ? "REVOKED" : marker ? "CA" : ""}\n`);
              }
              if (marker || hosts!.startsWith("|")) await hashOutput(line);
              else if (["*", "?", "!"].some(ch => hosts!.includes(ch))) {
                await writeText(context.stderr, `${file}:${number}: ignoring host name with wildcard: ${hosts}\n`);
                if (!finding) await hashOutput(line);
              } else {
                const offset = text.indexOf(hosts!);
                const hostBytes = line.subarray(offset, offset + hosts!.length);
                // OpenSSH folds ASCII hostnames before hashing and gives each alias its own salt.
                for (let start = 0, alias = 0; start < hostBytes.length; alias++) {
                  if (alias % 128 === 0) await yieldTurn(context.signal);
                  const comma = hostBytes.indexOf(44, start);
                  const end = comma < 0 ? hostBytes.length : comma;
                  const name = hostBytes.slice(start, end);
                  for (let i = 0; i < name.length; i++) if (name[i]! >= 65 && name[i]! <= 90) name[i]! += 32;
                  const salt = crypto.getRandomValues(new Uint8Array(20));
                  const prefix = textEncoder.encode(`|1|${encodeBase64(salt)}|${encodeBase64(hmac("sha1", salt, name))}`);
                  const suffix = line.subarray(offset + hosts!.length);
                  const output = new Uint8Array(prefix.length + suffix.length);
                  output.set(prefix); output.set(suffix, prefix.length);
                  await hashOutput(output);
                  start = end + 1;
                }
                unhashed = true;
              }
              found = true;
              continue;
            }
            if (removing && marker) {
              if (finding) { await context.stdout.write(line); await writeText(context.stdout, "\n"); }
              continue;
            }
            const publicKey = !removing && showFingerprint ? publicKeys(type + " " + key).next().value : undefined;
            if (!removing && showFingerprint && !publicKey) continue;
            if (!quiet && remaining) removedLines.push(number);
            if (!quiet && !remaining) {
              await writeText(context.stdout, "# Host ");
              await context.stdout.write(findHost!);
              await writeText(context.stdout, ` found: line ${number}${removing ? "" : " "}${marker === "@revoked" ? "REVOKED" : marker ? "CA" : ""}\n`);
            }
            if (removing) retained = before;
            else if (publicKey) {
              const label = comment ? " " + fingerprintLabel(line.subarray(line.length - comment.length), utf8) : "";
              await writeText(context.stdout, `${fingerprintLabel(findHost!, utf8)} ${publicKey.name} ${fingerprint(publicKey)}${label}\n`);
            } else {
              await context.stdout.write(line);
              await writeText(context.stdout, "\n");
            }
            found = true;
          }
          if (!removing && (!hashing || finding)) return { exitCode: found ? 0 : 1 };
          if (invalid) {
            await printRemovedLines();
            await writeText(context.stderr, `${file} is not a valid known_hosts file.\r\n${finding ? "" : "Not replacing existing known_hosts file because of errors\r\n"}`);
            return { exitCode: 1 };
          }
          if (!found && (!hashing || removing)) {
            await writeText(context.stderr, "Host ");
            await context.stderr.write(findHost!);
            await writeText(context.stderr, ` not found in ${file}\r\n`);
            return { exitCode: finding ? 1 : 0 };
          }
          if (hashing && !removing) {
            remaining = new Uint8Array(hashedSize);
            retained = 0;
            for (const line of hashedLines) { remaining.set(line, retained); retained += line.length; remaining[retained++] = 10; }
          }
          if (!remaining) return { exitCode: 0 };
          const fs = context.fs, io = { signal: context.signal };
          if (!fs.link || !fs.publish) throw new PublicDiagnostic("known_hosts replacement requires link and atomic publication");
          const parent = await resolveFuseParent(fs, path, io);
          try {
            const entry = await resolveFusePath(fs, path.slice(path.lastIndexOf("/") + 1), { ...io, root: parent.ino, followFinal: false });
            try {
              if (entry.attr.type !== "file" || !entry.attr.revision) throw new PublicDiagnostic("known_hosts replacement requires a regular versioned file");
              const backup = new TextEncoder().encode(path.slice(path.lastIndexOf("/") + 1) + ".old");
              let expectedBackup: FuseRevision | null = null;
              try {
                const old = await fs.lookup(parent.ino, backup, io);
                try {
                  if (old.attr.type === "directory") {
                    await writeText(context.stderr, `unlink ${file}.old: Is a directory\r\n`);
                    return { exitCode: 255 };
                  }
                  if (!old.attr.revision) throw new PublicDiagnostic("known_hosts backup requires a revision");
                  expectedBackup = old.attr.revision;
                } finally { await fs.forget(old.ino, 1); }
              } catch (error) {
                context.signal.throwIfAborted();
                if (!(error instanceof FsError && error.code === "ENOENT")) throw error;
              }
              const linked = await fs.link(entry.ino, parent.ino, backup, { ...io, expected: expectedBackup, ancestors: parent.ancestors });
              await fs.forget(linked.ino, 1);
              const current = linked.attr;
              if (!current.revision || current.size !== BigInt(bytes.length)) throw new PublicDiagnostic("known_hosts changed during update");
              const fh = await fs.open(entry.ino, { ...io, access: "read" });
              try {
                let offset = 0;
                while (offset < bytes.length) {
                  const chunk = await fs.read(entry.ino, fh, BigInt(offset), Math.min(65536, bytes.length - offset), io);
                  if (!chunk.length || chunk.some((byte, index) => byte !== bytes[offset + index])) throw new PublicDiagnostic("known_hosts changed during update");
                  offset += chunk.length;
                }
              } finally { await fs.release(entry.ino, fh); }
              await writeFileOutput(context, remaining.subarray(0, retained), async data => {
                const published = await fs.publish!(parent.ino, parent.name, toByteSource(data), {
                  ...io, mode: current.mode === undefined ? 0o600 : current.mode & 0o777,
                  expected: current.revision!, ancestors: parent.ancestors,
                });
                await fs.forget(published.ino, 1);
              });
            } finally { await entry.forget(); }
          } finally { await parent.forget(); }
          await printRemovedLines();
          await writeText(context.stdout, `${file} updated.\nOriginal contents retained as ${file}.old\n`);
          if (unhashed) await writeText(context.stderr, `WARNING: ${file}.old contains unhashed entries\nDelete this file to ensure privacy of hostnames\n`);
          return { exitCode: 0 };
        }

        if (yAction !== undefined) {
          if (yAction === "match-principals") {
            if (!fileArg || !signerIdentity) {
              throw new PublicDiagnostic("allowed signers file and signer identity are required for matching principals");
            }
            const allowed = textDecoder.decode(await readLimitedFile(context, pathPosix.resolve(context, fileArg), maxBytes));
            let matched = false;
            let lines = 0;
            for (const line of allowed.split("\n")) {
              if (++lines % 128 === 0) await yieldTurn(context.signal);
              const entry = parseAllowedSigner(line);
              if (entry && matchesPatterns(signerIdentity, entry.principals)) {
                await writeText(context.stdout, `${entry.principals}\n`);
                matched = true;
              }
            }
            if (!matched) await writeText(context.stderr, "No principal matched.\n");
            // OpenSSH returns SSH_ERR_KEY_NOT_FOUND (-46) as an unsigned exit status.
            return { exitCode: matched ? 0 : 210 };
          }

          if (yAction === "sign") {
            if (!namespace || !fileArg) {
              await writeText(context.stderr, `Too few arguments for sign: missing ${!namespace ? "namespace" : "key"}\n`);
              return { exitCode: 1 };
            }
            if (positionalFiles.includes("-") && positionalFiles.length > 1) {
              await writeText(context.stderr, "Cannot sign mix of paths and standard input\n");
              return { exitCode: 255 };
            }
            let hashName: "sha256" | "sha512" = "sha512";
            for (const option of signatureOptions) {
              if (option === "hashalg=sha256" || option === "hashalg=sha512") hashName = option.slice(8) as typeof hashName;
              else {
                await writeText(context.stderr, `Invalid option "${option}"\n`);
                return { exitCode: 255 };
              }
            }
            const keyPath = pathPosix.resolve(context, fileArg);
            let keyPem = textDecoder.decode(await readLimitedFile(context, keyPath, maxBytes));
            const signingPublicKey = keyPem.trimStart().startsWith("-----") ? undefined : publicKeys(keyPem).next().value;
            if (signingPublicKey) {
              const privatePath = keyPath.endsWith("-cert.pub") ? keyPath.slice(0, -9) : keyPath.endsWith(".pub") ? keyPath.slice(0, -4) : keyPath;
              if (privatePath === keyPath) throw new PublicDiagnostic("signing requires a private key file");
              keyPem = textDecoder.decode(await readLimitedFile(context, privatePath, maxBytes));
              const privateKey = sshKey({action: "public", key: keyPem, password});
              if (privateKey.fingerprint !== fingerprint(signingPublicKey)) throw new PublicDiagnostic("public and private signing keys do not match");
            }
            for (const targetFile of positionalFiles.length ? positionalFiles : ["-"]) {
              await yieldTurn(context.signal);
              let payload: Uint8Array;
              if (targetFile === "-") payload = await collectSourceBytes(context.stdin, maxBytes, context.signal);
              else {
                try { payload = await readLimitedFile(context, pathPosix.resolve(context, targetFile), maxBytes); }
                catch (error) {
                  context.signal.throwIfAborted();
                  if (!(error instanceof FsError) || (error.code !== "ENOENT" && error.code !== "ENOTDIR")) throw error;
                  await writeText(context.stderr, `Cannot open ${targetFile} for signing: ${error.code === "ENOENT" ? "No such file or directory" : "Not a directory"}\n`);
                  return { exitCode: 255 };
                }
              }
              if (!quiet) await writeText(context.stderr, targetFile === "-" ? "Signing data on standard input\n" : `Signing file ${targetFile}\n`);
              let {signature: armor} = sshKey({action: "sign", key: keyPem, password, namespace, hash: hashName, payload: Array.from(payload)});
              if (signingPublicKey?.cert) armor = encodeSignature(signingPublicKey.blob, decodeSignature(armor).tail);
              context.signal.throwIfAborted();
              if (targetFile !== "-") {
                const sigOutPath = `${pathPosix.resolve(context, targetFile)}.sig`;
                await writeFileOutput(context, textEncoder.encode(armor), data =>
                  writeFuseFile(context.fs, sigOutPath, data, {flag: "wx", signal: context.signal}),
                );
                if (!quiet) await writeText(context.stderr, `Write signature to ${targetFile}.sig\n`);
              } else await writeText(context.stdout, armor);
            }
            return {exitCode: 0};
          }

          if (yAction === "verify" || yAction === "check-novalidate" || yAction === "find-principals") {
            let verifyTime = Math.floor(Date.now() / 1000);
            for (const option of signatureOptions) {
              if (option.startsWith("verify-time=")) verifyTime = verificationTime(option.slice(12));
              else throw new PublicDiagnostic(`unsupported signature option: ${option}`);
            }
            const sigPath = pathPosix.resolve(context, signatureFile ?? positionalFiles[0] ?? "");
            const envelope = decodeSignature(textDecoder.decode(await readLimitedFile(context, sigPath, maxBytes)));
            const plainSignature = encodeSignature(envelope.key.plain, envelope.tail);
            const signature = sshKey({action: "signature", key: plainSignature});
            if (revocationFile && isRevoked(await readLimitedFile(context, pathPosix.resolve(context, revocationFile), maxBytes), envelope.key)) {
              throw new PublicDiagnostic("signing key is revoked");
            }

            if (yAction !== "find-principals" && (!namespaceProvided || signature.namespace !== namespace)) {
              throw new PublicDiagnostic("signature namespace does not match requested namespace");
            }
            if (yAction === "verify" || yAction === "find-principals") {
              allowedSignersFile = fileArg;
              if (!allowedSignersFile || (yAction === "verify" && !signerIdentity)) {
                throw new PublicDiagnostic("allowed signers file and signer identity are required for verification");
              }
              const asText = textDecoder.decode(await readLimitedFile(context, pathPosix.resolve(context, allowedSignersFile), maxBytes));
              const entries = asText.split("\n").map(parseAllowedSigner).filter(entry => entry !== undefined);
              const certificate = envelope.key.cert;
              if (certificate) {
                sshKey({action: "certificate", key: `${envelope.key.type} ${encodeBase64(envelope.key.blob)}`});
                if (certificate.kind !== 1 || certificate.critical.size || BigInt(verifyTime) < certificate.after || BigInt(verifyTime) >= certificate.before) {
                  throw new PublicDiagnostic("signing certificate is not valid");
                }
              }
              const matching = entries.filter(entry =>
                (entry.certificateAuthority
                  ? certificate && fingerprint(entry.key) === fingerprint(certificate.ca)
                    && certificate.principals.some(principal => matchesPatterns(principal, entry.principals) && (yAction === "find-principals" || principal === signerIdentity))
                  : fingerprint(entry.key) === signature.fingerprint)
                && verifyTime >= (entry.validAfter ?? 0) && verifyTime <= (entry.validBefore ?? Infinity)
                && (yAction === "find-principals" || matchesPatterns(namespace, entry.namespaces ?? "*")));
              if (yAction === "find-principals") {
                if (matching.length === 0) return { exitCode: 1 };
                await writeText(context.stdout, `${matching.flatMap(entry => entry.principals.split(",")).join("\n")}\n`);
                return { exitCode: 0 };
              }
              if (!matching.some(entry => matchesPatterns(signerIdentity!, entry.principals))) {
                throw new PublicDiagnostic("signer is not authorized by allowed signers");
              }
            }

            const payload = await collectSourceBytes(context.stdin, maxBytes, context.signal);
            sshKey({action: "verify", key: plainSignature, namespace, payload: Array.from(payload)});
            context.signal.throwIfAborted();
            await writeText(context.stdout, `Good "${signature.namespace}" signature${yAction === "verify" ? ` for ${signerIdentity}` : ""} with ${signature.algorithm} key ${signature.fingerprint}\n`);
            return { exitCode: 0 };
          }
          throw new PublicDiagnostic(`unsupported operation for -Y: "${yAction}"`);
        }

        if (!Number.isSafeInteger(bits) || bits < 0 || !Number.isSafeInteger(rounds) || rounds < 1 || rounds > 64) {
          throw new PublicDiagnostic("invalid key size or bcrypt rounds (1–64)");
        }
        if (derivePub || showFingerprint || changePassphrase || changeComment) {
          const keyPath = pathPosix.resolve(context, fileArg ?? `${context.env.HOME || "/home/user"}/.ssh/id_ed25519`);
          const original = changePassphrase || changeComment ? await statFusePath(context.fs, keyPath, {signal: context.signal}) : undefined;
          const content = textDecoder.decode(await readLimitedFile(context, keyPath, maxBytes));
          const key = sshKey({action: showFingerprint ? "fingerprint" : derivePub ? "public" : "rewrite", key: content, password, rounds,
            ...(changePassphrase ? {newPassword: newPassword ?? ""} : {}),
            ...(changeComment && commentProvided ? {comment} : {}),
          });
          context.signal.throwIfAborted();
          if (derivePub) await writeText(context.stdout, key.publicKey);
          else if (showFingerprint) await writeText(context.stdout, `${key.bits} ${key.fingerprint} ${key.comment || keyPath} (${key.algorithm})\n`);
          else {
            if (changeComment && !commentProvided) throw new PublicDiagnostic("comment change requires -C");
            if (changePassphrase && newPassword === undefined) throw new PublicDiagnostic("passphrase change requires -N");
            const parent = await resolveFuseParent(context.fs, keyPath, {signal: context.signal});
            try {
              if (parent.attr.permissions !== true || !context.fs.publish) throw new PublicDiagnostic("private key update requires permission support and atomic publication");
              const existing = await resolveFusePath(context.fs, keyPath.slice(keyPath.lastIndexOf("/") + 1), {root: parent.ino, followFinal: false, signal: context.signal});
              try {
                if (existing.attr.type !== "file" || !original?.revision) throw new PublicDiagnostic("private key update requires a regular versioned file");
                await writeFileOutput(context, textEncoder.encode(key.privateKey), async data => {
                  const published = await context.fs.publish!(parent.ino, parent.name, toByteSource(data), {mode: 0o600, expected: original.revision!, ancestors: parent.ancestors, signal: context.signal});
                  await context.fs.forget(published.ino, 1);
                });
              } finally { await existing.forget(); }
              if (changeComment) await writeFileOutput(context, textEncoder.encode(key.publicKey), data => writeFuseFile(context.fs, keyPath + ".pub", data, {mode: 0o644, signal: context.signal}));
            } finally { await parent.forget(); }
            if (!quiet) await writeText(context.stdout, changeComment ? "The comment in your key file has been changed.\n" : "Your identification has been saved with the new passphrase.\n");
          }
          return {exitCode: 0};
        }
        const types = hostKeys ? ["rsa", "ecdsa", "ed25519"] : [keyType];
        for (const type of types) {
          const outPath = pathPosix.resolve(context, hostKeys ? `${fileArg ?? ""}/etc/ssh/ssh_host_${type}_key` : fileArg ?? `${context.env.HOME || "/home/user"}/.ssh/id_${type}`);
          if (hostKeys) {
            try { await statFusePath(context.fs, outPath, {signal: context.signal}); continue; }
            catch (error) { if (!(error instanceof FsError && error.code === "ENOENT")) throw error; }
          }
          await yieldTurn(context.signal);
          const key = sshKey({action: "generate", keyType: type, bits: hostKeys ? 0 : bits, rounds, comment, newPassword: hostKeys ? "" : newPassword ?? ""});
          context.signal.throwIfAborted();
          await mkdirFusePath(context.fs, pathPosix.dirname(outPath), {recursive: true, signal: context.signal});
          const parent = await resolveFuseParent(context.fs, outPath, {signal: context.signal});
          try {
            if (parent.attr.permissions !== true) throw new PublicDiagnostic("private key creation requires permission support");
            for (const path of [outPath, outPath + ".pub"]) {
              try { await statFusePath(context.fs, path, {signal: context.signal}); }
              catch (error) { if (error instanceof FsError && error.code === "ENOENT") continue; throw error; }
              throw new PublicDiagnostic(`refusing to replace existing file: ${path}`);
            }
            await writeFileOutput(context, textEncoder.encode(key.privateKey), data => writeFuseFile(context.fs, outPath.slice(outPath.lastIndexOf("/") + 1), data, {root: parent.ino, mode: 0o600, flag: "wx", signal: context.signal}));
            await writeFileOutput(context, textEncoder.encode(key.publicKey), data => writeFuseFile(context.fs, outPath + ".pub", data, {mode: 0o644, flag: "wx", signal: context.signal}));
            if (!quiet) await writeText(context.stdout, `Generating public/private ${type} key pair.\nYour identification has been saved in ${outPath}\nYour public key has been saved in ${outPath}.pub\nThe key fingerprint is:\n${key.fingerprint} ${comment}\n`);
          } finally { await parent.forget(); }
        }
        return {exitCode: 0};
      } catch (err) {
        context.signal.throwIfAborted();
        const msg = err instanceof Error ? err.message : String(err);
        await writeText(context.stderr, `ssh-keygen: ${msg}\n`);
        if (yAction === "verify") await writeText(context.stdout, "Could not verify signature.\n");
        // OpenSSH treats loading/decoding a private key for -y as fatal.
        // PublicDiagnostic covers our usage and buffering policy failures.
        return { exitCode: derivePub && !(err instanceof PublicDiagnostic) ? 255 : 1 };
      }
    },
  };
}

const sshUsage = `usage: ssh [-46AaCfGgKkMNnqsTtVvXxYy] [-B bind_interface] [-b bind_address]
           [-c cipher_spec] [-D [bind_address:]port] [-E log_file]
           [-e escape_char] [-F configfile] [-I pkcs11] [-i identity_file]
           [-J destination] [-L address] [-l login_name] [-m mac_spec]
           [-O ctl_cmd] [-o option] [-P tag] [-p port] [-R address]
           [-S ctl_path] [-W host:port] [-w local_tun[:remote_tun]]
           destination [command [argument ...]]
       ssh [-Q query_option]
`;

function sshVis(byte: number): string {
  if (byte === 92) return "\\\\";
  return byte >= 32 && byte < 127 || [7, 8, 9, 10, 13].includes(byte)
    ? String.fromCharCode(byte) : "\\" + byte.toString(8).padStart(3, "0");
}

function sshConfigPort(body: Uint8Array): { bytes: Uint8Array; extra: boolean } | string {
  let end = body.length;
  while (end && [32, 9, 10, 12, 13].includes(body[end - 1]!)) end--;
  if (!end) return 'no argument after keyword "port"';
  const bytes: number[] = [];
  let count = 0;
  for (let i = 0; i < end && body[i] !== 35;) {
    count++;
    let quote = 0;
    while (i < end) {
      let c = body[i++]!;
      const next = body[i];
      if (c === 92 && (next === 39 || next === 34 || next === 92 || (!quote && next === 32))) {
        c = body[i++]!;
      } else if (quote === c) {
        quote = 0;
        continue;
      } else if (!quote) {
        if (c === 32 || c === 9) break;
        if (c === 39 || c === 34) { quote = c; continue; }
      }
      if (count === 1) bytes.push(c);
    }
    if (quote) return "invalid quotes";
    while (body[i] === 32 || body[i] === 9) i++;
  }
  return bytes.length ? { bytes: Uint8Array.from(bytes), extra: count > 1 } : "Missing argument.";
}

interface SshInvocation {
  config: SshConfig;
  destination: string;
  configFile: string | undefined;
  dumpConfig: boolean;
  command: readonly string[];
}

function* parseSsh(args: readonly string[], argv?: ReturnType<typeof getCommandArguments>): Generator<string, string | SshInvocation | { status: number; stderr: string } | { badPort: number; offset: number }, number> {
  let dumpConfig = false;
  let port = 0;
  const settings: SshConfig = new Map();
  let configFile: string | undefined;
  let command: readonly string[] = [];
  let destination: string | undefined;
  let options = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (options && arg === "--") { options = false; continue; }
    if (options && arg.startsWith("-") && arg.length > 1) {
      for (let j = 1; j < arg.length; j++) {
        const flag = arg[j]!;
        if (flag === "V") return { status: 0, stderr: "OpenSSH_9.8p1, OpenSSL 3.3.2 3 Sep 2024\n" };
        if (flag === "G") dumpConfig = true;
        if (flag === "1") return { status: 255, stderr: "SSH protocol v.1 is no longer supported\r\n" };
        const switches: Record<string, readonly [string, string]> = {
          "4": ["addressfamily", "inet"], "6": ["addressfamily", "inet6"],
          A: ["forwardagent", "yes"], a: ["forwardagent", "no"], C: ["compression", "yes"],
          n: ["stdinnull", "yes"], f: ["forkafterauthentication", "yes"],
          N: ["sessiontype", "none"], s: ["sessiontype", "subsystem"],
          T: ["requesttty", "no"], t: ["requesttty", "yes"],
          X: ["forwardx11", "yes"], x: ["forwardx11", "no"], Y: ["forwardx11trusted", "yes"],
          q: ["loglevel", "QUIET"], v: ["loglevel", "DEBUG"], g: ["gatewayports", "yes"],
          M: ["controlmaster", "true"],
        };
        const setting = switches[flag];
        if (setting) { settings.set(setting[0], [setting[1]]); continue; }
        if ("2G".includes(flag)) continue;
        if (!"BbcDEeFIiJLlmOoPpQRSWw".includes(flag)) {
          const byte = argv?.bytes(i)?.[j] ?? textEncoder.encode(arg.slice(j))[0]!;
          const label = sshVis(byte);
          return { status: 255, stderr: `unknown option -- ${label}\r\n${sshUsage}` };
        }
        const offset = j + 1 < arg.length ? j + 1 : 0;
        const value = offset ? arg.slice(offset) : args[++i];
        if (value === undefined) return { status: 255, stderr: `option requires an argument -- ${flag}\r\n${sshUsage}` };
        if (flag === "Q") {
          const output = querySsh(value);
          return output ?? {status: 255, stderr: `Unsupported query "${value}"\r\n`};
        }
        const keyword = flag === "o" && /^[ \t\r\n]*port(?=[ \t\r\n=]|\f[ \t\r\n\f]*$|$)[ \t\r\n]*=?[ \t\r\n]*/i.exec(value);
        const config = keyword ? sshConfigPort((argv?.bytes(i)?.subarray(offset) ?? textEncoder.encode(value)).subarray(keyword[0].length)) : undefined;
        if (typeof config === "string") return { status: 255, stderr: `command-line line 0: ${config}\r\n` };
        if (config || (flag === "p" && !port)) {
          const word = config ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(config.bytes) : value;
          const numeric = /^[\t-\r ]*\+?[0-9]+$/u.exec(word);
          let parsed = numeric?.[0] === word ? Number(word) : 0;
          if (!(parsed > 0 && parsed <= 65535)) parsed = yield word;
          if (!parsed) {
            if (!config) return { badPort: i, offset };
            let message = "command-line line 0: Bad port '";
            for (const byte of config.bytes) {
              message += sshVis(byte);
              if (message.length >= 1021) break;
            }
            return { status: 255, stderr: (message + "'.").slice(0, 1021) + "\r\n" };
          }
          if (config?.extra) return { status: 255, stderr: "command-line line 0: keyword port extra arguments at end of line\r\n" };
          port ||= parsed;
          setSshOption(settings, "port", [String(port)]);
        } else if (flag === "F") configFile = value;
        else if (flag === "o") {
          try {
            const entry = configLine(value);
            if (!entry) throw new PublicDiagnostic("missing configuration option");
            setSshOption(settings, entry.key, entry.values);
          } catch (error) {
            return {status: 255, stderr: `command-line line 0: ${error instanceof Error ? error.message : String(error)}\r\n`};
          }
        } else if (flag !== "p") {
          const keywords: Record<string, string> = {c: "ciphers", m: "macs", l: "user", i: "identityfile", J: "proxyjump", B: "bindinterface", b: "bindaddress", S: "controlpath", P: "tag", e: "escapechar", L: "localforward", R: "remoteforward", D: "dynamicforward"};
          const key = keywords[flag];
          if (!key) return {status: 255, stderr: `ssh: unsupported option in sandbox: -${flag}\n`};
          setSshOption(settings, key, [value]);
        }
        break;
      }
    } else if (destination === undefined) {
      const at = arg.lastIndexOf("@");
      if (at > 0) setSshOption(settings, "user", [arg.slice(0, at)]);
      destination = arg.slice(at + 1);
    } else {
      command = args.slice(i);
      break;
    }
  }
  if (destination === undefined) return { status: 255, stderr: sshUsage };
  return {config: settings, configFile, destination, dumpConfig, command};
}

export function evalSyncSsh(args: readonly string[]): string | undefined {
  try {
    const result = parseSsh(args).next();
    return result.done && typeof result.value === "string" ? result.value : undefined;
  } catch { return undefined; }
}

async function servicePort(context: CommandContext, service: string, maxBytes: number): Promise<number> {
  let port = 0;
  try {
    const bytes = await readLimitedFile(context, "/etc/services", maxBytes);
    for (const line of textDecoder.decode(bytes).split("\n")) {
      const [name, socket, ...aliases] = line.split("#", 1)[0]!.trim().split(/[ \t]+/u);
      if (name !== service && !aliases.includes(service)) continue;
      if (!socket || !/^[0-9]+\/tcp$/u.test(socket)) continue;
      const number = Number(socket.slice(0, -4));
      if (number > 0 && number <= 65535) { port = number; break; }
    }
  } catch (error) {
    if (!(error instanceof FsError && (error.code === "ENOENT" || error.code === "EACCES"))) throw error;
  }
  return port;
}

export function createSshCommand(options: SshCommandsOptions = {}): CommandDefinition {
  const limits = settings(options);
  return {
    name: "ssh",
    description: "OpenSSH remote login and Git transport client",
    runtimeIdentity: commandRuntimeIdentity,
    async execute(context: CommandContext): Promise<CommandResult> {
      context.signal.throwIfAborted();
      const argv = getCommandArguments(context);
      try {
        const parser = parseSsh(argv.args, argv);
        let result = parser.next();
        while (!result.done) {
          const port = await servicePort(context, result.value, limits.maxBufferedBytes);
          result = parser.next(port);
        }
        if (typeof result.value === "string") {
          if (textEncoder.encode(result.value).byteLength > limits.maxBufferedBytes) throw new PublicDiagnostic(`output exceeds maximum buffered size of ${limits.maxBufferedBytes} bytes`);
          await writeText(context.stdout, result.value);
          return { exitCode: 0 };
        }
        if ("badPort" in result.value) {
          await writeText(context.stderr, "Bad port '");
          await writeBytes(context.stderr, argv.bytes(result.value.badPort)!.subarray(result.value.offset), context.signal);
          await writeText(context.stderr, "'\n");
          return { exitCode: 255 };
        }
        if ("status" in result.value) {
          await writeText(context.stderr, result.value.stderr);
          return {exitCode: result.value.status};
        }
        const {config, configFile, destination, dumpConfig, command} = result.value;
        await resolveSshConfig(context, config, destination, configFile, limits.maxBufferedBytes);
        const portValue = config.get("port")![0]!;
        const numeric = /^[\t-\r ]*\+?[0-9]+$/u.exec(portValue);
        let port = numeric?.[0] === portValue ? Number(portValue) : 0;
        if (!(port > 0 && port <= 65535)) port = await servicePort(context, portValue, limits.maxBufferedBytes);
        if (!port) throw new PublicDiagnostic(`Bad port '${portValue}'.`);
        config.set("port", [String(port)]);
        const user = config.get("user")![0]!, hostname = config.get("hostname")![0]!;
        let output: string;
        if (dumpConfig) output = `host ${destination}\n` + [...config].flatMap(([key, values]) => values.map(value => `${key} ${value}\n`)).join("");
        else if (command.length || config.has("remotecommand")) output = `ssh:${user}@${hostname}:${port} ${command.length ? command.join(" ") : config.get("remotecommand")![0]}\n`;
        else {
          await writeText(context.stderr, `Hi ${user}! You've successfully authenticated, but ${hostname} does not provide interactive shell access.\n`);
          return {exitCode: 1};
        }
        if (textEncoder.encode(output).byteLength > limits.maxBufferedBytes) throw new PublicDiagnostic(`output exceeds maximum buffered size of ${limits.maxBufferedBytes} bytes`);
        await writeText(context.stdout, output);
        return {exitCode: 0};
      } catch (error) {
        context.signal.throwIfAborted();
        await writeText(context.stderr, `ssh: ${error instanceof Error ? error.message : String(error)}\n`);
        return {exitCode: 255};
      }
    },
  };
}

export function createSshCommands(options: SshCommandsOptions = {}): readonly CommandDefinition[] {
  return [createSshCommand(options), createSshKeygenCommand(options)];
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
