import {createHasher} from "safe-bash-checksum-engine";
import {md5} from "safe-bash-checksum-engine/md5";
import {sha256} from "safe-bash-checksum-engine/sha256";
import {RustAes} from "safe-bash-checksum-engine/aes";
import {hmac} from "@noble/hashes/hmac.js";
import {sha3_224, sha3_256, sha3_384, sha3_512, shake128, shake256} from "@noble/hashes/sha3.js";
import {blake2b, blake2s} from "@noble/hashes/blake2.js";
import {concatBytes} from "@noble/hashes/utils.js";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {yieldTurn} from "safe-bash-contracts/yield";
import {Arguments, hex, Io, unhex, utf8} from "./io.js";
import {signatureOperation} from "./public-key.js";

export const hashes = {
  md5, sha256,
  sha1: /* @__PURE__ */ createHasher("sha1"),
  sha224: /* @__PURE__ */ createHasher("sha224"),
  sha384: /* @__PURE__ */ createHasher("sha384"),
  sha512: /* @__PURE__ */ createHasher("sha512"),
  ripemd160: /* @__PURE__ */ createHasher("ripemd160"),
  "sha3-224": sha3_224, "sha3-256": sha3_256, "sha3-384": sha3_384, "sha3-512": sha3_512,
  shake128, shake256, blake2b512: blake2b, blake2s256: blake2s,
};
type HashName = keyof typeof hashes;

export async function digest(sub: string, args: readonly string[], io: Io): Promise<number> {
  const a = new Arguments(args, `${Object.keys(hashes).map(name => `-${name}`).join(" ")} -binary -hex -r -c`, "-hmac -mac -macopt -xoflen -sign -verify -prverify -signature -out -keyform -sigopt");
  let name: HashName = Object.hasOwn(hashes, sub) ? sub as HashName : "sha256";
  for (const option of a.values.keys()) if (Object.hasOwn(hashes, option.slice(1))) name = option.slice(1) as HashName;
  const xof = name === "shake128" || name === "shake256";
  if (a.has("-xoflen") && !xof) throw new PublicDiagnostic("-xoflen requires SHAKE");
  const length = xof ? a.integer("-xoflen", name === "shake128" ? 16 : 32, Math.min(io.maxBytes, 0x7fffffff)) : hashes[name].outputLen;
  const mac = a.has("-hmac") ? "HMAC" : a.get("-mac").toUpperCase();
  if (a.has("-hmac") && a.has("-mac")) throw new PublicDiagnostic("choose one MAC operation");
  if (a.has("-macopt") && !a.has("-mac")) throw new PublicDiagnostic("-macopt requires -mac");
  if (mac && !["HMAC", "CMAC"].includes(mac)) throw new PublicDiagnostic(`unsupported MAC: ${mac}`);
  if (xof && mac) throw new PublicDiagnostic("SHAKE does not support MAC operations");
  if (a.has("-sign") || a.has("-verify") || a.has("-prverify")) {
    if (mac || xof || a.positional.length > 1 || a.has("-sign") && (a.has("-verify") || a.has("-prverify"))) throw new PublicDiagnostic("sign/verify requires one input and one operation");
    return signatureOperation(a, io, false, name);
  }
  if (a.has("-signature")) throw new PublicDiagnostic("-signature requires -verify");
  if (a.has("-sigopt")) throw new PublicDiagnostic("-sigopt requires a signing or verification operation");
  let key: Uint8Array | undefined, cipher = "";
  const output: Uint8Array[] = [];
  let size = 0;
  try {
    if (a.has("-hmac")) {
      if (utf8.encode(a.get("-hmac")).length > io.maxBytes) throw new PublicDiagnostic("MAC key exceeds buffered limit");
      key = utf8.encode(a.get("-hmac"));
    }
    let optionBytes = 0;
    for (const option of a.values.get("-macopt") ?? []) {
      optionBytes += utf8.encode(option).length;
      if (optionBytes > io.maxBytes) throw new PublicDiagnostic("MAC options exceed buffered limit");
      const colon = option.indexOf(":"), control = option.slice(0, colon), value = option.slice(colon + 1);
      if (colon < 0) throw new PublicDiagnostic("MAC options require name:value");
      if (control === "key" || control === "hexkey") {
        key?.fill(0);
        key = control === "key" ? utf8.encode(value) : unhex(value);
      } else if (control === "cipher" && mac === "CMAC") cipher = value.toLowerCase();
      else throw new PublicDiagnostic(`unsupported MAC option: ${control}`);
    }
    if (mac && !key) throw new PublicDiagnostic("MAC requires a key");
    if (mac === "CMAC" && !["aes-128-cbc", "aes-192-cbc", "aes-256-cbc"].some(name => name === cipher && key!.length === Number(name.split("-")[1]) / 8)) {
      throw new PublicDiagnostic("CMAC requires an AES-CBC cipher and matching key length");
    }
    for (const file of a.positional.length ? a.positional : [undefined]) {
      const input = await io.read(file);
      const result = mac === "CMAC" ? await cmac(key!, input, io.context.signal)
        : mac ? hmac(hashes[name], key!, input)
        : xof ? (name === "shake128" ? shake128 : shake256)(input, {dkLen: length}) : hashes[name](input);
      const label = mac === "CMAC" ? "" : name.startsWith("sha3-") ? name.toUpperCase()
        : name === "ripemd160" ? "RIPEMD-160"
        : name.startsWith("shake") ? `SHAKE-${name.slice(5)}`
        : name.startsWith("sha") && name !== "sha1" ? `SHA2-${name.slice(3)}`
        : name.startsWith("blake2") ? `${name.slice(0, 7).toUpperCase()}-${name.slice(7)}` : name.toUpperCase();
      const encoded = a.has("-c") && !a.has("-r") ? Array.from(result, byte => byte.toString(16).padStart(2, "0")).join(":") : hex(result);
      const rendered = a.has("-binary") && !a.has("-hex") ? result : utf8.encode(a.has("-r") ? `${encoded} *${file ?? "stdin"}\n` : `${file && mac ? mac + (label ? "-" : "") : ""}${label}(${file ?? "stdin"})= ${encoded}\n`);
      size += rendered.length;
      if (size > io.maxBytes) throw new PublicDiagnostic("digest output exceeds buffered limit");
      output.push(rendered);
      await yieldTurn(io.context.signal);
    }
    await io.write(concatBytes(...output), a.get("-out"));
    return 0;
  } finally {key?.fill(0);}
}

async function cmac(key: Uint8Array, input: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
  const aes = new RustAes(key), iv = new Uint8Array(16);
  let subkey: Uint8Array | undefined;
  try {
    subkey = aes.encryptCbc(iv, iv, false);
    const complete = input.length > 0 && input.length % 16 === 0;
    for (let round = 0; round < (complete ? 1 : 2); round++) {
      let carry = 0;
      for (let i = 15; i >= 0; i--) {
        const value = subkey[i]!;
        subkey[i] = (value << 1) | carry;
        carry = value >>> 7;
      }
      if (carry) subkey[15]! ^= 0x87;
    }
    const lastOffset = Math.max(0, Math.ceil(input.length / 16) - 1) * 16;
    for (let offset = 0; offset < lastOffset; offset += 65536) {
      const encrypted = aes.encryptCbc(input.subarray(offset, Math.min(offset + 65536, lastOffset)), iv, false);
      iv.set(encrypted.subarray(encrypted.length - 16));
      encrypted.fill(0);
      await yieldTurn(signal);
    }
    const last = new Uint8Array(16);
    last.set(input.subarray(lastOffset));
    if (!complete) last[input.length - lastOffset] = 0x80;
    for (let i = 0; i < 16; i++) last[i]! ^= subkey[i]!;
    try {return aes.encryptCbc(last, iv, false);} finally {last.fill(0);}
  } finally {aes.destroy(); iv.fill(0); subkey?.fill(0);}
}
