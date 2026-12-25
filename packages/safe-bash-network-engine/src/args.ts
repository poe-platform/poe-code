import { validateHeaderName,validateHeaderValue } from "./platform-portable.js";
import { CurlError } from "./types.js";

export interface DataArgument {
  readonly kind: "data" | "raw" | "binary" | "json" | "urlencode" | "form" | "form-string";
  readonly value: string;
}

export interface CurlArguments {
  operations?: CurlArguments[];
  parallel?: boolean;
  parallelMax?: number;
  failEarly?: boolean;
  rateIntervalMs?: number;
  limitRate?: number;
  speedLimit?: number;
  speedTimeMs?: number;
  post301?: boolean;
  post302?: boolean;
  post303?: boolean;
  insecure?: boolean;
  noProxy?: boolean;
  createDirs?: boolean;
  cookies?: string[];
  cookieJar?: string;
  cookieFile?: string;
  keepSessionCookies?: boolean;
  retryAllErrors?: boolean;
  retryConnrefused?: boolean;
  retryMaxTimeMs?: number;
  caFile?: string;
  etagSave?: string;
  etagCompare?: string;
  etag?: string;
  query?: DataArgument[];
  httpVersion?: "1.0" | "1.1";
  ignoreContentLength?: boolean;
  agent?: string;
  referer?: string;
  autoReferer?: boolean;
  retryTransport?: boolean;
  directoryIndex?: string;
  download?: { overwrite?: boolean; spider: boolean; resume: boolean; noClobber: boolean; contentDisposition: boolean; verbose?: boolean; serverResponse?: boolean };
  logFile?: string;
  appendLog?: boolean;
  urls: string[];
  data: DataArgument[];
  headers: [string, string | null][];
  method?: string;
  range?: string;
  continueAt?: number | "auto";
  user?: string;
  authChallenge?: boolean;
  bearer?: string;
  upload?: string;
  output?: string;
  outputs?: { output?: string; remoteName: boolean }[];
  outputDirectory?: string;
  dumpHeader?: string;
  writeOut?: string;
  remoteHeaderName?: boolean;
  trace?: string;
  traceAscii?: boolean;
  traceTime?: boolean;
  progressMeter?: boolean;
  progressBar?: boolean;
  include: boolean;
  head: boolean;
  get: boolean;
  location: boolean;
  remoteName: boolean;
  fail: boolean;
  failWithBody: boolean;
  silent: boolean;
  showError: boolean;
  verbose: boolean;
  globoff: boolean;
  pathAsIs?: boolean;
  help: boolean;
  version: boolean;
  compressed?: boolean;
  raw?: boolean;
  retries: number;
  retryDelayMs: number;
  maxTimeMs: number;
  connectTimeoutMs?: number;
  maxRedirects: number;
  maxFileSize: number;
}

export function validateRequestHeader(name: string, value: string): void {
  try { validateHeaderName(name); validateHeaderValue(name, value); }
  catch { throw new CurlError(2, "Invalid HTTP header"); }
  if (["content-length", "transfer-encoding", "proxy-authorization", "upgrade"].includes(name.toLowerCase())) {
    throw new CurlError(2, "Transport-controlled HTTP header is not supported");
  }
}
