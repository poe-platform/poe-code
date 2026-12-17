/** POSIX virtual identity only: never consult process.cwd or a host filesystem. */
export function resourceUri(name: string | Uint8Array, cwd: string): string {
  if (typeof name !== "string") {
    try { return resourceUri(new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(name), cwd); }
    catch {
      const escaped = Array.from(name, byte => byte < 128 && "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789/-._~".includes(String.fromCharCode(byte))
        ? String.fromCharCode(byte) : `%${byte.toString(16).toUpperCase().padStart(2, "0")}`).join("");
      const base = resourceUri(cwd, "/").slice(7);
      const parts: string[] = [];
      for (const part of (escaped.startsWith("/") ? escaped : `${base}/${escaped}`).split("/")) {
        if (part === "..") parts.pop();
        else if (part !== "" && part !== ".") parts.push(part);
      }
      return `file:///${parts.join("/")}`;
    }
  }
  const colon = name.indexOf(":");
  if (colon > 0 && name.slice(0, colon).split("").every((character, index) =>
    (character >= "A" && character <= "Z") || (character >= "a" && character <= "z") ||
    (index > 0 && ((character >= "0" && character <= "9") || "+-.".includes(character))))) return name;
  const parts: string[] = [];
  for (const part of (name.startsWith("/") ? name : `${cwd}/${name}`).split("/")) {
    if (part === "..") parts.pop();
    else if (part !== "" && part !== ".") parts.push(part);
  }
  return `file:///${parts.map((part) => Array.from(part, (character) =>
    "!$&'()*+,=:@".includes(character) ? character : encodeURIComponent(character)).join("")).join("/")}`;
}
