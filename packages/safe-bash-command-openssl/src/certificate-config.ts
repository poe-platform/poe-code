import { PublicDiagnostic } from "safe-bash-contracts/diagnostics";
import { Arguments, Io, text } from "./io.js";

// OpenSSL configuration is section based. Parse quoting and comments before
// interpreting request fields; configuration never accesses host paths or env.
export async function certificateConfig(a: Arguments, io: Io, csr: boolean): Promise<void> {
  for (const option of ["-config", "-extfile"]) {
    if (!a.has(option)) continue;
    const sections = new Map<string, Map<string, string>>([["", new Map()]]);
    let section = sections.get("")!, continued = "";
    for (const raw of text.decode(await io.read(a.get(option))).split("\n")) {
      let line = continued, quote = "", escaped = false;
      continued = "";
      for (const char of raw.trim()) {
        if (escaped) { line += char; escaped = false; }
        else if (char === "\\") escaped = true;
        else if (quote) { if (char === quote) quote = ""; else line += char; }
        else if (char === '"' || char === "'") quote = char;
        else if (char === "#") break;
        else line += char;
      }
      if (escaped) { continued = line; continue; }
      if (quote) throw new PublicDiagnostic("unterminated configuration quote");
      line = line.trim();
      if (!line) continue;
      if (line.startsWith("[") && line.endsWith("]")) {
        const name = line.slice(1, -1).trim();
        section = sections.get(name) ?? new Map(); sections.set(name, section);
      } else {
        const equals = line.indexOf("=");
        if (equals < 1) throw new PublicDiagnostic("invalid certificate configuration assignment");
        const value = line.slice(equals + 1).trim();
        if (value.includes("$")) throw new PublicDiagnostic("configuration variable expansion is unsupported");
        section.set(line.slice(0, equals).trim(), value);
      }
    }
    if (continued) throw new PublicDiagnostic("incomplete configuration continuation");
    const getSection = (name: string): Map<string, string> => {
      const value = sections.get(name);
      if (!value) throw new PublicDiagnostic(`missing configuration section: ${name}`);
      return value;
    };
    const req = sections.get("req");
    if (option === "-config" && req) {
      if (!a.has("-subj") && req.has("distinguished_name")) {
        if (req.get("prompt") !== "no") throw new PublicDiagnostic("noninteractive configuration requires prompt = no");
        const fields = [...getSection(req.get("distinguished_name")!)].map(([key, value]) => {
          const dot = key.indexOf(".");
          if (dot >= 0 && Array.from(key.slice(0, dot)).every(c => "0123456789".includes(c))) key = key.slice(dot + 1);
          return `${key}=${value.split("\\").join("\\\\").split("/").join("\\/").split("+").join("\\+")}`;
        });
        a.values.set("-subj", [`/${fields.join("/")}`]);
      }
      if (!a.has("-newkey") && req.has("default_bits")) a.values.set("-newkey", [`rsa:${req.get("default_bits")}`]);
      if (!a.has("-keyout") && req.has("default_keyfile")) a.values.set("-keyout", [req.get("default_keyfile")!]);
      if (!["-sha1", "-sha256", "-sha384", "-sha512"].some(flag => a.has(flag)) && req.has("default_md")) {
        const digest = `-${req.get("default_md")}`;
        if (!["-sha1", "-sha256", "-sha384", "-sha512"].includes(digest)) throw new PublicDiagnostic("unsupported configuration digest");
        a.values.set(digest, [""]);
      }
    }
    const name = a.get(csr ? "-reqexts" : "-extensions", req?.get(csr ? "req_extensions" : "x509_extensions") ?? "");
    const extensions = name ? getSection(name) : option === "-extfile" ? getSection("") : undefined;
    for (const [key, raw] of extensions ?? []) {
      let value = raw;
      const prefix = value.startsWith("critical,") ? "critical," : "";
      const body = value.slice(prefix.length).trim();
      if (body.startsWith("@")) {
        if (key !== "subjectAltName") throw new PublicDiagnostic(`unsupported extension section: ${key}`);
        value = prefix + [...getSection(body.slice(1))].map(([kind, val]) => `${kind.split(".")[0]}:${val}`).join(",");
      }
      const current = a.values.get("-addext") ?? [];
      a.values.set("-addext", [...current, `${key}=${value}`]);
    }
  }
}
