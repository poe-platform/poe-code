import { afterEach, expect, it, vi } from "vitest";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { compileToolArguments } from "./arguments.js";
import { generateRemoteMcpArtifact, parseRemoteMcpArtifact } from "./artifact.js";
import { createRemoteMcpCommands } from "./commands.js";
import { initRemoteMcpConfiguration, parseRemoteMcpConfiguration } from "./configuration.js";
import { credentialEnvironmentReader } from "./credential-environment.js";
import { importRemoteMcpAuthentication } from "./credential-import.js";

const tool = { name: "echo", inputSchema: { type: "object", properties: { text: { type: "string" } } } };
const parser = compileToolArguments(tool);
const server = { name: "catalog", url: "https://resource.example/mcp", tools: [tool] };
const oauth = initRemoteMcpConfiguration([{ ...server, auth: { type: "oauth", clientMode: "dynamic" } }]).configuration.servers[0]!;
afterEach(() => vi.restoreAllMocks());

it.each(["arguments", "configuration", "artifact", "environment", "import"])("rejects oversized %s without encoding the rejected input", async route => {
  const input = "x".repeat(32);
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  const encodeInto = vi.spyOn(TextEncoder.prototype, "encodeInto");
  if (route === "arguments") expect(() => parser.parse([input], { maxInputBytes: 1 })).toThrow("MCP argument byte limit exceeded");
  if (route === "configuration") expect(() => parseRemoteMcpConfiguration(input, { maxConfigurationBytes: 1 })).toThrow("MCP configuration byte limit exceeded");
  if (route === "artifact") await expect(parseRemoteMcpArtifact(input, { maxArtifactBytes: 1 })).rejects.toThrow("MCP artifact byte limit exceeded");
  if (route === "environment") expect(() => credentialEnvironmentReader({ env: { SYNTHETIC: input }, maxCredentialBytes: 1 })({ env: "SYNTHETIC" })).toThrow("MCP credential environment byte limit exceeded");
  if (route === "import") await expect(importRemoteMcpAuthentication(oauth, input, { maxImportBytes: 1 })).rejects.toThrow("Invalid OAuth credential import payload");
  expect(encode).not.toHaveBeenCalledWith(input);
  expect(encodeInto.mock.calls.some(([value]) => value === input)).toBe(false);
});

it("rejects command arguments before encoding or calling the transport", async () => {
  const fetch = vi.fn();
  const [command] = await createRemoteMcpCommands([server], { maxInputBytes: 1, fetch });
  const input = "x".repeat(32), carrier = createCommandArguments([]).withValues([input]);
  const encode = vi.spyOn(TextEncoder.prototype, "encode");
  const errors: Uint8Array[] = [];
  const context: CommandContext = { command: server.name, args: carrier.args, argumentValues: carrier,
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} },
    stderr: { async write(chunk) { errors.push(chunk.slice()); } }, cwd: "/", env: {}, fs: {} as CommandContext["fs"] };
  expect(await command!.execute(context)).toEqual({ exitCode: 2 });
  expect(Buffer.concat(errors).toString()).toContain("MCP argument byte limit exceeded");
  expect(encode).not.toHaveBeenCalledWith(input);
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["x", "é", "中", "😀", "\ud800", "\udc00", "\ud800x", "\ud800😀", '"\\\n'])('preserves exact UTF-8 boundaries for %j', async text => {
  const args = ["--text", text], argumentBytes = args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0);
  expect(parser.parse(args, { maxInputBytes: argumentBytes })).toEqual({ text });
  expect(() => parser.parse(args, { maxInputBytes: argumentBytes - 1 })).toThrow("byte limit");
  const read = credentialEnvironmentReader({ env: { SYNTHETIC: text }, maxCredentialBytes: Buffer.byteLength(text) });
  expect(read({ env: "SYNTHETIC" })).toBe(text);
  if (Buffer.byteLength(text) > 1) expect(() => credentialEnvironmentReader({ env: { SYNTHETIC: text }, maxCredentialBytes: Buffer.byteLength(text) - 1 })({ env: "SYNTHETIC" })).toThrow("byte limit");

  const configuration = { version: 1, servers: [{ ...server, instructions: text }] };
  const json = JSON.stringify(configuration), bytes = Buffer.byteLength(json);
  expect(parseRemoteMcpConfiguration(json, { maxConfigurationBytes: bytes })).toEqual(configuration);
  expect(() => parseRemoteMcpConfiguration(json, { maxConfigurationBytes: bytes - 1 })).toThrow("byte limit");
  const generated = await generateRemoteMcpArtifact(configuration);
  const artifactBytes = Buffer.byteLength(generated.json);
  await expect(parseRemoteMcpArtifact(generated.json, { maxArtifactBytes: artifactBytes })).resolves.toEqual(generated.artifact);
  await expect(parseRemoteMcpArtifact(generated.json, { maxArtifactBytes: artifactBytes - 1 })).rejects.toThrow("byte limit");
});

it("counts escaped JSON source bytes before decoding", () => {
  const json = '{"version":1,"servers":[{"name":"catalog","url":"https://resource.example/mcp","instructions":"\\u00e9"}]}';
  expect(parseRemoteMcpConfiguration(json, { maxConfigurationBytes: Buffer.byteLength(json) }).servers[0]!.instructions).toBe("é");
  expect(() => parseRemoteMcpConfiguration(json, { maxConfigurationBytes: Buffer.byteLength(json) - 1 })).toThrow("byte limit");
  const args = ["--raw", '{"text":"\\u00e9"}'];
  const bytes = args.reduce((sum, arg) => sum + Buffer.byteLength(arg), 0);
  expect(parser.parse(args, { maxInputBytes: bytes })).toEqual({ text: "é" });
  expect(() => parser.parse(args, { maxInputBytes: bytes - 1 })).toThrow("byte limit");
});

it("counts distinct credential references cumulatively and repeated reads only once", () => {
  const read = credentialEnvironmentReader({ env: { FIRST: "é", SECOND: "😀", THIRD: "x" }, maxCredentialBytes: 6 });
  expect(read({ env: "FIRST" })).toBe("é");
  expect(read({ env: "FIRST" })).toBe("é");
  expect(read({ env: "SECOND" })).toBe("😀");
  expect(read({ env: "MISSING" })).toBeUndefined();
  expect(() => read({ env: "THIRD" })).toThrow("byte limit");
});

it.each([undefined, Infinity])("retains unlimited defaults and malformed-input diagnostics with limit %s", async limit => {
  expect(parser.parse(["--text", "é😀"], { maxInputBytes: limit })).toEqual({ text: "é😀" });
  expect(credentialEnvironmentReader({ env: { SYNTHETIC: "é😀" }, maxCredentialBytes: limit })({ env: "SYNTHETIC" })).toBe("é😀");
  expect(() => parser.parse(["unknown"], { maxInputBytes: limit })).toThrow("Unknown MCP argument");
  expect(() => parseRemoteMcpConfiguration("{", { maxConfigurationBytes: limit })).toThrow(SyntaxError);
  await expect(parseRemoteMcpArtifact("{", { maxArtifactBytes: limit })).rejects.toThrow(SyntaxError);
  await expect(importRemoteMcpAuthentication(oauth, "{", { maxImportBytes: limit })).rejects.toThrow("Invalid OAuth credential import payload");
});

it("admits an import at its exact UTF-8 boundary before discovery", async () => {
  const payload = JSON.stringify({ tokens: { access_token: "synthetic", token_type: "Bearer" }, clientInfo: { client_id: "original", client_name: "é😀" } });
  const discovery = new Error("synthetic discovery boundary"), fetch = vi.fn(async () => { throw discovery; });
  const options = { fetch, binding: { env: {}, oauth: { importSession: vi.fn() } } };
  await expect(importRemoteMcpAuthentication(oauth, payload, { ...options, maxImportBytes: Buffer.byteLength(payload) - 1 })).rejects.toThrow("Invalid OAuth credential import payload");
  expect(fetch).not.toHaveBeenCalled();
  await expect(importRemoteMcpAuthentication(oauth, payload, { ...options, maxImportBytes: Buffer.byteLength(payload) })).rejects.toThrow(discovery.message);
  expect(fetch).toHaveBeenCalled();
});

it("stops inspecting UTF-8 code units once the remaining budget is exceeded", () => {
  const input = "é".repeat(32);
  const read = credentialEnvironmentReader({ env: { SYNTHETIC: input }, maxCredentialBytes: 32 });
  const charCodeAt = vi.spyOn(String.prototype, "charCodeAt");
  expect(() => read({ env: "SYNTHETIC" })).toThrow("byte limit");
  expect(charCodeAt.mock.contexts.filter(value => value === input).length).toBeLessThan(32);
});
