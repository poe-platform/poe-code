import { wgetArguments, wgetValueOptions } from "./input.js";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { executeWget, type WgetArguments } from "./mirror.js";
import { getCommandArguments,type CommandContext,type CommandDefinition } from "safe-bash-contracts";
import { shellValueByteLength,shellValueBytes } from "safe-bash-contracts/value";
import { yieldTurn } from "safe-bash-contracts/yield";
import { pathOf } from "safe-bash-io-engine/internal";
import { validateRequestHeader } from "safe-bash-network-engine/args";
import { validateHeaderName } from "safe-bash-network-engine/platform-portable";
import { collectNetworkBytes as collectBytes } from "safe-bash-network-engine/shared";
import { CurlError,type NetworkCommandsOptions,type NetworkLimits } from "safe-bash-network-engine/types";

async function parseWget(context: CommandContext, limits: NetworkLimits, transport: NetworkCommandsOptions["transport"]): Promise<WgetArguments> {
  const carrier = getCommandArguments(context);
  let argumentBytes = 0;
  for (const value of carrier.values) {
    if (typeof value === "string" && value.length > limits.maxBufferBytes) throw new CurlError(2, "Arguments exceed host buffer limit");
    argumentBytes += shellValueByteLength(value);
    if (argumentBytes > limits.maxBufferBytes) throw new CurlError(2, "Arguments exceed host buffer limit");
    if (typeof value === "string") {
      for (let index = 0; index < value.length; index++) {
        if (index % 1024 === 0) await yieldTurn(context.signal);
        const code = value.charCodeAt(index);
        if (code >= 0xd800 && code <= 0xdbff) {
          const next = value.charCodeAt(++index);
          if (!(next >= 0xdc00 && next <= 0xdfff)) throw new CurlError(2, "Arguments must be valid UTF-8");
        } else if (code >= 0xdc00 && code <= 0xdfff) throw new CurlError(2, "Arguments must be valid UTF-8");
      }
      continue;
    }
    const bytes = shellValueBytes(value);
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (let offset = 0; offset < bytes.length; offset += 1024) {
      await yieldTurn(context.signal);
      try { decoder.decode(bytes.subarray(offset, offset + 1024), { stream: offset + 1024 < bytes.length }); }
      catch (error) {
        context.signal.throwIfAborted();
        if (!(error instanceof TypeError) || "code" in error && error.code !== "ERR_ENCODING_INVALID_ENCODED_DATA") throw error;
        throw new CurlError(2, "Arguments must be valid UTF-8");
      }
    }
  }
  const result: WgetArguments = {
    urls: [], data: [], headers: [], include: false, head: false, get: false, location: true,
    remoteName: true, fail: true, failWithBody: false, silent: false, showError: false,
    verbose: false, globoff: true, help: false, version: false,
    retries: Math.min(19, limits.maxRetries), retryDelayMs: 0,
    maxTimeMs: limits.maxTimeMs, maxRedirects: Math.min(20, limits.maxRedirects), maxFileSize: limits.maxDownloadBytes,
    cookies: [], keepSessionCookies: false, authChallenge: true,
    agent: "virtual-bash-wget/0.0", retryTransport: true, directoryIndex: "index.html",
    download: { spider: false, resume: false, noClobber: false, contentDisposition: false, verbose: true },
  };
  const number = (value: string, integral: boolean): number => {
    let start = 0;
    let end = value.length;
    if (!integral) {
      while (start < end && " \t\n\r\v\f".includes(value[start]!)) start++;
      while (end > start && " \t\n\r\v\f".includes(value[end - 1]!)) end--;
    }
    let multiplier = 1;
    if (!integral) {
      const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
      const unit = units[value[end - 1]!];
      if (unit !== undefined) { multiplier = unit; end--; }
    }
    let position = start;
    if (!integral && (value[position] === "+" || value[position] === "-")) position++;
    let digits = 0;
    let dot = false;
    for (; position < end; position++) {
      const character = value[position]!;
      if (character >= "0" && character <= "9") digits++;
      else if (!integral && character === "." && !dot) dot = true;
      else throw new CurlError(2, "Invalid numeric option");
    }
    if (!digits) throw new CurlError(2, "Invalid numeric option");
    const parsed = Number(value.slice(start, end)) * multiplier;
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > Number.MAX_SAFE_INTEGER) throw new CurlError(2, "Invalid numeric option");
    return parsed;
  };
  const bodies: Partial<Record<"--post-data" | "--post-file" | "--body-data" | "--body-file", string>> = {};
  const headers = new Map<string, [string, string]>();
  let agent: string | undefined;
  let referer: string | undefined;
  let ended = false;
  let noProxy = false;
  let inputFile: string | undefined;
  let cookies = true;
  let user: string | undefined;
  let password: string | undefined;
  let httpUser: string | undefined;
  let httpPassword: string | undefined;
  const args = await wgetArguments(context, limits);
  for (let index = 0; index < args.length; index++) {
    if (index % 128 === 0) await yieldTurn(context.signal);
    const argument = args[index]!;
    if (ended || !argument.startsWith("-") || argument === "-") { result.urls.push(argument); continue; }
    if (argument === "--") { ended = true; continue; }
    if (argument === "--no-proxy") { noProxy = true; continue; }
    if (argument === "--quiet") { result.silent = true; continue; }
    if (argument === "--no-quiet") { result.silent = false; continue; }
    if (argument === "--verbose" || argument === "--no-verbose") { result.download!.verbose = argument === "--verbose"; continue; }
    if (argument === "--server-response" || argument === "--no-server-response") { result.download!.serverResponse = argument === "--server-response"; continue; }
    if (argument === "--check-certificate" || argument === "--no-check-certificate") { result.insecure = argument === "--no-check-certificate"; continue; }
    if (argument === "--help") { result.help = true; continue; }
    if (argument === "--version") { result.version = true; continue; }
    if (argument === "--spider") { result.download!.spider = true; continue; }
    if (argument === "--continue") { result.download!.resume = true; continue; }
    if (argument === "--no-clobber") { result.download!.noClobber = true; continue; }
    if (argument === "--content-disposition") { result.download!.contentDisposition = true; continue; }
    if (argument === "--no-cookies" || argument === "--cookies") { cookies = argument === "--cookies"; continue; }
    if (argument === "--keep-session-cookies") { result.keepSessionCookies = true; continue; }
    if (argument === "--auth-no-challenge") { result.authChallenge = false; continue; }
    if (argument === "--recursive") { result.recursive = true; continue; }
    if (argument === "--mirror") { result.recursive = true; result.depth = Infinity; result.timestamping = true; continue; }
    if (argument === "--page-requisites") { result.requisites = true; continue; }
    if (argument === "--convert-links") { result.convertLinks = true; continue; }
    if (argument === "--span-hosts") { result.spanHosts = true; continue; }
    if (argument === "--no-parent") { result.noParent = true; continue; }
    if (argument === "--no-host-directories") { result.noHost = true; continue; }
    if (argument === "--timestamping") { result.timestamping = true; continue; }
    if (argument === "--no-warc-compression") { result.warcCompression = false; continue; }
    if (argument === "--no-continue") { result.download!.resume = false; continue; }
    if (argument === "--no-no-clobber") { result.download!.noClobber = false; continue; }
    if (argument === "--no-content-disposition") { result.download!.contentDisposition = false; continue; }
    if (argument === "--no-keep-session-cookies") { result.keepSessionCookies = false; continue; }
    if (argument === "--no-auth-no-challenge") { result.authChallenge = true; continue; }
    if (argument === "--no-spider") { result.download!.spider = false; continue; }
    if (argument === "--no-recursive") { result.recursive = false; continue; }
    const equal = argument.indexOf("=");
    const flag = equal < 0 ? argument : argument.slice(0, equal);
    let operand: string | undefined;
    if (wgetValueOptions.has(flag.slice(2))) {
      operand = equal < 0 ? args[++index] : argument.slice(equal + 1);
    } else throw new CurlError(2, `Unsupported option: ${argument}`);
    if (operand === undefined) throw new CurlError(2, `${flag} requires an argument`);
    if (flag === "--level") { const depth = number(operand, true); result.depth = depth === 0 ? Infinity : depth; }
    else if (flag === "--domains") result.domains = operand.split(",");
    else if (flag === "--exclude-domains") result.excludeDomains = operand.split(",");
    else if (flag === "--accept") result.accept = operand.split(",");
    else if (flag === "--reject") result.reject = operand.split(",");
    else if (flag === "--include-directories") result.includeDirectories = operand.split(",");
    else if (flag === "--exclude-directories") result.excludeDirectories = operand.split(",");
    else if (flag === "--warc-file") { if (!operand) throw new CurlError(2, "WARC filename must not be empty"); result.warcFile = operand; }
    else if (flag === "--warc-header") {
      const colon = operand.indexOf(":");
      if (colon < 1) throw new CurlError(2, "Invalid WARC header");
      validateRequestHeader(operand.slice(0, colon), operand.slice(colon + 1));
      (result.warcHeaders ??= []).push(operand);
    }
    else if (flag === "--output-document") { if (!operand) throw new CurlError(2, "Output filename must not be empty"); result.output = operand; result.remoteName = false; }
    else if (flag === "--directory-prefix") result.outputDirectory = operand;
    else if (flag === "--input-file") inputFile = operand;
    else if (flag === "--timeout") { const seconds = number(operand, false); result.maxTimeMs = Math.min(seconds === 0 ? Infinity : seconds * 1000, limits.maxTimeMs); }
    else if (flag === "--tries") { const tries = number(operand, true); result.retries = tries === 0 ? limits.maxRetries : Math.min(tries - 1, limits.maxRetries); }
    else if (flag === "--max-redirect") result.maxRedirects = Math.min(number(operand, true), limits.maxRedirects);
    else if (flag === "--ca-certificate") {
      if (!operand) throw new CurlError(2, "CA filename must not be empty");
      result.caFile = operand;
    }
    else if (flag === "--output-file" || flag === "--append-output") {
      if (!operand) throw new CurlError(2, "Log filename must not be empty");
      result.logFile = pathOf(context, operand);
      result.appendLog = flag === "--append-output";
    }
    else if (flag === "--user") user = operand;
    else if (flag === "--password") password = operand;
    else if (flag === "--http-user") httpUser = operand;
    else if (flag === "--http-password") httpPassword = operand;
    else if (flag === "--load-cookies" || flag === "--save-cookies") {
      if (!operand) throw new CurlError(2, "Cookie filename must not be empty");
      if (flag === "--load-cookies") result.cookieFile = pathOf(context, operand);
      else result.cookieJar = pathOf(context, operand);
    }
    else if (flag === "--header") {
      if (operand === "") { headers.clear(); continue; }
      const colon = operand.indexOf(":");
      if (colon < 1) throw new CurlError(2, "Invalid HTTP header");
      const name = operand.slice(0, colon);
      const value = operand.slice(colon + 1).trim();
      validateRequestHeader(name, value);
      headers.set(name.toLowerCase(), [name, value]);
    } else if (flag === "--user-agent") {
      validateRequestHeader("User-Agent", operand);
      agent = operand;
    } else if (flag === "--referer") {
      validateRequestHeader("Referer", operand);
      referer = operand;
    }
    else if (flag === "--method") {
      try { validateHeaderName(operand); }
      catch { throw new CurlError(2, "Invalid or unsupported HTTP method"); }
      result.method = operand.toUpperCase();
      if (["CONNECT", "TRACE"].includes(result.method)) throw new CurlError(2, "Invalid or unsupported HTTP method");
    } else {
      const bodyFlag = flag as keyof typeof bodies;
      if (bodyFlag.endsWith("-file") && !operand) throw new CurlError(2, "Upload filename must not be empty");
      bodies[bodyFlag] = operand;
    }
  }
  if (!cookies) { delete result.cookies; delete result.cookieFile; delete result.cookieJar; }
  if (httpUser !== undefined || user !== undefined || httpPassword !== undefined || password !== undefined) {
    result.user = `${httpUser ?? user ?? ""}:${httpPassword ?? password ?? ""}`;
  }
  if (agent !== undefined && !headers.has("user-agent")) result.headers.push(["User-Agent", agent === "" ? null : agent]);
  if (referer !== undefined && !headers.has("referer")) result.headers.push(["Referer", referer]);
  result.headers.push(...headers.values());
  const post = bodies["--post-data"] !== undefined || bodies["--post-file"] !== undefined;
  const customBody = bodies["--body-data"] !== undefined || bodies["--body-file"] !== undefined;
  if ((post && result.method !== undefined) || (customBody && result.method === undefined) ||
      (bodies["--post-data"] !== undefined && bodies["--post-file"] !== undefined) ||
      (bodies["--body-data"] !== undefined && bodies["--body-file"] !== undefined)) {
    throw new CurlError(2, "Incompatible request body options: use --post-data or --post-file, or --method with --body-data or --body-file");
  }
  const data = bodies["--post-data"] ?? bodies["--body-data"];
  const file = bodies["--post-file"] ?? bodies["--body-file"];
  if (data !== undefined) result.data.push({ kind: "raw", value: data });
  // Wget reads '-' as a filename, while curl's binary data mode treats it as stdin.
  else if (file !== undefined) result.data.push({ kind: "binary", value: `@${file === "-" ? "./-" : file}` });
  // Wget preserves non-POST custom request bodies on 301/302 redirects.
  result.post301 = result.post302 = result.method !== undefined && result.method !== "POST";
  if (!result.help && !result.version) {
    if (noProxy && transport?.direct !== true) throw new CurlError(2, "Transport cannot guarantee direct routing for --no-proxy");
    if (inputFile !== undefined) {
      let bytes: Uint8Array;
      try { bytes = inputFile === "-" ? await collectBytes(context.stdin, { signal: context.signal, maxBytes: limits.maxBufferBytes }) : await readFuseFile(context.fs, pathOf(context, inputFile), { signal: context.signal, ...(Number.isFinite(limits.maxBufferBytes) ? { maxBytes: limits.maxBufferBytes } : {}) }); }
      catch { context.signal.throwIfAborted(); throw new CurlError(26, "Failed reading virtual URL input file"); }
      let text: string;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { throw new CurlError(2, "URL input must be valid UTF-8"); }
      let start = 0;
      let lines = 0;
      for (let index = 0; index <= text.length; index++) {
        if (index % 1024 === 0) await yieldTurn(context.signal);
        if (index !== text.length && text[index] !== "\n") continue;
        if (index === text.length && start === index) break;
        if (++lines > limits.maxInputLines) throw new CurlError(2, "URL input exceeds host line limit");
        const url = text.slice(start, index).trim();
        start = index + 1;
        if (url) result.urls.push(url);
        if (result.urls.length > limits.maxUrls) throw new CurlError(2, "URL count exceeds host limit");
      }
    }
    if (!result.urls.length) throw new CurlError(2, "An HTTP(S) URL is required");
    if (result.urls.length > limits.maxUrls) throw new CurlError(2, "URL count exceeds host limit");
    if ((result.recursive || result.requisites) && (result.output !== undefined || result.download!.contentDisposition || result.download!.spider || result.data.length || result.method !== undefined)) {
      throw new CurlError(2, "Recursive downloads require separate URL files and GET responses");
    }
    if ((result.convertLinks || result.timestamping) && (result.output !== undefined || result.download!.spider)) throw new CurlError(2, "Link conversion and timestamping require named download files");
    if (result.warcFile && (result.download!.resume || result.download!.spider || result.download!.noClobber)) throw new CurlError(2, "WARC capture requires complete response downloads");
    if (result.download!.resume && result.download!.noClobber) throw new CurlError(2, "Continue and no-clobber are incompatible");
    if (result.output === "-" && (result.download!.resume || result.download!.noClobber)) throw new CurlError(2, "Download controls require a file output");
  }
  return result;
}

export function createWgetCommand(options: NetworkCommandsOptions = {}): CommandDefinition {
  return executeWget(options, {
    name: "wget", parse: (context, limits) => parseWget(context, limits, options.transport),
    help: [
      "Usage: wget [OPTIONS] URL ...",
      "Downloads: -O FILE|- | -P DIR | -q | --spider | -c | -nc",
      "Input: -i FILE (VFS URL list; '-' reads stdin)",
      "Requests: --header 'NAME: VALUE' | -U/--user-agent AGENT | --referer URL",
      "Reporting: -v/--verbose | -nv/--no-verbose | -q/--quiet",
      "           -S/--server-response | -o/--output-file FILE | -a/--append-output FILE",
      "Redirects: --max-redirect COUNT (host-capped)",
      "Routing: --no-proxy (host-guaranteed direct transport only)",
      "TLS: --no-check-certificate | --ca-certificate FILE (capable transports only)",
      "Settings: --config FILE | --no-config | -e/--execute 'NAME = VALUE'",
      "Sessions: --load-cookies FILE | --save-cookies FILE",
      "          --keep-session-cookies | --no-cookies",
      "HTTP Basic: --user USER --password PASS | --auth-no-challenge",
      "            --http-user USER --http-password PASS",
      "Bodies: --post-data DATA | --post-file FILE",
      "        --method METHOD [--body-data DATA | --body-file FILE]",
      "Mirroring: -r/--recursive | -m/--mirror | -p/--page-requisites",
      "           -k/--convert-links | -l/--level DEPTH | -np/--no-parent",
      "Hosts: -H/--span-hosts | -D/--domains LIST | --exclude-domains LIST",
      "Filters: -A/--accept LIST | -R/--reject LIST",
      "         -I/--include-directories LIST | -X/--exclude-directories LIST",
      "Archives: --warc-file PREFIX [--no-warc-compression]",
      "          --warc-header 'FIELD: VALUE'",
      "Timeout: -T/--timeout SECONDS | -t/--tries COUNT (host-capped)",
      "Files use the VFS. Every request requires host authorization.",
      "",
    ].join("\n"),
    version: "virtual-bash wget 0.0 (bounded HTTP HTTPS)\n",
    status: code => code === 0 ? 0 : [1, 2, 3].includes(code) ? 2 : [23, 26].includes(code) ? 3 : code === 60 ? 5 : code === 67 ? 6 : code === 8 ? 7 : [22, 47].includes(code) ? 8 : 4,
  });
}
