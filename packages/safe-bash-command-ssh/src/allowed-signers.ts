import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { publicKeys, type PublicKey } from "./key-material.js";

export function verificationTime(value: string): number {
  const utc = value.endsWith("Z");
  const digits = utc ? value.slice(0, -1) : value;
  if (![8, 12, 14].includes(digits.length) || [...digits].some(c => c < "0" || c > "9")) throw new PublicDiagnostic("invalid verification time: " + value);
  const year = Number(digits.slice(0, 4)), month = Number(digits.slice(4, 6)), day = Number(digits.slice(6, 8));
  const hour = Number(digits.slice(8, 10)), minute = Number(digits.slice(10, 12)), second = Number(digits.slice(12, 14));
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) throw new PublicDiagnostic("invalid verification time: " + value);
  const date = new Date(0);
  if (utc) { date.setUTCFullYear(year, month - 1, day); date.setUTCHours(hour, minute, second, 0); }
  else { date.setFullYear(year, month - 1, day); date.setHours(hour, minute, second, 0); }
  if (date.getTime() < 0) throw new PublicDiagnostic("invalid verification time: " + value);
  return date.getTime() / 1000;
}

interface AllowedSigner {
  principals: string;
  key: PublicKey;
  namespaces: string | undefined;
  validAfter: number | undefined;
  validBefore: number | undefined;
  certificateAuthority: boolean;
}

export function parseAllowedSigner(line: string): AllowedSigner | undefined {
  const input = line.trim();
  if (!input || input.startsWith("#")) return undefined;
  const fields: string[] = [];
  let field = "", quoted = false;
  for (const char of input) {
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === " " || char === "\t")) {
      if (field) { fields.push(field); field = ""; }
    } else field += char;
  }
  if (quoted) return undefined;
  if (field) fields.push(field);
  const principals = fields[0];
  let index = 1;
  let namespaces: string | undefined, validAfter: number | undefined, validBefore: number | undefined;
  let certificateAuthority = false;
  const isKey = (word = "") => word.startsWith("ssh-") || word.startsWith("ecdsa-") || word.startsWith("sk-");
  if (!isKey(fields[index])) {
    const options = fields[index++];
    if (!options) return undefined;
    const parts: string[] = [];
    field = "";
    for (const char of options) {
      if (char === '"') quoted = !quoted;
      if (char === "," && !quoted) { parts.push(field); field = ""; }
      else field += char;
    }
    parts.push(field);
    for (const option of parts) {
      if (option === "cert-authority") { certificateAuthority = true; continue; }
      const equal = option.indexOf("=");
      const name = option.slice(0, equal), value = option.slice(equal + 1);
      if (equal < 0 || !value.startsWith('"') || !value.endsWith('"') || value.slice(1, -1).includes('"')) return undefined;
      const content = value.slice(1, -1);
      try {
        if (name === "namespaces" && content) namespaces = content;
        else if (name === "valid-after") validAfter = verificationTime(content);
        else if (name === "valid-before") validBefore = verificationTime(content);
        else return undefined;
      } catch { return undefined; }
    }
  }
  if (!principals || !fields[index + 1]) return undefined;
  const key = publicKeys(`${fields[index]} ${fields[index + 1]}`).next().value;
  if (!key) return undefined;
  return { principals, key, namespaces, validAfter, validBefore, certificateAuthority };
}
