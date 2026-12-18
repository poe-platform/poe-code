import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { collectBytes, toByteSource } from "safe-bash-contracts";
import { createCurlCommand } from "./curl.js";

// curl 8.10.1 var.c varexpand and tool_getparam.c retain the original operand
// unless an unescaped variable was replaced, including an undefined variable.
for (const [input, expected] of [
  [String.raw`\{{v}}/{{v}}`, "{{v}}/secret"],
  ["{{v}}", "secret"],
  [String.raw`é/\{{v}}/中/{{v}}/fin`, "é/{{v}}/中/secret/fin"],
  [String.raw`{{v}}/\{{v}}`, "secret/{{v}}"],
  [String.raw`\{{v}}`, String.raw`\{{v}}`],
  [String.raw`\{{v}}/\{{v}}`, String.raw`\{{v}}/\{{v}}`],
  [String.raw`\\{{v}}/{{v}}`, String.raw`\{{v}}/secret`],
  [String.raw`\{{v:unsupported}}/{{v}}`, "{{v:unsupported}}/secret"],
  [String.raw`\{{v}}/{{undefined}}`, "{{v}}/"],
  [String.raw`\{{{{v}}`, "{{secret"],
  [String.raw`literal\text`, String.raw`literal\text`],
] as const) test(`curl expansion preserves escaped delimiters in ${JSON.stringify(input)}`, async () => {
  const bodies: Uint8Array[] = [];
  let stderr = "";
  const command = createCurlCommand({ authorize: () => true, transport: async request => {
    bodies.push(await collectBytes(request.body!, { maxBytes: 1024 }));
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
  } });
  const result = await command.execute({ command: "curl",
    args: ["-q", "--variable", "v=secret", "--expand-data", input, "https://example.test/a"],
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  assert.deepEqual(bodies, [new TextEncoder().encode(expected)]);
});

for (const overflow of [false, true]) test(`curl escaped expansion preserves byte admission (overflow=${overflow})`, async () => {
  const value = "s".repeat(80);
  const input = overflow ? String.raw`\{{v}}/{{v}}{{v}}` : String.raw`\{{v}}/{{v}}`;
  let calls = 0, stderr = "";
  const command = createCurlCommand({ limits: { maxBufferBytes: 128 }, authorize: () => true, transport: async request => {
    calls++;
    assert.deepEqual(await collectBytes(request.body!, { maxBytes: 128 }), new TextEncoder().encode(`{{v}}/${value}`));
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
  } });
  const result = await command.execute({ command: "curl",
    args: ["-q", "--variable", "%v", "--expand-data", input, "https://example.test/a"],
    cwd: "/", env: { v: value }, fs: createMemoryFuseFileSystem(), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, overflow ? 2 : 0, stderr);
  assert.equal(calls, overflow ? 0 : 1);
  assert.equal(stderr, overflow ? "curl: (2) Variable expansion exceeds host buffer limit\n" : "");
});
