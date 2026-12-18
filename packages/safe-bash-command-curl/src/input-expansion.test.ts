import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { collectBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { defaultNetworkLimits, type NetworkLimits } from "safe-bash-network-engine/types";
import { createCurlCommand } from "./curl.js";
import { parseCurlInput } from "./input.js";

function context(args: string[]): CommandContext {
  return {
    command: "curl", args, cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write() {} },
  };
}

async function run(input: CommandContext, limits: Partial<NetworkLimits> = {}) {
  const requests: { url: string; method: string; body: string }[] = [];
  let stderr = "", authorizations = 0;
  const result = await createCurlCommand({ limits,
    authorize: () => { authorizations++; return true; },
    transport: async request => {
      requests.push({ url: request.url, method: request.method,
        body: request.body ? Buffer.from(await collectBytes(request.body, { maxBytes: 4096 })).toString() : "" });
      return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
    },
  }).execute({ ...input, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stderr, requests, authorizations };
}

test("curl expands variable definitions before using them in request data", async () => {
  const result = await run(context(["--variable", "base=hello", "--expand-variable", "v={{base}}",
    "--expand-data", "{{v}}", "https://example.test/a"]));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, [{ url: "https://example.test/a", method: "POST", body: "hello" }]);
});

test("curl expands a config filename in the virtual filesystem", async () => {
  const input = context(["--variable", "f=/c", "--expand-config", "{{f}}"]);
  await writeFuseFile(input.fs, "/c", new TextEncoder().encode("url https://example.test/a"));
  const result = await run(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.requests, [{ url: "https://example.test/a", method: "GET", body: "" }]);
});

test("curl preserves overwrites and argument order across expanded config and definitions", async () => {
  const input = context(["--variable", "v=before", "--expand-data", "{{v}}", "--variable", "f=/c",
    "--expand-config={{f}}", "--expand-variable=v={{v}}-after", "--expand-data", "{{v}}", "https://example.test/a"]);
  await writeFuseFile(input.fs, "/c", new TextEncoder().encode("expand-variable v={{v}}-config\nexpand-data {{v}}"));
  const result = await run(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests[0]!.body, "before&before-config&before-config-after");
});

test("curl expands unset variables to empty and respects environment defaults", async () => {
  for (const env of [{}, { VALUE: "environment" }]) {
    const input = context(["--variable", "base=default", "--expand-variable", "%VALUE={{base}}",
      "--expand-variable", "empty={{unset}}", "--expand-data", "{{empty}}[{{VALUE}}]", "https://example.test/a"]);
    input.env = env;
    const result = await run(input);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.requests[0]!.body, `[${env.VALUE ?? "default"}]`);
  }
  const result = await run(context(["--expand-variable", "%MISSING", "https://example.test/a"]));
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Required environment variable is unset"));
  assert.equal(result.authorizations, 0);
});

test("curl retains expanded config depth limits", async () => {
  for (const maxConfigDepth of [1, 2]) {
    const input = context(["--variable", "f=/c", "--expand-config", "{{f}}"]);
    await writeFuseFile(input.fs, "/c", new TextEncoder().encode("variable f=/child\nexpand-config {{f}}"));
    await writeFuseFile(input.fs, "/child", new TextEncoder().encode("url https://example.test/a"));
    const result = await run(input, { maxConfigDepth });
    assert.equal(result.exitCode, maxConfigDepth === 1 ? 2 : 0, result.stderr);
    assert.equal(result.authorizations, maxConfigDepth === 1 ? 0 : 1);
    if (maxConfigDepth === 1) assert.ok(result.stderr.includes("Config nesting exceeds host limit"));
  }
});

test("curl charges resolved config reads against the cumulative input byte limit", async () => {
  const config = `# ${"padding".repeat(10)}\nurl https://example.test/a`;
  const total = Buffer.byteLength("/c" + config);
  for (const maxBufferBytes of [total - 1, total]) {
    const input = context(["--variable", "f=/c", "--expand-config", "{{f}}"]);
    await writeFuseFile(input.fs, "/c", new TextEncoder().encode(config));
    const result = await run(input, { maxBufferBytes });
    assert.equal(result.exitCode === 0, maxBufferBytes === total, result.stderr);
    assert.equal(result.authorizations, maxBufferBytes === total ? 1 : 0);
  }
});

test("curl retains transform and aggregate argument byte limits for expanded operands", async () => {
  for (const [args, message] of [
    [["--variable", `v=${"x".repeat(24)}`, "--expand-variable", "copy={{v:b64}}"], "Variable expansion exceeds host buffer limit"],
    [["--variable", `v=${"x".repeat(25)}`, "--expand-config", "{{v:b64}}"], "Variable transformation exceeds host buffer limit"],
    [["--variable", "v=abcdefgh", "--expand-variable", "copy={{v}}", "--expand-data", "{{copy}}{{copy}}"], "Expanded arguments exceed host buffer limit"],
  ] as const) {
    await assert.rejects(parseCurlInput(context([...args, "https://example.test/a"]),
      { ...defaultNetworkLimits, maxBufferBytes: 32 }), { exitCode: 2, message });
  }
});

test("curl preserves cancellation during a resolved config read", async t => {
  const controller = new AbortController();
  const input = { ...context(["--variable", "f=/c", "--expand-config", "{{f}}"]), signal: controller.signal };
  await writeFuseFile(input.fs, "/c", new TextEncoder().encode("url https://example.test/a"));
  const reason = new Error("cancel config read");
  t.mock.method(input.fs, "read", () => { controller.abort(reason); throw reason; });
  await assert.rejects(parseCurlInput(input, defaultNetworkLimits), error => error === reason);
});

test("curl still rejects expanding boolean options", async () => {
  const result = await run(context(["--expand-silent", "{{v}}", "https://example.test/a"]));
  assert.equal(result.exitCode, 2);
  assert.ok(result.stderr.includes("Unsupported expand option"));
  assert.equal(result.authorizations, 0);
});

// curl 8.10.1 src/var.c preserves invalid expansion names with a warning.
for (const expression of ["{{bad-name}}", "{{}}", `{{${"v".repeat(128)}}}`,
  "{{é}}", "{{bad-name:unsupported}}", "{{:trim}}"])
  test(`curl preserves invalid variable expression ${expression}`, async () => {
    for (const mixed of [false, true]) {
      const operand = mixed ? `{{v}}/${expression}/{{v}}` : expression;
      const result = await run(context(["--variable", "v=ok", "--expand-data", operand, "https://example.test/a"]));
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stderr.includes("Warning: bad variable name"), result.stderr);
      assert.equal(result.authorizations, 1);
      assert.deepEqual(result.requests, [{ url: "https://example.test/a", method: "POST",
        body: mixed ? `ok/${expression}/ok` : expression }]);
    }
  });

test("curl substitutes a 127-character ASCII variable name", async () => {
  const name = "Az09_" + "v".repeat(122);
  const result = await run(context(["--variable", `${name}=ok`, "--expand-data", `{{${name}}}`, "https://example.test/a"]));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.requests[0]!.body, "ok");
});

test("curl charges preserved invalid expressions against expansion and aggregate byte limits", async () => {
  const expression = "{{é}}";
  const operand = `{{v}}/${expression}`;
  const body = `ok/${expression}`;
  const args = ["--variable", "v=ok", "--expand-data", operand, "https://example.test/a"];
  await assert.rejects(parseCurlInput(context(args), { ...defaultNetworkLimits, maxBufferBytes: Buffer.byteLength(body) - 1 }),
    { exitCode: 2, message: "Variable expansion exceeds host buffer limit" });
  const total = Buffer.byteLength("--data" + body + "https://example.test/a");
  await assert.rejects(parseCurlInput(context(args), { ...defaultNetworkLimits, maxBufferBytes: total - 1 }),
    { exitCode: 2, message: "Expanded arguments exceed host buffer limit" });
  await parseCurlInput(context(args), { ...defaultNetworkLimits, maxBufferBytes: total });
});

// curl 8.10.1 jsonquoted escapes controls and copies other bytes without UTF-8 decoding.
for (const [name, bytes, expected] of [
  ["invalid UTF-8", Uint8Array.of(0xff), "/w=="],
  ["NUL and invalid UTF-8", Uint8Array.of(0, 0xff), "XHUwMDAw/w=="],
  ["UTF-8", new TextEncoder().encode("é中😀"), "w6nkuK3wn5iA"],
  ["UTF-8 BOM", Uint8Array.of(0xef, 0xbb, 0xbf, 0x61), "77u/YQ=="],
  ["quotes and backslashes", new TextEncoder().encode('"\\/'), "XCJcXC8="],
  ["controls", Uint8Array.from({ length: 32 }, (_, index) => index), Buffer.from(
    "\\u0000\\u0001\\u0002\\u0003\\u0004\\u0005\\u0006\\u0007\\b\\t\\n\\u000b\\f\\r\\u000e\\u000f" +
    "\\u0010\\u0011\\u0012\\u0013\\u0014\\u0015\\u0016\\u0017\\u0018\\u0019\\u001a\\u001b\\u001c\\u001d\\u001e\\u001f",
  ).toString("base64")],
] as const) test(`curl JSON preserves ${name} through a following base64 transform`, async () => {
  const input = context(["--variable", "v@/v", "--expand-data", "{{v:json:b64}}", "https://example.test/a"]);
  await writeFuseFile(input.fs, "/v", bytes);
  const result = await run(input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.requests, [{ url: "https://example.test/a", method: "POST", body: expected }]);
});

test("curl bounds binary JSON and subsequent base64 transformations independently", async () => {
  const input = context(["--variable", "v@/v", "--expand-data", "{{v:json:b64}}", "https://example.test/a"]);
  await writeFuseFile(input.fs, "/v", Uint8Array.from([...Array<number>(21).fill(0), 0xff]));
  // JSON takes 127 bytes; base64 takes 172, then final arguments add 28.
  for (const maxBufferBytes of [126, 127, 171]) {
    await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes }),
      { exitCode: 2, message: "Variable transformation exceeds host buffer limit" });
  }
  for (const maxBufferBytes of [172, 199]) {
    await assert.rejects(parseCurlInput(input, { ...defaultNetworkLimits, maxBufferBytes }),
      { exitCode: 2, message: "Expanded arguments exceed host buffer limit" });
  }
  const result = await run(input, { maxBufferBytes: 200 });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.requests[0]!.body, Buffer.concat([Buffer.from("\\u0000".repeat(21)), Buffer.from([0xff])]).toString("base64"));
});
