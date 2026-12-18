import { expect, it } from "vitest";
import { createCommandArguments, toByteSource, type CommandContext, type ByteSink } from "safe-bash-contracts";
import type { HttpTransportFetch } from "tiny-mcp-client";
import { createMcpFileSystem, createMcpfsCommand } from "./index.js";
import { fixture } from "./fixture.js";

async function invoke(args: string[], stdin = "", result?: object, sink?: ByteSink) {
  const f = fixture();
  const fetch: HttpTransportFetch = async (url, init) => {
    const response = await f.fetch(url, init);
    if (!response.ok) return response;
    const payload = await response.json();
    if (result && JSON.parse(String(init?.body)).method === "tools/call") payload.result = { resultType: "complete", ...result };
    return Response.json(payload);
  };
  const fs = createMcpFileSystem({ servers: [{ name: "a", url: "https://a/mcp" }], fetch });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const carrier = createCommandArguments(args);
  const context: CommandContext = { command: "mcpfs", args: carrier.args, argumentValues: carrier, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(stdin), stdout: sink ?? { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } };
  try {
    const status = await createMcpfsCommand().execute(context);
    return { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), calls: f.calls };
  } finally { await fs.destroy(); }
}

it.each([["--value", "005930"], ["--value=005930"], ['{"value":"005930"}']])("preserves string parameters in %j", async (...args) => {
  const result = await invoke(["/a/tools/echo", ...args]);
  expect(result).toMatchObject({ stdout: "005930", stderr: "", exitCode: 0 });
  expect(result.calls.filter(call => call.method === "tools/call")).toMatchObject([{ params: { arguments: { value: "005930" } } }]);
});

it.each(["--literal", "--help", "--pretty", "", "text"])("preserves the attached string value %j", async value => {
  const result = await invoke(["/a/tools/echo", `--value=${value}`]);
  expect(result).toMatchObject({ stdout: value, stderr: "", exitCode: 0 });
  expect(result.calls.filter(call => call.method === "tools/call")).toMatchObject([{ params: { arguments: { value } } }]);
});

it("validates tool argument types before invoking the tool", async () => {
  const result = await invoke(["/a/tools/echo", '{"value":42}']);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("value");
  expect(result.calls.some(call => call.method === "tools/call")).toBe(false);
});

it("shows tool help without invoking the tool", async () => {
  const result = await invoke(["/a/tools/echo", "--help"]);
  expect(result).toMatchObject({ stderr: "", exitCode: 0 });
  expect(result.stdout).toContain("--value (required)");
  expect(result.calls.some(call => call.method === "tools/call")).toBe(false);
});

it("formats structured output when pretty is requested", async () => {
  const result = await invoke(["/a/tools/echo", "--pretty", "--value=x"], "", { content: [], structuredContent: { value: "x" } });
  expect(result).toMatchObject({ stdout: '{\n  "value": "x"\n}\n', stderr: "", exitCode: 0 });
});

it("reads explicit stdin and rejects an empty explicit stdin", async () => {
  expect(await invoke(["/a/tools/echo", "-"], '{"value":"stdin"}')).toMatchObject({ stdout: "stdin", stderr: "", exitCode: 0 });
  const empty = await invoke(["/a/tools/echo", "-"]);
  expect(empty.exitCode).toBe(1); expect(empty.calls.some(call => call.method === "tools/call")).toBe(false);
});

it("preserves annotated text content as JSON and tool errors as nonzero status", async () => {
  const content = [{ type: "text", text: "failure", annotations: { audience: ["user"] } }];
  const result = await invoke(["/a/tools/echo", "--value", "x"], "", { content, isError: true });
  expect(result).toMatchObject({ stdout: JSON.stringify(content) + "\n", stderr: "", exitCode: 1 });
});

it("supports explicit compact JSON output", async () => {
  const result = await invoke(["/a/tools/echo", "--pretty=false", "--value", "x"], "", { content: [], structuredContent: { text: "a\nb" } });
  expect(result).toMatchObject({ stdout: '{"text":"a\\nb"}\n', stderr: "", exitCode: 0 });
});

it("preserves explicit null structured output", async () => {
  expect(await invoke(["/a/tools/echo", "--value", "x"], "", { content: [], structuredContent: null })).toMatchObject({ stdout: "null\n", stderr: "", exitCode: 0 });
});

it("preserves output sink failures instead of converting them into tool diagnostics", async () => {
  const failure = new Error("sink closed");
  await expect(invoke(["/a/tools/echo", "--value", "x"], "", undefined, { async write() { throw failure; } })).rejects.toBe(failure);
});

it.each([["--tools", "echo"], ["echo", "--tools"]])("accepts search scopes in either position", async (...args) => {
  expect(await invoke(["/a/search", ...args])).toMatchObject({ stdout: "tools/echo\n", stderr: "", exitCode: 0 });
});

it("inspects metadata without reading contents or invoking tools", async () => {
  const result = await invoke(["inspect", "/a/resources/memo/one/~value"]);
  expect(result.exitCode).toBe(0); expect(result.stdout).toContain("memo://one");
  expect(result.calls.some(call => ["resources/read", "tools/call"].includes(call.method))).toBe(false);
});

it("treats search help after the option terminator as a literal query", async () => {
  const result = await invoke(["/a/search", "--", "--help"]);
  expect(result).toMatchObject({ stdout: "", stderr: "", exitCode: 0 });
  expect(result.calls.some(call => call.method === "tools/list")).toBe(true);
  const help = await invoke(["/a/search", "--help"]);
  expect(help.stdout).toContain("Usage: mcpfs");
  expect(help.calls).toEqual([]);
});
