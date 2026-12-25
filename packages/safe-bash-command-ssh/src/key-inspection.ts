import {encodeBase64} from "safe-bash-byte-codec-engine";
import {RustHash} from "safe-bash-checksum-engine/hash";
import {FsError, readBytes, writeText, type CommandContext, type CommandResult} from "safe-bash-contracts";
import {readFuseFile, writeFuseFile} from "safe-bash-contracts/filesystem";
import {writeFileOutput} from "safe-bash-contracts/filesystem-output-budget";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {yieldTurn} from "safe-bash-contracts/yield";
import {bubblebabble, exportKey, fingerprint, importKey, parseKey, publicKeys, randomArt, text, type PublicKey} from "./key-material.js";
import {inspectCertificate, signCertificate, unsigned, validity} from "./key-certificates.js";
import {encodeKrl, listKrl, parseKrl, revocationSections, revoked} from "./key-revocation.js";

export async function inspectKeys(context: CommandContext, args: readonly string[], maxBytes: number): Promise<CommandResult | undefined> {
  const flags = new Map<string, string[]>(), files: string[] = [];
  let unknown = "";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {files.push(...args.slice(i + 1)); break;}
    if (!arg.startsWith("-") || arg === "-") {files.push(arg); continue;}
    for (let n = 1; n < arg.length; n++) {
      const flag = arg[n]!;
      const takesValue = "abCEfFImMnNOPRrstVwYzZ".includes(flag);
      const value = takesValue ? (arg.slice(n + 1) || args[++i]) : "";
      if (value === undefined) {unknown = "option requires an argument: -" + flag; break;}
      flags.set(flag, [...(flags.get(flag) ?? []), value]);
      if (takesValue) break;
    }
  }
  if (flags.has("Y") || flags.has("F") || flags.has("R")) return undefined;
  if (!["l", "B", "e", "i", "r", "L", "s", "k", "Q"].some(f => flags.has(f))) return undefined;
  let exitCode = 1;
  try {
    if (unknown) throw new PublicDiagnostic(unknown);
    for (const flag of flags.keys()) if (!"lBveiLhkgQuqfEmrIsnVOzPC".includes(flag)) throw new PublicDiagnostic("unsupported option: -" + flag);
    const value = (flag: string) => flags.get(flag)?.at(-1);
    const has = (flag: string) => flags.has(flag);
    const algorithm = value("E") ?? "sha256";
    if (algorithm !== "md5" && algorithm !== "sha256") throw new PublicDiagnostic("invalid fingerprint hash: " + algorithm);
    const format = (value("m") ?? "RFC4716").toUpperCase();
    if (!["RFC4716", "PKCS8", "PEM"].includes(format)) throw new PublicDiagnostic("unsupported key format: " + format);
    const operations = [has("i"), has("e"), has("r"), has("L"), has("k"), has("Q"), has("s") && !has("k"), (has("l") || has("B")) && !has("Q")];
    if (operations.filter(Boolean).length !== 1) throw new PublicDiagnostic("incompatible key inspection operations");
    if (has("u") && !has("k")) throw new PublicDiagnostic("-u requires -k");
    const path = (name: string) => name.startsWith("/") ? name : name.startsWith("~/") ? (context.env.HOME || "/home/user") + "/" + name.slice(2) : context.cwd + "/" + name;
    const read = async (name: string): Promise<Uint8Array> => {
      context.signal.throwIfAborted();
      try {
        if (name !== "-") return await readFuseFile(context.fs, path(name), {signal: context.signal, ...(maxBytes === Infinity ? {} : {maxBytes})});
        const chunks: Uint8Array[] = []; let total = 0;
        for await (const bytes of readBytes(context.stdin, context.signal)) {
          total += bytes.length;
          if (total > maxBytes) {
            exitCode = 1;
            throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
          }
          chunks.push(bytes); await yieldTurn(context.signal);
        }
        const result = new Uint8Array(total); let offset = 0;
        for (const bytes of chunks) {result.set(bytes, offset); offset += bytes.length;} return result;
      } catch (error) {
        if (error instanceof FsError && error.code === "EFBIG") {
          exitCode = 1;
          throw new PublicDiagnostic(`input exceeds maximum buffered size of ${maxBytes} bytes`);
        }
        throw error;
      }
    };
    const keys = async (name: string): Promise<PublicKey[]> => {
      const result: PublicKey[] = [];
      for (const key of publicKeys(text(await read(name)))) {result.push(key); if (result.length % 128 === 0) await yieldTurn(context.signal);}
      if (!result.length) throw new PublicDiagnostic("not a public key file: " + name);
      return result;
    };
    const write = async (name: string, bytes: Uint8Array) => {
      if (bytes.length > maxBytes) throw new PublicDiagnostic(`output exceeds maximum buffered size of ${maxBytes} bytes`);
      await writeFileOutput(context, bytes, data => writeFuseFile(context.fs, path(name), data, {signal: context.signal, mode: 0o644}));
    };
    if (has("k")) {
      const output = value("f"); if (!output || !files.length) throw new PublicDiagnostic("KRL output and input files are required");
      const old = has("u") ? parseKrl(await read(output)) : undefined;
      const ca = value("s") ? (await keys(value("s")!))[0] : undefined;
      const sections = [...(old?.sections ?? [])];
      for (const file of files) {sections.push(...revocationSections(text(await read(file)), ca)); await yieldTurn(context.signal);}
      const bytes = encodeKrl(sections, value("z") === undefined ? old?.version ?? 0n : unsigned(value("z")!), value("C") ?? old?.comment ?? "");
      parseKrl(bytes);
      await write(output, bytes);
      if (!has("q")) for (const file of files) await writeText(context.stdout, "Revoking from " + file + "\n");
      return {exitCode: 0};
    }
    if (has("Q")) {
      if (!value("f")) throw new PublicDiagnostic("KRL file is required");
      const krl = parseKrl(await read(value("f")!));
      if (has("l")) await writeText(context.stdout, listKrl(krl));
      let found = false;
      for (const file of files) for (const key of await keys(file)) {
        const match = revoked(krl, key); found ||= match;
        if (!has("q")) await writeText(context.stdout, `${file} (${key.comment || file}): ${match ? "REVOKED" : "ok"}\n`);
        await yieldTurn(context.signal);
      }
      return {exitCode: found ? 1 : 0};
    }
    if (has("s")) {
      if (value("I") === undefined || !files.length) throw new PublicDiagnostic("certificate identity and public key files are required");
      const privateKey = text(await read(value("s")!)), interval = validity(value("V"));
      const serialValue = value("z") ?? "0", increment = serialValue.startsWith("+"); let serial = unsigned(increment ? serialValue.slice(1) : serialValue);
      const principals = value("n")?.split(",") ?? [];
      if (principals.some(p => !p)) throw new PublicDiagnostic("empty certificate principal");
      for (const file of files) {
        const selected = (await keys(file))[0]!;
        const blob = signCertificate(selected, privateKey, value("I")!, principals, has("h"), serial, interval, flags.get("O") ?? []);
        const cert = parseKey(blob), output = (file.endsWith(".pub") ? file.slice(0, -4) : file) + "-cert.pub";
        await write(output, new TextEncoder().encode(`${cert.type} ${encodeBase64(blob)}${selected.comment ? " " + selected.comment : ""}\n`));
        if (!has("q")) await writeText(context.stderr, `Signed ${has("h") ? "host" : "user"} key ${output}: id "${value("I")}" serial ${serial}\n`);
        if (increment) serial = unsigned((serial + 1n).toString());
        await yieldTurn(context.signal);
      }
      return {exitCode: 0};
    }
    if (files.length) throw new PublicDiagnostic("unexpected operand: " + files[0]);
    // Once options are valid, key reads, parsing and conversion fail fatally.
    exitCode = 255;
    const file = value("f") ?? `${context.env.HOME || "/home/user"}/.ssh/id_ed25519.pub`;
    if (has("i")) {
      const key = importKey(text(await read(file)), format);
      await writeText(context.stdout, `${key.type} ${encodeBase64(key.blob)}\n`);
      return {exitCode: 0};
    }
    for (const key of await keys(file)) {
      if (has("L")) await writeText(context.stdout, inspectCertificate(key, file, algorithm));
      else if (has("e")) {await writeText(context.stdout, exportKey(key, format)); break;}
      else if (has("r")) {
        const type = ({RSA: 1, DSA: 2, ECDSA: 3, ED25519: 4} as Record<string, number>)[key.name.replace("-CERT", "")];
        if (!type) throw new PublicDiagnostic("unsupported SSHFP key type");
        for (const [hash, number] of [["sha1", 1], ["sha256", 2]] as const) {
          const digest = new RustHash(hash).update(key.plain).digest(), hex = [...digest].map(b => b.toString(16).padStart(2, "0")).join("");
          await writeText(context.stdout, `${value("r")} IN ${has("g") ? `TYPE44 \\# ${digest.length + 2} 0${type} 0${number}` : `SSHFP ${type} ${number}`} ${hex}\n`);
        }
      } else {
        await writeText(context.stdout, `${key.bits} ${has("B") ? bubblebabble(key) : fingerprint(key, algorithm)} ${key.comment || "no comment"} (${key.name})\n`);
        if (has("v")) await writeText(context.stdout, randomArt(key, algorithm));
      }
      await yieldTurn(context.signal);
    }
    return {exitCode: 0};
  } catch (error) {
    context.signal.throwIfAborted();
    await writeText(context.stderr, `ssh-keygen: ${error instanceof Error ? error.message : String(error)}\n`);
    return {exitCode};
  }
}
