import "reflect-metadata/lite";
import {
  Pkcs10CertificateRequest, X509Certificate,
} from "@peculiar/x509";
import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { FsError } from "safe-bash-contracts";
import { certificateConfig } from "./certificate-config.js";
import { Arguments, der, hex, Io, pem, text, unhex, utf8 } from "./io.js";
import { generate, importKey, publicPart, signingAlgorithm } from "./keys.js";
import { RustCertificate } from "./signatures.js";

const extensionIds: Record<string, string> = {
  certificatePolicies: "2.5.29.32", crlDistributionPoints: "2.5.29.31",
  subjectAltName: "2.5.29.17", basicConstraints: "2.5.29.19", keyUsage: "2.5.29.15",
  extendedKeyUsage: "2.5.29.37", subjectKeyIdentifier: "2.5.29.14", authorityKeyIdentifier: "2.5.29.35",
};

function date(value: Date): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[value.getUTCMonth()]} ${String(value.getUTCDate()).padStart(2, " ")} ${value.toISOString().slice(11, 19)} ${value.getUTCFullYear()} GMT`;
}

export async function certificates(sub: string, args: readonly string[], io: Io, maxBits: number): Promise<number> {
  const a = new Arguments(args, "-new -x509 -nodes -noenc -noout -text -subject -issuer -dates -startdate -enddate -serial -fingerprint -sha1 -sha256 -sha384 -sha512 -verify -batch -req -pubkey -CAcreateserial", "-config -extfile -extensions -reqexts -CA -CAkey -CAserial -set_serial -signkey -copy_extensions -nameopt -key -keyout -newkey -days -subj -addext -in -out -inform -outform -ext -checkend");
  if (a.positional.length) throw new PublicDiagnostic("unexpected certificate argument");
  const csr = sub === "req" && !a.has("-x509");
  await certificateConfig(a, io, csr);
  const copy = a.get("-copy_extensions", "none");
  if (!["none", "copy", "copyall"].includes(copy)) throw new PublicDiagnostic("invalid copy_extensions value");
  const nameopt = a.get("-nameopt");
  if (!["", "compat", "RFC2253", "oneline", "multiline"].includes(nameopt)) throw new PublicDiagnostic("unsupported nameopt value");
  const format = a.get("-outform", "PEM");
  if (!a.has("-noout") && !a.has("-checkend") && format !== "PEM" && format !== "DER") throw new PublicDiagnostic("format must be PEM or DER");
  const checkend = a.has("-checkend") ? Number(a.get("-checkend")) : undefined;
  if (checkend !== undefined && (!Number.isSafeInteger(checkend) || checkend < 0)) throw new PublicDiagnostic("invalid checkend interval");
  const hash = a.has("-sha512") ? "SHA-512" : a.has("-sha384") ? "SHA-384" : a.has("-sha1") ? "SHA-1" : "SHA-256";
  const outputs: [Uint8Array | string, string?][] = [];
  const parseOptions = { berOptions: { maxDepth: 32, maxNodes: 10000, maxContentLength: io.maxBytes } };
  let object: X509Certificate | Pkcs10CertificateRequest;
  if (a.has("-new") || a.has("-req") || a.has("-CA") || a.has("-signkey") || sub === "req" && (a.has("-x509") || a.has("-newkey"))) {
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
      const keyFile = a.get("-CAkey", a.get("-signkey", a.get("-key")));
      if (a.has("-CA") && !keyFile) throw new PublicDiagnostic("-CAkey is required");
      if (keyFile) {
        const input = await io.read(keyFile);
        checkOpen();
        const privateKey = await importKey(input, "PEM", false, hash);
        checkOpen();
        pair = { privateKey, publicKey: await publicPart(privateKey) };
      } else {
        const requested = a.get("-newkey", "rsa:2048").split(":");
        pair = await generate(requested[0]!.toUpperCase(), Number(requested[1] ?? 2048), requested[1] ?? "prime256v1", maxBits, hash);
      }
      checkOpen();
      let request: Pkcs10CertificateRequest | undefined;
      if (a.has("-req") || sub === "req" && a.has("-x509") && !a.has("-new") && !a.has("-newkey") && a.has("-in")) {
        request = new Pkcs10CertificateRequest(der(await io.read(a.get("-in")), a.get("-inform", "PEM")), parseOptions);
        checkOpen();
        if (!await request.verify(crypto)) throw new PublicDiagnostic("Certificate request self-signature verify failure");
        checkOpen();
      }
      let original: X509Certificate | undefined;
      if (sub === "x509" && !a.has("-new") && !request) {
        original = new X509Certificate(der(await io.read(a.get("-in")), a.get("-inform", "PEM")), parseOptions);
        checkOpen();
      }
      if (!a.has("-subj") && !request && !original) throw new PublicDiagnostic("-subj is required for noninteractive requests");
      const algorithm = signingAlgorithm(pair.privateKey, hash);
      const publicKey = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
      checkOpen();
      let issuer: X509Certificate | undefined;
      if (a.has("-CA")) {
        issuer = new X509Certificate(der(await io.read(a.get("-CA")), "PEM"), parseOptions);
        checkOpen();
        if (hex(new Uint8Array(issuer.publicKey.rawData)) !== hex(publicKey)) throw new PublicDiagnostic("CA key does not match certificate");
      } else if (request && hex(new Uint8Array(request.publicKey.rawData)) !== hex(publicKey)) {
        throw new PublicDiagnostic("signing key does not match request");
      }
      let serial: bigint | undefined;
      if (a.has("-set_serial")) {
        const value = a.get("-set_serial");
        if (!value || value.length > 50) throw new PublicDiagnostic("invalid certificate serial");
        try { serial = BigInt(value); } catch { throw new PublicDiagnostic("invalid certificate serial"); }
      } else if (issuer) {
        let writeSerial = true;
        const caPath = a.get("-CA"), dot = caPath.lastIndexOf(".");
        const serialPath = a.get("-CAserial", `${dot > caPath.lastIndexOf("/") ? caPath.slice(0, dot) : caPath}.srl`);
        try {
          const value = text.decode(await io.read(serialPath)).trim();
          if (!value || value.length > 40 || Array.from(value).some(c => !"0123456789abcdefABCDEF".includes(c))) throw new PublicDiagnostic("invalid CA serial file");
          serial = BigInt(`0x${value}`) + 1n;
        } catch (error) {
          if (!(error instanceof FsError) || error.code !== "ENOENT" || a.has("-CAserial") && !a.has("-CAcreateserial")) throw error;
          writeSerial = a.has("-CAcreateserial");
          const bytes = crypto.getRandomValues(new Uint8Array(20)); bytes[0]! &= 0x7f;
          serial = BigInt(`0x${hex(bytes)}`) || 1n;
        }
        let value = serial.toString(16).toUpperCase();
        if (value.length % 2) value = `0${value}`;
        if (writeSerial) outputs.push([`${value}\n`, serialPath]);
      }
      if (serial !== undefined && (serial < 0n || serial >= 1n << 159n)) throw new PublicDiagnostic("invalid certificate serial");
      checkOpen();
      const extensions = a.values.get("-addext") ?? [];
      prepared = new RustCertificate(publicKey, a.get("-subj", "/"), issuer ? [] : extensions, Math.floor(Date.now() / 1000), csr ? 30 : a.integer("-days", 30, 365000), hash, csr);
      if (request) prepared.issue(1, new Uint8Array(request.rawData));
      if (original) prepared.issue(6, new Uint8Array(original.rawData));
      if (a.has("-subj") && (request || original)) prepared.issue(4, utf8.encode(a.get("-subj")));
      if (issuer) { prepared.extensions(extensions); prepared.issue(0, new Uint8Array(issuer.rawData)); }
      if (serial !== undefined) {
        let value = serial.toString(16); if (value.length % 2) value = `0${value}`;
        prepared.issue(2, unhex(value));
      }
      if (request && copy !== "none") prepared.issue(3, new Uint8Array(request.rawData));
      const signature = new Uint8Array(await crypto.subtle.sign(algorithm, pair.privateKey, prepared.signingData()));
      checkOpen();
      const encoded = prepared.finish(signature, pair.privateKey.algorithm.name === "ECDSA");
      object = csr ? new Pkcs10CertificateRequest(encoded) : new X509Certificate(encoded);
      if (a.has("-keyout")) outputs.push([pem("PRIVATE KEY", new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey))), a.get("-keyout")]);
      checkOpen();
    } finally { close(); }
  } else {
    const input = der(await io.read(a.get("-in")), a.get("-inform", "PEM"));
    object = sub === "req" ? new Pkcs10CertificateRequest(input, parseOptions) : new X509Certificate(input, parseOptions);
  }
  const lines: string[] = [];
  if (a.has("-verify") && object instanceof Pkcs10CertificateRequest) {
    if (!await object.verify(crypto)) throw new PublicDiagnostic("Certificate request self-signature verify failure");
    await io.context.stderr.write(new TextEncoder().encode("Certificate request self-signature verify OK\n"));
  }
  if (a.has("-text")) lines.push(object.toString("text"));
  const displayName = (name: typeof object.subjectName): string => {
    const longNames: Record<string, string> = { C: "countryName", ST: "stateOrProvinceName", L: "localityName", O: "organizationName", OU: "organizationalUnitName", CN: "commonName", E: "emailAddress", DC: "domainComponent", UID: "userId" };
    const escape = (value: string): string => Array.from(value).map((c, i) => {
      if (c.charCodeAt(0) < 32 || c.charCodeAt(0) > 126) return Array.from(utf8.encode(c), byte => `\\${nameopt === "compat" ? "x" : ""}${byte.toString(16).padStart(2, "0").toUpperCase()}`).join("");
      if (nameopt === "RFC2253" && (",+\\<>;\"".includes(c) || i === 0 && (c === " " || c === "#") || i === value.length - 1 && c === " ")) return `\\${c}`;
      if (nameopt === "compat" && "/+".includes(c)) return `\\${c}`;
      if (nameopt === "oneline" && (c === "\\" || c === '"')) return `\\${c}`;
      return c;
    }).join("");
    const parts = name.toJSON().map(part => {
      const attributes = Object.entries(part).flatMap(([key, values]) => values.map(value => {
        if (key === "0.9.2342.19200300.100.1.1") key = "UID";
        if (!nameopt) return `${key}=${value}`;
        if (nameopt === "multiline") return `${(longNames[key] ?? key).padEnd(25)} = ${value}`;
        let encoded = escape(value);
        if (nameopt === "oneline" && (Array.from(value).some(c => ",+<>;\"".includes(c)) || value.startsWith(" ") || value.endsWith(" "))) encoded = `"${encoded}"`;
        return `${key}${nameopt === "oneline" ? " = " : "="}${encoded}`;
      }));
      if (nameopt === "RFC2253") attributes.reverse();
      return attributes.join(nameopt === "oneline" || nameopt === "multiline" ? " + " : "+");
    });
    if (nameopt === "RFC2253") return parts.reverse().join(",");
    if (nameopt === "compat") return `/${parts.join("/")}`;
    if (nameopt === "multiline") return `\n    ${parts.join("\n    ")}`;
    return parts.join(", ");
  };
  if (a.has("-pubkey")) lines.push(pem("PUBLIC KEY", new Uint8Array(object.publicKey.rawData)).trimEnd());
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
