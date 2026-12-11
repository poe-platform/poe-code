import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import ts from "typescript";

it.each([
  { platform: "browser", types: [], conditions: ["browser"], source: `
    import { HttpTransport, McpClient, StdioTransport, type McpTransport, type StdioSpawn } from "tiny-mcp-client";
    const client = new McpClient({ clientInfo: { name: "host", version: "1" } });
    const http = new HttpTransport({ url: "https://example.com/mcp" });
    declare const process: ReturnType<StdioSpawn>;
    const spawn: StdioSpawn = () => process;
    const stdio: McpTransport = new StdioTransport({ command: "host-owned", spawn });
    client.connect(http); client.connect(stdio);
    // @ts-expect-error Browser runtime has no in-memory native test helper.
    import { createTestPair } from "tiny-mcp-client";
    void createTestPair;
  ` },
  { platform: "node", types: ["node"], conditions: [], source: `
    import { spawn } from "node:child_process";
    import { StdioTransport, type StdioSpawn, createInMemoryTransportPair } from "tiny-mcp-client";
    const host: StdioSpawn = (command, args, options) => spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
    const transport = new StdioTransport({ command: "node", spawn: host });
    transport.readable.read(); transport.writable.cork();
    const pair = createInMemoryTransportPair(); pair.serverTransport.readable.pause();
  ` }
])("types public $platform transports with their host capabilities", ({ types, conditions, source }) => {
  const filename = fileURLToPath(new URL("../portable-consumer.mts", import.meta.url));
  const options = { strict: true, exactOptionalPropertyTypes: true, noEmit: true, types,
    skipDefaultLibCheck: true, customConditions: conditions, module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ES2022 };
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  const exists = host.fileExists;
  host.readFile = name => name === filename ? source : read(name);
  host.fileExists = name => name === filename || exists(name);
  host.getSourceFile = (name, languageVersion) => {
    const contents = host.readFile(name);
    return contents === undefined ? undefined : ts.createSourceFile(name, contents, languageVersion);
  };
  expect(ts.getPreEmitDiagnostics(ts.createProgram([filename], options, host)).map(diagnostic =>
    `${diagnostic.file?.fileName ?? "compiler"}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`
  )).toEqual([]);
});
