import { CurlError } from "./types.js";

/** curl guesses a protocol from the hostname when the URL omits one. */
export function inferUrlScheme(text: string): string {
  let end = 0;
  while (end < text.length && !"/?#".includes(text[end]!)) end++;
  if (end === 0 || text[end - 1] === ":" && text[end] === "/") return text;
  const authority = text.slice(0, end);
  const host = authority.slice(authority.lastIndexOf("@") + 1).toLowerCase();
  const scheme = ["dict", "ftp", "imap", "ldap", "pop3", "smtp"].find(name => host.startsWith(`${name}.`)) ?? "http";
  return `${scheme}://${text}`;
}

/** Keep curl's request spelling separate from WHATWG host validation. */
export function curlRequestTarget(text: string, pathAsIs = false): string {
  const scheme = text.indexOf("://");
  if (scheme < 0) throw new CurlError(3, "Malformed URL; explicit HTTP(S) scheme required");
  let start = scheme + 3;
  while (start < text.length && !"/?#".includes(text[start]!)) {
    if (text[start] === "\\") throw new CurlError(3, "Malformed URL authority");
    start++;
  }
  const fragment = text.indexOf("#", start);
  const target = text.slice(start, fragment < 0 ? undefined : fragment);
  const queryIndex = target.indexOf("?");
  const path = queryIndex < 0 ? target : target.slice(0, queryIndex);
  const query = queryIndex < 0 || queryIndex === target.length - 1 ? "" : target.slice(queryIndex);
  if (pathAsIs) return (path || "/") + query;
  const segments: string[] = [];
  for (const segment of (path || "/").split("/")) {
    if (segment === "..") { if (segments.length > 1) segments.pop(); }
    else if (segment !== ".") segments.push(segment);
  }
  if (path.endsWith("/.") || path.endsWith("/..")) segments.push("");
  return (segments.join("/") || "/") + query;
}
