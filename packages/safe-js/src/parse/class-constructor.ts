import type {CallExpression, ClassNode, FunctionExpression} from "./parser.js";
import {dynamicNodeSources} from "./function-source.js";

const implicitConstructors = new WeakMap<ClassNode, FunctionExpression>();
export const implicitConstructorCalls = new WeakSet<CallExpression>();

export function classConstructorNode(node: ClassNode): FunctionExpression | undefined {
  const explicit = node.body.body.find(element => element.type === "MethodDefinition" && element.kind === "constructor");
  if (explicit?.type === "MethodDefinition") return explicit.value;
  if (node.superClass === undefined) return undefined;
  let constructor = implicitConstructors.get(node);
  if (constructor === undefined) {
    // Reuse the class/body identities without renumbering the source AST.
    // The implicit super call forwards the argument list without iteration.
    const call: CallExpression = {type: "CallExpression", nodeId: node.body.nodeId, span: node.span,
      callee: {type: "Super", span: node.span}, arguments: [], optional: false};
    implicitConstructorCalls.add(call);
    constructor = {type: "FunctionExpression", nodeId: node.nodeId, span: node.span,
      async: false, generator: false, method: true, params: [],
      body: {type: "BlockStatement", span: node.span,
        body: [{type: "ExpressionStatement", span: node.span, expression: call}]}};
    implicitConstructors.set(node, constructor);
    const source = dynamicNodeSources.get(node);
    if (source !== undefined) dynamicNodeSources.set(constructor, source);
  }
  return constructor;
}
