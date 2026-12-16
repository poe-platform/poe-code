import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { Arguments, der, Io } from "./io.js";
import { manageKey, normalizeKey } from "./signatures.js";

const curves: Record<string, string> = {
  prime256v1: "P-256",
  "P-256": "P-256",
  secp384r1: "P-384",
  "P-384": "P-384",
  secp521r1: "P-521",
  "P-521": "P-521",
};
export async function importKey(input: Uint8Array, format = "PEM", publicKey = false, hash = "SHA-256"): Promise<CryptoKey> {
  const normalized = normalizeKey(der(input, format), publicKey);
  const algorithm = normalized.algorithm === "RSA" ? { name: "RSASSA-PKCS1-v1_5", hash }
    : normalized.algorithm === "Ed25519" ? { name: "Ed25519" }
      : { name: "ECDSA", namedCurve: normalized.algorithm };
  return crypto.subtle.importKey(publicKey ? "spki" : "pkcs8", normalized.bytes, algorithm, true, [publicKey ? "verify" : "sign"]);
}

export async function publicPart(privateKey: CryptoKey): Promise<CryptoKey> {
  const jwk = await crypto.subtle.exportKey("jwk", privateKey);
  for (const name of ["d", "p", "q", "dp", "dq", "qi", "oth"] as const) delete jwk[name];
  jwk.key_ops = ["verify"];
  return crypto.subtle.importKey("jwk", jwk, privateKey.algorithm, true, ["verify"]);
}

export async function generate(algorithm: string, bits: number, curve: string, maxBits: number, hash = "SHA-256"): Promise<CryptoKeyPair> {
  if (algorithm === "RSA") {
    if (!Number.isSafeInteger(bits) || bits < 512 || bits > maxBits || bits % 8) throw new PublicDiagnostic(`RSA size must be a multiple of 8 from 512 to ${maxBits}`);
    return crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: bits, publicExponent: new Uint8Array([1, 0, 1]), hash }, true, ["sign", "verify"]);
  }
  if (algorithm === "EC") {
    const selected = curves[curve];
    if (!selected) throw new PublicDiagnostic(`unsupported curve: ${curve}`);
    return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: selected }, true, ["sign", "verify"]);
  }
  if (algorithm === "ED25519") return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
  throw new PublicDiagnostic(`unsupported key algorithm: ${algorithm}`);
}

export function signingAlgorithm(key: CryptoKey, hash = "SHA-256"): Algorithm | EcdsaParams {
  return key.algorithm.name === "ECDSA" ? { name: "ECDSA", hash } : key.algorithm;
}

export async function keys(sub: string, args: readonly string[], io: Io, maxBits: number, maxIterations: number): Promise<void> {
  const a = new Arguments(args, "-pubout -pubin -noout -text -modulus -check -genkey -genparam -noenc -nodes -traditional -3 -F4 -RSAPublicKey_in -RSAPublicKey_out", "-in -out -inform -outform -algorithm -pkeyopt -name -paramfile");
  const generating = ["genrsa", "genpkey", "ecparam"].includes(sub);
  if (a.positional.length > (sub === "genrsa" ? 1 : 0)) throw new PublicDiagnostic("unexpected key argument");
  const format = a.get("-outform", "PEM");
  if (format !== "PEM" && format !== "DER") throw new PublicDiagnostic("format must be PEM or DER");
  const parameters = a.has("-genparam") || sub === "ecparam" && !a.has("-genkey");
  const flags = [sub, format];
  for (const name of ["-pubout", "-pubin", "-noout", "-text", "-modulus", "-check", "-traditional", "-RSAPublicKey_out"]) {
    if (a.has(name)) flags.push(name.slice(1));
  }
  if (a.has("-RSAPublicKey_in")) flags.push("pubin");
  if (parameters) flags.push("parameters");
  if (sub === "ec" || sub === "ecparam" && a.has("-genkey") || sub === "rsa" && format === "DER") flags.push("traditional");
  // ecparam's -noout suppresses parameters, not the generated key.
  if (sub === "ecparam" && a.has("-genkey") && a.has("-noout")) flags.splice(flags.indexOf("noout"), 1);
  let input: Uint8Array;
  if (generating) {
    if (a.has("-genparam") && a.has("-paramfile")) throw new PublicDiagnostic("-genparam cannot be combined with -paramfile");
    const algorithm = a.get("-algorithm", a.has("-paramfile") ? "" : sub === "ecparam" ? "EC" : "RSA").toUpperCase();
    const options = [...a.values.get("-pkeyopt") ?? []];
    if (sub === "genrsa") options.push(`rsa_keygen_bits:${a.positional[0] ?? 2048}`);
    if (a.has("-3") || a.has("-F4")) options.push(`rsa_keygen_pubexp:${a.has("-3") ? 3 : 65537}`);
    if (a.has("-name")) options.push(`ec_paramgen_curve:${a.get("-name")}`);
    if (options.some(option => option.includes("\n") || option.includes("\r"))) throw new PublicDiagnostic("invalid key option");
    const params = a.has("-paramfile") ? der(await io.read(a.get("-paramfile")), "PEM") : new Uint8Array();
    io.context.signal.throwIfAborted();
    input = manageKey(params, [algorithm, parameters ? "parameters" : "key", ...options], true, Math.min(maxBits, 0xffffffff), Math.min(maxIterations, 0xffffffff));
  } else {
    if (a.has("-genparam") || a.has("-paramfile") || a.has("-pkeyopt")) throw new PublicDiagnostic("key generation option requires genpkey");
    input = der(await io.read(a.get("-in")), a.get("-inform", "PEM"));
  }
  if (!parameters) {
    let normalized: ReturnType<typeof normalizeKey> | undefined;
    try { normalized = normalizeKey(input, flags.includes("pubin")); } catch { /* DH, DSA and Ed448 are admitted by Rust. */ }
    if (normalized) {
      const key = await importKey(input, "DER", flags.includes("pubin"));
      input = new Uint8Array(await crypto.subtle.exportKey(key.type === "public" ? "spki" : "pkcs8", key));
    }
  }
  io.context.signal.throwIfAborted();
  const output = manageKey(input, flags);
  if (output.length) await io.write(output, a.get("-out"));
}
