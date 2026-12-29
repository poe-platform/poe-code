import { readFuseFile } from "safe-bash-contracts/filesystem";
import { resolvePath } from "@poe-code/safe-fs/core";
import { type CommandContext, type CommandDefinition, type CommandHandler } from "safe-bash-contracts";
import {
  getBoolFlag,
  getRawStringArrayFlag,
  getStringFlag,
  parseCommandArgs,
  type FlagSchema,
} from "../args.js";
import type { GitHubBackend } from "../backend.js";
import { bytesToHex, decodeUtf8, encodeUtf8, sha256Sync } from "../crypto-ssh.js";
import { findGitRoot, readCurrentBranch, resolveRepoFromContext } from "../git-vfs.js";
import { evaluateGoTemplate, evaluateJqExpression } from "../template.js";
import type { GhHttpResponse, GhHttpTransport, GhLimits } from "../types.js";
import { nextHttpPage } from "../http.js";

// Cache only within the same backend, filesystem, and trusted transport.
const responseCaches = new WeakMap<GitHubBackend, Map<string, {
  filesystem: object;
  http: GhHttpTransport | undefined;
  expires: number;
  response: GhHttpResponse;
}>>();

function cacheDuration(value: string): number {
  if (value === "0") return 0;
  const units: Record<string, number> = { ns: 0.000001, us: 0.001, "µs": 0.001, "μs": 0.001, ms: 1, s: 1000, m: 60_000, h: 3_600_000 };
  let remaining = value;
  let sign = 1;
  if (remaining.startsWith("-") || remaining.startsWith("+")) {
    if (remaining[0] === "-") sign = -1;
    remaining = remaining.slice(1);
  }
  let total = 0;
  if (!remaining) throw new Error(`invalid duration: ${value}`);
  while (remaining) {
    let end = 0;
    while (end < remaining.length && "0123456789.".includes(remaining[end]!)) end++;
    const number = remaining.slice(0, end);
    remaining = remaining.slice(end);
    const unit = Object.keys(units).find(unit => remaining.startsWith(unit));
    if (!number || !Number.isFinite(Number(number)) || !unit) throw new Error(`invalid duration: ${value}`);
    total += Number(number) * units[unit]!;
    remaining = remaining.slice(unit.length);
  }
  if (!Number.isFinite(total)) throw new Error(`invalid duration: ${value}`);
  return sign * total;
}

function fieldType(value: unknown): string {
  if (value === null) return "<nil>";
  if (Array.isArray(value)) return "[]interface {}";
  if (typeof value === "object") return "map[string]interface {}";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number" || typeof value === "bigint") return "int";
  return typeof value;
}

// API field trees contain only JSON values and exact signed 64-bit integers.
function stringifyFields(value: unknown): string {
  if (typeof value === "bigint") return String(value);
  if (Array.isArray(value)) return `[${value.map(stringifyFields).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}:${stringifyFields(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function setNestedField(target: Record<string, unknown>, keyPath: string, value: unknown): void {
  const bracketMatch = /^([^[\]]+)((?:\[[^\]]*\])+)$/u.exec(keyPath);
  const rootKey = bracketMatch?.[1] ?? keyPath;
  const segments = bracketMatch
    ? Array.from(bracketMatch[2]!.matchAll(/\[([^\]]*)\]/gu)).map((m) => m[1]!)
    : [];
  if (rootKey === "__proto__" || segments.includes("__proto__")) {
    throw new Error(`invalid field key: ${keyPath}`);
  }
  if (!bracketMatch) {
    if (Object.hasOwn(target, keyPath)) {
      throw new Error(`unexpected override existing field under ${JSON.stringify(keyPath)}`);
    }
    target[keyPath] = value;
    return;
  }

  let cursor: unknown = target;
  let currentKey = rootKey;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]!;
    const isLast = i === segments.length - 1;
    const obj = cursor as Record<string, unknown>;

    if (seg === "") {
      // Bare array markers and typed null reset the terminal field, even if
      // its previous value was a scalar or map.
      if (isLast && value === null) {
        obj[currentKey] = [];
        return;
      }
      if (!Object.hasOwn(obj, currentKey)) {
        obj[currentKey] = [];
      } else if (!Array.isArray(obj[currentKey])) {
        throw new Error(`expected array type under ${JSON.stringify(currentKey)}, got ${fieldType(obj[currentKey])}`);
      }
      const arr = obj[currentKey] as unknown[];
      if (isLast) {
        arr.push(value);
      } else {
        const nextKey = segments[++i]!;
        const last = arr.at(-1);
        // Siblings and array values share the last object; a repeated scalar
        // or map field starts the next object, matching gh's field grouping.
        const reuseLast = last !== null && typeof last === "object" && !Array.isArray(last)
          && (!Object.hasOwn(last, nextKey) || Array.isArray((last as Record<string, unknown>)[nextKey]));
        const nextContainer: Record<string, unknown> = reuseLast ? last as Record<string, unknown> : {};
        if (!reuseLast) arr.push(nextContainer);
        cursor = nextContainer;
        currentKey = nextKey;
        if (i === segments.length - 1) {
          if (Object.hasOwn(nextContainer, currentKey)) {
            throw new Error(`unexpected override existing field under ${JSON.stringify(currentKey)}`);
          }
          nextContainer[currentKey] = value;
        }
      }
    } else {
      if (!Object.hasOwn(obj, currentKey)) {
        obj[currentKey] = {};
      } else if (obj[currentKey] === null || typeof obj[currentKey] !== "object" || Array.isArray(obj[currentKey])) {
        throw new Error(`expected map type under ${JSON.stringify(currentKey)}, got ${fieldType(obj[currentKey])}`);
      }
      const map = obj[currentKey] as Record<string, unknown>;
      if (isLast) {
        if (Object.hasOwn(map, seg)) {
          throw new Error(`unexpected override existing field under ${JSON.stringify(seg)}`);
        }
        map[seg] = value;
      } else {
        cursor = map;
        currentKey = seg;
      }
    }
  }
}

export interface ApiHandlerEnv {
  readonly context: CommandContext;
  readonly filesystem: object;
  readonly backend: GitHubBackend;
  readonly http?: GhHttpTransport | undefined;
  readonly git?: CommandDefinition | CommandHandler | undefined;
  readonly limits: GhLimits;
  readonly readStdinBytes: () => Promise<Uint8Array>;
  readonly readStdinText: () => Promise<string>;
  readonly writeOut: (text: string) => Promise<void>;
  readonly writeErr: (text: string) => Promise<void>;
}

export async function handleApiCommand(
  env: ApiHandlerEnv,
  rawArgs: readonly string[]
): Promise<number> {
  const { context, backend, http, git, limits, readStdinBytes, readStdinText, writeOut, writeErr } = env;

  const schemas: FlagSchema[] = [
    { short: "X", long: "method", type: "string" },
    { short: "f", long: "raw-field", type: "string[]" },
    { short: "F", long: "field", type: "string[]" },
    { short: "H", long: "header", type: "string[]" },
    { short: "p", long: "preview", type: "string[]" },
    { long: "cache", type: "string" },
    { long: "verbose", type: "boolean" },
    { long: "input", type: "string" },
    { short: "i", long: "include", type: "boolean" },
    { long: "paginate", type: "boolean" },
    { long: "slurp", type: "boolean" },
    { long: "silent", type: "boolean" },
    { long: "hostname", type: "string" },
  ];
  const parsed = parseCommandArgs(rawArgs, schemas);
  if (parsed.help || parsed.positionals.length === 0) {
    await writeOut(
      [
        "Makes an authenticated HTTP request to the GitHub API and prints the response.",
        "",
        "USAGE",
        "  gh api <endpoint> [flags]",
        "",
      ].join("\n")
    );
    return parsed.help ? 0 : 1;
  }

  const outputFlags = ["jq", "template", "silent", "verbose"].filter(name => parsed.flags.get(name));
  if (outputFlags.length > 1) throw new Error("only one of --jq, --template, --silent, or --verbose may be used");
  if (paginate && inputFlag !== undefined) throw new Error("cannot use --paginate with --input");
  const inputFlag = getStringFlag(parsed, "input");
  const paginate = getBoolFlag(parsed, "paginate");
  if (paginate && inputFlag !== undefined) throw new Error("cannot use --paginate with --input");
  const cacheFlag = getStringFlag(parsed, "cache");
  const cacheMs = cacheFlag === undefined ? 0 : cacheDuration(cacheFlag);
  const verbose = getBoolFlag(parsed, "verbose");

  const fillPlaceholders = async (value: string): Promise<string> => {
    if (![":owner", ":repo", ":branch", "{owner}", "{repo}", "{branch}"].some(key => value.includes(key))) {
      return value;
    }
    let owner = backend.getActiveUser();
    let repoName = "Hello-World";
    let branch = "main";
    try {
      const coords = await resolveRepoFromContext(
        context,
        parsed.repoFlag,
        backend.defaultHost,
        backend.getActiveUser()
      );
      owner = coords.owner;
      repoName = coords.name;
    } catch (error) {
      if (http) throw error;
      // use defaults if not in git repo
    }
    const gitRoot = await findGitRoot(context.fs, context.cwd, context.signal);
    if (gitRoot) {
      branch = await readCurrentBranch(context, gitRoot, git);
    } else if (http && (value.includes(":branch") || value.includes("{branch}"))) {
      throw new Error("could not determine branch: run inside a git repository");
    }
    return value
      .replaceAll(":owner", () => owner).replaceAll("{owner}", () => owner)
      .replaceAll(":repo", () => repoName).replaceAll("{repo}", () => repoName)
      .replaceAll(":branch", () => branch).replaceAll("{branch}", () => branch);
  };
  const endpoint = await fillPlaceholders(parsed.positionals[0]!);

  const rawFields = getRawStringArrayFlag(parsed, "raw-field");
  const typedFields = getRawStringArrayFlag(parsed, "field");
  const hasFields = rawFields.length > 0 || typedFields.length > 0 || inputFlag !== undefined;

  const isGraphQl = endpoint === "graphql" || endpoint === "/graphql";
  const explicitMethod = getStringFlag(parsed, "method")?.toUpperCase();
  const method = explicitMethod ?? (isGraphQl || hasFields ? "POST" : "GET");

  const payload: Record<string, unknown> = {};
  for (const [fields, typed] of [[rawFields, false], [typedFields, true]] as const) {
    for (const item of fields) {
      const eqIdx = item.indexOf("=");
      if (eqIdx === -1) {
        if (!item.endsWith("[]")) throw new Error(`invalid key: ${JSON.stringify(item)}`);
        setNestedField(payload, item, null);
        continue;
      }
      const key = item.slice(0, eqIdx);
      const rawVal = item.slice(eqIdx + 1);
      let value: unknown = rawVal;
      if (typed) {
        if (rawVal.startsWith("@")) {
          const fileRef = rawVal.slice(1);
          value =
            fileRef === "-"
              ? await readStdinText()
              : decodeUtf8(await readFuseFile(context.fs, resolvePath(context.cwd, fileRef), { signal: context.signal }));
        } else if (rawVal === "true") value = true;
        else if (rawVal === "false") value = false;
        else if (rawVal === "null") value = null;
        else if (/^[+-]?\d+$/u.test(rawVal)) {
          const integer = BigInt(rawVal);
          if (integer >= -9223372036854775808n && integer <= 9223372036854775807n) value = integer;
        }
        else value = await fillPlaceholders(rawVal);
      }
      setNestedField(payload, key, value);
    }
  }

  const host = getStringFlag(parsed, "hostname") ?? context.env.GH_HOST ?? backend.defaultHost;
  const baseUrl =
    host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3`;

  let fullUrl: string;
  if (/^https?:\/\//u.test(endpoint)) {
    fullUrl = endpoint;
  } else if (isGraphQl) {
    fullUrl = host === "github.com" ? "https://api.github.com/graphql" : `https://${host}/api/graphql`;
  } else {
    fullUrl = `${baseUrl}/${endpoint.replace(/^\/+/u, "")}`;
  }

  if ((inputFlag !== undefined || method === "GET") && Object.keys(payload).length > 0) {
    const url = new URL(fullUrl);
    const appendQueryField = (key: string, value: unknown): void => {
      if (Array.isArray(value)) {
        for (const item of value) appendQueryField(`${key}[]`, item);
      } else if (value !== null && typeof value === "object") {
        for (const [name, item] of Object.entries(value)) appendQueryField(name, item);
      } else {
        url.searchParams.append(key, value === null ? "" : String(value));
      }
    };
    for (const [key, value] of Object.entries(payload)) appendQueryField(key, value);
    fullUrl = url.toString();
  }

  let requestBodyBytes: Uint8Array = new Uint8Array();
  let graphQlBody: { query?: string; variables?: Record<string, unknown>; operationName?: unknown } | undefined;
  if (inputFlag !== undefined) {
    requestBodyBytes =
      inputFlag === "-"
        ? await readStdinBytes()
        : await readFuseFile(context.fs, resolvePath(context.cwd, inputFlag), { signal: context.signal });
  } else if (isGraphQl && method !== "GET") {
    const query = String(payload.query ?? "");
    const variables: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(payload)) {
      if (k !== "query" && k !== "operationName") variables[k] = v;
    }
    graphQlBody = { query, variables, ...(payload.operationName ? { operationName: payload.operationName } : {}) };
    requestBodyBytes = encodeUtf8(stringifyFields(graphQlBody));
  } else if (method !== "GET" && Object.keys(payload).length > 0) {
    requestBodyBytes = encodeUtf8(stringifyFields(payload));
  }

  const token = http ? undefined : backend.getActiveToken(host, context.env);
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(requestBodyBytes.length > 0 ? { "content-type": "application/json; charset=utf-8" } : {}),
  };
  for (const h of getRawStringArrayFlag(parsed, "header")) {
    const colonIdx = h.indexOf(":");
    if (colonIdx !== -1) {
      headers[h.slice(0, colonIdx).trim().toLowerCase()] = h.slice(colonIdx + 1).trim();
    }
  }

  const previews = getRawStringArrayFlag(parsed, "preview").flatMap(value => value.split(","));
  if (previews.length) {
    headers.accept = previews.map((name, index) => `application/vnd.github.${name}-preview${index === 0 ? "+json" : ""}`).join(", ");
  }

  const slurp = getBoolFlag(parsed, "slurp");
  const includeHeaders = getBoolFlag(parsed, "include");
  const silent = getBoolFlag(parsed, "silent");
  const jqFlag = getStringFlag(parsed, "jq");
  const templateFlag = getStringFlag(parsed, "template");

  const collectedPages: unknown[] = [];
  if (paginate && method === "GET") {
    const url = new URL(fullUrl);
    if (!url.searchParams.has("per_page")) url.searchParams.set("per_page", "100");
    fullUrl = url.href;
  }
  let nextUrl: string | undefined = fullUrl;
  let arrayStarted = false;
  let arrayHasItems = false;
  const writePage = async (data: unknown, raw: string, status: number, responseHeaders: Readonly<Record<string, string>>) => {
    if (silent || verbose) return;
    const prefix = includeHeaders ? [`HTTP/2.0 ${status}`, ...Object.entries(responseHeaders).map(([name, value]) => `${name}: ${value}`), "", ""].join("\r\n") : "";
    if (jqFlag) await writeOut(prefix + await evaluateJqExpression(data, jqFlag, context.signal, limits.maxOutputBytes));
    else if (templateFlag) {
      await writeOut(prefix + evaluateGoTemplate(data, templateFlag));
    } else if (paginate && !isGraphQl && !slurp && !includeHeaders && Array.isArray(data)) {
      // Preserve raw JSON tokens while joining only the outer page boundaries.
      const separator = !arrayStarted ? "[" : arrayHasItems && data.length > 0 ? "," : "";
      await writeOut(separator + raw.trim().slice(1, -1));
      arrayStarted = true;
      arrayHasItems ||= data.length > 0;
    } else await writeOut(prefix + raw);
  };
  const visitedPages = new Set<string>();
  let itemCount = 0;

  while (nextUrl) {
    context.signal.throwIfAborted();
    const pageKey = `${nextUrl}\n${decodeUtf8(requestBodyBytes)}`;
    if (visitedPages.has(pageKey)) throw new Error("GitHub pagination repeated a page");
    visitedPages.add(pageKey);
    const cacheKey = bytesToHex(sha256Sync(JSON.stringify([method, nextUrl, headers, bytesToHex(sha256Sync(requestBodyBytes))])));
    let cache = responseCaches.get(backend);
    if (cache) {
      for (const [key, entry] of cache) if (entry.expires <= Date.now()) cache.delete(key);
    }
    const cached = cacheMs > 0 ? cache?.get(cacheKey) : undefined;
    const hit = cached?.filesystem === env.filesystem && cached.http === http ? cached : undefined;
    if (verbose) {
      const url = new URL(nextUrl);
      await writeOut([`> ${method} ${url.pathname}${url.search} HTTP/1.1`, `> Host: ${url.host}`,
        ...Object.entries(headers).map(([name, value]) => `> ${name}: ${["authorization", "proxy-authorization", "cookie"].includes(name) ? "[REDACTED]" : value}`),
        "", decodeUtf8(requestBodyBytes), ""].join("\n"));
    }
    if (hit) backend.recordHttpCall(requestBodyBytes.length, hit.response.body.length, limits);
    const response = hit?.response ?? await backend.dispatchHttp(
      {
        url: nextUrl,
        method,
        headers,
        body: requestBodyBytes,
        signal: context.signal,
      },
      http,
      limits
    );
    context.signal.throwIfAborted();
    if (cacheMs > 0 && !hit && response.status >= 200 && response.status < 300) {
      if (!cache) {
        cache = new Map();
        responseCaches.set(backend, cache);
      }
      let bytes = response.body.length;
      for (const entry of cache.values()) bytes += entry.response.body.length;
      while (cache.size && (cache.size >= limits.maxItems || bytes > limits.maxHttpBytes)) {
        const key = cache.keys().next().value!;
        bytes -= cache.get(key)!.response.body.length;
        cache.delete(key);
      }
      if (limits.maxItems > 0 && bytes <= limits.maxHttpBytes) cache.set(cacheKey, { filesystem: env.filesystem, http, expires: Date.now() + cacheMs, response: { ...response, headers: { ...response.headers }, body: response.body.slice() } });
    }
    if (verbose) await writeOut([`< HTTP/2.0 ${response.status}`, ...Object.entries(response.headers).map(([name, value]) => `< ${name}: ${value}`), "", decodeUtf8(response.body), ""].join("\n"));
    const lastStatus = response.status;
    const lastBodyText = decodeUtf8(response.body);

    if (lastStatus < 200 || lastStatus >= 300) {
      await writeErr(`gh: HTTP ${lastStatus}: ${lastBodyText}\n`);
      return 1;
    }

    let parsedPage: unknown;
    if (lastBodyText.trim()) {
      try {
        parsedPage = JSON.parse(lastBodyText);
      } catch {
        parsedPage = lastBodyText;
      }
      if (isGraphQl && parsedPage && typeof parsedPage === "object" && "errors" in parsedPage && Array.isArray(parsedPage.errors) && parsedPage.errors.length) {
        throw new Error(`GraphQL: ${parsedPage.errors.map((error: { message?: string }) => error.message ?? JSON.stringify(error)).join("; ")}`);
      }
      itemCount += Array.isArray(parsedPage) ? parsedPage.length : 1;
      if (itemCount > limits.maxItems) throw new Error("gh item limit exceeded");
      if (slurp) collectedPages.push(parsedPage);
    }
    if (!slurp) await writePage(parsedPage, lastBodyText, response.status, response.headers);

    if (!paginate) break;
    if (isGraphQl) {
      const cursors = new Set<string>();
      const pending: unknown[] = [parsedPage];
      while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== "object") continue;
        if ("pageInfo" in value && value.pageInfo && typeof value.pageInfo === "object" && "hasNextPage" in value.pageInfo && value.pageInfo.hasNextPage) {
          if (!("endCursor" in value.pageInfo) || typeof value.pageInfo.endCursor !== "string" || !value.pageInfo.endCursor) throw new Error("GraphQL pagination has no endCursor");
          cursors.add(value.pageInfo.endCursor);
        }
        pending.push(...Object.values(value));
      }
      if (cursors.size > 1) throw new Error("GraphQL pagination requires a single connection cursor");
      const cursor = [...cursors][0];
      if (cursor === undefined) break;
      // Retain typed fields across pages instead of rounding them via JSON.parse.
      graphQlBody ??= JSON.parse(decodeUtf8(requestBodyBytes)) as { variables?: Record<string, unknown> };
      graphQlBody.variables = { ...graphQlBody.variables, endCursor: cursor };
      requestBodyBytes = encodeUtf8(stringifyFields(graphQlBody));
    } else {
      nextUrl = nextHttpPage(response.headers, nextUrl);
    }
  }

  if (arrayStarted) await writeOut("]");
  if (slurp) await writePage(collectedPages, `${JSON.stringify(collectedPages, null, 2)}\n`, 200, {});
  return 0;
}
