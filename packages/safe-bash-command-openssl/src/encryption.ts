import { encodeBase64 } from "safe-bash-byte-codec-engine";
import { RustHash } from "safe-bash-checksum-engine";
import { RustAes } from "safe-bash-checksum-engine/aes";
import { concatBytes } from "@noble/hashes/utils.js";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { writeText } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { Arguments, Io, hex, text, unbase64, unhex, utf8 } from "./io.js";
import { deriveLegacyKey, RustCipher } from "./signatures.js";

const ciphers = new Map<string, { name: string; keyLength: number; blockLength: number; ivLength: number; mode: string }>();
for (const [family, widths, modes] of [
  ["aes", [128, 192, 256], ["cbc", "ctr", "ecb", "cfb", "cfb1", "cfb8", "ofb"]],
  ["aria", [128, 192, 256], ["cbc", "ctr", "ecb", "cfb", "cfb1", "cfb8", "ofb"]],
  ["camellia", [128, 192, 256], ["cbc", "ctr", "ecb", "cfb", "cfb1", "cfb8", "ofb"]],
  ["sm4", [128], ["cbc", "ctr", "ecb", "cfb", "ofb"]],
  ["des-ede", [128], ["cbc", "ecb", "cfb", "ofb"]],
  ["des-ede3", [192], ["cbc", "ecb", "cfb", "cfb1", "cfb8", "ofb"]],
] as const) {
  for (const width of widths) {
    const base = widths.length === 1 ? family : `${family}-${width}`;
    for (const mode of modes) {
      const blockLength = family.startsWith("des-") ? 8 : 16;
      const name = `${base}-${mode}`;
      ciphers.set(`-${name}`, { name, keyLength: width / 8, blockLength, ivLength: mode === "ecb" ? 0 : blockLength, mode });
    }
    ciphers.set(`-${widths.length === 1 ? family : `${family}${width}`}`, ciphers.get(`-${base}-${family.startsWith("des-") ? "ecb" : "cbc"}`)!);
  }
}
ciphers.set("-des3", ciphers.get("-des-ede3-cbc")!);
ciphers.set("-chacha20", { name: "chacha20", keyLength: 32, blockLength: 1, ivLength: 16, mode: "stream" });
export const cipherFlags = [...ciphers.keys()].sort();

export async function encrypt(args: readonly string[], io: Io, maxIterations: number, maxPasswordBytes: number): Promise<void> {
  const a = new Arguments(args, `${cipherFlags.join(" ")} -d -e -a -base64 -A -salt -nosalt -pbkdf2 -nopad -p -P -list -ciphers`, "-k -pass -K -iv -S -iter -in -out -md -saltlen");
  if (a.positional.length) throw new PublicDiagnostic("unexpected enc argument");
  if (a.has("-list") || a.has("-ciphers")) {
    await io.write(`Supported ciphers:\n${cipherFlags.map((flag, index) => flag.padEnd(26) + ((index + 1) % 3 ? "" : "\n")).join("").trimEnd()}\n`);
    return;
  }
  const selected = cipherFlags.filter(c => a.has(c));
  const encoded = a.has("-a") || a.has("-base64");
  if (!selected.length && encoded) {
    const input = await io.read(a.get("-in"));
    await io.write(a.has("-d") ? unbase64(text.decode(input)) : encodeBase64(input, a.has("-A") ? 0 : 64) + (a.has("-A") || !input.length ? "" : "\n"), a.get("-out"));
    return;
  }
  if (selected.length !== 1) throw new PublicDiagnostic("select one supported cipher");
  const { name, keyLength, ivLength, blockLength, mode } = ciphers.get(selected[0]!)!;
  const digest = (["md5", "sha1", "sha256", "sha384", "sha512"] as const).find(hash => hash === a.get("-md", "sha256").toLowerCase().split("-").join(""));
  if (!digest) throw new PublicDiagnostic("unsupported derivation digest");
  const decrypt = a.has("-d"), pbkdf2 = a.has("-pbkdf2") || a.has("-iter");
  const iterations = a.integer("-iter", 10000, maxIterations);
  const saltLength = a.integer("-saltlen", 8, 16);
  let password: string | undefined;
  if (a.has("-pass")) password = await io.password(a.get("-pass"));
  else if (a.has("-k")) password = a.get("-k");
  if (password !== undefined && utf8.encode(password).length > maxPasswordBytes) throw new PublicDiagnostic("password exceeds maximum password size");
  if (password === undefined && !a.has("-K")) throw new PublicDiagnostic("password required: use -k or -pass");
  let input: Uint8Array<ArrayBuffer> | undefined;
  const salted = !a.has("-nosalt") && password !== undefined;
  let salt = new Uint8Array();
  if (salted) {
    const length = pbkdf2 ? saltLength : 8;
    if (a.has("-S")) salt = await sizedHex(a.get("-S"), length, io);
    else if (decrypt) {
      input = await io.read(a.get("-in"));
      if (encoded) input = unbase64(text.decode(input));
      if (input.length < 8 + length || text.decode(input.subarray(0, 8)) !== "Salted__") throw new PublicDiagnostic("bad magic number in encrypted input");
      salt = input.slice(8, 8 + length);
      input = input.slice(8 + length);
    } else salt = globalThis.crypto.getRandomValues(new Uint8Array(length));
  }
  let key: Uint8Array<ArrayBuffer> | undefined, iv: Uint8Array<ArrayBuffer> | undefined;
  let cipher: RustAes | RustCipher | undefined, transformed: Uint8Array | undefined;
  try {
    if (password !== undefined) {
      let derived: Uint8Array<ArrayBuffer> | undefined;
      const bytes = utf8.encode(password);
      try {
        derived = pbkdf2
          ? await RustHash.pbkdf2Async(digest, bytes, salt, iterations, keyLength + ivLength, io.context.signal)
          : deriveLegacyKey(bytes, salt, keyLength + ivLength, digest);
        key = derived.slice(0, keyLength);
        iv = derived.slice(keyLength);
      } finally { bytes.fill(0); derived?.fill(0); }
    }
    if (a.has("-K")) { key?.fill(0); key = await sizedHex(a.get("-K"), keyLength, io); }
    if (a.has("-iv")) { iv?.fill(0); iv = await sizedHex(a.get("-iv"), ivLength, io); }
    if (!iv && ivLength === 0) iv = new Uint8Array();
    if (!key || !iv) throw new PublicDiagnostic("IV required: use -iv");
    if (a.has("-p") || a.has("-P")) {
      await io.write(`${salted ? `salt=${hex(salt).toUpperCase()}\n` : ""}key=${hex(key).toUpperCase()}\n${ivLength ? `iv =${hex(iv).toUpperCase()}\n` : ""}`);
      if (a.has("-P")) return;
    }
    if (!input) {
      input = await io.read(a.get("-in"));
      if (decrypt && encoded) input = unbase64(text.decode(input));
    }
    io.context.signal.throwIfAborted();
    const blockMode = mode === "cbc" || mode === "ecb", autoPad = blockMode && !a.has("-nopad");
    const padding = autoPad && !decrypt ? blockLength - input.length % blockLength : 0;
    const sharedAes = name.startsWith("aes-") && (mode === "cbc" || mode === "ctr");
    cipher = sharedAes ? new RustAes(key) : new RustCipher(name, key, iv, decrypt);
    transformed = new Uint8Array(input.length + padding);
    let written = 0;
    if (cipher instanceof RustAes) {
      for (let offset = 0; offset < input.length || offset === 0; offset += 65536) {
        io.context.signal.throwIfAborted();
        const chunk = input.subarray(offset, offset + 65536), last = offset + chunk.length === input.length;
        const bytes = mode === "ctr" ? cipher.xorCtr(chunk, iv) : decrypt ? cipher.decryptCbc(chunk, iv, last && autoPad) : cipher.encryptCbc(chunk, iv, last && autoPad);
        try {
          transformed.set(bytes, written); written += bytes.length;
          if (mode === "cbc" && !last) iv.set(decrypt ? chunk.subarray(chunk.length - 16) : bytes.subarray(bytes.length - 16));
        } finally { bytes.fill(0); }
        await yieldTurn(io.context.signal);
      }
    } else {
      transformed.set(input);
      if (padding) transformed.fill(padding, input.length);
      for (let offset = 0; offset < transformed.length || offset === 0; offset += 65536) {
        io.context.signal.throwIfAborted();
        const bytes = cipher.transform(transformed.subarray(offset, offset + 65536));
        try { transformed.set(bytes, offset); } finally { bytes.fill(0); }
        await yieldTurn(io.context.signal);
      }
      written = transformed.length;
      if (autoPad && decrypt) {
        const count = transformed[written - 1];
        if (!count || count > blockLength || count > written || transformed.subarray(written - count).some(byte => byte !== count)) throw new PublicDiagnostic("bad decrypt");
        written -= count;
      }
    }
    let result: Uint8Array = transformed.subarray(0, written);
    if (!decrypt && salted && !a.has("-S")) result = concatBytes(utf8.encode("Salted__"), salt, result);
    await io.write(!decrypt && encoded ? encodeBase64(result, a.has("-A") ? 0 : 64) + (a.has("-A") ? "" : "\n") : result, a.get("-out"));
  } finally { cipher?.destroy(); key?.fill(0); iv?.fill(0); transformed?.fill(0); }
}

async function sizedHex(value: string, length: number, io: Io): Promise<Uint8Array<ArrayBuffer>> {
  if (Array.from(value.toLowerCase()).some(c => !"0123456789abcdef".includes(c))) throw new PublicDiagnostic("invalid hex value");
  if (value.length !== length * 2) await writeText(io.context.stderr, value.length < length * 2
    ? "hex string is too short, padding with zero bytes to length\n" : "hex string is too long, ignoring excess\n");
  return unhex(value.slice(0, length * 2).padEnd(length * 2, "0"));
}
