import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import type { NetworkCommandsOptions } from "safe-bash-network-engine/types";
import { createWgetCommand } from "./index.js";

const root = "https://example.test/docs/index.html";
const robots = "https://example.test/robots.txt";
const child = "https://example.test/docs/next.html";
const image = "https://example.test/docs/a.png";
const html = '<a href="next.html">next</a><img src="a.png">';

async function run(t: TestContext, policy: string | undefined, {
  width = 65536, args = ["-r", "-l1"], options = {}, signal = new AbortController().signal, memoryLimit = Infinity,
}: { width?: number; args?: string[]; options?: NetworkCommandsOptions; signal?: AbortSignal; memoryLimit?: number } = {}) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const requests: string[] = [], authorized: string[] = [];
  let opened = 0, closed = 0, live = 0, stderr = "";
  const command = createWgetCommand({ ...options,
    authorize: request => { authorized.push(request.url); return options.authorize?.(request) ?? true; },
    transport: Object.assign(async (request: Parameters<NonNullable<NetworkCommandsOptions["transport"]>>[0]) => {
      requests.push(request.url);
      const body = new TextEncoder().encode(request.url === root ? html : request.url === robots ? policy ?? "missing" : "child");
      const response = options.transport ? await options.transport(request) : {
        status: request.url === robots && policy === undefined ? 404 : 200, statusText: "",
        headers: [["Content-Type", request.url === root ? "text/html" : "text/plain"]] as const,
        body: (async function* () { for (let i = 0; i < body.length; i += width) yield body.subarray(i, i + width); })(),
        async dispose() {},
      };
      opened++;
      let disposed = false;
      return { ...response, async dispose() {
        assert.equal(disposed, false); disposed = true; closed++;
        await response.dispose();
      } };
    }, options.transport),
  });
  try {
    const result = await command.execute({ command: "wget", args: ["-q", "-nH", ...args, root], env: {}, fs, cwd: "/", signal,
      stdin: toByteSource(""), stdout: { async write() { assert.fail("policy must not escape to stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        if (live + bytes > memoryLimit) throw new Error("caller memory exhausted");
        live += bytes;
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; };
      } },
    });
    return { ...result, requests, authorized, stderr, read: async (path: string) => new TextDecoder().decode(await readFuseFile(fs, path)) };
  } finally { assert.equal(opened, closed); assert.equal(live, 0); }
}

// Recorded GNU Wget 1.21.4 controls and exclusions, at split response widths.
for (const width of [1, 7, 65536]) for (const [policy, allowed] of [
  ["User-agent: *\nDisallow: /docs/next.html\n", [image]],
  ["User-agent: *\nDisallow: /docs/\n", []],
  ["User-agent: Wget\nDisallow: /docs/next.html\n", [image]],
  ["User-agent: *\nDisallow:\n", [child, image]],
  ["User-agent: OtherBot\nDisallow: /docs/\n", [child, image]],
  [undefined, [child, image]],
  ["User-agent: *\nDisallow: /\nUser-agent: wGeT\nAllow: /docs/next.html\nDisallow: /docs/\n", [child]],
  ["User-agent: OtherBot\nUser-agent: Wget\nDisallow: /docs/next.html # excluded\n", [image]],
  ["User-agent: Wget\nDisallow: /docs/%6eext.html\n", [image]],
  ["User-agent: Wget\nDisallow: /docs%2Fnext.html\n", [child, image]],
] as const) test(`robots policy ${JSON.stringify(policy)}, width=${width}`, async t => {
  const result = await run(t, policy, { width });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, [root, robots, ...allowed]);
  assert.deepEqual(result.authorized, result.requests);
  assert.equal(await result.read("/docs/index.html"), html);
  for (const url of [child, image]) {
    if ((allowed as readonly string[]).includes(url)) assert.equal(await result.read(new URL(url).pathname), "child");
    else await assert.rejects(result.read(new URL(url).pathname), { code: "ENOENT" });
  }
});

test("explicit start URLs remain exempt and page requisites obey policy", async t => {
  const result = await run(t, "User-agent: *\nDisallow: /\n", { args: ["-p", child] });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, [child, root, robots]);
  assert.equal(await result.read("/docs/next.html"), "child");
  await assert.rejects(result.read("/docs/a.png"), { code: "ENOENT" });
});

test("denied robots policy is never transported and cannot enable children", async t => {
  const result = await run(t, "", { options: { authorize: ({ url }) => url !== robots } });
  assert.equal(result.exitCode, 4);
  assert.deepEqual(result.requests, [root]);
  assert.deepEqual(result.authorized, [root, robots]);
});

test("robots redirects require authorization and strip credentials across origins", async t => {
  const redirected = "https://other.test/policy";
  for (const denied of [false, true]) {
    const result = await run(t, "", { args: ["-r", "--header=Authorization: secret", "--header=Cookie: secret"], options: {
      authorize: ({ url }) => !denied || url !== redirected,
      transport: async ({ url, headers }) => {
        if (url === redirected) assert.ok(!headers.some(([name]) => ["authorization", "cookie"].includes(name.toLowerCase())));
        return { status: url === robots ? 302 : 200, statusText: "",
          headers: url === robots ? [["Location", redirected]] : [["Content-Type", "text/html"]],
          body: toByteSource(url === root ? html : "User-agent: *\nDisallow: /\n"), async dispose() {} };
      },
    } });
    assert.equal(result.exitCode, denied ? 4 : 0, result.stderr);
    assert.deepEqual(result.requests, [root, robots, ...denied ? [] : [redirected]]);
    assert.deepEqual(result.authorized, [root, robots, redirected]);
  }
});

test("each origin gets its own cached policy without forwarding root credentials", async t => {
  const other = "https://other.test/a";
  const result = await run(t, "", { args: ["-rH", "--header=Authorization: secret"], options: {
    transport: async ({ url, headers }) => {
      if (url.startsWith("https://other.test/")) assert.ok(!headers.some(([name]) => name.toLowerCase() === "authorization"));
      return { status: 200, statusText: "", headers: [["Content-Type", "text/html"]],
        body: toByteSource(url === root ? `${html}<a href="${other}">other</a>`
          : url === robots ? "User-agent: *\nDisallow: /docs/\n"
          : url === "https://other.test/robots.txt" ? "" : "other"), async dispose() {} };
    },
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, [root, robots, "https://other.test/robots.txt", other]);
  assert.deepEqual(result.authorized, result.requests);
});

for (const limits of [{ maxUrls: 3 }, { maxBufferBytes: 512 }, { maxDownloadBytes: 128 }]) {
  test(`robots respects host budget ${JSON.stringify(limits)}`, async t => {
    const result = await run(t, "#".repeat(1024), { width: 7, options: { limits } });
    assert.notEqual(result.exitCode, 0);
    assert.ok(!result.requests.includes(child) && !result.requests.includes(image));
  });
}

test("robots cancellation preserves the reason and retires partial policy memory", async t => {
  const controller = new AbortController();
  const reason = new Error("stop reading policy");
  await assert.rejects(run(t, "", { signal: controller.signal, options: {
    transport: async ({ url }) => ({ status: 200, statusText: "", headers: [["Content-Type", "text/html"]],
      body: url === root ? toByteSource(html) : (async function* () {
        yield new TextEncoder().encode("User-agent: *\n");
        controller.abort(reason);
        yield new TextEncoder().encode("Disallow: /\n");
      })(), async dispose() {},
    }),
  } }), error => error === reason);
});

test("robots respects caller memory exhaustion and releases earlier reservations", async t => {
  const result = await run(t, "User-agent: *\nDisallow: /docs/\n".repeat(16), { width: 1, memoryLimit: 256 });
  assert.notEqual(result.exitCode, 0);
  assert.deepEqual(result.requests, [root, robots]);
});

test("robots fetch uses the crawl cookie session and learns cookies for children", async t => {
  const cookies: (string | undefined)[] = [];
  const result = await run(t, "", { options: {
    transport: async ({ url, headers }) => {
      cookies.push(headers.find(([name]) => name.toLowerCase() === "cookie")?.[1]);
      return { status: 200, statusText: "", headers: [["Content-Type", "text/html"],
        ...url === root || url === robots ? [["Set-Cookie", `session=${url === root ? "root" : "robots"}; Path=/`] as const] : []],
        body: toByteSource(url === root ? html : ""), async dispose() {} };
    },
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, [root, robots, child, image]);
  assert.deepEqual(cookies, [undefined, "session=root", "session=robots", "session=robots"]);
});

test("robots fetch shares the crawl deadline", async t => {
  const result = await run(t, "", { options: { limits: { maxTotalTimeMs: 100 },
    transport: async ({ url }) => ({ status: 200, statusText: "", headers: [["Content-Type", "text/html"]],
      body: url === root ? toByteSource(html) : { [Symbol.asyncIterator]() {
        return { next: () => new Promise<IteratorResult<Uint8Array>>(() => {}) };
      } }, async dispose() {},
    }),
  } });
  assert.equal(result.exitCode, 4);
  assert.deepEqual(result.requests, [root, robots]);
});
