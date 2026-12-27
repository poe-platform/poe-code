import type {AwaitExpression, CallExpression, Identifier, SourceSpan, BlockStatement, Module} from "./parser.js";

export function createExecutionRoot(module: Module): BlockStatement {
  return {type: "BlockStatement", nodeId: 0,
    body: module.body.filter(statement => statement.type !== "ImportDeclaration"), span: module.span};
}

export function createEntryPointAwait(argCount: number, span: SourceSpan): AwaitExpression {
  return {
    type: "AwaitExpression",
    nodeId: 0,
    argument: createEntryPointCall(argCount, span),
    span
  };
}

function createEntryPointCall(argCount: number, span: SourceSpan): CallExpression {
  return {
    type: "CallExpression",
    nodeId: 1,
    callee: createIdentifier("__agentScriptEntryPoint", span),
    arguments: Array.from({ length: argCount }, (_value, index) =>
      createIdentifier(createEntryPointArgName(index), span)
    ),
    optional: false,
    span
  };
}

function createIdentifier(name: string, span: SourceSpan): Identifier {
  return {
    type: "Identifier",
    name,
    span
  };
}

export function createEntryPointArgName(index: number): string {
  return `__agentScriptEntryPointArg${index}`;
}
