import { fingerprint, publicKeys } from "./key-material.js";
import {inspectKeys} from "./key-inspection.js";
import { resolveFuseParent, resolveFusePath, type FuseRevision } from "safe-bash-contracts/filesystem";
import { readFuseFile, statFusePath, writeFuseFile, removeFusePath, mkdirFusePath } from "safe-bash-contracts/filesystem";
import { formatSshSignature, sshSignaturePayload, parseSshSignature, sshEd25519PubkeyBlob, parseOpenSshEd25519PrivateKey, parseOpenSshEd25519PublicKey, formatOpenSshEd25519PrivateKey } from "safe-bash-byte-codec-engine/ssh";
import { RustHash, hmac } from "safe-bash-checksum-engine/hash";
import { deriveEd25519PublicKey, signEd25519, verifyEd25519 } from "safe-bash-checksum-engine/ed25519";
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
  resolve(cwd: string, target: string): string {
    const expanded = target.startsWith("~/") ? `/home/user/${target.slice(2)}` : target;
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

function matchesGlob(value: string, pattern: string): boolean {
  let v = 0;
  let p = 0;
  let star = -1;
  let retry = 0;
  while (v < value.length) {
    if (pattern[p] === "?" || pattern[p] === value[v]) { v++; p++; }
    else if (pattern[p] === "*") { star = p++; retry = v; }
    else if (star >= 0) { p = star + 1; v = ++retry; }
    else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}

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

function parseAllowedSigner(line: string): { principals: string; namespaces?: string; pubKey: Uint8Array } | undefined {
  const text = line.trim();
  if (!text || text.startsWith("#")) return undefined;
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === " " || char === "\t")) {
      if (field) { fields.push(field); field = ""; }
    } else field += char;
  }
  if (quoted) return undefined;
  if (field) fields.push(field);
  const principals = fields[0];
  let index = 1;
  let namespaces: string | undefined;
  if (fields[index] !== "ssh-ed25519") {
    const options = fields[index++];
    // Fail closed for certificate and validity options that this implementation cannot enforce.
    if (!options?.startsWith('namespaces="') || !options.endsWith('"')) return undefined;
    namespaces = options.slice(12, -1);
    if (!namespaces || namespaces.includes('"')) return undefined;
  }
  if (!principals || fields[index] !== "ssh-ed25519" || !fields[index + 1]) return undefined;
  const key = parseOpenSshEd25519PublicKey(`${fields[index]} ${fields[index + 1]}`);
  return key ? { principals, ...(namespaces === undefined ? {} : { namespaces }), pubKey: key.pubKey } : undefined;
}

function computeFingerprintSha256(pubKey: Uint8Array): string {
  const blob = sshEd25519PubkeyBlob(pubKey);
  const digest = new RustHash("sha256").update(blob).digest();
  return `SHA256:${encodeBase64(digest).replace(/=+$/g, "")}`;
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
      const args = getCommandArguments(context).args;
      const maxBytes = Math.min(
        limits.maxBufferedBytes,
        (context as { limits?: { maxInputBytes?: number } }).limits?.maxInputBytes ?? limits.maxBufferedBytes,
      );

      const inspection = await inspectKeys(context, args, maxBytes);
      if (inspection) return inspection;

      let fileArg: string | undefined;
      let comment = "user@safe-bash";
      let derivePub = false;
      let quiet = false;
      let showFingerprint = false;
      let encrypt = false;
      let keyType = "ed25519";
      let findHost: Uint8Array<ArrayBuffer> | undefined;
      let removing = false, finding = false, hashing = false;
      let yAction: string | undefined;
      let namespace = "file";
      let namespaceProvided = false;
      let allowedSignersFile: string | undefined;
      let signerIdentity: string | undefined;
      let signatureFile: string | undefined;
      const positionalFiles: string[] = [];

      for (let i = 0; i < args.length; i++) {
        const a = args[i]!;
        if (a === "-f" && i + 1 < args.length) fileArg = args[++i];
        else if (a === "-C" && i + 1 < args.length) comment = args[++i]!;
        else if (a === "-N" && i + 1 < args.length) encrypt = args[++i] !== "";
        else if (a === "-t" && i + 1 < args.length) keyType = args[++i]!;
        else if (a === "-y") derivePub = true;
        else if (a === "-l") showFingerprint = true;
        else if (a === "-H") hashing = true;
        else if (a === "-F" && i + 1 < args.length) { finding = true; findHost = Uint8Array.from(getCommandArguments(context).bytes(++i)!); }
        else if (a === "-R" && i + 1 < args.length) { removing = true; findHost = Uint8Array.from(getCommandArguments(context).bytes(++i)!); }
        else if (a === "-Y" && i + 1 < args.length) yAction = args[++i];
        else if (a === "-n" && i + 1 < args.length) { namespace = args[++i]!; namespaceProvided = true; }
        else if (a === "-I" && i + 1 < args.length) signerIdentity = args[++i];
        else if (a === "-s" && i + 1 < args.length) signatureFile = args[++i];
        else if (a === "-q") quiet = true;
        else if (!a.startsWith("-")) positionalFiles.push(a);
        else {
          await writeText(context.stderr, `ssh-keygen: unsupported option: ${a}\n`);
          return { exitCode: 1 };
        }
      }

      try {
        if ((removing || hashing) && showFingerprint) {
          await writeText(context.stderr, "Cannot use -l with -H or -R.\r\n" + keygenUsage);
          return { exitCode: 1 };
        }
        if (findHost !== undefined || hashing) {
          const file = fileArg ?? "/home/user/.ssh/known_hosts";
          const path = !file || file.startsWith("/") ? file : file.startsWith("~/") ? "/home/user/" + file.slice(2) : context.cwd.replace(/\/$/, "") + "/" + file;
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
            const allowed = textDecoder.decode(await readLimitedFile(context, pathPosix.resolve(context.cwd, fileArg), maxBytes));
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
            return { exitCode: matched ? 0 : 1 };
          }

          if (yAction === "sign") {
            const keyPath = pathPosix.resolve(context.cwd, fileArg ?? "/home/user/.ssh/id_ed25519");
            const keyPem = textDecoder.decode(await readLimitedFile(context, keyPath, maxBytes));
            const parsed = parseOpenSshEd25519PrivateKey(keyPem);
            if (!parsed) throw new PublicDiagnostic(`invalid OpenSSH Ed25519 key: ${keyPath}`);
            try {
              const publicKey = deriveEd25519PublicKey(parsed.seed);
              if (parsed.pubKey.length !== publicKey.length || !publicKey.every((byte, i) => byte === parsed.pubKey[i])) {
                throw new PublicDiagnostic(`invalid OpenSSH Ed25519 key: ${keyPath}`);
              }

              const targetFile = positionalFiles[0];
              const payload = targetFile
                ? await readLimitedFile(context, pathPosix.resolve(context.cwd, targetFile), maxBytes)
                : await collectSourceBytes(context.stdin, maxBytes, context.signal);
              const msgHash = new RustHash("sha512").update(payload).digest();

              const namespaceBytes = textEncoder.encode(namespace), hashAlgorithm = textEncoder.encode("sha512");
              const rawSig = signEd25519(sshSignaturePayload(namespaceBytes, hashAlgorithm, msgHash), parsed.seed);
              const armor = formatSshSignature(parsed.pubKey, namespaceBytes, hashAlgorithm, rawSig);
              if (targetFile) {
                const sigOutPath = `${pathPosix.resolve(context.cwd, targetFile)}.sig`;
                await writeFileOutput(context, textEncoder.encode(armor), data =>
                  writeFuseFile(context.fs, sigOutPath, data, { signal: context.signal }),
                );
                await writeText(context.stdout, `Signing file ${targetFile}\nWrite signature to ${targetFile}.sig\n`);
              } else {
                await writeText(context.stdout, armor);
              }
              return { exitCode: 0 };
            } finally {
              parsed.seed.fill(0);
            }
          }

          if (yAction === "verify" || yAction === "check-novalidate" || yAction === "find-principals") {
            const sigPath = pathPosix.resolve(context.cwd, signatureFile ?? positionalFiles[0] ?? "");
            const sigPem = textDecoder.decode(await readLimitedFile(context, sigPath, maxBytes));
            const {pubKey, namespace: sigNs, hashAlgorithm: hashAlg, signature: rawSig} = parseSshSignature(sigPem);

            if (yAction !== "find-principals" && (!namespaceProvided || textDecoder.decode(sigNs) !== namespace)) {
              throw new PublicDiagnostic("signature namespace does not match requested namespace");
            }
            if (yAction === "verify" || yAction === "find-principals") {
              allowedSignersFile = fileArg;
              if (!allowedSignersFile || (yAction === "verify" && !signerIdentity)) {
                throw new PublicDiagnostic("allowed signers file and signer identity are required for verification");
              }
              const asText = textDecoder.decode(await readLimitedFile(context, pathPosix.resolve(context.cwd, allowedSignersFile), maxBytes));
              const entries = asText.split("\n").map(parseAllowedSigner).filter(entry => entry !== undefined);
              const matching = entries.filter(entry => entry.pubKey.every((byte, index) => byte === pubKey[index])
                && (yAction === "find-principals" || matchesPatterns(namespace, entry.namespaces ?? "*")));
              if (yAction === "find-principals") {
                if (matching.length === 0) return { exitCode: 1 };
                await writeText(context.stdout, `${matching.map(entry => entry.principals).join("\n")}\n`);
                return { exitCode: 0 };
              }
              if (!matching.some(entry => matchesPatterns(signerIdentity!, entry.principals))) {
                throw new PublicDiagnostic("signer is not authorized by allowed signers");
              }
            }

            const hashName = textDecoder.decode(hashAlg);
            if (hashName !== "sha256" && hashName !== "sha512") throw new PublicDiagnostic("unsupported SSHSIG hash algorithm");
            const payload = await collectSourceBytes(context.stdin, maxBytes, context.signal);
            const msgHash = new RustHash(hashName).update(payload).digest();
            const valid = verifyEd25519(rawSig, sshSignaturePayload(sigNs, hashAlg, msgHash), pubKey);
            if (!valid) {
              await writeText(context.stderr, "Signature verification failed\n");
              return { exitCode: 1 };
            }
            const fp = computeFingerprintSha256(pubKey);
            await writeText(
              context.stdout,
              `Good "${textDecoder.decode(sigNs)}" signature for ${signerIdentity ?? "principal"} with ED25519 key ${fp}\n`,
            );
            return { exitCode: 0 };
          }
          throw new PublicDiagnostic(`unsupported operation for -Y: "${yAction}"`);
        }

        if (derivePub) {
          const keyPath = pathPosix.resolve(context.cwd, fileArg ?? "/home/user/.ssh/id_ed25519");
          const pem = textDecoder.decode(await readLimitedFile(context, keyPath, maxBytes));
          const parsed = parseOpenSshEd25519PrivateKey(pem);
          if (!parsed) throw new PublicDiagnostic(`invalid OpenSSH private key: ${keyPath}`);
          const pubLine = `ssh-ed25519 ${encodeBase64(sshEd25519PubkeyBlob(parsed.pubKey))} ${parsed.comment}\n`;
          await writeText(context.stdout, pubLine);
          return { exitCode: 0 };
        }

        if (showFingerprint) {
          const keyPath = pathPosix.resolve(context.cwd, fileArg ?? "/home/user/.ssh/id_ed25519.pub");
          const content = textDecoder.decode(await readLimitedFile(context, keyPath, maxBytes));
          const privParsed = parseOpenSshEd25519PrivateKey(content);
          const pubParsed = privParsed ?? parseOpenSshEd25519PublicKey(content);
          if (!pubParsed) throw new PublicDiagnostic(`not a public key file: ${keyPath}`);
          const fp = computeFingerprintSha256(pubParsed.pubKey);
          await writeText(context.stdout, `256 ${fp} ${pubParsed.comment || keyPath} (ED25519)\n`);
          return { exitCode: 0 };
        }

        if (encrypt) throw new PublicDiagnostic("encrypted private key generation is unsupported");
        if (keyType !== "ed25519") throw new PublicDiagnostic("only Ed25519 key generation is supported");
        const outPath = pathPosix.resolve(context.cwd, fileArg ?? "/home/user/.ssh/id_ed25519");
        const dirPath = pathPosix.dirname(outPath);
        await mkdirFusePath(context.fs, dirPath, { recursive: true, signal: context.signal });
        const parent = await resolveFuseParent(context.fs, outPath, { signal: context.signal });
        try {
        if (parent.attr.permissions !== true) throw new PublicDiagnostic("private key creation requires permission support");
        const seed = new Uint8Array(32);
        let pubKey: Uint8Array, privPem: string;
        try {
          globalThis.crypto.getRandomValues(seed);
          pubKey = deriveEd25519PublicKey(seed);
          privPem = formatOpenSshEd25519PrivateKey(seed, pubKey, comment, globalThis.crypto.getRandomValues(new Uint32Array(1))[0]!);
        } finally { seed.fill(0); }
        const pubLine = `ssh-ed25519 ${encodeBase64(sshEd25519PubkeyBlob(pubKey))} ${comment}\n`;
        await writeFileOutput(context, textEncoder.encode(privPem), data =>
          writeFuseFile(context.fs, outPath.slice(outPath.lastIndexOf("/") + 1), data, { root: parent.ino, mode: 0o600, flag: "wx", signal: context.signal }),
        );
        await writeFileOutput(context, textEncoder.encode(pubLine), data =>
          writeFuseFile(context.fs, `${outPath.slice(outPath.lastIndexOf("/") + 1)}.pub`, data, { root: parent.ino, mode: 0o644, flag: "wx", signal: context.signal }),
        );
        const fp = computeFingerprintSha256(pubKey);
        await writeText(
          context.stdout,
          `Generating public/private ed25519 key pair.\nYour identification has been saved in ${outPath}\nYour public key has been saved in ${outPath}.pub\nThe key fingerprint is:\n${fp} ${comment}\n`,
        );
        return { exitCode: 0 };
        } finally { await parent.forget(); }
      } catch (err) {
        context.signal.throwIfAborted();
        const msg = err instanceof Error ? err.message : String(err);
        await writeText(context.stderr, `ssh-keygen: ${msg}\n`);
        return { exitCode: 1 };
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

function* parseSsh(args: readonly string[], argv?: ReturnType<typeof getCommandArguments>): Generator<string, string | { status: number; stderr: string } | { badPort: number; offset: number }, number> {
  let dumpConfig = false;
  let port = 0;
  let user = "git";
  let identityFile = "/home/user/.ssh/id_ed25519";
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
        if ("246AaCfGgKkMNnqsTtVvXxYy".includes(flag)) continue;
        if (!"BbcDEeFIiJLlmOoPpQRSWw".includes(flag)) {
          const byte = argv?.bytes(i)?.[j] ?? textEncoder.encode(arg.slice(j))[0]!;
          const label = sshVis(byte);
          return { status: 255, stderr: `unknown option -- ${label}\r\n${sshUsage}` };
        }
        const offset = j + 1 < arg.length ? j + 1 : 0;
        const value = offset ? arg.slice(offset) : args[++i];
        if (value === undefined) return { status: 255, stderr: `option requires an argument -- ${flag}\r\n${sshUsage}` };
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
        } else if (flag === "l") user = value;
        else if (flag === "i") identityFile = value;
        break;
      }
    } else if (destination === undefined) {
      const at = arg.lastIndexOf("@");
      if (at > 0) user = arg.slice(0, at);
      destination = arg.slice(at + 1);
    } else {
      if (!dumpConfig) return `ssh:${user}@${destination}:${port || 22} ${args.slice(i).join(" ")}\n`;
      break;
    }
  }
  if (destination === undefined) return { status: 255, stderr: sshUsage };
  if (dumpConfig) return `user ${user}\nhostname ${destination}\nport ${port || 22}\nidentityfile ${identityFile}\n`;
  return { status: 1, stderr: `Hi ${user}! You've successfully authenticated, but ${destination} does not provide interactive shell access.\n` };
}

export function evalSyncSsh(args: readonly string[]): string | undefined {
  const result = parseSsh(args).next();
  return result.done && typeof result.value === "string" ? result.value : undefined;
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
      const parser = parseSsh(argv.args, argv);
      let result = parser.next();
      while (!result.done) {
        let port = 0;
        try {
          const bytes = await readLimitedFile(context, "/etc/services", limits.maxBufferedBytes);
          for (const line of textDecoder.decode(bytes).split("\n")) {
            const [name, socket, ...aliases] = line.split("#", 1)[0]!.trim().split(/[ \t]+/u);
            if (name !== result.value && !aliases.includes(result.value)) continue;
            if (!socket || !/^[0-9]+\/tcp$/u.test(socket)) continue;
            const number = Number(socket.slice(0, -4));
            if (number > 0 && number <= 65535) { port = number; break; }
          }
        } catch (error) {
          if (!(error instanceof FsError && (error.code === "ENOENT" || error.code === "EACCES"))) throw error;
        }
        result = parser.next(port);
      }
      if (typeof result.value === "string") {
        await writeText(context.stdout, result.value);
        return { exitCode: 0 };
      }
      if ("badPort" in result.value) {
        await writeText(context.stderr, "Bad port '");
        await writeBytes(context.stderr, argv.bytes(result.value.badPort)!.subarray(result.value.offset), context.signal);
        await writeText(context.stderr, "'\n");
        return { exitCode: 255 };
      }
      await writeText(context.stderr, result.value.stderr);
      return { exitCode: result.value.status };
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
