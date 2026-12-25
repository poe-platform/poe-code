import { validateHeaderValue } from "safe-bash-network-engine/platform-portable";
import { CurlError, type NetworkLimits } from "safe-bash-network-engine/types";
import { validateRequestHeader, type CurlArguments } from "safe-bash-network-engine/args";
export { validateRequestHeader, type CurlArguments, type DataArgument } from "safe-bash-network-engine/args";

export const values: Readonly<Record<string, string>> = {
  Y: "speed-limit", y: "speed-time", c: "cookie-jar", b: "cookie", C: "continue-at", X: "request", d: "data", H: "header", u: "user", A: "user-agent", e: "referer",
  o: "output", D: "dump-header", w: "write-out", T: "upload-file", m: "max-time", F: "form", r: "range",
};
export const flags: Readonly<Record<string, string>> = {
  Z: "parallel", ":": "next", L: "location", I: "head", i: "include", f: "fail", s: "silent", S: "show-error",
  G: "get", O: "remote-name", v: "verbose", q: "disable", N: "no-buffer", g: "globoff",
  k: "insecure", h: "help", M: "manual", V: "version", J: "remote-header-name", "#": "progress-bar",
};
export const longValues = new Set([...Object.values(values), "data-ascii", "data-raw", "data-binary", "data-urlencode", "url-query",
  "json", "form-string", "url", "noproxy", "oauth2-bearer", "max-redirs", "max-filesize", "retry", "retry-delay", "retry-max-time", "connect-timeout", "output-dir", "cacert", "etag-save", "etag-compare", "parallel-max", "rate", "limit-rate", "speed-limit", "speed-time", "trace", "trace-ascii", "random-file", "egd-file"]);

const booleans: Readonly<Record<string, keyof CurlArguments>> = {
  help: "help", manual: "help", version: "version",
  parallel: "parallel", "fail-early": "failEarly", post301: "post301", post302: "post302", post303: "post303",
  insecure: "insecure", "create-dirs": "createDirs", "retry-all-errors": "retryAllErrors", "retry-connrefused": "retryConnrefused",
  location: "location", head: "head", include: "include", "show-headers": "include", get: "get",
  "remote-name": "remoteName", fail: "fail", "fail-with-body": "failWithBody", silent: "silent",
  "show-error": "showError", verbose: "verbose", globoff: "globoff", compressed: "compressed", raw: "raw",
  "ignore-content-length": "ignoreContentLength",
  "path-as-is": "pathAsIs",
  "remote-header-name": "remoteHeaderName", "trace-time": "traceTime", "progress-meter": "progressMeter", "progress-bar": "progressBar",
};

function number(value: string, integral = false): number {
  let index = 0;
  while (index < value.length && " \t\n\r\v\f".includes(value[index]!)) index++;
  if (value[index] === "+") index++;
  const start = index;
  while (index < value.length && "0123456789".includes(value[index]!)) index++;
  if (index === start) throw new CurlError(2, "Invalid numeric option");
  if (!integral && value[index] === ".") {
    const fraction = ++index;
    while (index < value.length && "0123456789".includes(value[index]!)) index++;
    if (index === fraction) throw new CurlError(2, "Invalid numeric option");
  }
  if (index !== value.length) throw new CurlError(2, "Invalid numeric option");
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > Number.MAX_SAFE_INTEGER) throw new CurlError(2, "Invalid numeric option");
  return parsed;
}

function timeoutSeconds(value: string): number {
  const invalid = (): never => { throw new CurlError(2, "Invalid numeric option"); };
  let index = 0;
  while (index < value.length && " \t\n\r\v\f".includes(value[index]!)) index++;
  const negative = value[index] === "-";
  if (negative || value[index] === "+") index++;
  const hexadecimal = value.slice(index, index + 2).toLowerCase() === "0x";
  if (hexadecimal) index += 2;
  const digits = hexadecimal ? "0123456789abcdef" : "0123456789";
  const radix = hexadecimal ? 16 : 10;
  let mantissa = 0;
  let digitCount = 0;
  let fractionDigits = 0;
  let point = false;
  for (; index < value.length; index++) {
    const character = value[index]!.toLowerCase();
    const digit = digits.indexOf(character);
    if (digit >= 0) {
      mantissa = mantissa * radix + digit;
      digitCount++;
      if (point) fractionDigits++;
    } else if (character === "." && !point) point = true;
    else break;
  }
  if (!digitCount) invalid();
  let exponent = 0;
  if (value[index]?.toLowerCase() === (hexadecimal ? "p" : "e")) {
    index++;
    const exponentNegative = value[index] === "-";
    if (exponentNegative || value[index] === "+") index++;
    const start = index;
    while (index < value.length && "0123456789".includes(value[index]!)) index++;
    if (index === start) invalid();
    exponent = Number(value.slice(start, index)) * (exponentNegative ? -1 : 1);
  }
  if (index !== value.length) invalid();
  if (mantissa === 0) return 0;
  const parsed = hexadecimal
    ? (negative ? -1 : 1) * mantissa * 2 ** (exponent - fractionDigits * 4)
    : Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > Number.MAX_SAFE_INTEGER) invalid();
  return parsed;
}


function addHeader(result: CurlArguments, raw: string): void {
  const colon = raw.indexOf(":");
  const semicolon = colon < 0 && raw.endsWith(";");
  if (colon < 1 && !semicolon) throw new CurlError(2, "Invalid HTTP header");
  const name = semicolon ? raw.slice(0, -1) : raw.slice(0, colon);
  const value = semicolon ? "" : raw.slice(colon + 1).trim();
  validateRequestHeader(name, value);
  result.headers.push([name, value === "" && !semicolon ? null : value]);
}

export function parseArguments(args: readonly string[], limits: NetworkLimits): CurlArguments {
  const defaults = (): CurlArguments => ({
    urls: [], data: [], headers: [], include: false, head: false, get: false, location: false,
    remoteName: false, fail: false, failWithBody: false, silent: false, showError: false,
    verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
    maxTimeMs: limits.maxTimeMs, maxRedirects: limits.maxRedirects, maxFileSize: limits.maxDownloadBytes,
  });
  let result = defaults();
  let remoteNameAll = false;
  let outputIndex = 0;
  const operations: CurlArguments[] = [];
  const globals: Partial<CurlArguments> = {};
  const apply = (option: string, value?: string): void => {
    const positive = option.startsWith("no-") ? option.slice(3) : option;
    const property = Object.hasOwn(booleans, positive) ? booleans[positive] : undefined;
    if (property) {
      Object.assign(result, { [property]: !option.startsWith("no-") });
      if (["parallel", "failEarly", "silent", "showError", "verbose", "traceTime", "progressMeter", "progressBar"].includes(property)) Object.assign(globals, { [property]: result[property] });
      if (property === "verbose" && result.verbose) Object.assign(globals, { trace: undefined });
      if (property === "remoteName") {
        (result.outputs ??= [])[outputIndex++] = { remoteName: result.remoteName };
        if (result.remoteName) delete result.output;
      }
      return;
    }
    switch (option) {
      case "noproxy":
        if (value !== "*" && value !== "") throw new CurlError(2, "Only --noproxy '*' or an empty value is supported");
        result.noProxy = value === "*"; break;
      case "remote-name-all": remoteNameAll = true; break;
      case "no-remote-name-all": remoteNameAll = false; break;
      case "next":
        if (!result.urls.length) throw new CurlError(2, "No URL specified before --next");
        operations.push(result); result = defaults(); remoteNameAll = false; outputIndex = 0; break;
      case "parallel-max": {
        const count = number(value!, true);
        if (count < 1) throw new CurlError(2, "Parallel maximum must be positive");
        globals.parallelMax = Math.min(count, 300); break;
      }
      case "rate": {
        const [count, period = "h", extra] = value!.split("/");
        const unit = period.at(-1)!;
        const units: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
        const duration = period.length > 1 ? number(period.slice(0, -1), true) : 1;
        const amount = number(count!, true);
        if (extra !== undefined || !units[unit] || !duration || !amount) throw new CurlError(2, "Invalid transfer rate");
        globals.rateIntervalMs = units[unit]! * duration / amount; break;
      }
      case "limit-rate": case "speed-limit": {
        const suffix = value!.at(-1)!.toLowerCase();
        const power = "kmgt".indexOf(suffix);
        const amount = number(power < 0 ? value! : value!.slice(0, -1), true) * (power < 0 ? 1 : 1024 ** (power + 1));
        if (!Number.isSafeInteger(amount)) throw new CurlError(2, "Invalid transfer speed");
        if (option === "limit-rate") result.limitRate = amount;
        else { result.speedLimit = amount; result.speedTimeMs ??= 30_000; }
        break;
      }
      case "speed-time": result.speedTimeMs = number(value!, true) * 1000; result.speedLimit ??= 1; break;
      case "continue-at": {
        if (value === "-") result.continueAt = "auto";
        else {
          try { result.continueAt = number(value!, true); }
          catch { throw new CurlError(2, "Invalid resume offset"); }
        }
        break;
      }
      case "etag-save": result.etagSave = value!; break;
      case "etag-compare": result.etagCompare = value!; break;
      case "cookie-jar": result.cookieJar = value!; break;
      case "cookie": (result.cookies ??= []).push(value!); break;
      case "retry-max-time": result.retryMaxTimeMs = number(value!, true) * 1000 || Infinity; break;
      case "cacert": result.caFile = value!; break;
      case "http1.0": result.httpVersion = "1.0"; break;
      case "http1.1": result.httpVersion = "1.1"; break;
      case "url-query": (result.query ??= []).push({ kind: value!.startsWith("+") ? "raw" : "urlencode", value: value!.startsWith("+") ? value!.slice(1) : value! }); break;
      case "request":
        if (!value || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(value) || ["CONNECT", "TRACE"].includes(value.toUpperCase())) {
          throw new CurlError(2, "Invalid or unsupported HTTP method");
        }
        result.method = value; break;
      case "header": addHeader(result, value!); break;
      case "range":
        try { validateHeaderValue("Range", value!); }
        catch { throw new CurlError(2, "Invalid byte range"); }
        result.range = value!; break;
      case "user-agent": validateRequestHeader("User-Agent", value!); result.agent = value!; break;
      case "referer": {
        validateRequestHeader("Referer", value!);
        const auto = value!.indexOf(";auto");
        result.autoReferer = auto >= 0;
        result.referer = auto >= 0 ? value!.slice(0, auto) : value!;
        break;
      }
      case "user":
        if (!value!.includes(":")) throw new CurlError(2, "Basic authentication requires user:password; prompting is unsupported");
        result.user = value!; break;
      case "oauth2-bearer": result.bearer = value!; break;
      case "data": case "data-ascii": result.data.push({ kind: "data", value: value! }); break;
      case "data-raw": result.data.push({ kind: "raw", value: value! }); break;
      case "data-binary": result.data.push({ kind: "binary", value: value! }); break;
      case "data-urlencode": result.data.push({ kind: "urlencode", value: value! }); break;
      case "json": case "form": case "form-string": result.data.push({ kind: option, value: value! }); break;
      case "output":
        result.output = value!; result.remoteName = false;
        (result.outputs ??= [])[outputIndex++] = { output: value!, remoteName: false }; break;
      case "output-dir": result.outputDirectory = value!; break;
      case "dump-header": result.dumpHeader = value!; break;
      case "write-out": result.writeOut = value!; break;
      case "trace": case "trace-ascii": Object.assign(globals, { trace: value!, traceAscii: option === "trace-ascii", verbose: false }); break;
      case "upload-file": result.upload = value!; break;
      case "url":
        if (result.urls.length >= limits.maxUrls) throw new CurlError(2, "URL count exceeds host limit");
        (result.outputs ??= [])[result.urls.length] ??= { remoteName: remoteNameAll };
        result.urls.push(value!); break;
      case "max-time": {
        const milliseconds = Math.trunc(timeoutSeconds(value!) * 1000);
        result.maxTimeMs = Math.min(milliseconds === 0 ? Infinity : milliseconds, limits.maxTimeMs);
        break;
      }
      case "connect-timeout": {
        const milliseconds = Math.trunc(timeoutSeconds(value!) * 1000);
        if (milliseconds === 0) delete result.connectTimeoutMs;
        else result.connectTimeoutMs = Math.min(milliseconds, limits.maxTimeMs);
        break;
      }
      case "max-filesize": {
        const suffix = value!.at(-1)?.toLowerCase();
        const power = suffix === undefined ? -1 : "bkmg".indexOf(suffix);
        const multiplier = power < 0 ? 1 : 1024 ** power;
        const amount = number(power < 0 ? value! : value!.slice(0, -1), true);
        if (amount > Math.floor(Number.MAX_SAFE_INTEGER / multiplier)) throw new CurlError(2, "Invalid numeric option");
        const bytes = amount * multiplier;
        result.maxFileSize = Math.min(bytes === 0 ? Infinity : bytes, limits.maxDownloadBytes);
        break;
      }
      case "max-redirs": result.maxRedirects = Math.min(value === "-1" ? Infinity : number(value!, true), limits.maxRedirects); break;
      case "retry": result.retries = Math.min(number(value!, true), limits.maxRetries); break;
      case "retry-delay": result.retryDelayMs = Math.min(number(value!, true) * 1000, limits.maxTimeMs); break;
      case "random-file": case "egd-file": case "ntlm-wb":
      case "disable": case "no-buffer": case "basic": break;
      default: throw new CurlError(2, "Unsupported curl option");
    }
  };
  let ended = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (ended || !argument.startsWith("-") || argument === "-") { apply("url", argument); continue; }
    if (argument === "--") { ended = true; continue; }
    if (argument.startsWith("--")) {
      const equals = argument.indexOf("=");
      const name = argument.slice(2, equals < 0 ? undefined : equals);
      let value = equals < 0 ? undefined : argument.slice(equals + 1);
      if (longValues.has(name)) {
        value ??= args[++index];
        if (value === undefined) throw new CurlError(2, "Option requires an argument");
      } else if (value !== undefined) throw new CurlError(2, "Unexpected option argument");
      apply(name, value);
      if (result.help || result.version) return result;
    } else {
      for (let offset = 1; offset < argument.length; offset++) {
        const name = argument[offset]!;
        if (values[name]) {
          const value = argument.slice(offset + 1) || args[++index];
          if (value === undefined) throw new CurlError(2, "Option requires an argument");
          apply(values[name], value); break;
        }
        if (!flags[name]) throw new CurlError(2, "Unsupported curl option");
        apply(flags[name]);
        if (result.help || result.version) return result;
      }
    }
  }
  if (result.urls.length || result.help || result.version || !operations.length) operations.push(result);
  for (const result of operations) {
    Object.assign(result, globals);
    if (!result.help && !result.version && !result.urls.length) throw new CurlError(2, "No URL specified");
    if (result.urls.length > limits.maxUrls) throw new CurlError(2, "URL count exceeds host limit");
    if (result.fail && result.failWithBody) throw new CurlError(2, "--fail and --fail-with-body are mutually exclusive");
    const form = result.data.some(part => part.kind === "form" || part.kind === "form-string");
    if ((result.upload !== undefined && result.data.length) || (form && result.data.some(part => !part.kind.startsWith("form"))) ||
        (result.get && (form || result.upload !== undefined)) || (result.head && (result.upload !== undefined || result.data.length > 0) && !result.get)) {
      throw new CurlError(2, "Incompatible request body options");
    }
  }
  if (operations.reduce((count, item) => count + item.urls.length, 0) > limits.maxUrls) throw new CurlError(2, "URL count exceeds host limit");
  const first = operations[0]!;
  if (operations.length > 1) first.operations = operations.slice(1);
  return first;
}
