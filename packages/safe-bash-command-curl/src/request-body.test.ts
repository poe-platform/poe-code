import assert from "node:assert/strict";
import test from "node:test";
import { defaultNetworkLimits } from "safe-bash-network-engine/types";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { createCurlCommand } from "./curl.js";
import { parseArguments } from "./args.js";

test("mixed JSON and data options preserve their order", () => {
  const args = parseArguments(["-d", "a", "--json", "b", "--data-binary", "c", "https://example.test/"], defaultNetworkLimits);
  assert.deepEqual(args.data, [{ kind: "data", value: "a" }, { kind: "json", value: "b" }, { kind: "binary", value: "c" }]);
});

test("JSON still cannot mix with forms or file uploads", () => {
  for (const option of ["-F", "-T"]) assert.throws(() =>
    parseArguments(["--json", "a", option, "field=b", "https://example.test/"], defaultNetworkLimits),
    { exitCode: 2, message: "Incompatible request body options" });
});

test("curl entry point sends mixed data, expanded uploads and nested MIME through the pinned engine", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const file of ["a.txt", "b.txt"]) await writeFuseFile(fs, `/${file}`, new TextEncoder().encode(file));
  const requests: { url: string; body: string; headers: Record<string, string> }[] = [];
  let stdout = "", stderr = "";
  const result = await createCurlCommand({ authorize: () => true, transport: async request => {
    requests.push({ url: request.url, body: Buffer.from(await collectBytes(request.body!, { maxBytes: 4096 })).toString(), headers: Object.fromEntries(request.headers) });
    return { status: 200, statusText: "", headers: [], body: toByteSource("ok"), async dispose() {} };
  } }).execute({ command: "curl", args: ["-q", "-d", "a", "--json", "b", "https://example.test/data", "--next",
    "-T", "{a,b}.txt", "https://example.test/", "--next", "-F", "outer=(", "-F", "=nested", "-F", "=)", "https://example.test/form"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stdout, "okokokok");
  assert.equal(stderr, "");
  assert.equal(requests[0]!.body, "ab");
  assert.equal(requests[0]!.headers["Content-Type"], "application/json");
  assert.deepEqual(requests.slice(1, 3).map(({ url, body }) => [url, body]), [["https://example.test/a.txt", "a.txt"], ["https://example.test/b.txt", "b.txt"]]);
  assert.ok(requests[3]!.body.includes("Content-Type: multipart/mixed; boundary="));
  assert.ok(requests[3]!.body.includes("\r\n\r\nnested\r\n"));
});
