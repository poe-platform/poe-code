import type {
  ArrowFunctionExpression,
  ArrayPattern,
  AssignmentPattern,
  Identifier,
  MemberExpression,
  ObjectPattern,
  ParseResult,
  RestElement,
  VariableDeclaration
} from "./parser.js";

type BindingPattern =
  | Identifier
  | ArrayPattern
  | ObjectPattern
  | AssignmentPattern
  | RestElement
  | MemberExpression;

export function getFunctionLength(params: ArrowFunctionExpression["params"]): number {
  const firstOptional = params.findIndex(
    (param) => param.type === "AssignmentPattern" || param.type === "RestElement"
  );
  return firstOptional === -1 ? params.length : firstOptional;
}

export function* boundIdentifiers(pattern: BindingPattern): Iterable<Identifier> {
  switch (pattern.type) {
    case "Identifier":
      yield pattern;
      return;
    case "AssignmentPattern":
      yield* boundIdentifiers(pattern.left);
      return;
    case "RestElement":
      yield* boundIdentifiers(pattern.argument);
      return;
    case "ArrayPattern":
      for (const element of pattern.elements) {
        if (element !== null) yield* boundIdentifiers(element);
      }
      return;
    case "ObjectPattern":
      for (const property of pattern.properties) {
        yield* boundIdentifiers(property.type === "RestElement" ? property : property.value);
      }
      return;
    case "MemberExpression":
      return;
  }
}

export function containsParameterExpression(pattern: BindingPattern): boolean {
  switch (pattern.type) {
    case "AssignmentPattern":
    case "MemberExpression":
      return true;
    case "RestElement":
      return containsParameterExpression(pattern.argument);
    case "ArrayPattern":
      return pattern.elements.some(
        (element) => element !== null && containsParameterExpression(element)
      );
    case "ObjectPattern":
      return pattern.properties.some((property) =>
        property.type === "RestElement"
          ? containsParameterExpression(property.argument)
          : property.computed || containsParameterExpression(property.value)
      );
    case "Identifier":
      return false;
  }
}

export function* hoistedVarDeclarations(
  nodes: readonly ParseResult[]
): Iterable<VariableDeclaration> {
  const pending = [...nodes].reverse();
  while (pending.length > 0) {
    const node = pending.pop()!;
    switch (node.type) {
      case "VariableDeclaration":
        if (node.kind === "var") yield node;
        break;
      case "BlockStatement":
        for (let index = node.body.length - 1; index >= 0; index--) pending.push(node.body[index]);
        break;
      case "IfStatement":
        if (node.alternate !== undefined) pending.push(node.alternate);
        pending.push(node.consequent);
        break;
      case "ForStatement":
        pending.push(node.body);
        if (node.init?.type === "VariableDeclaration") pending.push(node.init);
        break;
      case "ForInStatement":
      case "ForOfStatement":
        pending.push(node.body);
        if (node.left.type === "VariableDeclaration") pending.push(node.left);
        break;
      case "WhileStatement":
      case "WithStatement":
      case "DoWhileStatement":
        pending.push(node.body);
        break;
      case "TryStatement":
        if (node.finalizer !== undefined) pending.push(node.finalizer);
        if (node.handler !== undefined) pending.push(node.handler.body);
        pending.push(node.block);
        break;
      case "SwitchStatement":
        for (let index = node.cases.length - 1; index >= 0; index--) {
          const consequent = node.cases[index].consequent;
          for (let child = consequent.length - 1; child >= 0; child--) pending.push(consequent[child]);
        }
        break;
      case "ExportNamedDeclaration":
        pending.push(node.declaration);
        break;
    }
  }
}
