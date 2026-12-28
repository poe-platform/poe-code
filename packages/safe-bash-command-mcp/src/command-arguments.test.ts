import { expect, it } from "vitest";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { argumentText } from "./commands.js";
import { callRemoteMcpTool, compileToolArguments, createRemoteMcpCommands } from "./index.js";

const tool = { name: "echo", inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } };
const server = { name: "catalog", url: "https://catalog.invalid/mcp", protocolVersion: "2025-03-26" as const, tools: [tool] };
const leadingValues = ["\uFEFFreport", "\uFEFF\uFEFFreport", "\uFEFF"];

function context(values: (string | Uint8Array)[], stdin = "") {
  const carrier = createCommandArguments([]).withValues(values), errors: Uint8Array[] = [];
  const context: CommandContext = { command: server.name, args: carrier.args, argumentValues: carrier,
    signal: new AbortController().signal, stdin: toByteSource(stdin), stdout: { async write() {} },
    stderr: { async write(chunk) { errors.push(chunk.slice()); } }, cwd: "/", env: {}, fs: {} as CommandContext["fs"] };
  return { context, stderr: () => Buffer.concat(errors).toString() };
}

function remote() {
  const calls: unknown[] = [];
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    if (init?.method !== "POST") return new Response(null, { status: 405 });
    const request = JSON.parse(String(init.body));
    if (request.id === undefined) return new Response(null, { status: 202 });
    if (request.method === "tools/call") calls.push(request.params);
    return Response.json({ jsonrpc: "2.0", id: request.id, result: request.method === "initialize" ? {
      protocolVersion: server.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: server.name, version: "1" }
    } : { content: [] } });
  };
  return { fetch, calls };
}

it.each(leadingValues.flatMap(value => [false, true].map(bytes => ({ value, bytes }))))(
  "preserves separate argument $value (bytes=$bytes) in the outgoing tool call", async ({ value, bytes }) => {
    const f = remote(), [command] = await createRemoteMcpCommands([server], { fetch: f.fetch });
    const run = context(["echo", "--value", bytes ? new TextEncoder().encode(value) : value]);
    expect(await command!.execute(run.context)).toEqual({ exitCode: 0 });
    expect(run.stderr()).toBe("");
    expect(f.calls).toEqual([{ name: "echo", arguments: { value } }]);
  }
);

it.each(leadingValues)("preserves %j through equals, assignment, raw JSON, stdin, parser and SDK", async value => {
  const f = remote(), [command] = await createRemoteMcpCommands([server], { fetch: f.fetch });
  const json = JSON.stringify({ value });
  for (const args of [[`--value=${value}`], [`value=${value}`], ["--raw", json], ["--raw", "-"]]) {
    const run = context(["echo", ...args], json);
    expect(await command!.execute(run.context)).toEqual({ exitCode: 0 });
    expect(run.stderr()).toBe("");
  }
  expect(compileToolArguments(tool).parse(["--value", value])).toEqual({ value });
  await callRemoteMcpTool(server, { name: "echo", arguments: { value } }, { fetch: f.fetch });
  expect(f.calls).toEqual(Array.from({ length: 5 }, () => ({ name: "echo", arguments: { value } })));
});

it.each(leadingValues.flatMap(value => [false, true].map(bytes => ({ value, bytes }))))(
  "counts every UTF-8 byte in $value (bytes=$bytes)", ({ value, bytes }) => {
    const args = ["echo", "--value", value], size = args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0);
    const run = context(bytes ? args.map(arg => new TextEncoder().encode(arg)) : args);
    expect(argumentText(run.context, size)).toEqual(args);
    expect(() => argumentText(run.context, size - 1)).toThrow("MCP argument byte limit exceeded");
  }
);

it.each([new Uint8Array([0xff]), new Uint8Array([0xef, 0xbb, 0xbf, 0xc3])])(
  "rejects malformed UTF-8 %j before contacting the server", async value => {
    const f = remote(), [command] = await createRemoteMcpCommands([server], { fetch: f.fetch });
    const run = context(["echo", "--value", value]);
    expect(await command!.execute(run.context)).toEqual({ exitCode: 2 });
    expect(run.stderr()).toContain("MCP arguments must be valid UTF-8");
    expect(f.calls).toEqual([]);
  }
);
