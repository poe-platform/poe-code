import {parseOpenSshEd25519PrivateKey, sshEd25519PubkeyBlob} from "safe-bash-byte-codec-engine/ssh";
import {deriveEd25519PublicKey, signEd25519} from "safe-bash-checksum-engine/ed25519";
import {PublicDiagnostic} from "safe-bash-contracts/diagnostics";
import {concat, field, fingerprint, Reader, text, uint, type PublicKey} from "./key-material.js";

export const forever = 0xffffffffffffffffn;
export function unsigned(value: string): bigint {
  if (!value || [...value].some(c => c < "0" || c > "9")) throw new PublicDiagnostic("invalid unsigned integer: " + value);
  const result = BigInt(value); if (result > forever) throw new PublicDiagnostic("integer exceeds uint64"); return result;
}
function time(value: string, now: number): bigint {
  if (value === "always") return 0n;
  if (value === "forever") return forever;
  if (value[0] === "+" || value[0] === "-") {
    let duration = 0, digits = "";
    for (const c of value.slice(1)) {
      if (c >= "0" && c <= "9") {digits += c; continue;}
      const multiplier = ({s: 1, m: 60, h: 3600, d: 86400, w: 604800} as Record<string, number>)[c];
      if (!multiplier || !digits) throw new PublicDiagnostic("invalid certificate validity interval");
      duration += Number(digits) * multiplier; digits = "";
    }
    duration += Number(digits);
    const timestamp = now + (value[0] === "+" ? duration : -duration);
    if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new PublicDiagnostic("invalid certificate validity interval");
    return BigInt(timestamp);
  }
  const utc = value.endsWith("Z"); if (utc) value = value.slice(0, -1);
  if (![8, 12, 14].includes(value.length) || [...value].some(c => c < "0" || c > "9")) throw new PublicDiagnostic("invalid certificate validity interval");
  const year = Number(value.slice(0, 4)), month = Number(value.slice(4, 6)), day = Number(value.slice(6, 8));
  const hour = Number(value.slice(8, 10) || 0), minute = Number(value.slice(10, 12) || 0), second = Number(value.slice(12, 14) || 0);
  const date = new Date(0);
  if (utc) {date.setUTCFullYear(year, month - 1, day); date.setUTCHours(hour, minute, second, 0);}
  else {date.setFullYear(year, month - 1, day); date.setHours(hour, minute, second, 0);}
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59 || (utc ? date.getUTCDate() : date.getDate()) !== day || date.getTime() < 0) throw new PublicDiagnostic("invalid certificate validity interval");
  return BigInt(date.getTime() / 1000);
}
export function validity(value?: string): [bigint, bigint] {
  const now = Math.floor(Date.now() / 1000);
  if (!value) return [0n, forever];
  const parts = value.split(":");
  const after = parts.length === 1 ? BigInt(Math.floor((now - 59) / 60) * 60) : time(parts[0]!, now);
  const before = time(parts.at(-1)!, now);
  if (parts.length > 2 || after >= before) throw new PublicDiagnostic("invalid certificate validity interval");
  return [after, before];
}
export function signCertificate(key: PublicKey, privateKey: string, id: string, principals: string[], host: boolean, serial: bigint, interval: [bigint, bigint], options: string[]): Uint8Array {
  if (key.cert) throw new PublicDiagnostic("cannot certify a certificate");
  const ca = parseOpenSshEd25519PrivateKey(privateKey);
  if (!ca) throw new PublicDiagnostic("certificate signing requires an unencrypted Ed25519 CA key");
  try {
    if (!deriveEd25519PublicKey(ca.seed).every((b, i) => b === ca.pubKey[i])) throw new PublicDiagnostic("invalid certificate authority private key");
    const critical = new Map<string, Uint8Array>(), extensions = new Map<string, Uint8Array>();
    const defaults = ["permit-X11-forwarding", "permit-agent-forwarding", "permit-port-forwarding", "permit-pty", "permit-user-rc"];
    if (!host) for (const name of defaults) extensions.set(name, new Uint8Array());
    for (const option of options) {
      if (option === "clear") {critical.clear(); extensions.clear();}
      else if (defaults.includes(option) || option === "no-touch-required" || option === "verify-required") extensions.set(option, new Uint8Array());
      else if (option.startsWith("no-") && defaults.includes("permit-" + option.slice(3))) extensions.delete("permit-" + option.slice(3));
      else if (option.startsWith("force-command=") || option.startsWith("source-address=")) {
        const equal = option.indexOf("="); critical.set(option.slice(0, equal), field(option.slice(equal + 1)));
      } else if (option.startsWith("critical:") || option.startsWith("extension:")) {
        const target = option.startsWith("critical:") ? critical : extensions, body = option.slice(option.indexOf(":") + 1), equal = body.indexOf("=");
        const name = equal < 0 ? body : body.slice(0, equal); if (!name || target.has(name)) throw new PublicDiagnostic("invalid certificate option: " + option);
        target.set(name, equal < 0 ? new Uint8Array() : field(body.slice(equal + 1)));
      } else throw new PublicDiagnostic("unsupported certificate option: " + option);
    }
    const pack = (map: Map<string, Uint8Array>) => concat(...[...map].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).flatMap(([name, value]) => [field(name), field(value)]));
    const type = key.type.endsWith("@openssh.com") ? key.type.slice(0, -12) + "-cert-v01@openssh.com" : key.type + "-cert-v01@openssh.com";
    const nonce = crypto.getRandomValues(new Uint8Array(32));
    const payload = concat(field(type), field(nonce), ...key.parts.map(field), uint(serial, 8), uint(host ? 2 : 1), field(id), field(concat(...principals.map(field))), uint(interval[0], 8), uint(interval[1], 8), field(pack(critical)), field(pack(extensions)), field(""), field(sshEd25519PubkeyBlob(ca.pubKey)));
    return concat(payload, field(concat(field("ssh-ed25519"), field(signEd25519(payload, ca.seed)))));
  } finally {ca.seed.fill(0);}
}
function displayTime(value: bigint): string {
  const date = new Date(Number(value) * 1000);
  if (Number.isNaN(date.getTime())) return value.toString();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
export function inspectCertificate(key: PublicKey, file: string, algorithm: "md5" | "sha256"): string {
  const c = key.cert; if (!c) throw new PublicDiagnostic("not a certificate: " + file);
  const signature = new Reader(c.signature), signatureType = text(signature.field());
  let output = `${file}:\n        Type: ${key.type} ${c.kind === 2 ? "host" : "user"} certificate\n        Public key: ${key.name} ${fingerprint(key, algorithm)}\n        Signing CA: ${c.ca.name} ${fingerprint(c.ca, algorithm)} (using ${signatureType})\n        Key ID: "${c.id}"\n        Serial: ${c.serial}\n        Valid: `;
  output += c.after === 0n && c.before === forever ? "forever" : c.after === 0n ? "before " + displayTime(c.before) : c.before === forever ? "after " + displayTime(c.after) : `from ${displayTime(c.after)} to ${displayTime(c.before)}`;
  output += "\n        Principals: " + (c.principals.length ? "\n" + c.principals.map(n => "                " + n + "\n").join("") : "(none)\n");
  for (const [label, map] of [["Critical Options", c.critical], ["Extensions", c.extensions]] as const) {
    output += `        ${label}: ` + (map.size ? "\n" : "(none)\n");
    for (const [name, bytes] of map) {
      let value = "";
      if (bytes.length) {const r = new Reader(bytes); value = " " + text(r.field()); r.end();}
      output += "                " + name + value + "\n";
    }
  }
  return output;
}
