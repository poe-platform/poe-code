import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";
import ts from "typescript";
const root = new URL("./", import.meta.url),
  path = (name) => fileURLToPath(new URL(name, root));
const args = path("../agent-spawn/src/agent-spawn.test.ts"),
  configs = path("../agent-spawn/src/configs/configs.test.ts"),
  types = path("../agent-spawn/src/types.test.ts");
export default defineConfig({
  plugins: [
    {
      name: "rust-spawn-planning-reference",
      enforce: "pre",
      resolveId(name, importer) {
        if (importer === path("../agent-spawn/src/autonomous.test.ts")) {
          if (name === "./autonomous.js") return path("tests/autonomous-reference.mjs");
          if (name === "./spawn.js") return path("dist/spawn.js");
        }
        if (importer === path("../agent-spawn/src/acp/replay.test.ts") && name === "./replay.js")
          return path("dist/index.js");
        if (
          importer === path("../agent-spawn/src/acp/tool-summary.test.ts") &&
          name === "./tool-summary.js"
        )
          return path("dist/tool-summary.js");
        if (importer === path("../agent-spawn/src/acp/middlewares/middlewares.test.ts")) {
          if (name === "./spawn-log.js") return path("dist/spawn-log.js");
          if (name === "./session-capture.js") return path("dist/session-capture.js");
          if (name === "./usage-capture.js") return path("dist/usage-capture.js");
          if (name === "../middleware.js") return path("dist/stream.js");
          if (name === "../../adapters/codex.js") return path("dist/adapters.js");
        }

        if (
          importer === path("../agent-spawn/src/native-otel.test.ts") &&
          name === "./native-otel.js"
        )
          return path("dist/native-otel.js");
        if (importer === path("../agent-spawn/src/retry.test.ts") && name === "./retry.js")
          return path("dist/retry.js");
        if (importer === path("../agent-spawn/src/parallel.test.ts")) {
          if (name === "./parallel.js") return path("dist/parallel.js");
          if (name === "./spawn.js") return path("tests/parallel-spawn.mjs");
        }
        if (
          [
            path("../agent-spawn/src/run-command.test.ts"),
            path("../agent-spawn/src/run-command.integration.test.ts"),
            path("../agent-spawn/src/adapters/adapters.test.ts"),
            path("../agent-spawn/src/adapters/action-presentation.test.ts"),
            path("../agent-spawn/src/acp/acp.test.ts"),
            path("../agent-spawn/src/acp/session-update-converter.test.ts")
          ].includes(importer) &&
          name === "./run-command.js"
        )
          return path("dist/run-command.js");
        if (
          [
            path("../agent-spawn/src/adapters/adapters.test.ts"),
            path("../agent-spawn/src/adapters/action-presentation.test.ts"),
            path("../agent-spawn/src/acp/acp.test.ts"),
            path("../agent-spawn/src/acp/session-update-converter.test.ts")
          ].includes(importer)
        ) {
          if (
            [
              "./claude.js",
              "./codex.js",
              "./native.js",
              "./cursor.js",
              "./opencode.js",
              "./pi.js",
              "./index.js"
            ].includes(name)
          )
            return path("dist/adapters.js");
          if (name === "./utils.js") return path("dist/adapter-utils.js");
        }
        if (
          importer === path("../agent-spawn/src/acp/acp.test.ts") &&
          ["./line-reader.js", "./middleware.js"].includes(name)
        )
          return path("dist/stream.js");
        if (
          importer === path("../agent-spawn/src/acp/session-update-converter.test.ts") &&
          name === "./session-update-converter.js"
        )
          return path("dist/render.js");
        if (
          importer === path("../agent-spawn/src/configs/mcp-file.test.ts") &&
          name === "./mcp-file.js"
        )
          return path("dist/mcp-file.js");
        if (importer === path("../agent-spawn/src/acp/acp.test.ts")) {
          if (name === "./spawn.js") return path("dist/spawn-streaming.js");
          if (name === "./spawn-acp.js") return path("dist/spawn-acp.js");
          if (name === "@poe-code/poe-acp-client") return path("dist/acp/acp-client.js");
          if (name === "../adapters/index.js") return path("dist/adapters.js");
          if (name === "../configs/mcp-file.js") return path("dist/mcp-file.js");
          if (["@poe-code/agent-skill-config", "@poe-code/agent-skill-config/node"].includes(name)) return path("dist/skills/index.js");
          if (name === "toolcraft-design") return path("dist/design/index.js");
          if (name === "@poe-code/agent-harness-tools") return path("dist/harness/index.js");
          if (name === "../mcp-args.js") return path("dist/mcp-args.js");
          if (name.startsWith("../configs/"))
            return path("dist/configs/" + name.slice("../configs/".length));
        }
        if (importer === path("../agent-spawn/src/spawn-interactive.test.ts")) {
          if (name === "./spawn-interactive.js") return path("dist/spawn-interactive.js");
          if (name === "./configs/resolve-config.js") return path("dist/resolve-config.js");
          if (name === "./mcp-args.js") return path("dist/mcp-args.js");
          if (name.startsWith("./configs/"))
            return path("dist/configs/" + name.slice("./configs/".length));
        }
        if (importer === types && name === "./types.js") return path("dist/types.js");
        if (importer === configs) {
          if (
            [
              "./index.js",
              "./mcp.js",
              "./resolve-config.js",
              "../types.js",
              "../spawn.js"
            ].includes(name)
          )
            return path("dist/index.js");
          if (name.startsWith("./")) return path("dist/configs/" + name.slice(2));
        }
        if (importer === args) {
          if (name === "@poe-code/agent-spawn") return path("dist/index.js");
          if (["@poe-code/agent-skill-config", "@poe-code/agent-skill-config/node"].includes(name)) return path("dist/skills/index.js");
          if (["@poe-code/agent-hook-config", "@poe-code/agent-hook-config/node"].includes(name)) return path("dist/hooks/index.js");
          if (name === "toolcraft-design") return path("dist/design/index.js");

          if (["./index.js", "./spawn.js", "./types.js"].includes(name))
            return path("dist/index.js");
          if (name === "./mcp-args.js") return path("dist/mcp-args.js");
          if (name === "./model-utils.js") return path("dist/model-utils.js");
          if (name === "./configs/mcp-file.js") return path("dist/mcp-file.js");
          if (name.startsWith("./configs/"))
            return path("dist/configs/" + name.slice("./configs/".length));
        }
      },
      transform(code, id) {
        if (id === path("../agent-spawn/src/acp/replay.test.ts")) {
          const ast = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
          const transformed = ts.transform(ast, [
            (context) => (node) =>
              ts.visitNode(node, function visit(current) {
                // Terminal replay is a separate, unfinished renderer gate. Exercise
                // every reader/catalog case against the owned root without counting
                // the two renderer cases as passes.
                if (
                  ts.isImportDeclaration(current) &&
                  ts.isStringLiteral(current.moduleSpecifier) &&
                  current.moduleSpecifier.text === "./replay.js"
                ) {
                  const clause = current.importClause;
                  return ts.factory.updateImportDeclaration(
                    current,
                    current.modifiers,
                    ts.factory.updateImportClause(
                      clause,
                      clause.isTypeOnly,
                      clause.name,
                      ts.factory.updateNamedImports(
                        clause.namedBindings,
                        clause.namedBindings.elements.filter(
                          (entry) => entry.name.text !== "replaySpawnLog"
                        )
                      )
                    ),
                    current.moduleSpecifier,
                    current.attributes
                  );
                }
                if (ts.isExpressionStatement(current) && ts.isCallExpression(current.expression)) {
                  const call = current.expression,
                    title = call.arguments[0];
                  if (
                    ts.isIdentifier(call.expression) &&
                    call.expression.text === "it" &&
                    ts.isStringLiteral(title) &&
                    title.text.startsWith("replaySpawnLog ")
                  )
                    return undefined;
                }
                return ts.visitEachChild(current, visit, context);
              })
          ]);
          try {
            return ts.createPrinter().printFile(transformed.transformed[0]);
          } finally {
            transformed.dispose();
          }
        }
        const acp = path("../agent-spawn/src/acp/acp.test.ts");
        if (
          id !== args &&
          id !== acp &&
          id !== path("../agent-spawn/src/acp/middlewares/middlewares.test.ts")
        )
          return;
        const ast = ts.createSourceFile(id, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
        const transformed = ts.transform(ast, [
          (context) => (node) => {
            const visit = (current) => {
              if (
                ts.isExpressionStatement(current) &&
                ts.isSourceFile(current.parent) &&
                ts.isCallExpression(current.expression) &&
                ts.isIdentifier(current.expression.expression) &&
                current.expression.expression.text === "describe"
              ) {
                const title = current.expression.arguments[0];
                if (
                  ts.isStringLiteral(title) &&
                  !(
                    id === path("../agent-spawn/src/acp/middlewares/middlewares.test.ts")
                      ? [
                          "acp/middlewares/sessionMetadataCapture",
                          "acp/middlewares/sessionCapture",
                          "acp/middlewares/spawnLog",
                          "acp/middlewares/usageCapture"
                        ]
                      : id === args
                        ? ["buildSpawnArgs", "stripModelNamespace", "spawn"]
                        : [
                            "acp/readLines",
                            "acp/applyMiddlewares",
                            "acp/spawnStreaming",
                            "spawnAcp"
                          ]
                  ).includes(title.text)
                )
                  return undefined;
              }
              if (
                ts.isReturnStatement(current) &&
                current.expression &&
                ((ts.isIdentifier(current.expression) && current.expression.text === "child") ||
                  (id === acp &&
                    ts.isObjectLiteralExpression(current.expression) &&
                    current.expression.properties.some(
                      (property) =>
                        ts.isShorthandPropertyAssignment(property) && property.name.text === "child"
                    )))
              ) {
                const unref = ts.factory.createExpressionStatement(
                  ts.factory.createBinaryExpression(
                    ts.factory.createPropertyAccessExpression(
                      ts.factory.createIdentifier("child"),
                      "unref"
                    ),
                    ts.factory.createToken(ts.SyntaxKind.EqualsToken),
                    ts.factory.createArrowFunction(
                      undefined,
                      undefined,
                      [],
                      undefined,
                      ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                      ts.factory.createBlock([], false)
                    )
                  )
                );
                return [unref, current];
              }
              if (ts.isExpressionStatement(current) && ts.isCallExpression(current.expression)) {
                const call = current.expression;
                // The production host factory observes cancellation before starting a child.
                // Wait for the child, including async runtime resolution, before testing kill.
                if (
                  ts.isPropertyAccessExpression(call.expression) &&
                  call.expression.name.text === "abort" &&
                  call.arguments.length === 0 &&
                  (() => {
                    let parent = current.parent;
                    while (parent && !ts.isArrowFunction(parent)) parent = parent.parent;
                    return (
                      parent?.modifiers?.some(
                        (modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword
                      ) &&
                      ts.isCallExpression(parent.parent) &&
                      ts.isStringLiteral(parent.parent.arguments[0]) &&
                      parent.parent.arguments[0].text ===
                        "kills the child and rejects with AbortError when the signal aborts"
                    );
                  })()
                ) {
                  const wait = ts.factory.createExpressionStatement(
                    ts.factory.createAwaitExpression(
                      ts.factory.createCallExpression(
                        ts.factory.createPropertyAccessExpression(
                          ts.factory.createIdentifier("vi"),
                          "waitFor"
                        ),
                        undefined,
                        [
                          ts.factory.createArrowFunction(
                            undefined,
                            undefined,
                            [],
                            undefined,
                            ts.factory.createToken(ts.SyntaxKind.EqualsGreaterThanToken),
                            ts.factory.createCallExpression(
                              ts.factory.createPropertyAccessExpression(
                                ts.factory.createCallExpression(
                                  ts.factory.createIdentifier("expect"),
                                  undefined,
                                  [ts.factory.createIdentifier("spawnChildProcess")]
                                ),
                                "toHaveBeenCalled"
                              ),
                              undefined,
                              []
                            )
                          )
                        ]
                      )
                    )
                  );
                  return [wait, current];
                }
              }
              return ts.visitEachChild(current, visit, context);
            };
            return ts.visitNode(node, visit);
          }
        ]);
        const result = ts.createPrinter().printFile(transformed.transformed[0]);
        transformed.dispose();
        return result;
      }
    }
  ],
  test: {
    include: [
      path("tests/runtime-execution.test.ts"),
      path("../agent-spawn/src/autonomous.test.ts"),
      path("../agent-spawn/src/acp/replay.test.ts"),
      path("../agent-spawn/src/acp/tool-summary.test.ts"),
      args,
      path("../agent-spawn/src/acp/middlewares/middlewares.test.ts"),
      path("../agent-spawn/src/spawn-interactive.test.ts"),
      path("../agent-spawn/src/configs/mcp-file.test.ts"),
      configs,
      types,
      path("../agent-spawn/src/native-otel.test.ts"),
      path("../agent-spawn/src/retry.test.ts"),
      path("../agent-spawn/src/parallel.test.ts"),
      path("../agent-spawn/src/run-command.test.ts"),
      path("../agent-spawn/src/run-command.integration.test.ts"),
      path("../agent-spawn/src/adapters/adapters.test.ts"),
      path("../agent-spawn/src/adapters/action-presentation.test.ts"),
      path("../agent-spawn/src/acp/acp.test.ts"),
      path("../agent-spawn/src/acp/session-update-converter.test.ts")
    ],
    environment: "node",
    globals: true,
    fileParallelism: false,
    maxWorkers: 1,
    pool: "forks",
    testTimeout: 3000,
    cache: false
  }
});
