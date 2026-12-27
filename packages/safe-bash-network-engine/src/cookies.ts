import { readFuseFileStream } from "safe-bash-contracts/filesystem";
import { FsError, type CommandContext } from "safe-bash-contracts";
import { yieldTurn } from "safe-bash-contracts/yield";
import { byteLength } from "safe-bash-io-engine/byte-encoding";
import { pathOf } from "safe-bash-io-engine/internal";
import { getDomain } from "tldts";
import { validateRequestHeader, type CurlArguments } from "./args.js";
import { collectNetworkBytes as collectBytes } from "./shared.js";
import { CurlError, type HttpHeaders, type NetworkLimits } from "./types.js";

export interface Cookie { name: string; value: string; domain?: string; subdomains?: boolean; path?: string; secure?: boolean; expires?: number; httpOnly?: boolean; }

export async function readCookies(context: CommandContext, args: CurlArguments, limits: NetworkLimits, signal: AbortSignal): Promise<Cookie[]> {
  const cookies: Cookie[] = [];
  for (const input of args.cookieFile === undefined ? args.cookies ?? [] : [args.cookieFile]) {
    if (args.cookieFile === undefined && input.includes("=")) {
      validateRequestHeader("Cookie", input);
      cookies.push({ name: "", value: input });
      continue;
    }
    if (!input) continue;
    let bytes: Uint8Array;
    try {
      bytes = args.cookieFile === undefined && input === "-" ? await collectBytes(context.stdin, { signal, maxBytes: limits.maxBufferBytes })
        : await collectBytes(readFuseFileStream(context.fs, pathOf(context, input), { signal }), { signal, maxBytes: limits.maxBufferBytes });
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof FsError && error.code === "ENOENT") continue;
      throw error;
    }
    if (bytes.length > limits.maxBufferBytes) throw new CurlError(63, "Cookie file exceeds host buffer limit");
    for (let line of new TextDecoder().decode(bytes).split("\n")) {
      if (line.endsWith("\r")) line = line.slice(0, -1);
      const httpOnly = line.startsWith("#HttpOnly_");
      if (httpOnly) line = line.slice(10);
      else if (line.startsWith("#")) continue;
      const fields = line.split("\t");
      if (fields.length !== 7) continue;
      const [domain, subdomains, path, secure, expires, name, value] = fields as [string, string, string, string, string, string, string];
      if (!["TRUE", "FALSE"].includes(subdomains) || !["TRUE", "FALSE"].includes(secure) || !Number.isFinite(Number(expires))) continue;
      validateRequestHeader("Cookie", `${name}=${value}`);
      cookies.push({ name, value, httpOnly, domain: domain.toLowerCase().startsWith(".") ? domain.slice(1).toLowerCase() : domain.toLowerCase(), subdomains: subdomains === "TRUE", path, secure: secure === "TRUE", expires: Number(expires) });
      if (cookies.length % 256 === 0) await yieldTurn(signal);
    }
  }
  limitCookies(cookies, limits.maxBufferBytes);
  return cookies;
}


function limitCookies(cookies: Cookie[], maxBytes: number): void {
  if (cookies.reduce((size, cookie) => size + byteLength(cookie.name + cookie.value + (cookie.domain ?? "") + (cookie.path ?? "")) + 64, 0) > maxBytes) {
    throw new CurlError(63, "Cookie state exceeds host buffer limit");
  }
}

export function learnCookies(cookies: Cookie[], headers: HttpHeaders, url: URL, maxBytes: number): void {
  const now = Date.now() / 1000;
  for (let index = cookies.length - 1; index >= 0; index--) {
    if (cookies[index]!.expires && cookies[index]!.expires! <= now) cookies.splice(index, 1);
  }
  for (const [header, value] of headers) {
    if (header.toLowerCase() !== "set-cookie") continue;
    const parts = value.split(";");
    const pair = parts.shift()!;
    const equals = pair.indexOf("=");
    if (equals <= 0) continue;
    const cookie: Cookie = { name: pair.slice(0, equals).trim(), value: pair.slice(equals + 1).trim(),
      domain: url.hostname.toLowerCase(), path: url.pathname.slice(0, url.pathname.lastIndexOf("/")) || "/" };
    if (!cookie.name || [...cookie.name + cookie.value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) continue;
    let valid = true;
    let maxAge: number | undefined;
    for (const part of parts) {
      const equals = part.indexOf("=");
      const name = (equals < 0 ? part : part.slice(0, equals)).trim().toLowerCase();
      const value = equals < 0 ? "" : part.slice(equals + 1).trim();
      if (name === "domain") {
        const domain = (value.startsWith(".") ? value.slice(1) : value).toLowerCase();
        if (!domain || !(url.hostname === domain || domain.includes(".") && url.hostname.endsWith(`.${domain}`))) valid = false;
        cookie.domain = domain;
        cookie.subdomains = true;
      } else if (name === "path") {
        if (value.startsWith("/")) cookie.path = value;
        else if (cookie.name.startsWith("__Host-")) valid = false;
      } else if (name === "secure") cookie.secure = true;
      else if (name === "httponly") cookie.httpOnly = true;
      else if (name === "expires") {
        const expires = Date.parse(value) / 1000;
        if (Number.isFinite(expires)) cookie.expires = expires;
      } else if (name === "max-age") {
        const digits = value.startsWith("-") ? value.slice(1) : value;
        if (digits && [...digits].every(character => "0123456789".includes(character))) maxAge = Number(value);
      }
    }
    if (maxAge !== undefined) cookie.expires = maxAge <= 0 ? -1 : Math.min(Number.MAX_SAFE_INTEGER, now + maxAge);
    if (!valid || cookie.secure && url.protocol !== "https:") continue;
    if (cookie.name.startsWith("__Secure-") && !cookie.secure) continue;
    if (cookie.name.startsWith("__Host-") && (!cookie.secure || cookie.subdomains || cookie.path !== "/")) continue;
    // Only a registrable domain can cover subdomains; a suffix itself is host-only.
    if (cookie.subdomains && getDomain(cookie.domain!, { allowPrivateDomains: true }) === null) {
      if (cookie.domain !== url.hostname) continue;
      cookie.subdomains = false;
    }
    const index = cookies.findIndex(existing => existing.name === cookie.name && existing.domain === cookie.domain && existing.path === cookie.path);
    if (index >= 0 && cookies[index]!.secure && url.protocol !== "https:") continue;
    if (index >= 0) cookies.splice(index, 1);
    if (cookie.expires !== undefined && cookie.expires <= now) continue;
    cookies.push(cookie);
    try { limitCookies(cookies, maxBytes); }
    catch (error) { cookies.pop(); throw error; }
  }
}

export function cookieJar(cookies: Cookie[], keepSessionCookies = true): string {
  return "# Netscape HTTP Cookie File\n" + cookies.filter(cookie => cookie.domain !== undefined && (keepSessionCookies || !!cookie.expires) && (!cookie.expires || cookie.expires > Date.now() / 1000))
    .map(cookie => `${cookie.httpOnly ? "#HttpOnly_" : ""}${cookie.subdomains ? "." : ""}${cookie.domain}\t${cookie.subdomains ? "TRUE" : "FALSE"}\t${cookie.path || "/"}\t${cookie.secure ? "TRUE" : "FALSE"}\t${Math.floor(cookie.expires ?? 0)}\t${cookie.name}\t${cookie.value}\n`).join("");
}
