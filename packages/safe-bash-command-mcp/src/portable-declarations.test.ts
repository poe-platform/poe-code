import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import ts from "typescript";

it.each([
  { platform: "browser", types: [], conditions: ["browser"], source: `
    import { createMcpCommands, type McpLimits, type ConfigurationBindingOptions } from "safe-bash-command-mcp";
    const options: ConfigurationBindingOptions = { env: {} };
    const limits: Partial<McpLimits> = {};
    void createMcpCommands; void options; void limits;
  ` },
  { platform: "node", types: ["node"], conditions: [], source: `
    import { createServer } from "node:http";
    import type { ConfigurationBindingOptions } from "safe-bash-command-mcp";
    const options: ConfigurationBindingOptions = { env: {}, oauth: { browser: { createServer } } };
    void options;
  ` }
])("types the public $platform MCP command API with its host capabilities", ({ types, conditions, source }) => {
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
