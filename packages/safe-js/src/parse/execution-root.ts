import type {BlockStatement, Module} from "./parser.js";

export function createExecutionRoot(module: Module): BlockStatement {
  return {type: "BlockStatement", nodeId: 0,
    body: module.body.filter(statement => statement.type !== "ImportDeclaration"), span: module.span};
}
