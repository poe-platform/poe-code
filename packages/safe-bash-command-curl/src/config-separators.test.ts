import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createCurlCommand } from "./index.js";

// Recorded curl 8.10.1 config separators (src/tool_parsecfg.c).
for (const [line, agent] of [
  ["user-agent agent", "agent"],
  ["user-agent = agent", "agent"],
  ["user-agent:agent", "agent"],
  ["user-agent==agent", "agent"],
  ["user-agent = : = agent", "agent"],
  ["user-agent\t=\v:\f=\ragent", "agent"],
  ['user-agent = : = "=agent"', "=agent"],
  ['user-agent "=agent"', "=agent"],
  ["--user-agent =agent", "=agent"],
  ["--user-agent :agent", ":agent"],
  ["--user-agent==agent", "=agent"],
  ["-A =agent", "=agent"],
  ["-A:agent", ":agent"],
] as const) test(`curl config separators: ${JSON.stringify(line)}`, async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/config", new TextEncoder().encode(`${line}\n`));
  const requests: string[][] = [];
  const command = createCurlCommand({ authorize: () => true, transport: async request => {
    requests.push(request.headers.filter(([name]) => name.toLowerCase() === "user-agent").map(([, value]) => value));
    return { status: 200, statusText: "OK", headers: [], body: toByteSource(""), async dispose() {} };
  } });
  const argumentValues = createCommandArguments(["-K", "/config", "https://example.test/a"]);
  let stderr = "";
  const result = await command.execute({
    command: "curl", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(requests, [[agent]]);
});
