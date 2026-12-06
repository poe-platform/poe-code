import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { Arguments, der, hex, Io, pem, unbase64, unhex } from "./io.js";
import { normalizeKey } from "./signatures.js";

const curves: Record<string, { name: string; oid: string }> = {
  prime256v1: { name: "P-256", oid: "06082a8648ce3d030107" },
  "P-256": { name: "P-256", oid: "06082a8648ce3d030107" },
  secp384r1: { name: "P-384", oid: "06052b81040022" },
  "P-384": { name: "P-384", oid: "06052b81040022" },
  secp521r1: { name: "P-521", oid: "06052b81040023" },
  "P-521": { name: "P-521", oid: "06052b81040023" },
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
    return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: selected.name }, true, ["sign", "verify"]);
  }
  if (algorithm === "ED25519") return crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as Promise<CryptoKeyPair>;
  throw new PublicDiagnostic(`unsupported key algorithm: ${algorithm}`);
}

export function signingAlgorithm(key: CryptoKey, hash = "SHA-256"): Algorithm | EcdsaParams {
  return key.algorithm.name === "ECDSA" ? { name: "ECDSA", hash } : key.algorithm;
}

export async function keys(sub: string, args: readonly string[], io: Io, maxBits: number): Promise<void> {
  const a = new Arguments(args, "-pubout -pubin -noout -text -modulus -check -genkey -noenc -nodes", "-in -out -inform -outform -algorithm -pkeyopt -name");
  const generating = ["genrsa", "genpkey", "ecparam"].includes(sub);
  let key: CryptoKey;
  if (generating) {
    let bits = Number(a.positional[0] ?? 2048);
    let curve = a.get("-name", "prime256v1");
    for (const option of a.values.get("-pkeyopt") ?? []) {
      if (option.startsWith("rsa_keygen_bits:")) bits = Number(option.slice(16));
      else if (option.startsWith("ec_paramgen_curve:")) curve = option.slice(18);
      else throw new PublicDiagnostic(`unsupported key option: ${option}`);
    }
    if (sub === "ecparam" && !a.has("-genkey")) {
      const selected = curves[curve];
      if (!selected) throw new PublicDiagnostic(`unsupported curve: ${curve}`);
      if (a.has("-text")) await io.write(`ASN1 OID: ${curve}\n`);
      if (!a.has("-noout")) await io.write(a.get("-outform", "PEM") === "DER" ? unhex(selected.oid) : pem("EC PARAMETERS", unhex(selected.oid)), a.get("-out"));
      return;
    }
    const pair = await generate(a.get("-algorithm", sub === "ecparam" ? "EC" : "RSA").toUpperCase(), bits, curve, maxBits);
    key = pair.privateKey;
  } else {
    if (a.positional.length) throw new PublicDiagnostic("unexpected key argument");
    key = await importKey(await io.read(a.get("-in")), a.get("-inform", "PEM"), a.has("-pubin"));
  }
  if (sub === "rsa" && key.algorithm.name !== "RSASSA-PKCS1-v1_5") throw new PublicDiagnostic("not an RSA key");
  if (sub === "ec" && key.algorithm.name !== "ECDSA") throw new PublicDiagnostic("not an EC key");
  if (a.has("-pubout") && key.type === "private") key = await publicPart(key);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  const lines: string[] = [];
  if (a.has("-check")) lines.push("Key is valid");
  if (a.has("-text")) {
    const bits = (key.algorithm as RsaKeyAlgorithm).modulusLength ?? (key.algorithm as EcKeyAlgorithm).namedCurve ?? "Ed25519";
    lines.push(`${key.type === "private" ? "Private" : "Public"}-Key: (${bits}${typeof bits === "number" ? " bit" : ""})`);
    for (const [label, field] of [["modulus", "n"], ["publicExponent", "e"], ["privateExponent", "d"], ["prime1", "p"], ["prime2", "q"], ["exponent1", "dp"], ["exponent2", "dq"], ["coefficient", "qi"], ["x", "x"], ["y", "y"]] as const) {
      if (jwk[field]) lines.push(`${label}: ${hex(unbase64(jwk[field]!))}`);
    }
  }
  if (a.has("-modulus")) {
    if (!jwk.n) throw new PublicDiagnostic("modulus is only available for RSA keys");
    lines.push(`Modulus=${hex(unbase64(jwk.n)).toUpperCase()}`);
  }
  let output: Uint8Array | string = lines.length ? `${lines.join("\n")}\n` : "";
  if (!a.has("-noout") || sub === "ecparam" && a.has("-genkey")) {
    const encoded = new Uint8Array(await crypto.subtle.exportKey(key.type === "public" ? "spki" : "pkcs8", key));
    const format = a.get("-outform", "PEM");
    if (format !== "PEM" && format !== "DER") throw new PublicDiagnostic("format must be PEM or DER");
    if (format === "DER") {
      if (output) await io.write(output);
      output = encoded;
    } else output += pem(key.type === "public" ? "PUBLIC KEY" : "PRIVATE KEY", encoded);
  }
  if (output.length) await io.write(output, a.get("-out"));
}
