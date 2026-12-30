import { readFuseFileStream, statFusePath, mkdirFusePath, setattrFusePath } from "safe-bash-contracts/filesystem";
import { createOutputOperation,FsError,readBytes,toByteSource,writeBytes,type ByteSource,type CommandContext,type CommandDefinition } from "safe-bash-contracts";
import { normalizePath,posixPath as posix } from "safe-bash-contracts/path";
import { inheritYieldCheckpoint,yieldTurn } from "safe-bash-contracts/yield";
import { byteLength,decodeBytes,encodeBytes } from "safe-bash-io-engine/byte-encoding";
import { builtInDirectContextExecutors,pathOf } from "safe-bash-io-engine/internal";
import { createDeadlineOutput,deadlineDiagnostic } from "./aggregate.js";
import { validateRequestHeader,type CurlArguments } from "./args.js";
import { createBody,queryData,type RequestBody } from "./body.js";
import { scheduleNetworkDeadline } from "./deadline.js";
import { decodeContent } from "./decode.js";
import { expandUrls,globFilename,type ExpandedUrl } from "./glob.js";
import { dumpHeaders,responseHeaders,traceOutput,writeOutFormat,writeOutput } from "./output.js";
import { createDefaultHttpTransport,requiresFiniteUrlLimits } from "#network-platform";
import { collectNetworkBytes as collectBytes,delay,diagnostic,encode,header,limitsFor,networkError,withSignal } from "./shared.js";
import { CurlError,type HttpHeaders,type HttpResponse,type NetworkCommandsOptions,type NetworkLimits } from "./types.js";
import { readCookies, learnCookies, cookieJar, type Cookie } from "./cookies.js";
import { curlRequestTarget, inferUrlScheme } from "./url.js";
import { contentDispositionFilename } from "./content-disposition.js";

const retryStatuses = new Set([408, 429, 500, 502, 503, 504]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const writeOutDefaults: Readonly<Record<string, string | number | null>> = Object.freeze({
  http_code: 0, response_code: 0, url_effective: "", redirect_url: "", content_type: "",
  size_download: 0, size_upload: 0, size_header: 0, num_headers: 0, num_redirects: 0, num_retries: 0, time_total: 0,
  time_starttransfer: 0, time_redirect: 0, speed_download: 0, speed_upload: 0,
  time_connect: null, time_namelookup: null, time_appconnect: null, time_pretransfer: null,
  remote_ip: null, remote_port: null, local_ip: null, local_port: null, num_connects: null,
  size_request: null, ssl_verify_result: null, scheme: "", url: "",
  exitcode: 0, errormsg: "", filename_effective: "", method: "GET", http_version: "",
});

function parseUrl(text: string, redirect = false): { url: URL; user?: string } {
  if (/[\s\x00-\x1f\x7f]/.test(text)) throw new CurlError(3, "Malformed URL");
  let url: URL;
  try { url = new URL(text); } catch { throw new CurlError(3, "Malformed URL; explicit HTTP(S) scheme required"); }
  if (!["http:", "https:"].includes(url.protocol)) throw new CurlError(1, "Only HTTP and HTTPS are supported");
  if (!url.hostname) throw new CurlError(3, "Malformed URL");
  let user: string | undefined;
  if (url.username || url.password) {
    if (redirect) throw new CurlError(3, "Redirect URLs may not supply credentials");
    try { user = `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`; }
    catch { throw new CurlError(3, "Malformed URL credentials"); }
    url.username = ""; url.password = "";
  }
  url.hash = "";
  return { url, ...(user === undefined ? {} : { user }) };
}

function requestHeaders(args: CurlArguments, contentType: string | undefined, user: string | undefined, scoped: boolean, maxBytes: number, previous?: string, cookie?: string): HttpHeaders {
  const json = args.data.some(part => part.kind === "json");
  // --json supplies semantic headers even when a redirect or -G removes the body.
  if (json) contentType = "application/json";
  const defaults: [string, string][] = [["Accept", json ? "application/json" : "*/*"]];
  if (cookie) defaults.push(["Cookie", cookie]);
  if (args.agent !== "") defaults.push(["User-Agent", args.agent ?? "virtual-bash-curl/0.0"]);
  if (contentType !== undefined) defaults.push(["Content-Type", contentType]);
  defaults.push(["Accept-Encoding", args.compressed ? "gzip, deflate" : "identity"]);
  const referer = args.autoReferer && previous !== undefined ? previous : args.referer;
  if (referer) {
    validateRequestHeader("Referer", referer);
    defaults.push(["Referer", referer]);
  }
  if (scoped && args.etag !== undefined) defaults.push(["If-None-Match", args.etag]);
  if (args.range !== undefined) defaults.push(["Range", `bytes=${args.range}`]);
  if (scoped && user !== undefined) defaults.push(["Authorization", `Basic ${decodeBytes(encodeBytes(user), "base64")}`]);
  if (scoped && args.bearer !== undefined) {
    if (/[\r\n\0]/.test(args.bearer)) throw new CurlError(2, "Invalid bearer token");
    defaults.push(["Authorization", `Bearer ${args.bearer}`]);
  }
  const custom = scoped ? args.headers : args.headers.filter(([name]) => !["authorization", "cookie"].includes(name.toLowerCase()));
  const names = new Set(custom.map(([name]) => name.toLowerCase()));
  const result = [...defaults.filter(([name]) => !names.has(name.toLowerCase())),
    ...custom.filter((entry): entry is [string, string] => entry[1] !== null)];
  if (result.reduce((size, [name, value]) => size + byteLength(name + value) + 4, 0) > maxBytes) {
    throw new CurlError(63, "Request headers exceed host byte limit");
  }
  return result;
}


function basicChallenge(headers: HttpHeaders): boolean {
  for (const [name, value] of headers) {
    if (name.toLowerCase() !== "www-authenticate") continue;
    let quoted = false;
    let start = 0;
    for (let index = 0; index <= value.length; index++) {
      if (quoted && value[index] === "\\") { index++; continue; }
      if (value[index] === '"') quoted = !quoted;
      if (index !== value.length && (quoted || value[index] !== ",")) continue;
      const challenge = value.slice(start, index).trim().toLowerCase();
      if (challenge === "basic" || challenge.startsWith("basic ") || challenge.startsWith("basic\t")) return true;
      start = index + 1;
    }
  }
  return false;
}

async function stop(response: HttpResponse | undefined, signal: AbortSignal): Promise<void> {
  if (!response) return;
  const cleanup = Promise.resolve().then(() => response.dispose());
  void cleanup.catch(() => {});
  if (!signal.aborted) await withSignal(() => cleanup, signal).catch(() => {});
}

function pipeClosed(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EPIPE";
}

function remoteFilename(url: URL): string {
  if (url.pathname === "/") return "curl_response";
  const name = posix.basename(url.pathname);
  if (!name || name === "/" || name === "." || name === "..") throw new CurlError(23, "URL has no safe remote filename");
  return name;
}

async function existingSize(context: CommandContext, output: string, signal: AbortSignal): Promise<number | undefined> {
  try {
    const size = (await statFusePath(context.fs, pathOf(context, output), { signal })).size;
    if (size > BigInt(Number.MAX_SAFE_INTEGER)) throw new CurlError(23, "Virtual output size exceeds supported range");
    return Number(size);
  }
  catch (error) {
    signal.throwIfAborted();
    if (error instanceof FsError && error.code === "ENOENT") return undefined;
    throw new CurlError(23, "Failed inspecting virtual output file");
  }
}

interface TransferProfile {
  /** Caller-owned session shared by sequential transfers in a crawl. */
  readonly cookieState?: { cookies?: Cookie[] };
  readonly name: string;
  readonly help: string;
  readonly version: string;
  parse(context: CommandContext, limits: NetworkLimits): CurlArguments | Promise<CurlArguments>;
  status(code: number): number;
}

export function createTransferCommand(options: NetworkCommandsOptions, profile: TransferProfile): CommandDefinition {
  if (options.authorize !== undefined && typeof options.authorize !== "function") throw new TypeError(`${profile.name} requires an explicit network authorizer`);
  const limits = limitsFor(options.limits);
  if (requiresFiniteUrlLimits && (!Number.isFinite(limits.maxUrls) || !Number.isFinite(limits.maxBufferBytes))) {
    throw new TypeError("Portable network commands require finite maxUrls and maxBufferBytes limits");
  }
  const transport = options.transport ?? createDefaultHttpTransport();
  if (typeof transport !== "function") throw new TypeError("Invalid HTTP transport");
  const authorize = options.authorize ?? (() => false);
  const executions = new WeakMap<object, number>();
  const def: CommandDefinition = {
    name: profile.name,
    async execute(context) {
      context.signal.throwIfAborted();
      const scope = context.executionScope ?? {};
      let started = executions.get(scope) ?? performance.now();
      const parsing = new AbortController();
      const parsingSignal = AbortSignal.any([context.signal, parsing.signal]);
      inheritYieldCheckpoint(context.signal, parsingSignal);
      const cancelParsingDeadline = scheduleNetworkDeadline(limits.maxTotalTimeMs - (performance.now() - started),
        () => parsing.abort(new CurlError(28, "Operation timed out")));
      let args: CurlArguments;
      let expanded: (ExpandedUrl & { args: CurlArguments; upload?: string; destination?: { output?: string; remoteName: boolean } })[];
      try {
        if (context.args.reduce((size, value) => size + byteLength(value), 0) > limits.maxBufferBytes) throw new CurlError(2, "Arguments exceed host buffer limit");
        args = await withSignal(() => profile.parse({ ...context, signal: parsingSignal }, limits), parsingSignal);
        parsingSignal.throwIfAborted();
        if (performance.now() - started >= limits.maxTotalTimeMs) throw new CurlError(28, "Operation timed out");
        if (args.help || args.version) {
          await writeBytes(context.stdout, encode(args.version ? profile.version : profile.help), context.signal);
          return { exitCode: 0 };
        }
        if (args.logFile !== undefined) {
          const logContext = context;
          const file = args.logFile;
          await writeOutput(context, file, toByteSource(""), parsingSignal, args.appendLog ? "a" : "w");
          context = { ...context, stderr: { async write(bytes) {
            await writeOutput(logContext, file, toByteSource(bytes), context.signal, "a");
          } } };
        }
        if (args.trace !== undefined && args.trace !== "-" && args.trace !== "%") {
          await writeOutput(context, args.trace, toByteSource(""), parsingSignal);
        }
        const operations = [args, ...(args.operations ?? [])];
        expanded = [];
        let expandedBytes = 0;
        for (const args of operations) {
          if (args.noProxy && transport.direct !== true) {
            throw new CurlError(2, "Transport cannot guarantee direct routing for --noproxy");
          }
          if (args.connectTimeoutMs !== undefined && transport.supportsConnectTimeout !== true && transport.supportsResponseHeaderTimeout !== true) {
            throw new CurlError(2, "Transport cannot enforce connection timeout");
          }
          if (args.insecure && transport.supportsInsecureTls !== true) throw new CurlError(2, "Transport cannot disable TLS verification");
          if (args.caFile !== undefined && transport.supportsRequestCa !== true) {
            throw new CurlError(2, "Transport cannot enforce request CA trust");
          }
          if (args.httpVersion !== undefined && !transport.supportedHttpVersions?.includes(args.httpVersion)) {
            throw new CurlError(2, "Transport cannot enforce requested HTTP version");
          }
          if (args.ignoreContentLength && transport.supportsIgnoreContentLength !== true) {
            throw new CurlError(2, "Transport cannot enforce ignored Content-Length");
          }
          const urls = expandUrls(args.urls, args.globoff, limits);
          const items = args.download ? urls : args.urls.flatMap((url, index) => expandUrls([url], args.globoff, limits)
            .map(item => ({ ...item, destination: args.outputs?.[index] ?? { remoteName: false } })));
          const uploads = args.upload === undefined ? [undefined] : expandUrls([args.upload], args.globoff, limits).map(item => item.url);
          if (expanded.length + items.length * uploads.length > limits.maxUrls) throw new CurlError(2, "URL count exceeds host limit");
          for (const upload of uploads) for (const item of items) {
            let url = inferUrlScheme(item.url);
            const parsed = parseUrl(url);
            if (upload !== undefined && upload !== "-" && !parsed.url.search && curlRequestTarget(url, args.pathAsIs).split("?")[0]!.endsWith("/")) {
              let end = url.length;
              for (const delimiter of ["?", "#"]) {
                const index = url.indexOf(delimiter);
                if (index >= 0) end = Math.min(end, index);
              }
              const base = url.slice(0, end);
              url = base + (base.endsWith("/") ? "" : "/") + encodeURIComponent(posix.basename(upload)) + url.slice(end);
            }
            expandedBytes += byteLength(url) + byteLength(upload ?? "") + item.captures.reduce((size, capture) => size + byteLength(capture), 0);
            if (expandedBytes > limits.maxBufferBytes) throw new CurlError(2, "Expanded transfers exceed host buffer limit");
            expanded.push({ ...item, url, args, ...(upload === undefined ? {} : { upload }) });
          }
        }
      } catch (error) {
        context.signal.throwIfAborted();
        const failure = error instanceof CurlError ? error : new CurlError(2, `Invalid ${profile.name} arguments`);
        const reported = new CurlError(profile.status(failure.exitCode), failure.message);
        if (failure.exitCode === 28) {
          try { await deadlineDiagnostic(context, reported, 0); }
          catch (error) { context.signal.throwIfAborted(); if (!(error instanceof CurlError)) throw error; }
        } else await diagnostic(context, reported);
        return { exitCode: profile.status(failure.exitCode) };
      } finally {
        cancelParsingDeadline();
      }
      started = Math.min(started, executions.get(scope) ?? started);
      executions.set(scope, started);
      let exitCode = 0;
      const recordStatus = (code: number): void => {
        if (!args.download || exitCode === 0 || code !== 0 && code < exitCode) exitCode = code;
      };
      const states = new Map<CurlArguments, { header: { dumped: boolean }; cookie: { cookies?: Cookie[] }; ready?: Promise<boolean> }>();
      for (const item of expanded) if (!states.has(item.args)) states.set(item.args, { header: { dumped: false }, cookie: profile.cookieState ?? {} });
      const cancellation = new AbortController();
      const signal = AbortSignal.any([context.signal, cancellation.signal]);
      inheritYieldCheckpoint(context.signal, signal);
      let next = 0;
      let firstFailure = 0;
      let nextStart = performance.now();
      let timedOut = false;
      const cancelDeadline = scheduleNetworkDeadline(limits.maxTotalTimeMs - (performance.now() - started), () => {
        timedOut = true;
        firstFailure ||= profile.status(28);
        cancellation.abort(new CurlError(28, "Operation timed out"));
      });
      const worker = async (): Promise<void> => {
        while (next < expanded.length && !cancellation.signal.aborted) {
          const item = expanded[next++]!;
          const state = states.get(item.args)!;
          try {
            if (!args.parallel && args.rateIntervalMs) {
              const wait = nextStart - performance.now();
              if (wait > 0) await delay(wait, signal);
              nextStart = performance.now() + args.rateIntervalMs;
            }
            context.signal.throwIfAborted();
            const transferArgs = { ...item.args };
            if (item.upload !== undefined) transferArgs.upload = item.upload;
            if (item.destination) {
              delete transferArgs.output;
              transferArgs.remoteName = item.destination.remoteName;
              if (item.destination.output !== undefined) transferArgs.output = item.destination.output;
            }
            if (transferArgs.output !== undefined) transferArgs.output = await globFilename(transferArgs.output, item.captures, limits.maxBufferBytes, signal);
            state.ready ??= (async () => {
              state.cookie.cookies ??= await readCookies(context, item.args, limits, signal);
              const { download, output } = item.args;
              if (download && !download.spider && !download.resume && output && output !== "-") {
                if (download.noClobber && await existingSize(context, output, signal) !== undefined) return false;
                if (download.overwrite) return true;
                await mkdirFusePath(context.fs, posix.dirname(pathOf(context, output)), { recursive: true, signal });
                await writeOutput(context, output, toByteSource(""), signal);
              }
              return true;
            })();
            if (!await state.ready) continue;
            const code = await transfer({ ...context, signal }, transferArgs, item.url, limits, transport, authorize, started, profile.status, state.header, state.cookie);
            recordStatus(code);
            if (code && args.failEarly) {
              firstFailure ||= code;
              cancellation.abort(new CurlError(code, "Transfer failed"));
            }
          } catch (error) {
            context.signal.throwIfAborted();
            if (!cancellation.signal.aborted) {
              const failure = networkError(error);
              recordStatus(profile.status(failure.exitCode));
              if (!item.args.silent || item.args.showError) await diagnostic(context, failure);
              if (args.failEarly) { firstFailure ||= exitCode; cancellation.abort(failure); }
            }
          }
        }
      };
      try { await Promise.all(Array.from({ length: Math.min(expanded.length, args.parallel ? args.parallelMax ?? 50 : 1) }, worker)); }
      finally { cancelDeadline(); }
      if (firstFailure) recordStatus(firstFailure);
      if (timedOut && (!args.silent || args.showError)) {
        try { await deadlineDiagnostic(context, new CurlError(profile.status(28), "Operation timed out"), 0); }
        catch (error) { context.signal.throwIfAborted(); if (!(error instanceof CurlError)) throw error; }
      }
      for (const [args, state] of states) if (args.cookieJar !== undefined) {
        const writing = createDeadlineOutput(context, context.stdout, limits.maxTotalTimeMs - (performance.now() - started));
        try {
          await writeOutput({ ...context, stdout: writing.output }, args.cookieJar, toByteSource(cookieJar(state.cookie.cookies ?? [], args.keepSessionCookies)), writing.signal);
        } catch (error) {
          context.signal.throwIfAborted();
          const failure = error instanceof CurlError ? error : new CurlError(23, "Failed writing virtual cookie jar");
          if (!args.silent || args.showError) await diagnostic(context, failure);
          recordStatus(profile.status(failure.exitCode));
        } finally { await writing.close(); }
      }
      return { exitCode };
    },
  };
  builtInDirectContextExecutors.add(def.execute);
  return def;
}

async function transfer(context: CommandContext, args: CurlArguments, input: string, limits: NetworkLimits,
  transport: NonNullable<NetworkCommandsOptions["transport"]>, authorize: NonNullable<NetworkCommandsOptions["authorize"]>, started: number, status: (code: number) => number, headerState: { dumped: boolean }, cookieState: { cookies?: Cookie[] }): Promise<number> {
  let retainedBody: RequestBody | undefined;
  const start = performance.now();
  let attemptStarted = start;
  const hostRemaining = (): number => Math.min(limits.maxTimeMs - (performance.now() - start), limits.maxTotalTimeMs - (performance.now() - started));
  const remaining = (): number => Math.min(args.maxTimeMs - (performance.now() - attemptStarted), hostRemaining());
  const hasFileOutput = args.etagSave !== undefined && args.etagSave !== "-" || args.remoteName || args.output !== undefined && args.output !== "-" || args.dumpHeader !== undefined && args.dumpHeader !== "-";
  const destination = hasFileOutput ? { write: (chunk: Uint8Array) => context.stdout.write(chunk) } : context.stdout;
  const operation = createDeadlineOutput(context, destination, hostRemaining());
  let slow = new AbortController();
  let transferSignal = AbortSignal.any([operation.signal, slow.signal]);
  inheritYieldCheckpoint(context.signal, transferSignal);
  let attemptOperation = createDeadlineOutput({ ...context, signal: transferSignal }, destination, remaining());
  let signal = attemptOperation.signal;
  const borrowed: ByteSource = context.stdout.ownedOutput ? { [Symbol.asyncIterator]() {
    const iterator = context.stdin[Symbol.asyncIterator]();
    return { next: () => iterator.next() };
  } } : context.stdin;
  let progress = 0;
  let checkpoint = 0;
  let checkpointTime = performance.now();
  let cancelSpeed: (() => void) | undefined;
  const speedWindow = args.speedTimeMs ?? 30_000;
  const checkSpeed = (): void => {
    const now = performance.now();
    if ((progress - checkpoint) * 1000 < args.speedLimit! * (now - checkpointTime)) {
      slow.abort(new CurlError(28, "Transfer speed below limit"));
    } else {
      checkpoint = progress; checkpointTime = now;
      cancelSpeed = scheduleNetworkDeadline(speedWindow, checkSpeed);
    }
  };
  if (args.speedLimit && speedWindow) cancelSpeed = scheduleNetworkDeadline(speedWindow, checkSpeed);
  operation.registerCleanup(() => { cancelSpeed?.(); });
  const throttle = async (bytes: number, began: number): Promise<void> => {
    if (args.limitRate) {
      const wait = bytes * 1000 / args.limitRate - (performance.now() - began);
      if (wait > 0) await delay(wait, signal);
    }
  };
  let response: HttpResponse | undefined;
  let failure: CurlError | undefined;
  operation.registerCleanup(async () => {
    try { await retainedBody?.close(); }
    catch { failure ??= new CurlError(65, "Failed cleaning upload replay storage"); }
  });
  const values = { ...writeOutDefaults };
  let format = args.writeOut;
  let formatReady = false;
  let dumped = false;
  let downloaded = 0;
  let downloadSizeKnown = true;
  let uploaded = 0;
  let included: Uint8Array[] = [];
  let closedOutput = false;
  let lastProgress = -Infinity;
  const reportProgress = async (done = false): Promise<void> => {
    if (args.silent || args.progressMeter === false || !(args.progressMeter || args.progressBar)) return;
    const now = performance.now();
    if (!done && now - lastProgress < 100) return;
    lastProgress = now;
    const length = response && !response.contentDecoded ? header(response.headers, "content-length") : undefined;
    const total = length === undefined ? undefined : Number(length);
    const percent = total !== undefined && Number.isFinite(total) && total > 0 ? Math.min(100, downloaded * 100 / total) : undefined;
    const line = args.progressBar && percent !== undefined
      ? `[${"#".repeat(Math.floor(percent / 5)).padEnd(20)}] ${percent.toFixed(1)}%`
      : `${downloaded} bytes received, ${uploaded} bytes sent`;
    await writeBytes(context.stderr, encode(`\r${line}${done ? "\n" : ""}`), signal);
  };
  const trace = async (label: string, bytes: Uint8Array): Promise<void> => {
    if (args.trace === undefined) return;
    const target = args.trace === "%" ? { ...context, stdout: context.stderr } : context;
    const path = args.trace === "%" ? "-" : args.trace;
    const source = (async function* () {
      for (const row of traceOutput(label, bytes, !!args.traceAscii, !!args.traceTime)) yield row;
    })();
    await writeOutput(target, path, source, signal, "a");
  };
  const publish = async (bytes: Uint8Array, destination = context.stdout): Promise<void> => {
    const writing = createDeadlineOutput(context, destination, remaining());
    try { await writeBytes(writing.output, bytes, writing.signal); }
    catch (error) {
      context.signal.throwIfAborted();
      if (!pipeClosed(error)) throw error;
      closedOutput = true;
    } finally { await writing.close(); }
  };
  try {
    if (args.etagCompare !== undefined) {
      let bytes: Uint8Array;
      try {
        bytes = await collectBytes(readFuseFileStream(context.fs, pathOf(context, args.etagCompare!), { signal }), { signal, maxBytes: limits.maxBufferBytes });
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof FsError && error.code === "ENOENT")) throw new CurlError(26, "Failed reading virtual ETag file");
        bytes = new Uint8Array();
      }
      if (bytes.length > limits.maxBufferBytes) throw new CurlError(63, "ETag file exceeds host buffer limit");
      const text = decodeBytes(encodeBytes(bytes), "latin1");
      args.etag = text.split("\r").join("").split("\n").join("") || '""';
      validateRequestHeader("If-None-Match", args.etag);
    }
    let ca: Uint8Array | undefined;
    if (args.caFile !== undefined) {
      try {
        const bytes = await collectBytes(readFuseFileStream(context.fs, pathOf(context, args.caFile!), { signal }), { signal, maxBytes: limits.maxBufferBytes });
        signal.throwIfAborted();
        if (bytes.length > limits.maxBufferBytes) throw new CurlError(77, "CA certificate exceeds host buffer limit");
        ca = new Uint8Array(bytes);
      } catch {
        signal.throwIfAborted();
        throw new CurlError(77, "Failed reading virtual CA certificate file");
      }
    }
    if (format?.startsWith("@")) {
      try {
        const bytes = format === "@-"
          ? await collectBytes(borrowed, { signal, maxBytes: limits.maxBufferBytes })
          : await collectBytes(readFuseFileStream(context.fs, pathOf(context, format!.slice(1)), { signal }), { signal, maxBytes: limits.maxBufferBytes });
        // curl's file2string strips these bytes before decoding file/stdin formats.
        let length = 0;
        for (const byte of bytes) {
          if (byte !== 0 && byte !== 10 && byte !== 13) bytes[length++] = byte;
        }
        format = decodeBytes(encodeBytes(bytes.subarray(0, length)), "utf8");
      } catch { signal.throwIfAborted(); throw new CurlError(26, "Failed reading write-out format"); }
    }
    formatReady = format !== undefined;
    const parsed = parseUrl(input);
    const initial = parsed.url;
    values.url = input;
    values.scheme = initial.protocol.slice(0, -1);
    const cookies = cookieState.cookies ??= await readCookies(context, args, limits, signal);
    const rawTarget = curlRequestTarget(input, args.pathAsIs);
    let initialTarget = rawTarget;
    const initialSearch = initial.search;
    if (args.query?.length) {
      const queryArgs = { ...args, data: args.query };
      delete queryArgs.upload;
      const queryBody = retainedBody = createBody({ ...context, stdin: borrowed }, queryArgs, limits)!;
      const encoded = await queryData(queryBody, signal, limits);
      let query = "";
      for (let index = 0; index < encoded.length; index++) {
        const character = encoded[index]!;
        if (character.charCodeAt(0) < 33 || character.charCodeAt(0) > 126) throw new CurlError(3, "Query data must be URL encoded");
        if (character === "%" && index + 2 < encoded.length &&
            "0123456789abcdefABCDEF".includes(encoded[index + 1]!) && "0123456789abcdefABCDEF".includes(encoded[index + 2]!)) {
          query += encoded.slice(index, index + 3).toLowerCase(); index += 2;
        } else query += character;
      }
      initial.search += `${initial.search ? "&" : "?"}${query}`;
    }
    let body = retainedBody = createBody({ ...context, stdin: borrowed }, args, limits);
    if (args.get && body) {
      const query = await queryData(body, signal, limits);
      if (/[^\x21-\x7e]/.test(query)) throw new CurlError(3, "GET data must be URL encoded");
      initial.search += `${initial.search ? "&" : "?"}${query.replace(/%[0-9a-f]{2}/gi, escape => escape.toLowerCase())}`;
      body = undefined;
    }
    if (initial.search !== initialSearch) initialTarget += initial.search.slice(initialSearch.length);
    let output = args.remoteName ? args.directoryIndex && initial.pathname.endsWith("/") ? args.directoryIndex : remoteFilename(initial) : args.output;
    if (args.download && args.remoteName) output += initial.search.split("/").join("%2F");
    if (args.outputDirectory !== undefined && output !== undefined && output !== "-" && (!args.download || args.remoteName)) {
      output = `${args.outputDirectory}/${output}`;
    }
    values.filename_effective = output && output !== "-" ? output : "";
    let resumeOffset = 0;
    if (args.continueAt !== undefined) {
      resumeOffset = args.continueAt === "auto"
        ? output && output !== "-" ? await existingSize(context, output, signal) ?? 0 : 0
        : args.continueAt;
    }
    if (args.download && !args.download.spider && output && output !== "-") {
      if (args.remoteName && args.download.noClobber && !args.download.contentDisposition && await existingSize(context, output, signal) !== undefined) return 0;
      if (args.download.resume) resumeOffset = await existingSize(context, output, signal) ?? 0;
    }
    if (output && output !== "-" && args.dumpHeader && args.dumpHeader !== "-" &&
      normalizePath(pathOf(context, output)) === normalizePath(pathOf(context, args.dumpHeader))) {
      throw new CurlError(23, "Body and header output files must differ");
    }
    let initialRequestMethod = args.head || args.download?.spider ? "HEAD" : args.get ? "GET" : args.upload !== undefined ? "PUT" : body ? "POST" : "GET";
    let initialMethod = args.method ?? initialRequestMethod;
    requestHeaders(args, body?.contentType, args.user ?? parsed.user, true, limits.maxHeaderBytes);
    const retryRemaining = () => (args.retryMaxTimeMs ?? Infinity) - (performance.now() - start);
    attempts: for (let attempt = 0; attempt <= args.retries; attempt++) {
      if (attempt) {
        attemptStarted = performance.now();
        slow = new AbortController();
        transferSignal = AbortSignal.any([operation.signal, slow.signal]);
        inheritYieldCheckpoint(context.signal, transferSignal);
        attemptOperation = createDeadlineOutput({ ...context, signal: transferSignal }, destination, remaining());
        cancelSpeed?.();
        checkpoint = progress;
        checkpointTime = performance.now();
        if (args.speedLimit && speedWindow) cancelSpeed = scheduleNetworkDeadline(speedWindow, checkSpeed);
        signal = attemptOperation.signal;
      }
      try {
      if (attempt && args.download?.resume && output && output !== "-") resumeOffset = await existingSize(context, output, signal) ?? 0;
      values.num_retries = attempt;
      downloaded = 0;
      downloadSizeKnown = true;
      uploaded = 0;
      failure = undefined;
      let current = new URL(initial);
      let currentUrl = current.origin + initialTarget;
      let method = initialMethod;
      let requestMethod = initialRequestMethod;
      let currentBody = body;
      let credentialsInScope = true;
      let challenged = false;
      let previous: string | undefined;
      let redirects = 0;
      included = [];
      let headerBytes = 0;
      while (true) {
        signal.throwIfAborted();
        if (remaining() <= 0) throw new CurlError(28, "Operation timed out");
        values.url_effective = currentUrl;
        values.method = method;
        let denyPrivateNetworks = false;
        let allowed: boolean;
        const cookie = cookies.filter(item => {
          if (item.domain === undefined) return credentialsInScope;
          const domain = current.hostname.toLowerCase();
          const path = item.path || "/";
          return (domain === item.domain || item.subdomains && domain.endsWith(`.${item.domain}`)) &&
            (!item.secure || current.protocol === "https:") && (!item.expires || item.expires > Date.now() / 1000) &&
            (current.pathname === path || current.pathname.startsWith(path.endsWith("/") ? path : `${path}/`));
        }).sort((left, right) => (right.path?.length ?? 0) - (left.path?.length ?? 0)).map(item => item.name ? `${item.name}=${item.value}` : item.value).join("; ");
        const headers = requestHeaders(resumeOffset ? { ...args, range: `${resumeOffset}-` } : args, currentBody?.contentType, args.user === undefined ? parsed.user : args.authChallenge && !challenged ? undefined : args.user, credentialsInScope, limits.maxHeaderBytes, previous, cookie);
        try { allowed = await withSignal(() => authorize({ url: currentUrl, method, headers, attempt, signal,
          requirePrivateNetworkDeny() { denyPrivateNetworks = true; },
          ...(previous === undefined ? {} : { redirectFrom: previous }) }), signal); }
        catch { signal.throwIfAborted(); throw new CurlError(7, "Network authorization failed"); }
        if (remaining() <= 0) throw new CurlError(28, "Operation timed out");
        if (allowed !== true) throw new CurlError(7, "Network access denied by host policy");
        const policy = denyPrivateNetworks ? { denyPrivateNetworks: true as const } : {};
        if (policy.denyPrivateNetworks && transport.supportsPrivateNetworkDeny !== true) {
          throw new CurlError(7, "Transport cannot enforce private network policy");
        }
        if (args.download?.verbose && !args.silent) await writeBytes(context.stderr, encode(`-- ${currentUrl}\n`), signal);
        if (args.verbose) await writeBytes(context.stderr, encode(`> ${method} ${current.origin}\n${headers.map(([name]) => `> ${name}: [redacted]\n`).join("")}`), signal);
        if (args.trace !== undefined) await trace("=> Send header", encode(`${method} ${current.origin}\r\n${headers.map(([name]) => `${name}: [redacted]\r\n`).join("")}\r\n`));
        const upload: ByteSource | undefined = currentBody && (async function* () {
          const began = performance.now();
          let sent = 0;
          for await (const chunk of currentBody!.open(signal)) {
            sent += chunk.length; await throttle(sent, began);
            uploaded += chunk.length; progress += chunk.length;
            await trace("=> Send data", chunk);
            await reportProgress();
            yield chunk;
          }
        })();
        response = await attemptOperation.acquire(async () => {
          const acquired = await transport({ url: currentUrl, method, headers, signal, responseBodyMode: args.download && method === "HEAD" || args.head || args.download?.spider ? "omit" : args.fail ? "omit-on-http-error" : "read",
            ...(args.httpVersion === undefined ? {} : { httpVersion: args.httpVersion }),
            ...(args.ignoreContentLength ? { ignoreContentLength: true as const } : {}),
            registerCleanup: attemptOperation.registerCleanup, ...policy, ...(upload ? { body: upload } : {}),
            ...(args.insecure ? { insecure: true as const } : {}),
            ...(ca === undefined ? {} : { ca }),
            ...(args.connectTimeoutMs === undefined ? {} : transport.supportsConnectTimeout === true
              ? { connectTimeoutMs: args.connectTimeoutMs }
              : { responseHeaderTimeoutMs: args.connectTimeoutMs }) });
          let cleanup: Promise<void> | undefined;
          return { ...acquired, dispose() { cleanup ??= Promise.resolve().then(() => acquired.dispose()); return cleanup; } };
        }, result => result.dispose());
        const block = responseHeaders(response, limits.maxHeaderBytes);
        headerBytes += block.length;
        values.size_header = headerBytes;
        values.num_headers = response.headers.length;
        values.time_starttransfer = (performance.now() - start) / 1000;
        if (headerBytes > limits.maxHeaderBytes) throw new CurlError(63, "Combined response headers exceed host byte limit");
        await trace("<= Recv header", block);
        if (args.cookies !== undefined || args.cookieFile !== undefined || args.cookieJar !== undefined) learnCookies(cookies, response.headers, current, limits.maxBufferBytes);
        values.http_code = values.response_code = response.status;
        values.content_type = header(response.headers, "content-type") ?? "";
        values.http_version = response.httpVersion ?? "";
        if (args.verbose) await writeBytes(context.stderr, encode(`< HTTP ${response.status}\n`), signal);
        if (!args.silent && args.download) {
          if (args.download.serverResponse) {
            const lines = decodeBytes(encodeBytes(block), "latin1").trimEnd().split("\r\n");
            await writeBytes(context.stderr, encode(lines.map(line => `  ${line}\n`).join("")), signal);
          } else if (args.download.verbose) {
            await writeBytes(context.stderr, encode(`HTTP request sent, awaiting response... ${response.status} ${response.statusText}\n`), signal);
          }
        }
        if (args.dumpHeader !== undefined) {
          if (args.dumpHeader === "-") await publish(block);
          else {
            await dumpHeaders(context, args.dumpHeader, block, dumped || headerState.dumped, signal);
            headerState.dumped = true;
          }
          dumped = true;
        }
        if (args.etagSave !== undefined) {
          const tag = response.status >= 200 && response.status < 400 ? header(response.headers, "etag") : undefined;
          const bytes = tag === undefined ? new Uint8Array() : new Uint8Array(encodeBytes(`${tag}\n`, "latin1"));
          if (args.etagSave === "-") await publish(bytes);
          else await writeOutput(context, args.etagSave, toByteSource(bytes), signal, tag === undefined ? "a" : "w");
        }
        if (args.head || args.include) included.push(block);
        if (response.status === 401 && args.authChallenge !== undefined) {
          if (args.authChallenge && !challenged && credentialsInScope && args.user !== undefined &&
              !headers.some(([name]) => name.toLowerCase() === "authorization") && basicChallenge(response.headers)) {
            challenged = true;
            await stop(response, signal); response = undefined;
            continue;
          }
          throw new CurlError(67, "HTTP authentication failed");
        }
        const location = header(response.headers, "location");
        if (redirectStatuses.has(response.status) && location !== undefined) {
          let target: URL;
          let targetUrl: string;
          try {
            const base = currentUrl.split("?")[0]!;
            const colon = location.indexOf(":");
            const boundary = [...location].findIndex(character => "/?#".includes(character));
            let directory = base.slice(0, base.lastIndexOf("/") + 1);
            let relative = location.startsWith("./") ? location.slice(2) : location;
            while (relative.startsWith("../")) {
              relative = relative.slice(3);
              if (directory.length > current.origin.length + 1) directory = directory.slice(0, directory.lastIndexOf("/", directory.length - 2) + 1);
            }
            const resolved = colon >= 0 && (boundary < 0 || colon < boundary) ? location : location.startsWith("//") ? current.protocol + location
              : location.startsWith("/") ? current.origin + location
              : location.startsWith("?") ? base + location
              : location.startsWith("#") || location === "" ? currentUrl + location
              : directory + relative;
            target = parseUrl(resolved, true).url;
            targetUrl = target.origin + curlRequestTarget(resolved, args.pathAsIs);
          }
          catch (error) { if (error instanceof CurlError) throw error; throw new CurlError(3, "Malformed redirect URL"); }
          values.redirect_url = targetUrl;
          if (args.location) {
            if (redirects++ >= args.maxRedirects) throw new CurlError(47, "Maximum redirects exceeded");
            if (current.protocol === "https:" && target.protocol === "http:") throw new CurlError(1, "HTTPS-to-HTTP redirects are disabled");
            if (target.origin !== current.origin) credentialsInScope = false;
            if ((response.status === 303 && method !== "HEAD" && !args.post303) ||
                (response.status === 301 && !args.post301 || response.status === 302 && !args.post302) && requestMethod === "POST") {
              currentBody = undefined;
              requestMethod = "GET";
              if (args.method === undefined || args.download && response.status === 303) method = "GET";
            }
            previous = currentUrl;
            current = target;
            currentUrl = targetUrl;
            values.num_redirects = redirects;
            values.time_redirect = (performance.now() - start) / 1000;
            await stop(response, signal); response = undefined;
            continue;
          }
        }
        break;
      }
      if (!response) throw new CurlError(56, "No HTTP response");
      let headerFilename = false;
      if ((args.download?.contentDisposition || args.remoteHeaderName) && args.remoteName) {
        const disposition = header(response.headers, "content-disposition");
        let filename = disposition === undefined ? undefined : contentDispositionFilename(disposition);
        if (filename) {
          filename = posix.basename(filename.split("\\").join("/"));
          if (filename && filename !== "." && filename !== ".." && !filename.includes("\0")) {
            output = args.outputDirectory === undefined ? filename : `${args.outputDirectory}/${filename}`;
            headerFilename = !!args.remoteHeaderName;
          }
        }
      }
      values.filename_effective = output && output !== "-" ? output : "";
      if (headerFilename && output && await existingSize(context, output, signal) !== undefined) throw new CurlError(23, "Remote header output file already exists");
      if (output && output !== "-" && args.dumpHeader && args.dumpHeader !== "-" &&
          normalizePath(pathOf(context, output)) === normalizePath(pathOf(context, args.dumpHeader))) throw new CurlError(23, "Body and header output files must differ");
      if (args.download?.noClobber && args.remoteName && output && output !== "-" && await existingSize(context, output, signal) !== undefined) return 0;
      let append = !!args.download && !args.remoteName && !args.download.resume && !args.download.overwrite;
      if ((resumeOffset || args.download) && response.status === 206) {
        const range = header(response.headers, "content-range") ?? "";
        if (!range.startsWith(`bytes ${resumeOffset}-`)) throw new CurlError(args.continueAt === undefined ? 56 : 33, "Invalid resume Content-Range");
        if (resumeOffset) append = true;
      }
      if (resumeOffset && response.status === 416) {
        if (header(response.headers, "content-range") === `bytes */${resumeOffset}`) break attempts;
      }
      if (resumeOffset && args.continueAt !== undefined && !append) {
        const length = args.ignoreContentLength ? undefined : header(response.headers, "content-length");
        // A server may ignore Range when the local GET is already complete.
        // Finish through cleanup and write-out without opening the output file.
        if (response.status === 200 && method === "GET" && requestMethod === "GET" &&
            length !== undefined && /^\d+$/.test(length) && Number(length) === resumeOffset) break;
        throw new CurlError(33, "Server does not support resuming this transfer");
      }
      if (response.status >= 400 && (args.fail || args.failWithBody)) failure = new CurlError(22, `HTTP response status ${response.status}`);
      const suppressBody = response.status === 304 || args.fail && failure !== undefined;
      const readBody = !(args.download && method === "HEAD") && !args.head && !suppressBody;
      if (readBody && !args.download?.spider) {
        downloadSizeKnown = !response.contentDecoded;
        if (response.contentDecoded && (!args.compressed || args.raw)) throw new CurlError(61, "Transport cannot preserve encoded response bytes; use an encoded-body transport or --compressed without --raw");
        if (args.raw && header(response.headers, "transfer-encoding")) throw new CurlError(61, "Raw transfer encoding is unsupported by this transport");
      }
      let published = 0;
      if (!args.download?.spider && (!suppressBody || included.length)) {
        if ((args.download || args.createDirs) && output && output !== "-") await mkdirFusePath(context.fs, posix.dirname(pathOf(context, output)), { recursive: true, signal });
        const length = args.ignoreContentLength ? undefined : header(response.headers, "content-length");
        if (readBody && length && /^\d+$/.test(length) && Number(length) > args.maxFileSize) throw new CurlError(63, "Response exceeds download byte limit");
        if (args.download?.verbose && !args.silent && !failure) await writeBytes(context.stderr, encode(`Saving to: '${output ?? "-"}'\n`), signal);
        const final = response;
        const encoding = header(final.headers, "content-encoding");
        const writing = output === undefined || output === "-" ? createOutputOperation({ ...context, signal }, context.stdout) : undefined;
        const bodySignal = writing?.signal ?? signal;
        const source: ByteSource = (async function* () {
          for (const bytes of included) { published += bytes.length; yield bytes; }
          if (readBody) {
            let chunks = 0;
            const encoded: ByteSource = (async function* () {
              const began = performance.now();
              let reported = began;
              for await (const chunk of readBytes(final.body, bodySignal)) {
                downloaded += chunk.length;
                if (downloaded > args.maxFileSize) throw new CurlError(63, "Response exceeds download byte limit");
                await throttle(downloaded, began);
                progress += chunk.length;
                await trace("<= Recv data", chunk);
                await reportProgress();
                if (args.download?.verbose && !args.silent && performance.now() - reported >= 1000) {
                  await writeBytes(context.stderr, encode(`${downloaded} bytes\n`), bodySignal);
                  reported = performance.now();
                }
                yield chunk;
              }
              if (length && /^\d+$/.test(length)) {
                if (!final.contentDecoded && downloaded !== Number(length)) throw new CurlError(18, "Partial HTTP response body");
                // Fetch exposes decoded chunks; only a completed response's encoded
                // Content-Length can supply its wire size. Partial size stays unknown.
                if (final.contentDecoded && Number.isSafeInteger(Number(length))) {
                  downloaded = Number(length);
                  downloadSizeKnown = true;
                }
              }
            })();
            const decoded = args.compressed && !args.raw && !final.contentDecoded && encoding
              ? decodeContent(encoded, encoding, bodySignal, args.maxFileSize, limits.maxEncodingLayers) : encoded;
            let outputBytes = 0;
            try {
              for await (const chunk of decoded) {
                if (++chunks % 256 === 0) { await yieldTurn(context.signal); bodySignal.throwIfAborted(); }
                outputBytes += chunk.length;
                if (outputBytes > args.maxFileSize) throw new CurlError(63, "Decoded response exceeds download byte limit");
                published += chunk.length;
                yield chunk;
              }
            } catch (error) {
              bodySignal.throwIfAborted();
              if (!(error instanceof CurlError) && !final.contentDecoded && length && /^\d+$/.test(length) && downloaded < Number(length)) throw new CurlError(18, "Partial HTTP response body");
              throw networkError(error);
            }
          }
        })();
        const flag = headerFilename || args.download && args.remoteName && !args.download.resume && !args.download.noClobber && !args.download.overwrite ? "wx" : append ? "a" : "w";
        try {
          const file = await writeOutput(writing ? { ...context, stdout: writing.output } : context, output, source, bodySignal, flag, args.failWithBody && failure !== undefined, headerFilename);
          // Wget retains server timestamps independently of conditional requests.
          // Use the file actually written, including numbered and suggested names.
          if (args.download && file !== undefined && readBody && response.status >= 200 && response.status < 300) {
            const modified = Date.parse(header(response.headers, "last-modified") ?? "");
            if (Number.isFinite(modified)) await setattrFusePath(context.fs, file, { mtimeNs: BigInt(modified) * 1_000_000n }, { signal });
          }
        }
        catch (error) {
          context.signal.throwIfAborted();
          if (!pipeClosed(error)) throw error;
          closedOutput = true;
        } finally { await writing?.close(); }
      }
      await reportProgress(true);
      const retrySpiderWithGet = args.download?.spider && args.method === undefined && method === "HEAD" &&
        (response.status === 500 || response.status === 501);
      if ((retrySpiderWithGet || retryStatuses.has(response.status) || args.retryAllErrors && failure) && attempt < args.retries && retryRemaining() > 0) {
        if (!retrySpiderWithGet && failure && (!args.silent || args.showError)) await deadlineDiagnostic(context, new CurlError(status(failure.exitCode), failure.message), remaining());
        const after = header(response.headers, "retry-after");
        let wait = args.retryDelayMs || Math.min(1000 * 2 ** attempt, 600_000);
        if (after !== undefined) {
          const parsed = /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
          if (Number.isFinite(parsed)) wait = Math.max(wait, parsed);
        }
        if (wait >= retryRemaining()) break;
        if (retrySpiderWithGet) initialMethod = initialRequestMethod = "GET";
        await stop(response, signal); response = undefined;
        if (published && output !== undefined && output !== "-" && !args.download?.resume) await writeOutput(context, output, toByteSource(""), signal);
        await attemptOperation.close();
        await delay(Math.min(wait, limits.maxTimeMs), operation.signal);
        continue;
      }
      if (args.download?.verbose !== undefined && !args.silent && !failure && !closedOutput) {
        const message = args.download.spider ? `Remote file exists: ${currentUrl}\n`
          : args.download.verbose ? `100% ${downloaded} bytes\n'${output ?? "-"}' saved\n`
          : `URL:${currentUrl} [${downloaded}] -> "${output ?? "-"}"\n`;
        await writeBytes(context.stderr, encode(message), signal);
      }
      break;
      } catch (caught) {
        operation.signal.throwIfAborted();
        const error = signal.aborted ? signal.reason : caught;
        const cause = error instanceof TypeError && error.cause !== undefined ? error.cause : error;
        const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
        const retryable = error instanceof CurlError && error.exitCode === 28 || args.retryAllErrors || args.retryConnrefused && code === "ECONNREFUSED" ||
          args.retryTransport && (code === "ECONNRESET" || code === "ETIMEDOUT" || code === "EPIPE");
        const wait = args.retryDelayMs || Math.min(1000 * 2 ** attempt, 600_000);
        if (!retryable || attempt >= args.retries || wait >= retryRemaining() || pipeClosed(error)) throw error;
        await stop(response, signal); response = undefined;
        await attemptOperation.close();
        await delay(wait, operation.signal);
        continue attempts;
      }
    }
  } catch (error) {
    if (context.signal.aborted) throw context.signal.reason;
    if (pipeClosed(error)) closedOutput = true;
    else if (!hasFileOutput && context.stdout.ownedOutput?.consumerClosed.aborted) failure = new CurlError(23, "Failed writing output");
    else failure = signal.aborted && signal.reason instanceof CurlError ? signal.reason : networkError(error);
  } finally {
    try { await attemptOperation.close(); }
    finally {
      try { await operation.close(); }
      finally { context.signal.throwIfAborted(); }
    }
  }
  values.size_download = downloadSizeKnown ? downloaded : null;
  values.size_upload = uploaded;
  values.time_total = (performance.now() - start) / 1000;
  values.speed_download = downloadSizeKnown ? Math.floor(downloaded / (values.time_total || 1)) : null;
  values.speed_upload = Math.floor(uploaded / (values.time_total || 1));
  values.exitcode = failure?.exitCode ?? 0;
  values.errormsg = failure?.message ?? "";
  if (format !== undefined && formatReady) {
    try {
      for (const part of writeOutFormat(format, values, limits.maxBufferBytes, response?.headers)) await publish(part.bytes, context[part.destination]);
    }
    catch (error) { context.signal.throwIfAborted(); failure = error instanceof CurlError ? error : new CurlError(23, "Failed writing write-out result"); }
  }
  if (failure && (!args.silent || args.showError)) {
    try { await deadlineDiagnostic(context, new CurlError(status(failure.exitCode), failure.message), remaining()); }
    catch (error) { context.signal.throwIfAborted(); if (!(error instanceof CurlError)) throw error; failure = error; }
  }
  return failure ? status(failure.exitCode) : closedOutput ? 141 : 0;
}
