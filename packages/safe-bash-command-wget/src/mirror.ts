import type { DefaultTreeAdapterMap } from "parse5";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { statFusePath, setattrFusePath } from "safe-bash-contracts/filesystem";
import { FsError, toByteSource, type CommandDefinition, type CommandContext } from "safe-bash-contracts";
import { posixPath as posix } from "safe-bash-contracts/path";
import { inheritYieldCheckpoint, yieldTurn } from "safe-bash-contracts/yield";
import { builtInDirectContextExecutors, pathOf } from "safe-bash-io-engine/internal";
import { createTransferCommand } from "safe-bash-network-engine/transfer";
import { createDefaultHttpTransport } from "safe-bash-network-engine/platform-portable";
import { inferUrlScheme } from "safe-bash-network-engine/url";
import { scheduleNetworkDeadline } from "safe-bash-network-engine/deadline";
import { writeOutput, responseHeaders } from "safe-bash-network-engine/output";
import { collectNetworkBytes, diagnostic, header, limitsFor, withSignal } from "safe-bash-network-engine/shared";
import { CurlError, type NetworkCommandsOptions } from "safe-bash-network-engine/types";
import type { CurlArguments } from "safe-bash-network-engine/args";
import { robotsAllowed } from "./robots.js";

export interface WgetArguments extends CurlArguments {
  recursive?: boolean;
  requisites?: boolean;
  convertLinks?: boolean;
  timestamping?: boolean;
  spanHosts?: boolean;
  noHost?: boolean;
  noParent?: boolean;
  depth?: number;
  domains?: string[];
  excludeDomains?: string[];
  accept?: string[];
  reject?: string[];
  includeDirectories?: string[];
  excludeDirectories?: string[];
  warcFile?: string;
  warcCompression?: boolean;
  warcHeaders?: string[];
}

type Profile = Omit<Parameters<typeof createTransferCommand>[1], "parse"> & {
  parse(context: CommandContext, limits: ReturnType<typeof limitsFor>): Promise<WgetArguments>;
};
type SavedPage = { url: string; file: string; type: string; contentType: string; mtimeNs?: bigint };

function httpUrl(value: string, base?: string): URL | undefined {
  try {
    const url = new URL(value, base);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return undefined;
    return url;
  } catch { return undefined; }
}

// URL path components stay encoded. Decoding would turn %2F into a filesystem
// separator, and make two distinct remote resources overwrite the same file.
function filename(url: URL, args: WgetArguments): string {
  let path = url.pathname;
  if (path.endsWith("/")) path += "index.html";
  if (url.search) path += url.search.split("/").join("%2F");
  if (!args.recursive && !args.requisites) return args.output ?? posix.join(args.outputDirectory ?? ".", posix.basename(path));
  return posix.join(args.outputDirectory ?? ".", args.noHost ? "" : url.host, path.slice(1));
}

function matches(value: string, pattern: string): boolean {
  // Linear wildcard matching: filename filters accept '*' and '?', without
  // compiling untrusted patterns into regular expressions.
  let index = 0, cursor = 0, star = -1, retry = 0;
  while (index < value.length) {
    if (pattern[cursor] === "?" || pattern[cursor] === value[index]) { index++; cursor++; }
    else if (pattern[cursor] === "*") { star = cursor++; retry = index; }
    else if (star >= 0) { cursor = star + 1; index = ++retry; }
    else return false;
  }
  while (pattern[cursor] === "*") cursor++;
  return cursor === pattern.length;
}

function permitted(url: URL, root: URL, args: WgetArguments): boolean {
  const domain = (item: string): boolean => url.hostname === item.toLowerCase() || url.hostname.endsWith(`.${item.toLowerCase()}`);
  if (!args.spanHosts && url.hostname !== root.hostname) return false;
  if (args.domains?.length && !args.domains.some(domain) || args.excludeDomains?.some(domain)) return false;
  if (args.noParent && (url.origin !== root.origin || !url.pathname.startsWith(root.pathname.slice(0, root.pathname.lastIndexOf("/") + 1)))) return false;
  const directory = url.pathname.slice(0, url.pathname.lastIndexOf("/") + 1);
  const inDirectory = (item: string): boolean => item.includes("*") || item.includes("?") ? matches(directory, item) : directory.startsWith(item.endsWith("/") ? item : `${item}/`);
  if (args.includeDirectories?.length && !args.includeDirectories.some(inDirectory) || args.excludeDirectories?.some(inDirectory)) return false;
  const name = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
  const filter = (item: string): boolean => item.includes("*") || item.includes("?") ? matches(name, item) : name.endsWith(item);
  return !(args.reject?.some(filter) || args.accept?.length && !args.accept.some(filter));
}

async function links(text: string, type: string, source: string, context: CommandContext,
  visit: (url: string, requisite: boolean) => string, convert = false): Promise<string> {
  const [{ parse, defaultTreeAdapter }, { default: parseCss }, { default: generateCss }, { default: walkCss }] = await Promise.all([
    import("parse5"), import("css-tree/parser"), import("css-tree/generator"), import("css-tree/walker"),
  ]);
  const stylesheet = (value: string, base: string, inline = false): string => {
    const tree = parseCss(value, { context: inline ? "declarationList" : "stylesheet" });
    walkCss(tree, node => {
      if (node.type === "Url" || node.type === "Atrule" && node.name.toLowerCase() === "import") {
        if (node.type === "Url") {
          const url = httpUrl(node.value, base);
          if (url) node.value = visit(url.href, true);
        } else if (node.prelude?.type === "AtrulePrelude") {
          const first = node.prelude.children.first;
          if (first?.type === "String") { const url = httpUrl(first.value, base); if (url) first.value = visit(url.href, true); }
        }
      }
    });
    return generateCss(tree);
  };
  if (type === "text/css") return stylesheet(text, source);
  const document = parse(text);
  const queue: DefaultTreeAdapterMap["node"][] = [document];
  let base = source;
  let foundBase = false;
  for (let index = 0; index < queue.length; index++) {
    if (index % 128 === 0) await yieldTurn(context.signal);
    const node = queue[index]!;
    if ("childNodes" in node) node.childNodes.forEach(child => queue.push(child));
    if (!("tagName" in node)) continue;
    // Check the whole document before discovering URLs. Conversion can still
    // resolve links without scheduling downloads from an excluded page.
    if (!convert && node.tagName === "meta" && node.attrs.find(attr => attr.name === "name")?.value.toLowerCase() === "robots") {
      const directives = node.attrs.find(attr => attr.name === "content")?.value.toLowerCase().split(",");
      if (directives?.some(value => ["nofollow", "none"].includes(value.trim()))) return text;
    }
    if (node.tagName === "base" && !foundBase) {
      const href = node.attrs.find(attr => attr.name === "href");
      const url = href && httpUrl(href.value, source);
      if (url) { base = url.href; foundBase = true; }
    }
  }
  for (const node of queue) {
    if (!("tagName" in node)) continue;
    await yieldTurn(context.signal);
    if (convert && node.tagName === "head") {
      const meta = defaultTreeAdapter.createElement("meta", node.namespaceURI, [{ name: "charset", value: "utf-8" }]);
      if (node.childNodes[0]) defaultTreeAdapter.insertBefore(node, meta, node.childNodes[0]);
      else defaultTreeAdapter.appendChild(node, meta);
    }
    if (convert && node.tagName === "meta") {
      const charset = node.attrs.find(attr => attr.name === "charset");
      if (charset) charset.value = "utf-8";
      if (node.attrs.find(attr => attr.name === "http-equiv")?.value.toLowerCase() === "content-type") {
        const content = node.attrs.find(attr => attr.name === "content");
        if (content) content.value = "text/html; charset=utf-8";
      }
    }
    if (node.tagName === "base") { node.attrs = node.attrs.filter(attr => attr.name !== "href"); continue; }
    for (const attr of node.attrs) {
      if (attr.name === "style") { attr.value = stylesheet(attr.value, base, true); continue; }
      if (node.tagName === "img" && attr.name === "srcset") {
        const value = attr.value;
        let offset = 0, copied = 0, converted = "";
        // Follow GNU Wget's tag_handle_img: URLs include internal commas;
        // trailing commas end a candidate, otherwise skip its descriptor.
        while (offset < value.length) {
          await yieldTurn(context.signal);
          while (offset < value.length && " \f\n\r\t,".includes(value[offset]!)) offset++;
          const start = offset;
          while (offset < value.length && !" \f\n\r\t".includes(value[offset]!)) offset++;
          let end = offset;
          while (end > start && value[end - 1] === ",") end--;
          if (end === start) break;
          const url = httpUrl(value.slice(start, end), base);
          if (url) {
            const replacement = visit(url.href, true);
            if (convert && replacement !== url.href) {
              converted += value.slice(copied, start) + replacement;
              copied = end;
            }
          }
          if (end === offset) {
            // A comma inside descriptor parentheses is not a separator.
            let inParen = false;
            while (offset < value.length) {
              const char = value[offset++]!;
              if (char === "(") inParen = true;
              else if (char === ")") inParen = false;
              else if (char === "," && !inParen) break;
            }
          }
        }
        if (convert) attr.value = converted + value.slice(copied);
        continue;
      }
      const navigation = ["a", "area"].includes(node.tagName) && attr.name === "href";
      const requisite = attr.name === "src" && ["img", "script", "iframe", "frame", "input", "audio", "video", "source", "embed"].includes(node.tagName)
        || attr.name === "poster" && node.tagName === "video"
        || attr.name === "data" && node.tagName === "object"
        || attr.name === "background"
        || attr.name === "href" && node.tagName === "link" && (node.attrs.find(item => item.name === "rel")?.value.toLowerCase().split(" ").some(value => ["stylesheet", "icon"].includes(value)) ?? false);
      if (!navigation && !requisite) continue;
      const url = httpUrl(attr.value, base);
      if (url) attr.value = visit(url.href, requisite);
    }
    if (node.tagName === "style") for (const child of node.childNodes) if (child.nodeName === "#text" && "value" in child) child.value = stylesheet(child.value, base);
  }
  queue.length = 0;
  if (!convert) return text;
  const { renderHtml } = await import("./html.js");
  return renderHtml(document);
}

export function executeWget(options: NetworkCommandsOptions, profile: Profile): CommandDefinition {
  const limits = limitsFor(options.limits);
  // Validate the host configuration at command registration, just as curl does.
  createTransferCommand(options, profile);
  const transport = options.transport ?? createDefaultHttpTransport();
  const executions = new WeakMap<object, number>();
  const command: CommandDefinition = {
    name: "wget",
    async execute(original) {
      const scope = original.executionScope ?? {};
      const started = executions.get(scope) ?? performance.now();
      executions.set(scope, started);
      const deadline = new AbortController();
      const signal = AbortSignal.any([original.signal, deadline.signal]);
      inheritYieldCheckpoint(original.signal, signal);
      const cancel = scheduleNetworkDeadline(limits.maxTotalTimeMs - (performance.now() - started), () => deadline.abort(new CurlError(28, "Operation timed out")));
      const context = { ...original, signal, executionScope: scope };
      const robotCleanups: (() => void)[] = [];
      try {
        const args = await withSignal(() => profile.parse(context, limits), signal);
        const recursive = args.recursive || args.requisites;
        if (args.help || args.version || !recursive && !args.warcFile && !args.convertLinks && !args.timestamping) {
          return await createTransferCommand(options, { ...profile, parse: () => args }).execute(context);
        }
        const { decodeHtml } = await import("./html.js");
        let finalUrl = "", contentType = "", responseStatus = 0;
        let resetRobots: (() => void) | undefined;
        let modified: bigint | undefined;
        let archiveStarted = false;
        const archivePath = args.warcFile === undefined ? undefined : `${args.warcFile}.warc${args.warcCompression === false ? "" : ".gz"}`;
        if (archivePath) for (const value of args.urls) {
          const url = httpUrl(inferUrlScheme(value));
          if (url && pathOf(context, filename(url, args)) === pathOf(context, archivePath)) throw new CurlError(2, "Archive and download filenames must differ");
        }
        const archive = async (type: string, content: Uint8Array, url?: string): Promise<void> => {
          const prefix = new TextEncoder().encode(`WARC/1.0\r\nWARC-Type: ${type}\r\nWARC-Record-ID: <urn:uuid:${crypto.randomUUID()}>\r\nWARC-Date: ${new Date().toISOString()}\r\n${url ? `WARC-Target-URI: ${url}\r\n` : ""}Content-Type: ${type === "response" ? "application/http; msgtype=response" : "application/warc-fields"}\r\nContent-Length: ${content.length}\r\n\r\n`);
          if (prefix.length + content.length + 4 > limits.maxBufferBytes) throw new CurlError(63, "WARC record exceeds host buffer limit");
          const bytes = new Uint8Array(prefix.length + content.length + 4);
          bytes.set(prefix); bytes.set(content, prefix.length); bytes.set([13, 10, 13, 10], bytes.length - 4);
          let body = toByteSource(bytes);
          if (args.warcCompression !== false) {
            const stream = new ReadableStream<BufferSource>({ start(controller) { controller.enqueue(bytes); controller.close(); } }).pipeThrough(new CompressionStream("gzip"));
            body = (async function* () { const reader = stream.getReader(); try { while (true) { const item = await reader.read(); if (item.done) break; yield item.value; } } finally { await reader.cancel(); reader.releaseLock(); } })();
          }
          await writeFuseFile(context.fs, pathOf(context, archivePath!), body, { signal, flag: archiveStarted ? "a" : "w" });
          archiveStarted = true;
        };
        const wrapped = Object.assign(async (...parameters: Parameters<typeof transport>) => {
          resetRobots?.();
          const request = parameters[0];
          const response = await transport(archivePath ? { ...request, responseBodyMode: "read" } : request);
          responseStatus = response.status;
          finalUrl = request.url;
          contentType = header(response.headers, "content-type") ?? contentType;
          const time = Date.parse(header(response.headers, "last-modified") ?? "");
          if (Number.isFinite(time)) modified = BigInt(time) * 1_000_000n;
          if (!archivePath) return response;
          try {
            const headers = responseHeaders({ ...response, httpVersion: response.httpVersion ?? "1.1" }, limits.maxHeaderBytes);
            const body = await collectNetworkBytes(response.body, { signal: request.signal, maxBytes: Math.min(limits.maxBufferBytes, limits.maxDownloadBytes) });
            if (headers.length + body.length > limits.maxBufferBytes) throw new CurlError(63, "WARC response exceeds host buffer limit");
            const record = new Uint8Array(headers.length + body.length); record.set(headers); record.set(body, headers.length);
            if (!archiveStarted) await archive("warcinfo", new TextEncoder().encode(["software: virtual-bash wget", ...(args.warcHeaders ?? [])].join("\r\n") + "\r\n"));
            await archive("response", record, request.url);
            return { ...response, body: toByteSource(body) };
          } catch (error) { await response.dispose(); throw error; }
        }, transport);
        let current: CurlArguments = args;
        const transfer = createTransferCommand({ ...options, transport: wrapped }, { ...profile, cookieState: {}, parse: () => current });
        if (!recursive && !args.convertLinks && !args.timestamping) return await transfer.execute(context);
        const queue: { url: URL; root: URL; depth: number; requisite: boolean }[] = [];
        const seen = new Set<string>();
        const saved = new Map<string, SavedPage>();
        const robots = new Map<string, { text: string; exitCode: number }>();
        let retainedBytes = 0;
        const enqueue = (url: URL, root: URL, depth: number, requisite: boolean): void => {
          url.hash = "";
          if (seen.has(url.href)) return;
          if (seen.size + robots.size >= limits.maxUrls) throw new CurlError(2, "Recursive URL count exceeds host limit");
          retainedBytes += new TextEncoder().encode(url.href + filename(url, args)).length;
          if (retainedBytes > limits.maxBufferBytes) throw new CurlError(63, "Recursive URL queue exceeds host buffer limit");
          seen.add(url.href); queue.push({ url, root, depth, requisite });
        };
        for (const value of args.urls) {
          const url = httpUrl(inferUrlScheme(value));
          if (!url) throw new CurlError(3, "Recursive downloads require an HTTP(S) URL without embedded credentials");
          enqueue(url, url, 0, false);
        }
        let exitCode = 0;
        for (let index = 0; index < queue.length; index++) {
          await yieldTurn(signal);
          const item = queue[index]!;
          const file = filename(item.url, args);
          if (archivePath && pathOf(context, archivePath) === pathOf(context, file)) throw new CurlError(2, "Archive and download filenames must differ");
          current = { ...args, urls: [item.url.href], output: file, remoteName: false, download: { ...args.download!, overwrite: true } };
          if (item.url.origin !== item.root.origin) {
            current.headers = args.headers.filter(([name]) => !["authorization", "cookie"].includes(name.toLowerCase()));
            delete current.user;
          }
          delete current.outputDirectory;
          // Seeds are queued first, so discoveries cannot replace an explicit URL.
          if (item.url.href !== item.root.href) {
            let policy = robots.get(item.url.origin);
            if (!policy) {
              if (seen.size + robots.size >= limits.maxUrls) throw new CurlError(2, "Recursive URL count exceeds host limit");
              policy = { text: "", exitCode: 0 };
              robots.set(item.url.origin, policy);
              const collecting = policy;
              const download = current;
              let bytes = 0;
              let decoder = new TextDecoder();
              const releases: (() => void)[] = [];
              const reset = (): void => {
                retainedBytes -= bytes;
                bytes = 0;
                collecting.text = "";
                responseStatus = 0;
                decoder = new TextDecoder();
                for (const release of releases.splice(0)) release();
              };
              robotCleanups.push(reset);
              resetRobots = reset;
              // Use the same session and transfer engine, but GET the complete
              // policy into bounded memory instead of a download destination.
              current = { ...download, urls: [new URL("/robots.txt", item.url).href],
                output: "-", remoteName: false, method: "GET", head: false,
                data: [], include: false, silent: true, showError: false,
                headers: download.headers.filter(([name]) => !["range", "if-modified-since", "if-none-match"].includes(name.toLowerCase())) };
              delete current.download;
              delete current.range;
              delete current.continueAt;
              try {
                const result = await transfer.execute({ ...context, stdout: { async write(chunk) {
                  signal.throwIfAborted();
                  const size = chunk.length * 2; // UTF-16 cached text.
                  if (retainedBytes + size > limits.maxBufferBytes) throw new CurlError(63, "Robots policy exceeds host buffer limit");
                  const release = context.memoryBudget?.reserve(size);
                  if (release) releases.push(release);
                  bytes += size;
                  retainedBytes += size;
                  collecting.text += decoder.decode(chunk, { stream: true });
                } } });
                policy.text += decoder.decode();
                policy.exitCode = result.exitCode;
                if (result.exitCode === 8 && [404, 410].includes(responseStatus)) policy.exitCode = 0;
                if (result.exitCode || responseStatus < 200 || responseStatus >= 300) reset();
                if (args.logFile !== undefined) args.appendLog = true;
              } finally { current = download; resetRobots = undefined; }
            }
            if (policy.exitCode) { exitCode = exitCode ? Math.min(exitCode, policy.exitCode) : policy.exitCode; continue; }
            if (!await robotsAllowed(policy.text, item.url, signal)) continue;
          }
          modified = undefined;
          if (args.timestamping) {
            try {
              const stat = await statFusePath(context.fs, pathOf(context, file), { signal });
              modified = stat.mtimeNs;
              if (stat.mtimeNs !== undefined) current.headers = [...current.headers, ["If-Modified-Since", new Date(Number(stat.mtimeNs / 1_000_000n)).toUTCString()]];
            } catch (error) { if (!(error instanceof FsError && error.code === "ENOENT")) throw error; }
          }
          finalUrl = item.url.href; contentType = file.endsWith(".css") ? "text/css" : file.endsWith(".html") || file.endsWith(".htm") ? "text/html" : "";
          const result = await transfer.execute(context);
          if (args.logFile !== undefined) args.appendLog = true;
          if (result.exitCode) { exitCode = exitCode ? Math.min(exitCode, result.exitCode) : result.exitCode; continue; }
          const page: SavedPage = { url: finalUrl, file, type: contentType.split(";")[0]!.trim().toLowerCase(), contentType };
          if (args.timestamping && modified !== undefined) {
            page.mtimeNs = modified;
            await setattrFusePath(context.fs, pathOf(context, file), { mtimeNs: modified }, { signal });
          }
          saved.set(item.url.href, page);
          saved.set(finalUrl, page);
          if (!["text/html", "application/xhtml+xml", "text/css"].includes(page.type)) continue;
          const bytes = await readFuseFile(context.fs, pathOf(context, file), { signal, ...(Number.isFinite(limits.maxBufferBytes) ? { maxBytes: limits.maxBufferBytes } : {}) });
          await links(page.type === "text/css" ? new TextDecoder().decode(bytes) : decodeHtml(bytes, page.contentType), page.type, finalUrl, context, (value, requisite) => {
            const url = httpUrl(value)!;
            const follow = args.recursive && !item.requisite && item.depth < (args.depth ?? 5) || args.requisites && requisite;
            if (follow && permitted(url, item.root, args)) enqueue(url, item.root, requisite && args.requisites ? item.depth : item.depth + 1, !!args.requisites && requisite);
            return value;
          });
        }
        if (args.convertLinks) for (const page of new Set(saved.values())) {
          if (!["text/html", "application/xhtml+xml", "text/css"].includes(page.type)) continue;
          await yieldTurn(signal);
          const bytes = await readFuseFile(context.fs, pathOf(context, page.file), { signal, ...(Number.isFinite(limits.maxBufferBytes) ? { maxBytes: limits.maxBufferBytes } : {}) });
          const converted = await links(page.type === "text/css" ? new TextDecoder().decode(bytes) : decodeHtml(bytes, page.contentType), page.type, page.url, context, value => {
            const url = new URL(value); const fragment = url.hash; url.hash = "";
            const target = saved.get(url.href);
            return target ? (posix.relative(posix.dirname(page.file), target.file) || posix.basename(target.file)).split("/").map(encodeURIComponent).join("/") + fragment : value;
          }, true);
          if (new TextEncoder().encode(converted).length > limits.maxBufferBytes) throw new CurlError(63, "Converted page exceeds host buffer limit");
          await writeOutput(context, page.file, toByteSource(converted), signal);
          if (page.mtimeNs !== undefined) await setattrFusePath(context.fs, pathOf(context, page.file), { mtimeNs: page.mtimeNs }, { signal });
        }
        return { exitCode };
      } catch (error) {
        original.signal.throwIfAborted();
        const failure = signal.aborted ? signal.reason : error;
        const code = profile.status(failure instanceof CurlError ? failure.exitCode : 23);
        await diagnostic(original, new CurlError(code, failure instanceof Error ? failure.message : "Download failed"));
        return { exitCode: code };
      } finally { for (const cleanup of robotCleanups) cleanup(); cancel(); }
    },
  };
  builtInDirectContextExecutors.add(command.execute);
  return command;
}
