import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import ts from "typescript";

it.each([
  { platform: "browser", types: [], conditions: ["browser"], source: `
    import type { Tool, Implementation, ResourceContents, SDKTransport } from "tiny-stdio-mcp-server/types";
    const implementation: Implementation = { name: "browser-host", version: "1" };
    const tool: Tool = { name: "test", inputSchema: { type: "object" } };
    let content: ResourceContents | undefined; let transport: SDKTransport | undefined;
    void implementation; void tool; void content; void transport;
  ` },
  { platform: "node", types: ["node"], conditions: [], source: `
    import { PassThrough } from "node:stream";
    import { createServer, type Transport } from "tiny-stdio-mcp-server";
    const transport: Transport = { readable: new PassThrough(), writable: new PassThrough() };
    const server = createServer({ name: "host", version: "1" });
    server.connect(transport);
  ` }
])("types $platform protocol consumers with their host capabilities", ({ types, conditions, source }) => {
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
