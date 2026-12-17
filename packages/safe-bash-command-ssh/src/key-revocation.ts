import {encodeBase64, decodeBase64} from "safe-bash-byte-codec-engine";
import {RustHash} from "safe-bash-checksum-engine/hash";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {concat, field, fingerprint, parseKey, publicKeys, Reader, text, uint, type PublicKey} from "./key-material.js";
import {unsigned} from "./key-certificates.js";

interface CertificateRevocation {ca: Uint8Array; ranges: [bigint, bigint][]; bitmaps: {offset: bigint; bytes: Uint8Array}[]; ids: string[];}
export interface Krl {
  version: bigint; generated: bigint; comment: string; sections: Uint8Array[];
  keys: Uint8Array[]; sha1: Uint8Array[]; sha256: Uint8Array[]; certificates: CertificateRevocation[];
}
const magic = new TextEncoder().encode("SSHKRL\n\0");
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);
const section = (type: number, bytes: Uint8Array) => concat(Uint8Array.of(type), field(bytes));
function extension(r: Reader): void {
  r.field(); const critical = r.take(1)[0]; r.field();
  if (critical) throw new PublicDiagnostic("unsupported critical KRL extension");
}
export function parseKrl(bytes: Uint8Array): Krl {
  const r = new Reader(bytes);
  if (!same(r.take(8), magic) || r.number() !== 1) throw new PublicDiagnostic("invalid KRL header");
  const version = r.bigint(), generated = r.bigint();
  if (r.bigint() !== 0n) throw new PublicDiagnostic("unsupported KRL flags");
  r.field(); const comment = text(r.field());
  const result: Krl = {version, generated, comment, sections: [], keys: [], sha1: [], sha256: [], certificates: []};
  while (r.offset < bytes.length) {
    const start = r.offset, type = r.take(1)[0], data = new Reader(r.field());
    result.sections.push(bytes.subarray(start, r.offset));
    if (type === 1) {
      const ca = data.field(); if (ca.length) parseKey(ca, "", false); data.field();
      const entry: CertificateRevocation = {ca, ranges: [], bitmaps: [], ids: []};
      while (data.offset < data.bytes.length) {
        const kind = data.take(1)[0], part = new Reader(data.field());
        if (kind === 32) while (part.offset < part.bytes.length) {const serial = part.bigint(); entry.ranges.push([serial, serial]);}
        else if (kind === 33) {const min = part.bigint(), max = part.bigint(); if (!min || min > max) throw new PublicDiagnostic("invalid KRL serial range"); entry.ranges.push([min, max]);}
        else if (kind === 34) {const offset = part.bigint(), bytes = part.field(); if (bytes[0]! >= 128) throw new PublicDiagnostic("invalid KRL bitmap"); entry.bitmaps.push({offset, bytes});}
        else if (kind === 35) while (part.offset < part.bytes.length) entry.ids.push(text(part.field()));
        else if (kind === 57) extension(part);
        else throw new PublicDiagnostic("unsupported KRL certificate section");
        part.end();
      }
      result.certificates.push(entry);
    } else if (type === 2 || type === 3 || type === 5) {
      if (!data.bytes.length) throw new PublicDiagnostic("empty KRL key section");
      while (data.offset < data.bytes.length) {
        const key = data.field();
        if (type === 2) {parseKey(key, "", false); result.keys.push(key);}
        else {if (key.length !== (type === 3 ? 20 : 32)) throw new PublicDiagnostic("invalid KRL fingerprint"); (type === 3 ? result.sha1 : result.sha256).push(key);}
      }
    } else if (type === 255) extension(data);
    else throw new PublicDiagnostic("unsupported KRL section");
    data.end();
  }
  return result;
}
export function revoked(krl: Krl, key: PublicKey): boolean {
  const plain = (blob: Uint8Array) => krl.keys.some(k => same(k, blob))
    || krl.sha1.some(h => same(h, new RustHash("sha1").update(blob).digest()))
    || krl.sha256.some(h => same(h, new RustHash("sha256").update(blob).digest()));
  if (plain(key.plain)) return true;
  const cert = key.cert; if (!cert) return false;
  if (plain(cert.ca.plain)) return true;
  return krl.certificates.some(c => (!c.ca.length || same(c.ca, cert.ca.plain)) && (
    c.ids.includes(cert.id) || (cert.serial !== 0n && (c.ranges.some(([lo, hi]) => cert.serial >= lo && cert.serial <= hi) || c.bitmaps.some(b => {
      const bit = cert.serial - b.offset;
      return bit >= 0n && bit < BigInt(b.bytes.length * 8) && !!(b.bytes[b.bytes.length - 1 - Number(bit / 8n)]! & (1 << Number(bit % 8n)));
    })))
  ));
}
export function revocationSections(content: string, ca?: PublicKey): Uint8Array[] {
  const sections: Uint8Array[] = [], certificates: Uint8Array[] = [];
  for (let line of content.split("\n")) {
    line = line.trim(); if (!line || line.startsWith("#")) continue;
    if (line.startsWith("serial:")) {
      const range = line.slice(7).trim().split("-").map(s => unsigned(s.trim()));
      if (range.length > 2 || !range[0] || (range.length === 2 && range[1]! < range[0])) throw new PublicDiagnostic("invalid KRL serial range");
      certificates.push(section(range.length === 1 ? 32 : 33, concat(...range.map(n => uint(n, 8)))));
    } else if (line.startsWith("id:")) certificates.push(section(35, field(line.slice(3).trim())));
    else if (line.startsWith("hash: SHA256:")) {
      const digest = decodeBase64(line.slice(13).trim()); if (digest.length !== 32) throw new PublicDiagnostic("invalid SHA256 revocation hash");
      sections.push(section(5, field(digest)));
    } else {
      const explicit = line.startsWith("key:"), hash = line.startsWith("sha1:") || line.startsWith("sha256:");
      const keys = [...publicKeys(explicit || hash ? line.slice(line.indexOf(":") + 1).trim() : line)];
      if (keys.length !== 1) throw new PublicDiagnostic("invalid KRL key specification");
      const key = keys[0]!;
      if (hash) {const algorithm = line.startsWith("sha1:") ? "sha1" : "sha256"; sections.push(section(algorithm === "sha1" ? 3 : 5, field(new RustHash(algorithm).update(key.plain).digest())));}
      else if (!explicit && key.cert) {
        const cert = key.cert;
        sections.push(section(1, concat(field(cert.ca.plain), field(""), section(cert.serial ? 32 : 35, cert.serial ? uint(cert.serial, 8) : field(cert.id)))));
      } else sections.push(section(2, field(key.plain)));
    }
  }
  if (certificates.length) sections.push(section(1, concat(field(ca?.plain ?? new Uint8Array()), field(""), ...certificates)));
  return sections;
}
export function encodeKrl(sections: Uint8Array[], version: bigint, comment = ""): Uint8Array {
  return concat(magic, uint(1), uint(version, 8), uint(BigInt(Math.floor(Date.now() / 1000)), 8), uint(0, 8), field(""), field(comment), ...sections);
}
export function listKrl(krl: Krl): string {
  const date = new Date(Number(krl.generated) * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  let result = `# KRL version ${krl.version}\n# Generated at ${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}\n`;
  if (krl.comment) result += "# Comment: " + krl.comment + "\n";
  result += "\n";
  for (const blob of krl.keys) {const key = parseKey(blob); result += `hash: ${fingerprint(key)} # ${key.type}\n`;}
  for (const h of krl.sha1) result += "# SHA1 hash: " + [...h].map(b => b.toString(16).padStart(2, "0")).join("") + "\n";
  for (const h of krl.sha256) result += "hash: SHA256:" + encodeBase64(h).replace(/=+$/, "") + "\n";
  for (const cert of krl.certificates) {
    result += "\n# CA key: " + (cert.ca.length ? `${parseKey(cert.ca).type} ${fingerprint(parseKey(cert.ca))}` : "(null)") + "\n";
    for (const [lo, hi] of cert.ranges) result += `serial: ${lo}${lo === hi ? "" : "-" + hi}\n`;
    for (const bitmap of cert.bitmaps) {
      let start: bigint | undefined;
      for (let bit = 0; bit <= bitmap.bytes.length * 8; bit++) {
        const set = bit < bitmap.bytes.length * 8 && !!(bitmap.bytes[bitmap.bytes.length - 1 - Math.floor(bit / 8)]! & (1 << (bit % 8)));
        if (set) start ??= bitmap.offset + BigInt(bit);
        else if (start !== undefined) {const end = bitmap.offset + BigInt(bit) - 1n; result += `serial: ${start}${start === end ? "" : "-" + end}\n`; start = undefined;}
      }
    }
    for (const id of cert.ids) result += "id: " + id + "\n";
  }
  return result;
}
