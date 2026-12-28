import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import type { NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { gunzipSync } from "node:zlib";
import { createWgetCommand } from "./index.js";

// GNU Wget's documented recursive contract: preserve host/path, depth counts
// hyperlinks, page requisites do not traverse navigation, -k localizes saved links.
async function capture(args: string[], limits = {}, overrides: NetworkCommandsOptions = {}) {
  const pages: Record<string, [string, string]> = {
    "https://example.test/docs/": ["text/html", '<a href="next.html">next</a><img src="icon.png"><a href="https://other.test/">outside</a>'],
    "https://example.test/docs/next.html": ["text/html", '<a href="deep.html">deep</a><a href="./">home</a>'],
    "https://example.test/docs/deep.html": ["text/html", "deep"],
    "https://example.test/docs/icon.png": ["image/png", "image"],
    "https://other.test/": ["text/html", "outside"],
  };
  const fs = createMemoryFuseFileSystem();
  const requests: string[] = [];
  const authorized: string[] = [];
  let stdout = "", stderr = "";
  const command = createWgetCommand({ limits, authorize: request => { authorized.push(request.url); return overrides.authorize ? overrides.authorize(request) : true; }, transport: async (request) => {
    const { url } = request;
    requests.push(url);
    if (url.endsWith("/robots.txt")) return { status: 404, statusText: "Not Found", headers: [], body: toByteSource(""), dispose: async () => {} };
    if (overrides.transport) return overrides.transport(request);
    const page = pages[url];
    return { status: page ? 200 : 404, statusText: page ? "OK" : "Not Found", headers: [["Content-Type", page?.[0] ?? "text/plain"]], body: toByteSource(page?.[1] ?? "missing"), dispose: async () => {} };
  } });
  const values = createCommandArguments([...args, "https://example.test/docs/"]);
  const result = await command.execute({ command: "wget", args: values.args, argumentValues: values, fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr, requests, authorized, bytes: (path: string) => readFuseFile(fs, path), read: async (path: string) => new TextDecoder().decode(await readFuseFile(fs, path)) };
}

test("recursive wget saves a bounded same-host tree and converts saved links", async () => {
  const result = await capture(["-r", "-l", "1", "-k"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/next.html", "https://example.test/docs/icon.png"]);
  assert.deepEqual(result.authorized, result.requests);
  assert.equal(await result.read("/example.test/docs/icon.png"), "image");
  assert.ok((await result.read("/example.test/docs/next.html")).includes('href="index.html"'));
  assert.ok((await result.read("/example.test/docs/next.html")).includes('href="https://example.test/docs/deep.html"'));
});

test("page requisites fetch images without following navigation", async () => {
  const result = await capture(["--page-requisites"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/icon.png"]);
});

for (const width of [1, 7, 65536]) {
  for (const [meta, follow] of [
    ['<meta name="robots" content="nofollow">', false],
    ['<meta name="robots" content="none">', false],
    ['<meta name="robots" content="index,nofollow">', false],
    ['<META NAME="RoBoTs" CONTENT="NOFOLLOW">', false],
    ['<meta name="robots" content=" index, \tNoNe ">', false],
    ['<meta name="robots" content="noindex">', true],
    ['<meta name="robots" content="all">', true],
    ['<meta name="robots" content="index,follow">', true],
    ['<meta name="robots" content="">', true],
    ['<meta name="robots">', true],
    ['<meta name="other" content="nofollow">', true],
    ['<meta name="robots" content="nofollowing">', true],
    ['<!-- <meta name="robots" content="nofollow"> -->', true],
    ['<script>"<meta name=robots content=nofollow>"</script>', true],
  ] as const) test(`robots ${meta}, width=${width}`, async () => {
    // Metadata applies to the whole document, including earlier links.
    const html = `<a href="next.html">next</a><img src="icon.png">${meta}`;
    let opened = 0, closed = 0;
    const result = await capture(["-q", "--no-config", "-nH", "-r", "-l1"], {}, { transport: async ({ url }) => {
      const body = new TextEncoder().encode(url.endsWith("/docs/") ? html : "child");
      opened++;
      let disposed = false;
      return { status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
        body: (async function* () { for (let i = 0; i < body.length; i += width) yield body.subarray(i, i + width); })(),
        async dispose() { assert.equal(disposed, false); disposed = true; closed++; } };
    } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.requests, ["https://example.test/docs/", ...(follow ? ["https://example.test/robots.txt", "https://example.test/docs/next.html", "https://example.test/docs/icon.png"] : [])]);
    assert.deepEqual(result.authorized, result.requests);
    assert.equal(closed, opened);
    assert.equal(await result.read("/docs/index.html"), html);
    for (const name of ["next.html", "icon.png"]) {
      if (follow) assert.equal(await result.read(`/docs/${name}`), "child");
      else await assert.rejects(result.read(`/docs/${name}`), { code: "ENOENT" });
    }
  });
}

test("robots nofollow suppresses requisites while preserving link conversion", async () => {
  const result = await capture(["-pk"], {}, { transport: async () => ({
    status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
    body: toByteSource('<base href="/assets/"><link rel="stylesheet" href="main.css"><style>p { background: url(bg.png) }</style><img src="icon.png" srcset="large.png 2x"><meta name="robots" content="nofollow">'),
    dispose: async () => {},
  }) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, ["https://example.test/docs/"]);
  assert.deepEqual(result.authorized, result.requests);
  const html = await result.read("/example.test/docs/index.html");
  assert.ok(html.includes('href="https://example.test/assets/main.css"'), html);
  assert.ok(html.includes('src="https://example.test/assets/icon.png"'), html);
  assert.ok(html.includes('srcset="https://example.test/assets/large.png 2x"'), html);
  assert.ok(!html.includes('<base href='), html);
});

for (const args of [["-p"], ["-r", "-l", "1"], ["-pk"]]) {
  for (const [srcset, converted, images] of [
    ["/docs/a.png 1x, /docs/b.png 2x", "a.png 1x, b.png 2x", ["a.png", "b.png"]],
    ["/docs/a.png 300w, /docs/b.png 600w", "a.png 300w, b.png 600w", ["a.png", "b.png"]],
    [" , /docs/a,b.png 1x, /docs/b.png 2x, ", " , a%2Cb.png 1x, b.png 2x, ", ["a,b.png", "b.png"]],
    ["/docs/a.png,,\t/docs/b.png,", "a.png,,\tb.png,", ["a.png", "b.png"]],
    ["/docs/a.png calc(1, 2),\n/docs/b.png 2x", "a.png calc(1, 2),\nb.png 2x", ["a.png", "b.png"]],
    ["/docs/a.png,/docs/b.png 1x", "a.png%2C/docs/b.png 1x", ["a.png,/docs/b.png"]],
    ["data:image/png;base64,AAAA 1x, /docs/a.png 2x", "data:image/png;base64,AAAA 1x, a.png 2x", ["a.png"]],
    ["/docs/icon.png 1x, /docs/icon.png 2x", "icon.png 1x, icon.png 2x", []],
    [" , \t", " , \t", []],
  ] as const) test(`img srcset ${JSON.stringify(srcset)} with ${args.join(" ")}`, async () => {
    const html = `<img src="icon.png" srcset="${srcset}"><source srcset="ignored.png 1x">`;
    const result = await capture(args, {}, { transport: async ({ url }) => ({
      status: 200, statusText: "OK", headers: [["Content-Type", url.endsWith("/docs/") ? "text/html" : "image/png"]],
      body: toByteSource(url.endsWith("/docs/") ? html : url), dispose: async () => {},
    }) });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/icon.png", ...images.map(name => `https://example.test/docs/${name}`)]);
    assert.deepEqual(result.authorized, result.requests);
    for (const name of ["icon.png", ...images]) assert.equal(await result.read(`/example.test/docs/${name}`), `https://example.test/docs/${name}`);
    const page = await result.read("/example.test/docs/index.html");
    if (args.includes("-pk")) {
      assert.ok(page.includes(`srcset="${converted}"`), page);
      assert.ok(page.includes('<source srcset="ignored.png 1x">'), page);
    } else assert.equal(page, html);
  });
}

for (const width of [1, 7, 65536]) {
  for (const [srcset, converted] of [
    ["a.png 1x, b.png 2x", "https://example.test/docs/a.png 1x, https://example.test/docs/b.png 2x"],
    ["/a.png 300w, /b.png 600w", "https://example.test/a.png 300w, https://example.test/b.png 600w"],
    [" , a,b.png 1x, b.png 2x, ", " , https://example.test/docs/a,b.png 1x, https://example.test/docs/b.png 2x, "],
    ["a.png,,\tb.png,", "https://example.test/docs/a.png,,\thttps://example.test/docs/b.png,"],
    ["a.png calc(1, 2),\nb.png 2x", "https://example.test/docs/a.png calc(1, 2),\nhttps://example.test/docs/b.png 2x"],
    ["data:image/png;base64,AAAA 1x, a.png 2x", "data:image/png;base64,AAAA 1x, https://example.test/docs/a.png 2x"],
    ["https://other.test/a.png 1x, b.png 2x", "https://other.test/a.png 1x, https://example.test/docs/b.png 2x"],
    [" , \t", " , \t"],
  ]) test(`undownloaded img srcset ${JSON.stringify(srcset)}, width=${width}`, async () => {
    const html = `<img src="icon.png" srcset="${srcset}"><source srcset="ignored.png 1x">`;
    let closed = 0;
    const result = await capture(["-q", "-k"], {}, { transport: async () => {
      const body = new TextEncoder().encode(html);
      return { status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
        body: (async function* () { for (let i = 0; i < body.length; i += width) yield body.subarray(i, i + width); })(),
        async dispose() { closed++; } };
    } });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(result.requests, ["https://example.test/docs/"]);
    assert.deepEqual(result.authorized, result.requests);
    assert.equal(closed, 1);
    const page = await result.read("/index.html");
    assert.equal(page.slice(page.indexOf("<body>")), `<body><img src="https://example.test/docs/icon.png" srcset="${converted}"><source srcset="ignored.png 1x"></body></html>`);
    await assert.rejects(result.read("/icon.png"), { code: "ENOENT" });
  });
}

test("srcset conversion resolves the base and only localizes saved candidates", async () => {
  const html = '<base href="/assets/"><img srcset="a.png 1x, denied.png 2x, https://other.test/c.png 3x, https://user:secret@example.test/d.png 4x">';
  const result = await capture(["-pk"], {}, {
    authorize: ({ url }) => !url.endsWith("denied.png"),
    transport: async ({ url }) => ({ status: 200, statusText: "OK",
      headers: [["Content-Type", url.endsWith("/docs/") ? "text/html" : "image/png"]],
      body: toByteSource(url.endsWith("/docs/") ? html : "image"), dispose: async () => {},
    }),
  });
  assert.equal(result.exitCode, 4);
  assert.deepEqual(result.requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/assets/a.png"]);
  assert.deepEqual(result.authorized, [...result.requests, "https://example.test/assets/denied.png"]);
  const page = await result.read("/example.test/docs/index.html");
  assert.ok(page.includes('srcset="../assets/a.png 1x, https://example.test/assets/denied.png 2x, https://other.test/c.png 3x, https://user:secret@example.test/d.png 4x"'), page);
});

test("srcset discoveries obey the existing recursive URL limit", async () => {
  const result = await capture(["-p"], { maxUrls: 2 }, { transport: async () => ({
    status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
    body: toByteSource('<img srcset="a.png 1x, b.png 2x">'), dispose: async () => {},
  }) });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("Recursive URL count exceeds host limit"), result.stderr);
  assert.deepEqual(result.requests, ["https://example.test/docs/"]);
});

test("mirror traverses cycles once and supports explicit domain restrictions", async () => {
  const result = await capture(["-m", "-H", "--domains=example.test"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests.length, 5);
  assert.equal(new Set(result.requests).size, 5);
});

test("recursive discoveries share the host URL quota", async () => {
  const result = await capture(["-r"], { maxUrls: 2 });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.requests.length <= 2);
  assert.ok(result.stderr.includes("limit"));
});

test("WARC capture saves a response record alongside the ordinary download", async () => {
  const result = await capture(["--warc-file=archive", "--no-warc-compression"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const warc = await result.read("/archive.warc");
  assert.ok(warc.startsWith("WARC/1.0\r\n"));
  assert.ok(warc.includes("WARC-Type: response\r\n"));
  assert.ok(warc.includes("WARC-Target-URI: https://example.test/docs/\r\n"));
  assert.ok(warc.includes("HTTP/1.1 200 OK\r\n"));
  assert.ok((await result.read("/index.html")).includes("next.html"));
});

test("ordinary download remains a single file", async () => {
  const result = await capture([]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests.length, 1);
  assert.ok((await result.read("/index.html")).includes("next.html"));
});

for (const width of [1, 7, 65536]) {
  for (const fixture of [
    { name: "HTTP Latin1", header: 'text/html; charset="iso-8859-1"', meta: '<meta charset="utf-8">', text: "café", bytes: [99, 97, 102, 233] },
    { name: "HTTP Windows1252", header: "text/html; charset=windows-1252", meta: "", text: "€", bytes: [128] },
    { name: "HTTP Latin1 character references", header: "text/html; charset=iso-8859-1", meta: "", text: "café", bytes: [99, 97, 102, 38, 35, 50, 51, 51, 59] },
    { name: "HTML http-equiv", header: "text/html", meta: '<meta content="text/html; charset=iso-8859-1" http-equiv="Content-Type">', text: "café", bytes: [99, 97, 102, 233] },
    { name: "HTML charset", header: "text/html", meta: '<!-- <meta charset="utf-8"> --><meta charset="windows-1252">', text: "€", bytes: [128] },
    { name: "UTF8", header: "text/html; charset=utf-8", meta: '<meta charset="utf-8">', text: "café", bytes: [99, 97, 102, 195, 169] },
    { name: "ASCII", header: "text/html", meta: "", text: "plain", bytes: [112, 108, 97, 105, 110] },
  ]) {
    for (const convert of [false, true]) test(`${fixture.name} discovery and ${convert ? "conversion" : "original bytes"}, width=${width}`, async () => {
      const encoder = new TextEncoder();
      const body = new Uint8Array([
        ...encoder.encode(`<html><head>${fixture.meta}</head><body>`), ...fixture.bytes,
        ...encoder.encode('<a href="'), ...fixture.bytes, ...encoder.encode('.html">next</a></body></html>'),
      ]);
      const child = `https://example.test/docs/${encodeURIComponent(fixture.text)}.html`;
      let opened = 0, closed = 0;
      const result = await capture(["-r", "-l1", ...(convert ? ["-k"] : [])], {}, { transport: async ({ url }) => {
        assert.ok(url.endsWith("/docs/") || url === child, url);
        const bytes = url === child ? encoder.encode("next") : body;
        opened++;
        let disposed = false;
        return { status: 200, statusText: "OK", headers: [["Content-Type", url === child ? "text/html; charset=utf-8" : fixture.header]],
          body: (async function* () { for (let i = 0; i < bytes.length; i += width) yield bytes.subarray(i, i + width); })(),
          async dispose() { assert.equal(disposed, false); disposed = true; closed++; } };
      } });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.requests, ["https://example.test/docs/", "https://example.test/robots.txt", child]);
      assert.deepEqual(result.authorized, result.requests);
      assert.equal(closed, opened);
      const saved = await result.bytes("/example.test/docs/index.html");
      if (convert) {
        const html = new TextDecoder("utf-8", { fatal: true }).decode(saved);
        assert.ok(html.includes(fixture.text), html);
        assert.match(html, /charset="?utf-8/);
        assert.ok(!html.includes("iso-8859-1") && !html.includes("windows-1252"), html);
        assert.ok(html.includes(`href="${encodeURIComponent(encodeURIComponent(fixture.text))}.html"`), html);
      } else assert.deepEqual(saved, body);
    });
  }
}


test("denied discovered resources are never transported", async () => {
  const result = await capture(["-r"], {}, { authorize: ({ url }) => url.endsWith("/docs/") });
  assert.equal(result.exitCode, 4);
  assert.deepEqual(result.requests, ["https://example.test/docs/"]);
  assert.equal(result.authorized.length, 2);
});

test("CSS imports and relative assets resolve against the redirected page and base", async () => {
  const result = await capture(["-pk"], {}, { transport: async ({ url }) => {
    const pages: Record<string, [string, string]> = {
      "https://example.test/site/page": ["text/html", '<base href="/assets/"><link rel="stylesheet" href="main.css"><a href="elsewhere">next</a>'],
      "https://example.test/assets/main.css": ["text/css", '@import "more.css"; div { background: url(icon.png) }'],
      "https://example.test/assets/more.css": ["text/css", 'div { color: red }'],
      "https://example.test/assets/icon.png": ["image/png", "image"],
    };
    if (url.endsWith("/docs/")) return { status: 302, statusText: "Found", headers: [["Location", "/site/page"]], body: toByteSource(""), dispose: async () => {} };
    const page = pages[url];
    assert.ok(page, url);
    return { status: 200, statusText: "OK", headers: [["Content-Type", page[0]]], body: toByteSource(page[1]), dispose: async () => {} };
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests.length, 6);
  assert.deepEqual(result.authorized, result.requests);
  const page = await result.read("/example.test/docs/index.html");
  assert.ok(page.includes('href="../assets/main.css"'));
  assert.ok(page.includes('href="https://example.test/assets/elsewhere"'));
  assert.ok(!page.includes('<base href='));
});

test("accept and reject filters restrict discovered filenames", async () => {
  const accepted = await capture(["-r", "-A", "*.html", "-R", "deep.html"]);
  assert.equal(accepted.exitCode, 0, accepted.stderr);
  assert.deepEqual(accepted.requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/next.html"]);
  const excluded = await capture(["-r", "--exclude-directories=/docs"]);
  assert.equal(excluded.exitCode, 0, excluded.stderr);
  assert.equal(excluded.requests.length, 1);
});

test("WARC gzip records decompress to complete byte-counted response records", async () => {
  const result = await capture(["--warc-file=archive", "--warc-header=operator: offline"]);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = gunzipSync(await result.bytes("/archive.warc.gz"));
  const text = bytes.toString("utf8");
  assert.ok(text.includes("operator: offline\r\n"));
  let offset = 0;
  let records = 0;
  while (offset < bytes.length) {
    const end = bytes.indexOf("\r\n\r\n", offset);
    const headers = bytes.subarray(offset, end).toString("utf8").split("\r\n");
    assert.equal(headers[0], "WARC/1.0");
    const length = Number(headers.find(line => line.startsWith("Content-Length: "))!.slice(16));
    offset = end + 4 + length;
    assert.equal(bytes.subarray(offset, offset + 4).toString(), "\r\n\r\n");
    offset += 4;
    records++;
  }
  assert.equal(records, 2);
});

test("WARC buffering rejects oversized responses and disposes the transport", async () => {
  let disposed = false;
  const result = await capture(["--warc-file=archive"], { maxBufferBytes: 1024 }, { transport: async () => ({
    status: 200, statusText: "OK", headers: [], body: toByteSource("x".repeat(2048)), dispose: async () => { disposed = true; },
  }) });
  assert.notEqual(result.exitCode, 0);
  assert.equal(disposed, true);
});

for (const flags of ["-qm", "-qmk", "-qrk"]) test(`mirror timestamps distinguish untouched and converted HTML (${flags})`, async () => {
  const fs = createMemoryFuseFileSystem();
  const modified = "Wed, 01 Jan 2025 00:00:00 GMT";
  const requests: string[] = [];
  const command = createWgetCommand({ authorize: () => true, transport: async ({ url, headers }) => {
    requests.push(url);
    const cached = headers.some(([name, value]) => name === "If-Modified-Since" && value === modified);
    return { status: cached ? 304 : 200, statusText: "OK", headers: cached ? [] : [["Content-Type", "text/html"], ["Last-Modified", modified]],
      body: toByteSource(cached ? "" : url.endsWith("/docs/") ? '<a href="next.html">next</a>' : "next"), dispose: async () => {} };
  } });
  const args = createCommandArguments([flags, "https://example.test/docs/"]);
  const before = BigInt(Date.now()) * 1_000_000n;
  for (let attempt = 0; attempt < 2; attempt++) {
    const result = await command.execute({ command: "wget", args: args.args, argumentValues: args, fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } } });
    assert.equal(result.exitCode, 0);
  }
  assert.deepEqual(requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/next.html", "https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/next.html"]);
  const { statFusePath } = await import("safe-bash-contracts/filesystem");
  const mtime = (await statFusePath(fs, "/example.test/docs/index.html")).mtimeNs;
  if (flags.includes("k")) assert(mtime !== undefined && mtime >= before && mtime <= BigInt(Date.now()) * 1_000_000n);
  else assert.equal(mtime, BigInt(Date.parse(modified)) * 1_000_000n);
  assert.equal((await statFusePath(fs, "/example.test/docs/next.html")).mtimeNs, BigInt(Date.parse(modified)) * 1_000_000n);
  await fs.destroy();
});

test("cross-host traversal strips credentials and no-parent limits discovery", async () => {
  const options: NetworkCommandsOptions = { transport: async ({ url, headers }) => {
    if (url.startsWith("https://other.test/")) assert.ok(!headers.some(([name]) => name.toLowerCase() === "authorization"));
    return { status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
      body: toByteSource(url.endsWith("/docs/") ? '<a href="/elsewhere">up</a><a href="https://other.test/">other</a>' : "done"), dispose: async () => {} };
  } };
  const crossed = await capture(["-rH", "--header=Authorization: test"], {}, options);
  assert.equal(crossed.exitCode, 0, crossed.stderr);
  assert.equal(crossed.requests.length, 5);
  const confined = await capture(["-rHnp"], {}, options);
  assert.equal(confined.exitCode, 0, confined.stderr);
  assert.equal(confined.requests.length, 1);
});

test("link conversion alone preserves the single-file output layout", async () => {
  const result = await capture(["-k"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests.length, 1);
  assert.ok((await result.read("/index.html")).includes('href="https://example.test/docs/next.html"'));
});

test("recursive cancellation preserves the reason and releases the response", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel capture");
  let disposed = false;
  const command = createWgetCommand({ authorize: () => true, transport: async () => ({ status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
    body: (async function* () { controller.abort(reason); yield new TextEncoder().encode("page"); })(), dispose: async () => { disposed = true; } }) });
  const values = createCommandArguments(["-r", "https://example.test/"]);
  await assert.rejects(async () => command.execute({ command: "wget", args: values.args, argumentValues: values, fs: createMemoryFuseFileSystem(), cwd: "/", env: {}, stdin: toByteSource(""), signal: controller.signal,
    stdout: { async write() {} }, stderr: { async write() {} } }), error => error === reason);
  assert.equal(disposed, true);
});

test("recursive pages share the scoped cookie session", async () => {
  const result = await capture(["-r"], {}, { transport: async ({ url, headers }) => {
    const first = url.endsWith("/docs/");
    if (!first) assert.ok(headers.some(([name, value]) => name === "Cookie" && value === "session=yes"));
    return { status: 200, statusText: "OK", headers: [["Content-Type", "text/html"], ...(first ? [["Set-Cookie", "session=yes; Path=/"] as const] : [])],
      body: toByteSource(first ? '<a href="next.html">next</a>' : "next"), dispose: async () => {} };
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests.length, 3);
});

test("query path separators cannot escape the mirror directory", async () => {
  const result = await capture(["-r", "-P", "capture"], {}, { transport: async ({ url }) => ({ status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
    body: toByteSource(url.endsWith("/docs/") ? '<a href="page?q=../../outside">query</a>' : "query"), dispose: async () => {} }) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(await result.read("/capture/example.test/docs/page?q=..%2F..%2Foutside"), "query");
});

test("recursive roots retain the ordinary URL scheme inference", async () => {
  const result = await capture(["-r", "example.test/start"], {}, { transport: async () => ({ status: 200, statusText: "OK", headers: [], body: toByteSource("page"), dispose: async () => {} }) });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, ["http://example.test/start", "https://example.test/docs/"]);
});

test("recursive downloads retain every transfer in one virtual log", async () => {
  const result = await capture(["-r", "-nv", "-o", "/log"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const log = await result.read("/log");
  assert.ok(log.includes("URL:https://example.test/docs/ "), log);
  assert.ok(log.includes("URL:https://example.test/docs/next.html "), log);
});

for (const convert of [false, true]) test(`deep recursive HTML preserves bytes and discovery order with conversion ${convert}`, async () => {
  const original = "<div>".repeat(15000) + '<a href="next.html">next &amp; more</a>';
  const result = await capture([convert ? "-rk" : "-r", "-l", "1"], {}, {
    transport: async ({ url }) => ({ status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
      body: toByteSource(url.endsWith("/docs/") ? original : "next"), dispose: async () => {} }),
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, ["https://example.test/docs/", "https://example.test/robots.txt", "https://example.test/docs/next.html"]);
  assert.deepEqual(result.authorized, result.requests);
  const expected = convert ? '<html><head><meta charset="utf-8"></head><body>' + original + "</div>".repeat(15000) + "</body></html>" : original;
  assert.deepEqual(await result.bytes("/example.test/docs/index.html"), new TextEncoder().encode(expected));
  assert.equal(await result.read("/example.test/docs/next.html"), convert ? '<html><head><meta charset="utf-8"></head><body>next</body></html>' : "next");
});

test("converted HTML obeys the byte limit including implicit closing tags", async () => {
  const original = "<div>".repeat(256) + "🐠";
  const expected = '<html><head><meta charset="utf-8"></head><body>' + original + "</div>".repeat(256) + "</body></html>";
  for (const allowance of [-1, 0]) {
    const result = await capture(["-k"], { maxBufferBytes: new TextEncoder().encode(expected).length + allowance }, {
      transport: async () => ({ status: 200, statusText: "OK", headers: [["Content-Type", "text/html"]],
        body: toByteSource(original), dispose: async () => {} }),
    });
    assert.equal(result.exitCode, allowance === 0 ? 0 : 4, result.stderr);
    assert.equal(await result.read("/index.html"), allowance === 0 ? expected : original);
    if (allowance < 0) assert.ok(result.stderr.includes("Converted page exceeds host buffer limit"), result.stderr);
  }
});
