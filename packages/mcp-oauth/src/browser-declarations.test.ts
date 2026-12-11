import { expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import ts from "typescript";

it.each([
  {
    platform: "browser", types: [], conditions: ["browser"], source: `
      import { createOAuthClientProvider, type OAuthClientProvider, type OAuthClientProviderOptions } from "mcp-oauth";
      const provider: OAuthClientProvider = { handleUnauthorized: async () => ({ action: "fail" }) };
      const options: OAuthClientProviderOptions = { provider };
      const selected: OAuthClientProvider = createOAuthClientProvider(options);
      // @ts-expect-error Desktop persistence is unavailable to browser hosts.
      const desktop: OAuthClientProviderOptions = { client: { mode: "static", clientId: "test" }, browser: {} };
      void selected; void desktop;
    `
  },
  {
    platform: "node", types: ["node"], conditions: [], source: `
      import { createServer } from "node:http";
      import { createOAuthClientProvider, type DefaultOAuthClientProviderOptions, type OAuthClientProviderOptions } from "mcp-oauth";
      const options: DefaultOAuthClientProviderOptions = { client: { mode: "static", clientId: "test" }, browser: { createServer } };
      const input: OAuthClientProviderOptions = options;
      createOAuthClientProvider(input);
    `
  }
])("types the public $platform OAuth API with its host capabilities", ({ types, conditions, source }) => {
  const filename = fileURLToPath(new URL("../browser-consumer.mts", import.meta.url));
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
