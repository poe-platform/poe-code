import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { createFetchTransport } from "./fetch-transport.js";
import { createTransferCommand } from "./transfer.js";
import type { CurlArguments, DataArgument } from "./args.js";
import type { NetworkCommandsOptions } from "./types.js";

async function run(overrides: Partial<CurlArguments>, options: NetworkCommandsOptions = {}) {
  const requests: { url: string; method: string; headers: Record<string, string>; body: string }[] = [];
  const fs = createMemoryFuseFileSystem();
  for (const name of ["a.txt", "b.txt", "[a-b].txt"])
    await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(name));
  const args: CurlArguments = { urls: ["https://example.test/"], data: [], headers: [], include: false, head: false, get: false,
    location: false, remoteName: false, fail: false, failWithBody: false, silent: false, showError: false,
    verbose: false, globoff: false, help: false, version: false, retries: 0, retryDelayMs: 0,
    maxTimeMs: Infinity, maxRedirects: Infinity, maxFileSize: Infinity, ...overrides };
  let stdout = "", stderr = "";
  const command = createTransferCommand({ authorize: () => true, transport: async request => {
    const body = request.body ? Buffer.from(await collectBytes(request.body, { maxBytes: 65536 })).toString() : "";
    requests.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers), body });
    return { status: 200, statusText: "OK", headers: [], body: toByteSource("ok"), async dispose() {} };
  }, ...options }, { name: "curl", help: "", version: "", status: code => code, parse: () => args });
  const result = await command.execute({ command: "curl", args: [], cwd: "/", env: {}, fs,
    stdin: toByteSource("stdin"), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  return { ...result, stdout, stderr, requests };
}

// Recorded with curl 8.5.0 against a loopback HTTP receiver; no native tools run in tests.
for (const [data, expected] of [
  [[{ kind: "json", value: "a" }, { kind: "data", value: "b" }, { kind: "json", value: "c" }, { kind: "raw", value: "d" }], "a&bc&d"],
  [[{ kind: "data", value: "a" }, { kind: "json", value: "b" }], "ab"],
  [[{ kind: "json", value: "a" }, { kind: "json", value: "b" }], "ab"],
  [[{ kind: "data", value: "a" }, { kind: "data", value: "b" }], "a&b"],
] as [DataArgument[], string][]) test(`request data preserves curl separators: ${expected}`, async () => {
  const result = await run({ data });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  assert.equal(result.requests[0]!.body, expected);
  const json = data.some(part => part.kind === "json");
  assert.equal(result.requests[0]!.headers["Content-Type"], json ? "application/json" : "application/x-www-form-urlencoded");
  assert.equal(result.requests[0]!.headers.Accept, json ? "application/json" : "*/*");
});

for (const upload of ["{a,b}.txt", "[a-b].txt"]) test(`upload glob ${upload} sends each virtual file to each URL`, async () => {
  const result = await run({ upload, urls: ["https://example.test/{one,two}/"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "okokokok");
  assert.deepEqual(result.requests.map(({ url, method, body }) => [url, method, body]),
    ["a.txt", "b.txt"].flatMap(file => ["one", "two"].map(path => [`https://example.test/${path}/${file}`, "PUT", file])));
});

test("globoff retains a literal upload filename and explicit target", async () => {
  const result = await run({ upload: "[a-b].txt", globoff: true, urls: ["https://example.test/target"] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests.map(({ url, body }) => [url, body]), [["https://example.test/target", "[a-b].txt"]]);
});

test("upload expansion counts the URL/file product before any side effects", async () => {
  let authorized = 0;
  const result = await run({ upload: "{a,b}.txt", urls: ["https://example.test/{one,two}/"] },
    { limits: { maxUrls: 3 }, authorize: () => { authorized++; return true; } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(authorized, 0);
  assert.deepEqual(result.requests, []);
});

const forms = (values: string[]): DataArgument[] => values.map(value => ({ kind: "form", value }));

test("nested MIME groups use their own boundaries and attachment dispositions", async () => {
  const result = await run({ data: forms(["outer=(;type=multipart/mixed", "=hello", "inner=(;type=multipart/alternative", "=world;type=text/plain", "=)", "=)", "tail=end"]) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "ok");
  let body = result.requests[0]!.body;
  const boundaries = [result.requests[0]!.headers["Content-Type"]!, ...body.split("\r\n").filter(line => line.startsWith("Content-Type: multipart/"))]
    .map(line => line.slice(line.lastIndexOf("boundary=") + 9));
  assert.equal(new Set(boundaries).size, 3);
  boundaries.forEach((boundary, index) => { body = body.split(boundary).join(`BOUNDARY${index}`); });
  assert.equal(body, [
    "--BOUNDARY0", 'Content-Disposition: form-data; name="outer"', "Content-Type: multipart/mixed; boundary=BOUNDARY1", "",
    "--BOUNDARY1", "", "hello", "--BOUNDARY1", 'Content-Disposition: attachment; name="inner"',
    "Content-Type: multipart/alternative; boundary=BOUNDARY2", "", "--BOUNDARY2", "Content-Type: text/plain", "", "world",
    "--BOUNDARY2--", "", "--BOUNDARY1--", "", "--BOUNDARY0", 'Content-Disposition: form-data; name="tail"', "", "end", "--BOUNDARY0--", "",
  ].join("\r\n"));
});

test("open MIME groups close automatically while form-string keeps markers literal", async () => {
  const result = await run({ data: [...forms(["outer=("]), { kind: "form-string", value: "literal=)" }] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.requests[0]!.body.includes('Content-Disposition: attachment; name="literal"\r\n\r\n)\r\n'));
  assert.equal(result.requests[0]!.body.split("--\r\n").length, 3);
});

test("unmatched MIME close fails without a request", async () => {
  const result = await run({ data: forms(["=)"]) });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.requests, []);
});

test("nested MIME data still obeys upload byte limits", async () => {
  const result = await run({ data: forms(["outer=(", "file=@a.txt", "=)"]) }, { limits: { maxUploadBytes: 100 } });
  assert.equal(result.exitCode, 63);
  assert.equal(result.stdout, "");
});

test("nested MIME encoders apply to the complete child multipart stream", async () => {
  const result = await run({ data: forms(["outer=(;encoder=base64;headers=X-Group: yes", "file=@a.txt", "=)"]) });
  assert.equal(result.exitCode, 0, result.stderr);
  const body = result.requests[0]!.body;
  assert.ok(body.includes("Content-Transfer-Encoding: base64\r\nX-Group: yes\r\n"));
  const encoded = body.slice(body.indexOf("\r\n\r\n") + 4, body.lastIndexOf("\r\n--"));
  const child = Buffer.from(encoded, "base64").toString();
  assert.ok(child.includes('Content-Disposition: attachment; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\na.txt\r\n'));
  assert.ok(child.endsWith("--\r\n"));
});

test("nested stdin MIME data remains replayable across redirects", async () => {
  const bodies: string[] = [];
  const result = await run({ location: true, data: forms(["outer=(", "file=@-", "=)"]) }, {
    transport: async request => {
      bodies.push(Buffer.from(await collectBytes(request.body!, { maxBytes: 4096 })).toString());
      return { status: bodies.length === 1 ? 307 : 200, statusText: "", headers: bodies.length === 1 ? [["Location", "/next"]] : [],
        body: toByteSource("ok"), async dispose() {} };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.ok(bodies[0]!.includes("\r\n\r\nstdin\r\n"));
});

test("upload glob transfers share operation cookies", async () => {
  const cookies: (string | undefined)[] = [];
  const result = await run({ upload: "{a,b}.txt", cookies: [""] }, {
    transport: async request => {
      await collectBytes(request.body!, { maxBytes: 4096 });
      cookies.push(request.headers.find(([name]) => name === "Cookie")?.[1]);
      return { status: 200, statusText: "", headers: [["Set-Cookie", "session=shared; Path=/"]], body: toByteSource("ok"), async dispose() {} };
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(cookies, [undefined, "session=shared"]);
});

test("upload product obeys the retained URL buffer quota", async () => {
  const result = await run({ upload: "{a,b,a,b,a,b}.txt", urls: ["https://example.test/long-upload-destination/{one,two}/"] }, { limits: { maxBufferBytes: 512 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.deepEqual(result.requests, []);
});

for (const method of ["GET", "HEAD"]) test(`Fetch-backed transfer reports unsupported ${method} bodies without fetching`, async () => {
  let fetched = 0;
  const result = await run({ method, data: [{ kind: "raw", value: "upload" }] }, {
    transport: createFetchTransport({ fetch: async () => { fetched++; return new Response("unexpected"); } }),
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "curl: (2) Fetch transport cannot send GET/HEAD request bodies\n");
  assert.equal(fetched, 0);
});
