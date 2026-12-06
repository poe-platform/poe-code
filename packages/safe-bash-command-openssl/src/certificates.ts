import "reflect-metadata/lite";
import {
  Pkcs10CertificateRequest, X509Certificate,
} from "@peculiar/x509";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { Arguments, der, Io, pem, utf8 } from "./io.js";
import { generate, importKey, publicPart, signingAlgorithm } from "./keys.js";
import { RustCertificate } from "./signatures.js";

const extensionIds: Record<string, string> = {
  subjectAltName: "2.5.29.17", basicConstraints: "2.5.29.19", keyUsage: "2.5.29.15",
  extendedKeyUsage: "2.5.29.37", subjectKeyIdentifier: "2.5.29.14", authorityKeyIdentifier: "2.5.29.35",
};

function date(value: Date): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[value.getUTCMonth()]} ${String(value.getUTCDate()).padStart(2, " ")} ${value.toISOString().slice(11, 19)} ${value.getUTCFullYear()} GMT`;
}

export async function certificates(sub: string, args: readonly string[], io: Io, maxBits: number): Promise<number> {
  const a = new Arguments(args, "-new -x509 -nodes -noenc -noout -text -subject -issuer -dates -startdate -enddate -serial -fingerprint -sha1 -sha256 -sha384 -sha512 -verify", "-key -keyout -newkey -days -subj -addext -in -out -inform -outform -ext -checkend");
  if (a.positional.length) throw new PublicDiagnostic("unexpected certificate argument");
  const format = a.get("-outform", "PEM");
  if (!a.has("-noout") && !a.has("-checkend") && format !== "PEM" && format !== "DER") throw new PublicDiagnostic("format must be PEM or DER");
  const checkend = a.has("-checkend") ? Number(a.get("-checkend")) : undefined;
  if (checkend !== undefined && (!Number.isSafeInteger(checkend) || checkend < 0)) throw new PublicDiagnostic("invalid checkend interval");
  const hash = a.has("-sha512") ? "SHA-512" : a.has("-sha384") ? "SHA-384" : a.has("-sha1") ? "SHA-1" : "SHA-256";
  const outputs: [Uint8Array | string, string?][] = [];
  let object: X509Certificate | Pkcs10CertificateRequest;
  if (a.has("-new") || sub === "req" && (a.has("-x509") || a.has("-newkey"))) {
    let prepared: RustCertificate | undefined, closed = false;
    const close = (): void => { if (!closed) { closed = true; prepared?.close(); } };
    const checkOpen = (): void => {
      io.context.signal.throwIfAborted();
      if (closed) throw new PublicDiagnostic("certificate operation is closed");
    };
    io.context.registerCleanup?.(close);
    try {
      checkOpen();
      let pair: CryptoKeyPair;
      if (a.has("-key")) {
        const input = await io.read(a.get("-key"));
        checkOpen();
        const privateKey = await importKey(input, "PEM", false, hash);
        checkOpen();
        pair = { privateKey, publicKey: await publicPart(privateKey) };
      } else {
        const requested = a.get("-newkey", "rsa:2048").split(":");
        pair = await generate(requested[0]!.toUpperCase(), Number(requested[1] ?? 2048), requested[1] ?? "prime256v1", maxBits, hash);
      }
      checkOpen();
      if (!a.has("-subj")) throw new PublicDiagnostic("-subj is required for noninteractive requests");
      const algorithm = signingAlgorithm(pair.privateKey, hash);
      const csr = sub !== "x509" && !a.has("-x509");
      const publicKey = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
      checkOpen();
      prepared = new RustCertificate(publicKey, a.get("-subj"), a.values.get("-addext") ?? [], Math.floor(Date.now() / 1000), csr ? 30 : a.integer("-days", 30, 365000), hash, csr);
      const signature = new Uint8Array(await crypto.subtle.sign(algorithm, pair.privateKey, prepared.signingData()));
      checkOpen();
      const encoded = prepared.finish(signature, pair.privateKey.algorithm.name === "ECDSA");
      object = csr ? new Pkcs10CertificateRequest(encoded) : new X509Certificate(encoded);
      if (a.has("-keyout")) outputs.push([pem("PRIVATE KEY", new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))), a.get("-keyout")]);
      checkOpen();
    } finally { close(); }
  } else {
    const input = der(await io.read(a.get("-in")), a.get("-inform", "PEM"));
    const parseOptions = { berOptions: { maxDepth: 32, maxNodes: 10000, maxContentLength: io.maxBytes } };
    object = sub === "req" ? new Pkcs10CertificateRequest(input, parseOptions) : new X509Certificate(input, parseOptions);
  }
  const lines: string[] = [];
  if (a.has("-verify") && object instanceof Pkcs10CertificateRequest) {
    if (!await object.verify(crypto)) throw new PublicDiagnostic("Certificate request self-signature verify failure");
    await io.context.stderr.write(new TextEncoder().encode("Certificate request self-signature verify OK\n"));
  }
  if (a.has("-text")) lines.push(object.toString("text"));
  const displayName = (name: typeof object.subjectName): string => name.toJSON().flatMap(part => Object.entries(part).flatMap(([key, values]) => values.map(value => `${key}=${value}`))).join(", ");
  if (a.has("-subject")) lines.push(`subject=${displayName(object.subjectName)}`);
  let exitCode = 0;
  if (object instanceof X509Certificate) {
    if (a.has("-issuer")) lines.push(`issuer=${displayName(object.issuerName)}`);
    if (a.has("-dates") || a.has("-startdate")) lines.push(`notBefore=${date(object.notBefore)}`);
    if (a.has("-dates") || a.has("-enddate")) lines.push(`notAfter=${date(object.notAfter)}`);
    if (a.has("-serial")) lines.push(`serial=${object.serialNumber.toUpperCase()}`);
    if (a.has("-fingerprint")) {
      const fpHash = ["-sha1", "-sha256", "-sha384", "-sha512"].some(flag => a.has(flag)) ? hash : "SHA-1";
      const digest = new Uint8Array(await object.getThumbprint(fpHash, crypto));
      const explicitHash = ["-sha1", "-sha256", "-sha384", "-sha512"].some(flag => a.has(flag));
      lines.push(`${explicitHash ? fpHash.toLowerCase().split("-").join("") : "SHA1"} Fingerprint=${Array.from(digest, b => b.toString(16).padStart(2, "0").toUpperCase()).join(":")}`);
    }
    if (a.has("-ext")) {
      for (const name of a.get("-ext").split(",")) {
        const extension = object.getExtension(extensionIds[name] ?? name);
        if (extension) lines.push(extension.toString("text"));
      }
    }
    if (checkend !== undefined) {
      exitCode = object.notAfter.getTime() <= Date.now() + checkend * 1000 ? 1 : 0;
      lines.push(exitCode ? "Certificate will expire" : "Certificate will not expire");
    }
  }
  let output: string | Uint8Array = lines.length ? `${lines.join("\n")}\n` : "";
  if (!a.has("-noout") && !a.has("-checkend")) {
    if (format === "DER") {
      if (output) outputs.push([output]);
      output = new Uint8Array(object.rawData);
    } else if (format === "PEM") output += `${object.toString("pem")}\n`;
  }
  if (output.length) outputs.push([output, a.get("-out")]);
  const encoded = outputs.map(([bytes, file]) => [typeof bytes === "string" ? utf8.encode(bytes) : bytes, file] as const);
  for (const [bytes] of encoded) {
    if (bytes.length > io.maxBytes) throw new PublicDiagnostic(`output exceeds maximum buffered size of ${io.maxBytes} bytes`);
  }
  for (const [bytes, file] of encoded) await io.write(bytes, file);
  return exitCode;
}
