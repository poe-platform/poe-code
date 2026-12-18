import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createGhCommand, type GhHttpRequest, type GhHttpResponse } from "./index.js";

const encoder = new TextEncoder();
const limitDiagnostic = "gh: gh output byte limit exceeded\n";

function harness(maxOutputBytes: number, reply: (request: GhHttpRequest) => GhHttpResponse) {
  let requests = 0;
  let stdout = "";
  let stderr = "";
  const command = createGhCommand({ limits: { maxOutputBytes }, http: async request => {
    requests++;
    return reply(request);
  } });
  return async (args: string[]) => {
    const result = await command.execute({ command: "gh", args, cwd: "/", env: {},
      fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr, requests };
  };
}

test("oversized HTTP errors and remote exceptions use only the fixed diagnostic", async t => {
  const payload = "oversized response body ".repeat(1024);
  const response = { status: 400, headers: {}, body: encoder.encode(payload) };
  const encode = t.mock.method(TextEncoder.prototype, "encode");
  for (const args of [["api", "probe"], ["repo", "view", "owner/repo"]]) {
    const result = await harness(4, () => response)(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(encoder.encode(result.stderr).length, encoder.encode(limitDiagnostic).length);
    assert.equal(result.stderr, limitDiagnostic);
    assert.equal(result.requests, 1);
  }
  assert.equal(encode.mock.calls.some(call => call.arguments[0]?.includes(payload)), false,
    "oversized errors must be rejected before allocating an encoded copy");
});

test("error admission counts UTF-8 bytes, including replacement characters", async () => {
  for (const body of ["é", "界", "😀", "\ud800", "\udc00"]) {
    const expected = `gh: HTTP 400: ${body}\n`;
    const bytes = encoder.encode(expected).length;
    for (const limit of [bytes - 1, bytes]) {
      const result = await harness(limit, () => ({ status: 400, headers: {}, body: encoder.encode(body) }))(["repo", "view", "owner/repo"]);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, limit === bytes ? new TextDecoder().decode(encoder.encode(expected)) : limitDiagnostic);
      assert.equal(result.requests, 1);
    }
  }
});

test("stdout and HTTP errors share the budget, including zero or one byte remaining", async () => {
  const output = '"é"';
  const error = "gh: HTTP 400: bad\n";
  const totalBytes = encoder.encode(output + error).length;
  for (const limit of [totalBytes, totalBytes - 1, encoder.encode(output).length + 1, encoder.encode(output).length]) {
    let page = 0;
    const result = await harness(limit, () => ++page === 1
      ? { status: 200, headers: { link: '<https://api.github.com/probe?page=2>; rel="next"' }, body: encoder.encode(output) }
      : { status: 400, headers: { link: '<https://api.github.com/probe?page=3>; rel="next"' }, body: encoder.encode("bad") }
    )(["api", "probe", "--paginate"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, output);
    assert.equal(result.stderr, limit === totalBytes ? error : limitDiagnostic);
    assert.equal(result.requests, 2);
    assert.ok(encoder.encode(result.stdout + result.stderr).length <= limit + encoder.encode(limitDiagnostic).length);
  }
});
