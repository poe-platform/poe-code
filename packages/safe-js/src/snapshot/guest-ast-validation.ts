import {validateRegexParser} from "./guest-heap-validation.js";
import {reflectionPaths} from "../interp/reflection-frame.js";
import {iteratorHelperPaths, type IteratorHelperOperation} from "../interp/iterator-helper-frame.js";
import {nativeStringPaths, type NativeStringMethod} from "../interp/native-string-frame.js";
import {classConstructorNode} from "../parse/class-constructor.js";
import {dynamicNodeSources} from "../parse/function-source.js";
import {createEntryPointAwait} from "../parse/execution-root.js";
export function isConstructibleGuestFunction(origin: Record<string, unknown>, record: Record<string, unknown>): boolean {
  return origin.type !== "ArrowFunctionExpression" && !origin.generator &&
    !(origin.type === "FunctionExpression" && origin.method === true) && !origin.async &&
    !(record.environment as Record<string, unknown> | undefined)?.classInitializer;
}

function assignmentReference(value: unknown): {privateName?: string; superReceiver?: boolean} {
  if (value === null || typeof value !== "object") return {};
  let node = value as Record<string, unknown>;
  while (node.type === "AssignmentPattern" || node.type === "RestElement")
    node = (node.type === "AssignmentPattern" ? node.left : node.argument) as Record<string, unknown>;
  if (node.type !== "MemberExpression") return {};
  const property = node.property as Record<string, unknown>;
  return {privateName: property.type === "PrivateIdentifier" ? String(property.name) : undefined,
    superReceiver: (node.object as Record<string, unknown>).type === "Super"};
}

function asyncResourceDeclaration(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const node = value as Record<string, unknown>;
  return node.type === "VariableDeclaration" && node.disposal === "async";
}

// Schema validation precedes this source-ownership check in both restore paths.
export function validateGuestFunctionAst(record: Record<string, unknown>, origin: unknown, heap: Record<string, unknown>, resolveOrigin: (record: Record<string, unknown>) => unknown): void {
  if (record.kind === "guest-class") {
    if (origin === null || typeof origin !== "object" || !["ClassDeclaration", "ClassExpression"].includes(String((origin as Record<string, unknown>).type)))
      throw new TypeError("Unknown class AST identity");
    const node = origin as import("../parse.js").ClassNode;
    const expected = node.body.body.flatMap((element,index) => element.type === "PropertyDefinition" && !element.static ? [{element,index}] : []);
    const fields = record.fields as Array<{index:number;key:unknown;privateName?:unknown}>;
    if (fields.length !== expected.length) throw new TypeError("Invalid class field count.");
    expected.forEach(({element,index}, position) => {
      const field = fields[position];
      if (field.index !== index) throw new TypeError("Invalid class field AST identity.");
      if ((element.key.type === "PrivateIdentifier") !== (field.privateName !== undefined)) throw new TypeError("Invalid private field identity.");
      if (!element.computed) {
        const key = element.key.type === "PrivateIdentifier" ? `#${element.key.name}` : element.key.type === "Identifier" ? element.key.name : String((element.key as {value:string|number}).value);
        if (field.key !== key) throw new TypeError("Invalid class field key.");
      }
    });
    return;
  }
  if (record.kind === "guest-generator" && record.syncFrame !== undefined && origin !== null && typeof origin === "object" &&
      ["ClassDeclaration", "ClassExpression"].includes(String((origin as {type: string}).type))) {
    origin = classConstructorNode(origin as import("../parse.js").ClassNode);
    if (origin === undefined || (origin as {nodeId: number}).nodeId !== record.astNodeId)
      throw new TypeError("Invalid implicit constructor AST identity.");
  }
  if (origin === null || typeof origin !== "object" ||
      (record.executionRoot === undefined && !["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(String((origin as Record<string, unknown>).type))))
    throw new TypeError("Unknown guest function AST identity");
  if (record.kind !== "guest-generator") return;
  if (record.syncFrame !== undefined && record.executionRoot !== undefined) {
    const compiled = dynamicNodeSources.get(origin);
    if (compiled?.kind !== "eval" || (record.executionRoot as {strict: boolean}).strict !== compiled.strict)
      throw new TypeError("Invalid eval frame source or strictness.");
  }
  const entryPointArgs = (record.executionRoot as {entryPointArgs?: number} | undefined)?.entryPointArgs;
  const functionNode = entryPointArgs === undefined ? origin as Record<string, unknown>
    : createEntryPointAwait(entryPointArgs, (origin as import("../parse.js").ParseResult).span) as unknown as Record<string, unknown>;
  const checkpoint = record.checkpoint === true || (record.executionRoot as {checkpoint?: true} | undefined)?.checkpoint === true;
  const representedAsync = record.asyncFunction === true || (record.async === true && record.driver !== undefined);
  const suspendedScope = heap?.[String((record.suspendedScope as {id?: number} | undefined)?.id)] as {resourceState?: {id: number}} | undefined;
  const resources = heap?.[String(suspendedScope?.resourceState?.id)] as {entries?: {cleanup?: {id: number}; awaitFrame?: {id: number}}} | undefined;
  const cleanup = heap?.[String(resources?.entries?.cleanup?.id)] as {frame?: {id: number}} | undefined;
  const cleanupFrame = heap?.[String(cleanup?.frame?.id)] as {operation?: string} | undefined;
  const disposing = (checkpoint || record.syncFrame !== undefined) && (cleanupFrame?.operation === "Scope.dispose" || resources?.entries?.awaitFrame !== undefined);

  if (record.executionRoot === undefined && (record.syncFrame !== undefined
      ? (functionNode.generator === true
        ? record.asyncFunction !== undefined || (record.syncFrame as {callee?: unknown}).callee === undefined
        : (functionNode.async === true) !== (record.asyncFunction === true) || (record.syncFrame as {callee?: unknown}).callee !== undefined) || record.async !== false
      : record.asyncFunction === true
      ? functionNode.async !== true || functionNode.generator === true || record.async !== false
      : functionNode.generator !== true || (functionNode.async === true) !== record.async))
    throw new TypeError("Invalid generator AST identity");

  const fieldCalls = Object.entries((record.expressionStates ?? {}) as Record<string, {fieldYield?: number}>).filter(([, expression]) => expression.fieldYield !== undefined);
  if (fieldCalls.length > 1 || fieldCalls.length === 1 && Number(fieldCalls[0]![0]) !== record.yieldNodeId)
    throw new TypeError("Invalid field initialization owner.");
  if (fieldCalls.length === 1) record = {...record, yieldNodeId: fieldCalls[0]![1].fieldYield};
  const parameters = (record.syncFrame as {parameters?: {index: number; rest?: unknown; initialize?: true}} | undefined)?.parameters;
  if (record.returnResolution !== undefined) {
    if (parameters !== undefined || record.yieldNodeId !== (functionNode.body as {nodeId: number}).nodeId ||
        (record.suspendedScope as {id: number}).id !== (record.scope as {id: number}).id ||
        [record.blockScopes, record.finallyCompletions, record.statementCompletions, record.expressionStates].some(value =>
          value !== undefined && (value === null || typeof value !== "object" || Object.keys(value).length !== 0)))
      throw new TypeError("Invalid async return boundary.");
    return;
  }
  if (parameters !== undefined && !parameters.initialize && (!Array.isArray(functionNode.params) || parameters.index >= functionNode.params.length))
    throw new TypeError("Invalid function parameter continuation.");

  if (parameters !== undefined && !parameters.initialize && (((functionNode.params as Array<{type: string}>)[parameters.index].type === "RestElement") !== (parameters.rest !== undefined)))
    throw new TypeError("Invalid rest parameter continuation.");

  const constructionRef = (record.environment as {construction?: {id: number}} | undefined)?.construction;
  const construction = constructionRef === undefined ? undefined : heap[String(constructionRef.id)] as {constructor: {id: number}; fields?: {index: number; scope: {id: number}}};
  const constructionClass = construction === undefined ? undefined : resolveOrigin(heap[String(construction.constructor.id)] as Record<string, unknown>) as import("../parse.js").ClassNode;
  const field = construction?.fields === undefined ? undefined : constructionClass?.body.body.filter(element => element.type === "PropertyDefinition" && !element.static)[construction.fields.index];
  if (parameters?.initialize && (field?.type !== "PropertyDefinition" || constructionClass?.superClass !== undefined))
    throw new TypeError("Invalid base field continuation.");
  if (fieldCalls.length > 0 && (parameters?.initialize || field?.type !== "PropertyDefinition" || constructionClass?.superClass === undefined))
    throw new TypeError("Invalid derived field continuation.");
  const classEnclosingScope = parameters?.initialize || fieldCalls.length > 0 ? construction!.fields!.scope : record.scope;
  let yieldBlocks: ReadonlySet<number> | undefined;
  let yieldFinalizers: ReadonlySet<number> | undefined;
  type ExpressionPosition = {kind: "regex-literal"; raw: string} | {kind: "bigint-literal"; length: number} | {kind: "field"} | {kind: "await"; operation: "Promise.resolve"; phase: "await" | "yield" | "return" | "resume-return"} | {kind: "binding"; operation: "Reflect.has" | "Reflect.get" | "Reflect.deleteProperty"} | { kind: "unary"; conversion: true } | { kind: "dynamic-import" } | { kind: "binary"; operation?: "Reflect.has" | "instanceof"; conversion?: true } | { kind: "pattern-source" } | { kind: "identifier-assignment"; conversion?: true; operation?: "Reflect.set" } | { kind: "member"; superReceiver: boolean; operation: "Reflect.get" | "Reflect.deleteProperty" | "Reflect.set" }
    | { kind: "update"; conversion: boolean; member: boolean; privateName?: string; superReceiver: boolean }
    | { kind: "class"; phase: "heritage" | "prototype" | "keys" | "key" | "static"; index: number; keys: number; node: import("../parse.js").ClassNode; parentClassId?: number }
    | { kind: "switch"; phase: "test" | "body"; index: number; statementIndex: number }
    | { kind: "for"; phase: string }
    | { kind: "for-in"; phase: string }
    | { kind: "for-of"; phase: string; async: boolean }
    | { kind: "array-pattern"; index: number; privateName?: string; superReceiver?: boolean }
    | { kind: "declaration"; index: number; disposal?: "sync" | "async" }
    | { kind: "yield-delegate"; async: boolean }
    | { kind: "spread" }
    | { kind: "object-spread" }
    | { kind: "object-rest" }
    | { kind: "iterator-acquire"; async: boolean }
    | { kind: "object-pattern"; index: number; key: boolean; conversion?: boolean; privateName?: string; superReceiver?: boolean }
    | { kind: "member-assignment"; conversion?: true; superReceiver: boolean; key: boolean; privateName?: string }
    | { kind: "array" | "call" | "new" | "template" | "tagged"; index: number; phase?: "admit"; conversion?: true; member?: boolean; superCall?: boolean; directEval?: boolean }
    | { kind: "object"; index: number; key: boolean; phase?: "key-convert" | "key-admit"; conversion?: true; accessor?: number; prototype?: number };
  let yieldExpressions: ReadonlyMap<number, ExpressionPosition> | undefined;
  const pending: Array<{ value: unknown; varDeclarator?: boolean; objectSpread?: boolean; deleteMember?: boolean; writeMember?: boolean; blocks: ReadonlySet<number>; finalizers: ReadonlySet<number>; expressions: ReadonlyMap<number, ExpressionPosition> }> = [
    { value: parameters?.initialize && field?.type === "PropertyDefinition" ? field : record.executionRoot ? functionNode : parameters === undefined ? functionNode.body : (functionNode.params as unknown[])[parameters.index], blocks: new Set(), finalizers: new Set(), expressions: new Map() }
  ];
  while (pending.length > 0) {
    const frame = pending.pop()!;
    if (frame.value === null || typeof frame.value !== "object") continue;
    const node = frame.value as Record<string, unknown>;
    const varInitializer = frame.varDeclarator === true && node.type === "VariableDeclarator" &&
      node.init !== undefined && (node.id as Record<string, unknown>).type === "Identifier";
    if (node.type === "CallExpression" && fieldCalls[0]?.[0] === String(node.nodeId)) {
      if ((node.callee as {type: string}).type !== "Super") throw new TypeError("Invalid field initialization call.");
      pending.push({...frame, value: field?.type === "PropertyDefinition" ? field : undefined,
        expressions: new Map([...frame.expressions, [node.nodeId as number, {kind: "call", index: (node.arguments as unknown[]).length, superCall: true}]])});
      continue;
    }
    let blocks = frame.blocks;
    if (node.type === "BlockStatement" && typeof node.nodeId === "number") blocks = new Set([...blocks, node.nodeId]);
    const cases = node.type === "SwitchStatement" ? node.cases as Array<{consequent:unknown[]}> : undefined;
    const resourceDeclaration = (value: unknown) => disposing && value !== null && typeof value === "object"
      ? (value as {type?: string; disposal?: string}).type === "VariableDeclaration" && (value as {disposal?: string}).disposal !== undefined : asyncResourceDeclaration(value);
    const resourceBoundary = (representedAsync || disposing) && (
      (record.executionRoot !== undefined && node === functionNode && resourceDeclaration(node)) ||
      (node.type === "BlockStatement" && Array.isArray(node.body) && node.body.some(resourceDeclaration)) ||
      (node.type === "ForOfStatement" && resourceDeclaration(node.left)) ||
      (node.type === "ForStatement" && resourceDeclaration(node.init)) ||
      (cases !== undefined && cases.some(entry => entry.consequent.some(resourceDeclaration))));
    const awaitBoundary = (representedAsync && node.type === "AwaitExpression" || record.async === true && record.driver !== undefined &&
      (node.type === "ReturnStatement" && node.argument !== undefined || node.type === "YieldExpression" && node.delegate !== true)) &&
      (record.expressionStates as Record<string, {kind: string}> | undefined)?.[String(node.nodeId)]?.kind === "await";
    const importBoundary = node.type === "ImportExpression" &&
      (record.expressionStates as Record<string,{frame?:unknown}> | undefined)?.[String(node.nodeId)]?.frame !== undefined;
    const binaryBoundary = node.type === "BinaryExpression" && (node.operator === "in" || node.operator === "instanceof") &&
      (node.left as Record<string, unknown>).type !== "PrivateIdentifier" &&
      (record.expressionStates as Record<string,{frame?:unknown}> | undefined)?.[String(node.nodeId)]?.frame !== undefined;
    const conversionBoundary = (node.type === "UnaryExpression" && ["+", "-", "~"].includes(String(node.operator)) ||
      node.type === "BinaryExpression" && !["in", "instanceof", "===", "!=="].includes(String(node.operator)) ||
      node.type === "AssignmentExpression" && !["=", "&&=", "||=", "??="].includes(String(node.operator)) && ["Identifier", "MemberExpression"].includes(String((node.left as Record<string, unknown>).type))) &&
      ((record.expressionStates as Record<string,{conversion?: unknown}> | undefined)?.[String(node.nodeId)]?.conversion !== undefined ||
       (record.expressionStates as Record<string,{phase?: string}> | undefined)?.[String(node.nodeId)]?.phase === "compute");
    const assignmentBoundary = node.type === "AssignmentExpression" && (node.left as Record<string, unknown>).type === "MemberExpression" &&
      (record.expressionStates as Record<string,{frame?:unknown}> | undefined)?.[String(node.nodeId)]?.frame !== undefined;
    const updateState = (record.expressionStates as Record<string, {call?: unknown; frame?: unknown; conversion?: unknown; phase?: string}> | undefined)?.[String(node.nodeId)];
    const updateBoundary = node.type === "UpdateExpression" && (updateState?.call !== undefined || updateState?.frame !== undefined || updateState?.phase === "compute" || checkpoint && updateState?.conversion !== undefined);
    const bindingState = (record.expressionStates as Record<string, {phase: string; lookupPhase: string; frame?: unknown}> | undefined)?.[String(node.nodeId)];
    const bindingBoundary = node.type === "Identifier" && bindingState?.frame !== undefined;
    const identifierWriteBoundary = (varInitializer || node.type === "AssignmentExpression" && (node.left as Record<string, unknown>).type === "Identifier") && bindingState?.frame !== undefined;
    const memberBoundary = node.type === "MemberExpression" &&
      (record.expressionStates as Record<string,{frame?:unknown}> | undefined)?.[String(node.nodeId)]?.frame !== undefined;
    const callBoundary = ["CallExpression", "NewExpression", "TaggedTemplateExpression"].includes(String(node.type)) &&
      ((record.expressionStates as Record<string, {frame?: unknown; consumer?: unknown}> | undefined)?.[String(node.nodeId)]?.frame !== undefined ||
       (record.expressionStates as Record<string, {consumer?: unknown}> | undefined)?.[String(node.nodeId)]?.consumer !== undefined ||
       (record.expressionStates as Record<string, {phase?: string}> | undefined)?.[String(node.nodeId)]?.phase === "admit" ||
       (checkpoint || record.syncFrame !== undefined) && (record.expressionStates as Record<string, {enter?: true}> | undefined)?.[String(node.nodeId)]?.enter === true);
    const fieldBoundary = node.type === "PropertyDefinition" && (record.expressionStates as Record<string, {kind?: string}> | undefined)?.[String(node.nodeId)]?.kind === "field";
    const classBoundary = (node.type === "ClassDeclaration" || node.type === "ClassExpression") &&
      (record.expressionStates as Record<string, {kind?: string}> | undefined)?.[String(node.nodeId)]?.kind === "class";
    const checkpointBoundary = checkpoint || record.syncFrame !== undefined;

    const iteratorCall = (node.type === "ForOfStatement" || node.type === "SpreadElement" || node.type === "ArrayPattern" || node.type === "ObjectPattern" || node.type === "YieldExpression" && node.delegate === true) &&
      ((record.expressionStates as Record<string, {call?: unknown}> | undefined)?.[String(node.nodeId)]?.call !== undefined ||
       node.type === "YieldExpression" && (record.expressionStates as Record<string, {frame?: unknown}> | undefined)?.[String(node.nodeId)]?.frame !== undefined);
    const enumeration = node.type === "ForInStatement" ? (record.expressionStates as Record<string, {kind: string; phase?: string}> | undefined)?.[String(node.nodeId)] : undefined;
    const template = node.type === "TemplateLiteral" ? (record.expressionStates as Record<string, {phase?: string; index: number}> | undefined)?.[String(node.nodeId)] : undefined;
    const templateBoundary = template?.phase === "string" || template?.phase === "append";
    const enumerationBoundary = enumeration?.kind === "for-in" && (enumeration.phase === "keys" || enumeration.phase === "check");
    const iteratorBoundary = node.type === "ForOfStatement" && (iteratorCall || representedAsync && node.await === true ||
      checkpointBoundary && ((record.expressionStates as Record<string, {closeProperty?: unknown}> | undefined)?.[String(node.nodeId)]?.closeProperty !== undefined ||
        (record.expressionStates as Record<string, {readProperty?: unknown}> | undefined)?.[String(node.nodeId)]?.readProperty !== undefined ||
        (record.expressionStates as Record<string, {iterator?: {read?: {lookup?: unknown}}}> | undefined)?.[String(node.nodeId)]?.iterator?.read?.lookup !== undefined)) &&
      (record.expressionStates as Record<string, {kind:string}> | undefined)?.[String(node.nodeId)]?.kind === "for-of-iterator" &&
      ["next", "close", "read"].includes((record.expressionStates as Record<string, {phase:string}> | undefined)?.[String(node.nodeId)]?.phase ?? "");
    const delegateBoundary = representedAsync && node.type === "YieldExpression" && node.delegate === true &&
      ["await", "close", "return"].includes((record.expressionStates as Record<string, {phase:string}> | undefined)?.[String(node.nodeId)]?.phase ?? "");
    if (record.completedNode !== undefined && node.nodeId === record.yieldNodeId) {
      const completed = record.completedNode as {reference?: {name: string}; result: {nodeId?: number; tailCall?: {nodeId?: number}}};
      if (completed.reference !== undefined && (node.type !== "Identifier" || node.name !== completed.reference.name))
        throw new TypeError("Invalid completed binding source.");
      const identities = new Map<number, Record<string, unknown>>();
      const children: unknown[] = [node];
      while (children.length > 0) {
        const child = children.pop();
        if (child === null || typeof child !== "object") continue;
        const entry = child as Record<string, unknown>;
        if (typeof entry.nodeId === "number") identities.set(entry.nodeId, entry);
        if (["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration", "ClassExpression", "ClassDeclaration"].includes(String(entry.type))) continue;
        children.push(...Object.values(entry));
      }
      if (completed.result.nodeId !== undefined && !["BreakStatement", "ContinueStatement"].includes(String(identities.get(completed.result.nodeId)?.type)) ||
          completed.result.tailCall?.nodeId !== undefined && !["CallExpression", "TaggedTemplateExpression"].includes(String(identities.get(completed.result.tailCall.nodeId)?.type)))
        throw new TypeError("Invalid completed result source.");
      yieldBlocks = frame.blocks;
      yieldFinalizers = frame.finalizers;
      yieldExpressions = frame.expressions;
    } else if ((checkpoint ? checkpointBoundary || fieldBoundary || classBoundary || awaitBoundary || importBoundary || callBoundary || memberBoundary || binaryBoundary || conversionBoundary || templateBoundary || assignmentBoundary || updateBoundary || bindingBoundary || identifierWriteBoundary || enumerationBoundary || iteratorCall :
        node.type === "YieldExpression" || (representedAsync && node.type === "AwaitExpression") ||
        (record.awaitPhase === "return" && node.type === "ReturnStatement") || resourceBoundary || iteratorBoundary || checkpointBoundary || fieldBoundary || classBoundary || importBoundary || callBoundary || memberBoundary || binaryBoundary || conversionBoundary || templateBoundary || assignmentBoundary || updateBoundary || bindingBoundary || identifierWriteBoundary || enumerationBoundary || iteratorCall) && node.nodeId === record.yieldNodeId) {
      if (record.awaitPhase !== undefined) {
        const valid = record.awaitPhase === "await" ? node.type === "AwaitExpression" || resourceBoundary || iteratorBoundary || delegateBoundary || record.joinedAwait !== undefined
          : record.awaitPhase === "return" ? node.type === "ReturnStatement"
          : node.type === "YieldExpression" && (record.awaitPhase === "resume-return" || node.delegate !== true);
        if (!valid) throw new TypeError("Invalid async generator await source position.");
      }
      yieldBlocks = checkpointBoundary && !(disposing && resourceBoundary) ? frame.blocks : blocks;
      yieldFinalizers = frame.finalizers;
      yieldExpressions = node.delegate === true && typeof node.nodeId === "number" &&
        (!checkpoint || Object.hasOwn(record.expressionStates ?? {}, node.nodeId))
        ? new Map([...frame.expressions, [node.nodeId, { kind: "yield-delegate", async: record.async === true }]])
        : frame.expressions;
      if (node.type === "VariableDeclaration" && (record.expressionStates as Record<string, {phase?: string}> | undefined)?.[String(node.nodeId)]?.phase !== undefined) {
        const progress = (record.expressionStates as Record<string, {index: number}>)[String(node.nodeId)];
        if (node.disposal === undefined || !Number.isInteger(progress.index) || progress.index < 0 || progress.index >= (node.declarations as unknown[]).length)
          throw new TypeError("Invalid resource declaration position.");
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
          {kind: "declaration", index: progress.index, disposal: node.disposal as "sync" | "async"}]]);
      }
      if (enumerationBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "for-in", phase: enumeration!.phase!}]]);
      if (node.type === "BigIntLiteral" && (record.expressionStates as Record<string, {kind: string}> | undefined)?.[String(node.nodeId)]?.kind === "bigint-literal")
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "bigint-literal", length: (node.value as string).length}]]);
      if (node.type === "RegexLiteral" && (record.expressionStates as Record<string, {kind: string}> | undefined)?.[String(node.nodeId)]?.kind === "regex-literal")
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "regex-literal", raw: node.raw as string}]]);
      if (node.type === "ArrayExpression") {
        const saved = (record.expressionStates as Record<string, {kind: string; phase?: string; index: number; current?: unknown}> | undefined)?.[String(node.nodeId)];
        if (saved?.kind === "array" && saved.phase === "admit") {
          if (saved.index >= (node.elements as unknown[]).length) throw new TypeError("Invalid array admission index.");
          const element = (node.elements as Record<string, unknown>[])[saved.index];
          const current = saved.current as {kind?: unknown; id?: unknown} | null;
          if (element.type === "SpreadElement" && (current === null || typeof current !== "object" || Array.isArray(current) ||
              current.kind !== "ref" || Object.keys(current).length !== 2 || !Number.isSafeInteger(current.id) ||
              !["array", "guest-array"].includes(String((heap[String(current.id)] as {kind?: string} | undefined)?.kind))))
            throw new TypeError("Invalid saved array spread.");
          if (element.type === "UndefinedLiteral" && element.elision === true && (current === null || typeof current !== "object" ||
              Array.isArray(current) || current.kind !== "undefined" || Object.keys(current).length !== 1))
            throw new TypeError("Invalid saved array elision.");
          yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "array", index: saved.index, phase: "admit"}]]);
        }
      }
      if (node.type === "ObjectExpression") {
        const progress = (record.expressionStates as Record<string, {index: number; phase?: string}>)[String(node.nodeId)];
        if (progress?.phase !== undefined) {
          const properties = node.properties as Array<Record<string, unknown>>;
          if (!["key-convert", "key-admit"].includes(progress.phase) || !Number.isInteger(progress.index) ||
              progress.index < 0 || progress.index >= properties.length || properties[progress.index].type !== "Property" ||
              properties[progress.index].computed !== true) throw new TypeError("Invalid object key conversion position.");
          yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
            {kind: "object", index: progress.index, key: true, phase: progress.phase as "key-convert" | "key-admit", conversion: true}]]);
        }
      }
      if (node.type === "RestElement" && frame.objectSpread) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "object-rest"}]]);
      if (node.type === "SpreadElement") yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: frame.objectSpread ? "object-spread" : "spread"}]]);
      const acquiring = (iteratorCall || checkpointBoundary) && (record.expressionStates as Record<string, {kind: string}>)[String(node.nodeId)]?.kind === "iterator-acquire";
      if (acquiring) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
        {kind: "iterator-acquire", async: node.type === "ForOfStatement" ? node.await === true : node.type === "YieldExpression" && record.async === true}]]);
      if (node.type === "ObjectPattern") {
        const progress = (record.expressionStates as Record<string, {index: number; phase: string; property?: unknown}>)[String(node.nodeId)];
        const properties = node.properties as Array<Record<string, unknown>>;
        const converting = progress?.phase === "key-convert" || progress?.phase === "key-admit";
        if (!Number.isInteger(progress?.index) || progress.index < 0 || progress.index >= properties.length ||
            properties[progress.index].type === "RestElement" ||
            (converting ? properties[progress.index].computed !== true : progress.phase !== "value" || progress.property === undefined))
          throw new TypeError("Invalid object pattern operation position.");
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
          {kind: "object-pattern", index: progress.index, key: false,
            ...(converting ? {conversion: true} : assignmentReference(properties[progress.index].value))}]]);
      }
      const patternState = node.type === "ArrayPattern"
        ? (record.expressionStates as Record<string, {index: number; phase: string; values?: unknown; closeProperty?: unknown; readProperty?: unknown}>)[String(node.nodeId)] : undefined;
      if (patternState !== undefined && (iteratorCall || checkpointBoundary && (patternState.closeProperty ?? patternState.readProperty) !== undefined) && !acquiring) {
        const progress = patternState;
        const elements = node.elements as unknown[];
        if (!Number.isInteger(progress.index) || progress.index < 0 || progress.index > elements.length ||
            (progress.phase !== "close" && progress.index === elements.length) ||
            (progress.values !== undefined && (elements[progress.index] as {type?: string} | null)?.type !== "RestElement"))
          throw new TypeError("Invalid pattern iterator position.");
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
          {kind: "array-pattern", index: progress.index, ...assignmentReference(elements[progress.index])}]]);
      }
      if (awaitBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "await", operation: "Promise.resolve",
        phase: node.type === "AwaitExpression" ? "await" : node.type === "ReturnStatement" ? "return"
          : (record.expressionStates as Record<string, {phase?: string}>)[String(node.nodeId)].phase === "resume-return" ? "resume-return" : "yield"}]]);
      if (bindingBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "binding",
        operation: bindingState!.phase === "delete" ? "Reflect.deleteProperty" : bindingState!.phase === "has" ||
          bindingState!.phase === "resolve" && bindingState!.lookupPhase === "has" ? "Reflect.has" : "Reflect.get"}]]);
      if (identifierWriteBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "identifier-assignment", operation: "Reflect.set"}]]);
      if (assignmentBoundary) {
        const left = node.left as Record<string, unknown>;
        const property = left.property as Record<string, unknown>;
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "member-assignment",
          key: node.operator !== "=" && property.type !== "PrivateIdentifier",
          privateName: property.type === "PrivateIdentifier" ? String(property.name) : undefined,
          superReceiver: (left.object as Record<string, unknown>).type === "Super"}]]);
      }
      if (updateBoundary) {
        const argument = node.argument as Record<string, unknown>;
        const property = argument.property as Record<string, unknown> | undefined;
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "update", conversion: updateState?.frame === undefined,
          member: argument.type === "MemberExpression", privateName: property?.type === "PrivateIdentifier" ? String(property.name) : undefined,
          superReceiver: (argument.object as Record<string, unknown> | undefined)?.type === "Super"}]]);
      }
      if (templateBoundary) {
        if (!Number.isInteger(template!.index) || template!.index < 0 || template!.index >= (node.expressions as unknown[]).length)
          throw new TypeError("Invalid template conversion position.");
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "template", index: template!.index, conversion: true}]]);
      }
      if (conversionBoundary) {
        const left = (node.left ?? node.argument) as Record<string, unknown>;
        const property = left.property as Record<string, unknown> | undefined;
        const position: ExpressionPosition = node.type === "UnaryExpression" ? {kind: "unary", conversion: true}
          : node.type === "BinaryExpression" ? {kind: "binary", conversion: true}
          : left.type === "Identifier" ? {kind: "identifier-assignment", conversion: true}
          : {kind: "member-assignment", conversion: true, key: property!.type !== "PrivateIdentifier",
            privateName: property!.type === "PrivateIdentifier" ? String(property!.name) : undefined,
            superReceiver: (left.object as Record<string, unknown>).type === "Super"};
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, position]]);
      }
      if (importBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind:"dynamic-import"}]]);
      if (binaryBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "binary", operation: node.operator === "in" ? "Reflect.has" : "instanceof"}]]);
      if (memberBoundary) yieldExpressions = new Map([...frame.expressions,[node.nodeId as number,{kind:"member",superReceiver:(node.object as Record<string,unknown>).type === "Super", operation:frame.writeMember ? "Reflect.set" : frame.deleteMember ? "Reflect.deleteProperty" : "Reflect.get"}]]);
      if (callBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
        node.type === "TaggedTemplateExpression" ? {kind: "tagged", index: ((node.quasi as Record<string, unknown>).expressions as unknown[]).length}
          : {kind: node.type === "NewExpression" ? "new" : "call", member: (node.callee as Record<string, unknown>).type === "MemberExpression", index: (node.arguments as unknown[]).length, superCall: (node.callee as Record<string, unknown>).type === "Super",
              directEval: node.optional !== true && (node.callee as Record<string, unknown>).type === "Identifier" && (node.callee as Record<string, unknown>).name === "eval"}]]);
      if (callBoundary) {
        const saved = (record.expressionStates as Record<string, {phase?: string; index: number; current?: unknown}>)[String(node.nodeId)];
        if (saved.phase === "admit") {
          const args = (node.type === "TaggedTemplateExpression" ? (node.quasi as Record<string, unknown>).expressions : node.arguments) as Record<string, unknown>[];
          if (saved.index >= args.length) throw new TypeError("Invalid argument admission index.");
          const current = saved.current as {kind?: unknown; id?: unknown} | null;
          if (args[saved.index].type === "SpreadElement" && (current === null || typeof current !== "object" || Array.isArray(current) ||
              current.kind !== "ref" || Object.keys(current).length !== 2 || !Number.isSafeInteger(current.id) ||
              !["array", "guest-array"].includes(String((heap[String(current.id)] as {kind?: string} | undefined)?.kind))))
            throw new TypeError("Invalid saved argument spread.");
          const expected = yieldExpressions!.get(node.nodeId as number)!;
          yieldExpressions = new Map([...yieldExpressions!, [node.nodeId as number, {...expected, index: saved.index, phase: "admit"} as ExpressionPosition]]);
        }
      }
      if (fieldBoundary) yieldExpressions = new Map([...frame.expressions, [node.nodeId as number, {kind: "field"}]]);
      if (classBoundary) {
        const progress = (record.expressionStates as Record<string, {phase: "prototype" | "key" | "keys"; index: number}>)[String(node.nodeId)]!;
        const classNode = node as unknown as import("../parse.js").ClassNode;
        if (progress.phase === "prototype" ? classNode.superClass === undefined || progress.index !== 0
          : progress.phase === "keys" ? !checkpointBoundary || classNode.body.body[progress.index] === undefined
          : progress.phase !== "key" || classNode.body.body[progress.index]?.type === "StaticBlock" ||
            !(classNode.body.body[progress.index] as {computed?: boolean} | undefined)?.computed)
          throw new TypeError("Invalid class operation source position.");
        let parentClassId: number | undefined;
        for (const [ancestorId, position] of frame.expressions) if (position.kind === "class") parentClassId = ancestorId;
        const keys = classNode.body.body.slice(0, progress.index).filter(element => element.type !== "StaticBlock" && element.computed).length;
        yieldExpressions = new Map([...frame.expressions, [node.nodeId as number,
          {kind: "class", phase: progress.phase, index: progress.index, keys, node: classNode, parentClassId}]]);
      }
      if (resourceBoundary && (!checkpointBoundary || disposing) && typeof node.nodeId === "number") {
        if (node.type === "ForOfStatement") yieldExpressions = new Map([...frame.expressions, [node.nodeId, {kind:"for-of",phase:"body",async:node.await===true}]]);
        if (node.type === "ForStatement") yieldExpressions = new Map([...frame.expressions, [node.nodeId, {kind:"for",phase:"dispose"}]]);
        if (cases !== undefined) {
          const progress = (record.expressionStates as Record<string, {phase:string;index:number;statementIndex:number}> | undefined)?.[String(node.nodeId)];
          if (progress === undefined || progress.phase !== "body" || progress.index < 0 || progress.index >= cases.length ||
              progress.statementIndex < 0 || progress.statementIndex >= cases[progress.index]!.consequent.length) throw new TypeError("Invalid switch disposal position.");
          yieldExpressions = new Map([...frame.expressions, [node.nodeId, {kind:"switch",phase:"body",index:progress.index,statementIndex:progress.statementIndex}]]);
        }
      }
      if (iteratorBoundary && typeof node.nodeId === "number")
        yieldExpressions = new Map([...frame.expressions, [node.nodeId, {kind:"for-of",phase:(record.expressionStates as Record<string, {phase:string}>)[String(node.nodeId)]!.phase,async:node.await===true}]]);
    }
    if (node.type === "PropertyDefinition") {
      pending.push({...frame, value: node.value});
      continue;
    }
    if (["ArrowFunctionExpression", "FunctionExpression", "FunctionDeclaration"].includes(String(node.type))) continue;
    if ((node.type === "ClassDeclaration" || node.type === "ClassExpression") && typeof node.nodeId === "number") {
      const id = node.nodeId;
      let parentClassId: number | undefined;
      for (const [ancestorId, position] of frame.expressions)
        if (position.kind === "class") parentClassId = ancestorId;
      pending.push({value: node.superClass, blocks, finalizers: frame.finalizers,
        expressions: new Map([...frame.expressions, [id, {kind: "class", phase: "heritage", index: 0, keys: 0, node: node as unknown as import("../parse.js").ClassNode, parentClassId}]])});
      let keys = 0;
      ((node.body as Record<string, unknown>).body as Array<Record<string, unknown>>).forEach((element, index) => {
        if (element.computed !== true) return;
        pending.push({value: element.key, blocks, finalizers: frame.finalizers,
          expressions: new Map([...frame.expressions, [id, {kind: "class", phase: "keys", index, keys: keys++, node: node as unknown as import("../parse.js").ClassNode, parentClassId}]])});
      });
      ((node.body as Record<string, unknown>).body as Array<Record<string, unknown>>)
        .filter(element => element.type === "StaticBlock" || element.type === "PropertyDefinition" && element.static === true)
        .forEach((element, index) => pending.push({value: element.type === "StaticBlock" ? element.body : element,
          blocks, finalizers: frame.finalizers, expressions: new Map([...frame.expressions,
            [id, {kind: "class", phase: "static", index, keys, node: node as unknown as import("../parse.js").ClassNode, parentClassId}]])}));
      continue;
    }
    for (const [key, value] of Object.entries(node)) {
      if (node.type === "SwitchStatement" && key === "cases" && typeof node.nodeId === "number" && Array.isArray(value)) {
        const id = node.nodeId;
        value.forEach((entry: Record<string, unknown>, index) => {
          pending.push({ value: entry.test, blocks, finalizers: frame.finalizers,
            expressions: new Map([...frame.expressions, [id, { kind: "switch", phase: "test", index, statementIndex: 0 }]]) });
          (entry.consequent as unknown[]).forEach((statement, statementIndex) => pending.push({ value: statement, blocks, finalizers: frame.finalizers,
            expressions: new Map([...frame.expressions, [id, { kind: "switch", phase: "body", index, statementIndex }]]) }));
        });
        continue;
      }
      if (node.type === "VariableDeclaration" && key === "declarations" && typeof node.nodeId === "number" && Array.isArray(value)) {
        value.forEach((declarator, index) => pending.push({ value: declarator, varDeclarator: node.kind === "var", blocks, finalizers: frame.finalizers,
          expressions: new Map([...frame.expressions, [node.nodeId as number, { kind: "declaration", index, disposal: node.disposal as "sync" | "async" | undefined }]]) }));
        continue;
      }
      // Tagged templates evaluate substitutions as arguments, not string prefixes.
      if (node.type === "TaggedTemplateExpression" && key === "quasi") {
        ((value as Record<string, unknown>).expressions as unknown[]).forEach((expression, index) => {
          pending.push({ value: expression, blocks, finalizers: frame.finalizers,
            expressions: new Map([...frame.expressions, [node.nodeId as number, { kind: "tagged", index }]]) });
        });
        continue;
      }
      if (node.type === "ObjectPattern" && key === "properties" && typeof node.nodeId === "number" && Array.isArray(value)) {
        const id = node.nodeId;
        value.forEach((property: Record<string, unknown>, index) => {
          for (const part of property.type === "RestElement" ? ["argument"] : ["key", "value"]) {
            pending.push({ value: property.type === "RestElement" ? property : property[part],
              ...(property.type === "RestElement" ? {objectSpread: true} : {}), writeMember: part !== "key", blocks, finalizers: frame.finalizers,
              expressions: new Map([...frame.expressions, [id, { kind: "object-pattern", index, key: part === "key",
                ...(part === "key" ? {} : assignmentReference(property[part])) }]]) });
          }
        });
        continue;
      }
      if (node.type === "ObjectExpression" && key === "properties" && typeof node.nodeId === "number" && Array.isArray(value)) {
        const id = node.nodeId;
        value.forEach((property: Record<string, unknown>, index) => {
          if (property.type === "SpreadElement") {
            pending.push({ value: property, objectSpread: true, blocks, finalizers: frame.finalizers,
              expressions: new Map([...frame.expressions, [id, { kind: "object", index, key: false }]]) });
          } else {
            for (const part of ["key", "value"]) pending.push({ value: property[part], blocks, finalizers: frame.finalizers,
              expressions: new Map([...frame.expressions, [id, { kind: "object", index, key: part === "value",
                ...(part === "value" && property.kind !== undefined ? {accessor: (property.value as {nodeId: number}).nodeId} : {}),
                ...(part === "value" && property.kind === undefined && !property.computed && !property.shorthand &&
                  ((property.key as {name?: string}).name ?? (property.key as {value?: unknown}).value) === "__proto__" &&
                  !(property.value as {method?: boolean}).method ? {prototype: (property.value as {nodeId: number}).nodeId} : {}) }]]) });
          }
        });
        continue;
      }
      if ((((node.type === "ArrayExpression" || node.type === "ArrayPattern") && key === "elements") ||
          (node.type === "TemplateLiteral" && key === "expressions") ||
          ((node.type === "CallExpression" || node.type === "NewExpression") && key === "arguments")) &&
          typeof node.nodeId === "number" && Array.isArray(value)) {
        const kind = node.type === "ArrayPattern" ? "array-pattern" : node.type === "ArrayExpression" ? "array" : node.type === "TemplateLiteral" ? "template"
          : node.type === "CallExpression" ? "call" : "new";
        value.forEach((element, index) => {
          const position: ExpressionPosition = kind === "array-pattern"
            ? {kind, index, ...assignmentReference(element)}
            : {kind, index, member: kind === "call" && (node.callee as Record<string, unknown>)?.type === "MemberExpression"};
          pending.push({value: element, writeMember: kind === "array-pattern", blocks, finalizers: frame.finalizers,
            expressions: new Map([...frame.expressions, [node.nodeId as number, position]])});
        });
        continue;
      }
      pending.push({ value, writeMember: ((node.type === "ForInStatement" || node.type === "ForOfStatement") && key === "left") ||
        (frame.writeMember && ((node.type === "AssignmentPattern" && key === "left") || (node.type === "RestElement" && key === "argument"))), deleteMember: node.type === "UnaryExpression" && node.operator === "delete" && key === "argument", blocks: ((node.type === "CatchClause" && key === "param") ||
        (node.type === "WithStatement" && key === "body")) && typeof node.nodeId === "number"
        ? new Set([...blocks, node.nodeId]) : blocks,
        expressions: node.type === "CatchClause" && key === "param" && typeof node.nodeId === "number"
          ? new Map([...frame.expressions, [node.nodeId, { kind: "pattern-source" }]])
          : ((node.type === "VariableDeclarator" && key === "id" && node.init !== undefined) ||
          ((node.type === "AssignmentExpression" || node.type === "AssignmentPattern") && key === "left")) && typeof node.nodeId === "number" &&
          (["ArrayPattern", "ObjectPattern"].includes(String((value as Record<string, unknown>)?.type)) ||
           node.type === "AssignmentPattern" && (value as Record<string, unknown>)?.type === "MemberExpression" &&
           (record.expressionStates as Record<string, {frame?: unknown}> | undefined)?.[String((value as Record<string, unknown>).nodeId)]?.frame !== undefined)
          ? new Map([...frame.expressions, [node.nodeId, { kind: "pattern-source" }]])
          : node.type === "ForOfStatement" && ["left", "body"].includes(key) && typeof node.nodeId === "number"
          ? new Map([...frame.expressions, [node.nodeId, { kind: "for-of", phase: key, async: node.await === true }]])
          : node.type === "ForInStatement" && ["left", "body"].includes(key) && typeof node.nodeId === "number"
          ? new Map([...frame.expressions, [node.nodeId, { kind: "for-in", phase: key }]])
          : node.type === "ForStatement" && ["init", "test", "body", "update"].includes(key) && typeof node.nodeId === "number"
          ? new Map([...frame.expressions, [node.nodeId, { kind: "for", phase: key }]])
          : node.type === "BinaryExpression" && (node.left as Record<string, unknown>).type !== "PrivateIdentifier" && key === "right" && typeof node.nodeId === "number"
          ? new Map([...frame.expressions, [node.nodeId, { kind: "binary", operation: node.operator === "in" ? "Reflect.has" : undefined }]])
          : node.type === "ImportExpression" && key === "options" && typeof node.nodeId === "number"
          ? new Map([...frame.expressions, [node.nodeId, { kind: "dynamic-import" }]])
          : (varInitializer && key === "init" || node.type === "AssignmentExpression" && key === "right" &&
              (node.left as Record<string, unknown>).type === "Identifier") && typeof node.nodeId === "number"
            ? new Map([...frame.expressions, [node.nodeId, { kind: "identifier-assignment" }]])
          : node.type === "AssignmentExpression" && key === "right" && typeof node.nodeId === "number" &&
              (node.left as Record<string, unknown>).type === "MemberExpression"
            ? new Map([...frame.expressions, [node.nodeId, { kind: "member-assignment", key: node.operator !== "=" && ((node.left as Record<string, unknown>).property as Record<string, unknown>).type !== "PrivateIdentifier",
              privateName: ((node.left as Record<string, unknown>).property as Record<string, unknown>).type === "PrivateIdentifier"
                ? String(((node.left as Record<string, unknown>).property as Record<string, unknown>).name) : undefined,
              superReceiver: ((node.left as Record<string, unknown>).object as Record<string, unknown>).type === "Super" }]])
          : node.type === "MemberExpression" && node.computed === true && key === "property" && typeof node.nodeId === "number"
            ? new Map([...frame.expressions, [node.nodeId, { kind: "member", superReceiver: (node.object as Record<string, unknown>).type === "Super", operation: frame.writeMember ? "Reflect.set" : frame.deleteMember ? "Reflect.deleteProperty" : "Reflect.get" }]])
            : frame.expressions,
        finalizers: node.type === "TryStatement" && key === "finalizer" && typeof node.nodeId === "number"
          ? new Set([...frame.finalizers, node.nodeId]) : frame.finalizers });
    }
  }
  if (record.yieldNodeId !== undefined && yieldBlocks === undefined)
    throw new TypeError("Invalid generator AST identity");
  if (record.state === "suspended" && Object.keys((record.blockScopes ?? {}) as object).length !== yieldBlocks?.size)
    throw new TypeError(`Invalid generator AST identity: expected blocks ${[...(yieldBlocks ?? [])]}, received ${Object.keys((record.blockScopes ?? {}) as object)}.`);
  if (record.blockScopes !== undefined) {
    for (const id of Object.keys(record.blockScopes as object)) {
      if (!yieldBlocks?.has(Number(id))) throw new TypeError("Invalid generator AST identity");
    }
  }
  const completions = Object.keys((record.finallyCompletions ?? {}) as object);
  if (record.state === "suspended" && completions.length !== yieldFinalizers?.size)
    throw new TypeError("Invalid generator AST identity: missing finally completion");
  for (const id of completions) {
    if (!yieldFinalizers?.has(Number(id))) throw new TypeError("Invalid generator AST identity: unrelated finally completion");
  }
  const expressions = Object.entries((record.expressionStates ?? {}) as Record<string, Record<string, unknown>>);
  if (record.state === "suspended" && expressions.length !== yieldExpressions?.size)
    throw new TypeError("Invalid generator AST identity: missing expression continuation");
  let joinedAwaitOwner = record.joinedAwait === undefined;
  for (const [id, expression] of expressions) {
    const expected = yieldExpressions?.get(Number(id));
    if (expected?.kind === "class") {
      const parentAbsent = (expression.parent as {kind?: string} | null)?.kind === "undefined";
      const prototypeAbsent = (expression.prototypeParent as {kind?: string} | null)?.kind === "undefined";
      if ((expected.phase === "keys" || expected.phase === "key" || expected.phase === "static") && (expected.node.superClass !== undefined ? parentAbsent || prototypeAbsent : !parentAbsent || !prototypeAbsent))
        throw new TypeError("Invalid class continuation heritage.");
      const scopeId = String((expression.scope as {id: number}).id);
      const scope = heap[scopeId] as Record<string, unknown>;
      const bindings = scope.bindings as Array<[string, number]>;
      const cells = scope.cells as Array<{kind: string; initialized: boolean; value?: {id: number}}>;
      const name = expected.node.id?.name;
      if (scope.functionBoundary !== false || ["globalEnvironment", "moduleEnvironment", "objectEnvironment", "withObject", "simpleCatchParameter", "resourceState"].some(key => Object.hasOwn(scope, key)) || bindings.length !== (name === undefined ? 0 : 1) ||
          (name !== undefined && (bindings[0]![0] !== name || cells[bindings[0]![1]]!.kind !== "const" || (cells[bindings[0]![1]]!.initialized !== (expected.phase === "static")))))
        throw new TypeError("Invalid class lexical binding.");
      const privateNames = new Set(expected.phase === "heritage" || expected.phase === "prototype" ? [] : expected.node.body.body.flatMap(element =>
        element.type !== "StaticBlock" && element.key.type === "PrivateIdentifier" ? [element.key.name] : []));
      const privateScopeId = expression.privateScope === undefined ? scopeId : String((expression.privateScope as {id: number}).id);
      const privateScope = heap[privateScopeId] as Record<string, unknown>;
      if (expression.privateScope !== undefined && (privateNames.size === 0 || (scope.privateNames as unknown[] | undefined)?.length ||
          privateScope.functionBoundary !== false || (privateScope.parent as {id?: number}).id !== Number(scopeId) ||
          (privateScope.bindings as unknown[]).length !== 0 ||
          ["globalEnvironment", "moduleEnvironment", "objectEnvironment", "withObject", "simpleCatchParameter", "resourceState"].some(key => Object.hasOwn(privateScope, key))))
        throw new TypeError("Invalid class private environment.");
      const actualNames = (privateScope.privateNames ?? []) as Array<[string, unknown]>;
      if (actualNames.length !== privateNames.size || actualNames.some(([name]) => !privateNames.has(name)))
        throw new TypeError("Invalid class private names.");
      const ancestors = new Set<string>();
      let current = record.suspendedScope as {id?: number};
      while (current.id !== undefined && !ancestors.has(String(current.id))) {
        ancestors.add(String(current.id));
        current = (heap[String(current.id)] as {parent: {id?: number}}).parent;
      }
      if (!ancestors.has(scopeId) || !ancestors.has(privateScopeId) || !ancestors.has(String((classEnclosingScope as {id: number}).id)))
        throw new TypeError("Invalid class scope ancestry.");
      const enclosing = expected.parentClassId === undefined ? classEnclosingScope
        : (record.expressionStates as Record<string, {scope: unknown}>)[String(expected.parentClassId)]?.scope;
      const ordered = [...ancestors];
      if (enclosing === undefined || ordered.indexOf(String((enclosing as {id: number}).id)) <= ordered.indexOf(scopeId))
        throw new TypeError("Invalid class scope order.");
      if (expected.phase === "static") {
        const classValue = expression.classValue as {id: number};
        const constructor = heap[String(classValue.id)] as {scope: {id: number}; astNodeId: number; dynamicSource?: {id: number}};
        const initializerId = String((expression.initializerScope as {id: number}).id);
        const initializer = heap[initializerId] as {parent: {id: number}; functionBoundary: boolean; bindings: Array<[string, number]>; cells: Array<{kind: string; initialized: boolean; value?: {id: number}}>};
        const thisBinding = initializer.bindings.find(([name]) => name === "this");
        const thisCell = thisBinding === undefined ? undefined : initializer.cells[thisBinding[1]];
        if (constructor.scope.id !== Number(privateScopeId) || constructor.astNodeId !== Number(id) ||
            constructor.dynamicSource?.id !== (record.dynamicSource as {id: number} | undefined)?.id ||
            (name !== undefined && cells[bindings[0]![1]]!.value?.id !== classValue.id) ||
            !ancestors.has(initializerId) || initializer.parent.id !== Number(privateScopeId) || !initializer.functionBoundary ||
            thisCell?.kind !== "const" || !thisCell.initialized || thisCell.value?.id !== classValue.id)
          throw new TypeError("Invalid class initializer ownership.");
      }
      let keyIndex = 0;
      for (const element of expected.node.body.body.slice(0, expected.phase === "static" ? undefined : expected.index)) {
        if (element.type === "StaticBlock" || !element.computed) continue;
        if ((expression.keys as unknown[])[keyIndex++] === "prototype" && element.static)
          throw new TypeError("Invalid completed static class key.");
      }
    }
    if (["binary", "identifier-assignment", "member-assignment"].includes(String(expression.kind)) &&
        (expression.phase !== undefined) !== (expected !== undefined && "conversion" in expected && expected.conversion === true))
      throw new TypeError("Invalid binary conversion source position.");
    if (expression.kind === "template" && (expression.phase !== undefined) !== (expected?.kind === "template" && expected.conversion === true))
      throw new TypeError("Invalid template conversion source position.");
    if (expression.kind === "declaration" && expression.phase !== undefined &&
        (expected?.kind !== "declaration" || expected.disposal === undefined || expected.disposal === "sync" && expression.phase !== "sync"))
      throw new TypeError("Invalid resource acquisition source position.");
    const rootInvocation = (expression.kind === "for-in" || expression.kind === "declaration" || expression.kind === "update" && expression.frame === undefined || expression.kind === "unary" || expression.kind === "template" || ["binary", "identifier-assignment", "member-assignment"].includes(String(expression.kind)) && expression.phase !== undefined || expression.kind === "iterator-acquire" || expression.kind === "for-of-iterator" && expression.frame === undefined || expression.kind === "yield-delegate" && expression.frame === undefined || expression.kind === "spread" || expression.kind === "object-spread" || expression.kind === "object-rest" || expression.kind === "array-pattern" || expression.kind === "object-pattern" || expression.kind === "object") ? expression.call as Record<string, unknown> | undefined : expression;
    const invocations = rootInvocation === undefined ? [] : [rootInvocation];
    const consumers = new Set<number>();
    for (const invocation of invocations) {
      if (invocation.consumer !== undefined) {
        const consumerId = (invocation.consumer as {id: number}).id;
        if (consumers.has(consumerId)) throw new TypeError("Cyclic iterator consumer invocation.");
        consumers.add(consumerId);
        const consumer = heap[String(consumerId)] as Record<string, unknown>;
        const callee = heap[String((invocation.callee as {id: number}).id)] as Record<string, unknown>;
        if (callee?.kind !== "intrinsic" || callee.id !== JSON.stringify(["%IteratorPrototype%", consumer.method]) ||
            (invocation.thisValue as {id?: number})?.id !== (consumer.receiver as {id?: number})?.id)
          throw new TypeError("Invalid iterator consumer owner.");
        if (consumer.call !== undefined) invocations.push(consumer.call as Record<string, unknown>);
      }
    if (invocation?.frame !== undefined) {
      const child = heap[String((invocation.frame as {id: number}).id)] as Record<string, unknown>;
      const awaiting = child.kind === "reflection-frame" && child.operation === "Host.await" ? child.state : child.joinedAwait;
      if (record.joinedAwait !== undefined && Number(id) === record.yieldNodeId &&
          (awaiting as {id?: number} | undefined)?.id === (record.joinedAwait as {id: number}).id) joinedAwaitOwner = true;
      const callee = heap[String((invocation.callee as {id: number} | undefined)?.id)] as Record<string, unknown> | undefined;
      if (child.kind === "native-string-frame" || child.kind === "promise-then-frame" || child.kind === "iterator-helper-frame" || child.kind === "reflection-frame") {
        const frameId = (invocation.frame as {id: number}).id;
        if (consumers.has(frameId)) throw new TypeError("Cyclic native conversion frame.");
        consumers.add(frameId);
        const hostOutput = child.kind === "reflection-frame" && child.operation === "Host.output";
        if (hostOutput && !["host-function", "host-method", "module-function"].includes(String(callee?.kind)))
          throw new TypeError("Invalid host output continuation owner.");
        const hostAwait = child.kind === "reflection-frame" && child.operation === "Host.await";
        if (hostAwait && (record.joinedAwait === undefined || !["host-function", "host-method", "module-function"].includes(String(callee?.kind))))
          throw new TypeError("Invalid joined host continuation owner.");
        const proxyOperation = child.kind === "reflection-frame" && (child.operation === "Proxy.apply" || child.operation === "Proxy.construct");
        const boundConstruction = child.kind === "reflection-frame" && child.operation === "Bound.construct";
        const classConstruction = child.kind === "reflection-frame" && child.operation === "Class.construct";
        const functionConstruction = child.kind === "reflection-frame" && child.operation === "Function.construct";
        const constructingCall = invocation === rootInvocation
          ? invocation.tail !== true && (expected?.kind === "new" || expected?.kind === "call" && expected.superCall === true)
          : invocation.construct === true;
        if (child.kind === "reflection-frame" && child.operation === "Date.create") {
          const progress = (heap[String((child.state as {id: number}).id)] as {entries: {phase: string}}).entries;
          if ((progress.phase === "clock") === constructingCall) throw new TypeError("Invalid Date construction call mode.");
        }
        if (child.kind === "reflection-frame" && (["Promise.create", "Map.create", "Set.create", "WeakMap.create", "WeakSet.create", "WeakRef.create", "FinalizationRegistry.create", "DataView.create", "ArrayBuffer.create", "SharedArrayBuffer.create", "DisposableStack.create", "AsyncDisposableStack.create"].includes(child.operation as string) || String(child.operation).endsWith("Array.create")) && !constructingCall)
          throw new TypeError("Invalid constructor frame owner.");
        if (proxyOperation && (callee?.kind !== "guest-proxy" || child.operation !== (constructingCall ? "Proxy.construct" : "Proxy.apply")))
          throw new TypeError("Invalid Proxy call frame owner.");
        if (boundConstruction && (callee?.kind !== "bound-function" || !constructingCall))
          throw new TypeError("Invalid bound construction frame owner.");
        if (classConstruction && (callee?.kind !== "guest-class" || !constructingCall ||
            (resolveOrigin(callee) as import("../parse.js").ClassNode).superClass !== undefined))
          throw new TypeError("Invalid class construction prefix owner.");
        if (functionConstruction) {
          const node = callee?.kind === "guest-function" ? resolveOrigin(callee) as import("../parse.js").FunctionExpression | import("../parse.js").FunctionDeclaration | import("../parse.js").ArrowFunctionExpression : undefined;
          if (!constructingCall || node === undefined || node.type === "ArrowFunctionExpression" || node.async || node.generator || node.type === "FunctionExpression" && node.method)
            throw new TypeError("Invalid function construction prefix owner.");
        }
        const finallyCallback = child.kind === "reflection-frame" && child.operation === "Promise.finally";
        if (finallyCallback && (constructingCall || callee?.kind !== "finally-handler" || (callee.handler as {kind?: string})?.kind !== "callback"))
          throw new TypeError("Invalid cleanup callback frame owner.");
        if (finallyCallback) {
          const handler = callee!.handler as {callback: {id: number}; constructor: {id: number}};
          const progress = (heap[String((child.state as {id: number}).id)] as {entries: Record<string, unknown>}).entries;
          const saved = child.call as {tail?: true; callee: {id: number}; thisValue?: {id?: number}} | undefined;
          if (saved !== undefined && saved.tail !== true && (progress.phase === "callback" && saved.callee.id !== handler.callback.id ||
              progress.phase === "resolve" && saved.thisValue?.id !== handler.constructor.id))
            throw new TypeError("Invalid cleanup continuation owner.");
          if (progress.phase === "invoke") {
            const finish = heap[String((progress.handler as {id: number}).id)] as {action: unknown; handler: {value: unknown}};
            const args = (heap[String((invocation.args as {id: number}).id)] as {items: unknown[]}).items;
            const value = finish.handler.value;
            const expected = args.length === 0 ? {kind: "undefined"} : args[0];
            if (finish.action !== callee!.action) throw new TypeError("Invalid cleanup completion action.");
            if (!Object.is(value, expected) && (value === null || typeof value !== "object" ||
                expected === null || typeof expected !== "object" ||
                Object.keys(value).length !== Object.keys(expected).length ||
                Object.entries(expected).some(([key, entry]) => !Object.is((value as Record<string, unknown>)[key], entry))))
              throw new TypeError("Invalid cleanup completion value.");
          }
        }
        const aggregateSettlement = child.kind === "reflection-frame" && child.operation === "Promise.aggregate";
        if (aggregateSettlement) {
          const progress = heap[String((child.state as {id: number}).id)] as {entries: {value?: {id: number}}};
          const entry = heap[String((callee?.entry as {id: number} | undefined)?.id)] as {called?: boolean; aggregate?: {id: number}} | undefined;
          const aggregate = heap[String(entry?.aggregate?.id)] as {remaining?: number; method?: string; values?: {id: number}; capability: {resolve: {id: number}; reject: {id: number}}} | undefined;
          const value = heap[String(progress.entries.value?.id)] as {errorType?: string} | undefined;
          const call = child.call as {tail?: true; callee: {id: number}} | undefined;
          if (constructingCall || callee?.kind !== "aggregate-handler" || aggregate === undefined || (call === undefined
            ? progress.entries.value !== undefined || !(aggregate.method === "allSettled" && entry?.called === false && aggregate.remaining !== undefined && aggregate.remaining > 0 ||
                aggregate.method === "any" && entry?.called === true && aggregate.remaining === 0)
            : entry?.called !== true || aggregate.remaining !== 0 ||
              (aggregate.method === "any" ? value?.errorType !== "AggregateError" : progress.entries.value?.id !== aggregate.values?.id) ||
              call.tail !== true && call.callee.id !== aggregate.capability[aggregate.method === "any" ? "reject" : "resolve"].id))
            throw new TypeError("Invalid aggregate settlement frame owner.");
        }
        const promiseResolution = child.kind === "reflection-frame" && child.operation === "Promise.fulfill";
        if (promiseResolution) {
          const progress = heap[String((child.state as {id: number}).id)] as {entries: {promise?: {id: number}; thenable?: {id: number}}};
          if (constructingCall || callee?.action !== "fulfilled" || (callee.kind === "thenable-resolver"
              ? heap[String(progress.entries.thenable?.id)] !== callee
              : callee.kind !== "promise-resolver" || (callee.promise as {id: number}).id !== progress.entries.promise?.id))
            throw new TypeError("Invalid promise resolution frame owner.");
        }
        if (!(invocation === rootInvocation && expected?.kind === "field" && child.kind === "reflection-frame" && child.operation === "Reflect.defineProperty") && !hostAwait && !hostOutput && !finallyCallback && !aggregateSettlement && !promiseResolution && !proxyOperation && !boundConstruction && !classConstruction && !functionConstruction &&
            !(invocation === rootInvocation && (expected?.kind === "for-of" || expected?.kind === "yield-delegate") && expression.frame !== undefined && child.kind === "reflection-frame" && child.operation === "Promise.resolve") &&
            !(invocation === rootInvocation && expected?.kind === "class" && child.kind === "reflection-frame" &&
              child.operation === (expected.phase === "prototype" ? "Class.heritage" : expected.phase === "key" ? "Class.key" : "")) &&
            !(invocation === rootInvocation && (expected?.kind === "update" && !expected.conversion || expected?.kind === "identifier-assignment" && expected.operation !== undefined) &&
              expression.referenceKind === "object" && child.kind === "reflection-frame" && child.operation === "Reflect.has") &&
            !(invocation === rootInvocation && expected?.kind === "dynamic-import" && child.kind === "reflection-frame" && child.operation === "Import") && !(invocation === rootInvocation && expression.kind === "array-call" && expected?.kind === "call" && expected.member === true && child.kind === "reflection-frame" && child.operation === `Array.${String(expression.method)}`) &&
            !(invocation === rootInvocation && (expected?.kind === "await" || expected?.kind === "update" && !expected.conversion || expected?.kind === "binding" || expected?.kind === "identifier-assignment" && expected.operation !== undefined || expected?.kind === "member" || expected?.kind === "binary" || expected?.kind === "member-assignment") && child.kind === "reflection-frame" && child.operation === (expected.kind === "member-assignment" || expected.kind === "update" ? "Reflect.set" : expected.operation)) &&
            (callee?.kind !== "intrinsic" || callee.id !== JSON.stringify(child.kind === "reflection-frame" ? reflectionPaths[child.operation as keyof typeof reflectionPaths] : child.kind === "iterator-helper-frame" ? iteratorHelperPaths[child.operation as IteratorHelperOperation] : child.kind === "promise-then-frame" ? ["Promise","prototype","then"] : nativeStringPaths[child.method as NativeStringMethod])) ||
            Number(id) !== record.yieldNodeId || (!hostAwait && record.joinedAwait === undefined && record.syncFrame === undefined && record.checkpoint !== true && (record.executionRoot as {checkpoint?: true} | undefined)?.checkpoint !== true))
          throw new TypeError("Invalid native conversion frame owner.");
        if (child.call !== undefined) invocations.push(child.call as Record<string, unknown>);
        continue;
      }
      const classNode = callee?.kind === "guest-class" ? resolveOrigin(callee) as import("../parse.js").ClassNode : undefined;
      const constructor = classNode === undefined ? undefined : classConstructorNode(classNode);
      const calleeNodeId = classNode === undefined ? callee?.astNodeId : constructor?.nodeId;
      const nativeConstruction = invocation !== rootInvocation && invocation.construct === true;
      if ((invocation.constructThis !== undefined || invocation.construction !== undefined) && !nativeConstruction &&
          expected?.kind !== "new" && !(expected?.kind === "call" && expected.superCall === true))
        throw new TypeError("Unexpected tail construction adapter.");
      if (classNode !== undefined && invocation.tail === true) throw new TypeError("Tail calls cannot construct classes.");
      if (classNode !== undefined) {
        const constructionRef = (child.environment as {construction?: {id: number}} | undefined)?.construction;
        const construction = constructionRef === undefined ? undefined : heap[String(constructionRef.id)] as {kind: string; constructor: {id: number}; thisScope: {id: number}};
        if (construction?.kind !== "construction-environment" ||
            construction.constructor.id !== (invocation.callee as {id: number}).id)
          throw new TypeError("Invalid class construction frame owner.");
        const scopes = new Set<number>();
        let scope = child.scope as {id?: number};
        while (scope?.id !== undefined && !scopes.has(scope.id)) {
          scopes.add(scope.id);
          scope = (heap[String(scope.id)] as {parent: {id?: number}}).parent;
        }
        if (!scopes.has(construction.thisScope.id))
          throw new TypeError("Invalid class construction frame scope.");
      }
      const activationCallee = (child.syncFrame as {callee?: {id: number}} | undefined)?.callee;
      if (activationCallee !== undefined && activationCallee.id !== (invocation.callee as {id: number}).id)
        throw new TypeError("Invalid generator activation callee.");
      const parameters = (child.syncFrame as {parameters?: {args: {id: number}}} | undefined)?.parameters;
      if (parameters !== undefined) {
        const caller = invocation.args as {id: number};
        if (invocation === rootInvocation && expected?.kind === "tagged" && invocation.tail !== true) {
          const args = (heap[String(parameters.args.id)] as {items: unknown[]}).items;
          const substitutions = (heap[String(caller.id)] as {items: unknown[]}).items;
          const template = heap[String((args[0] as {id?: number})?.id)] as {templateNodeId?: number} | undefined;
          const tag = resolveOrigin({...record, astNodeId: Number(id)}) as {quasi?: {nodeId: number}};
          if (template?.templateNodeId !== tag.quasi?.nodeId || args.length !== substitutions.length + 1 ||
              substitutions.some((value, index) => {
                const actual = args[index + 1];
                if (value === actual) return false;
                if (value === null || actual === null || typeof value !== "object" || typeof actual !== "object") return true;
                const entries = Object.entries(value);
                return entries.length !== Object.keys(actual).length || entries.some(([key, entry]) => (actual as Record<string, unknown>)[key] !== entry);
              })) throw new TypeError("Invalid tagged parameter arguments.");
        } else if (parameters.args.id !== caller.id) throw new TypeError("Invalid function parameter arguments.");
      }
      const evalFrame = child.syncFrame !== undefined && child.executionRoot !== undefined;
      const generatorFrame = child.syncFrame === undefined && child.asyncFunction !== true && (child.checkpoint === true || child.joinedAwait !== undefined);
      if (evalFrame) {
        const source = heap[String((child.dynamicSource as {id: number}).id)] as {body: string};
        const args = heap[String((invocation.args as {id: number}).id)] as {items: unknown[]};
        const scope = heap[String((child.scope as {id: number}).id)] as {parent: {id: number}; functionBoundary: boolean};
        const parentId = (child.closureScope as {id: number}).id;
        const compiled = dynamicNodeSources.get(resolveOrigin(child) as object);
        if (args.items[0] !== source.body || compiled?.kind !== "eval" ||
            (child.executionRoot as {strict: boolean}).strict !== compiled.strict || scope.functionBoundary !== compiled.strict)
          throw new TypeError("Invalid eval frame source or strictness.");
        const direct = invocation.tail !== true && expected?.kind === "call" && expected.directEval && callee?.realm === record.realm;
        const parent = heap[String(parentId)] as {globalEnvironment?: boolean; parent: {id?: number}};
        if (scope.parent.id !== parentId || (direct ? parentId !== (record.suspendedScope as {id: number}).id
            : callee?.globalScope !== undefined ? (callee.globalScope as {id: number}).id !== parentId
            : parent.globalEnvironment !== true && parent.parent?.id !== undefined))
          throw new TypeError("Invalid eval frame scope.");
      }
      if (invocation === rootInvocation && expected?.kind === "iterator-acquire") {
        const sameValue = (left: unknown, right: unknown) => {
          if (left === right) return true;
          if (left === null || right === null || typeof left !== "object" || typeof right !== "object") return false;
          const entries = Object.entries(left);
          return entries.length === Object.keys(right).length && entries.every(([key, value]) => (right as Record<string, unknown>)[key] === value);
        };
        const receiver = expression.phase === "next" ? expression.iteratorObject : expression.value;
        const property = expression.property === undefined ? undefined : (heap[String((expression.property as {id:number}).id)] as {entries:{phase:string}}).entries;
        if (expression.async !== expected.async || (invocation.tail !== true &&
            ((expression.phase === undefined && !sameValue(invocation.callee, expression.factory)) ||
              (property === undefined || property.phase === "accessor") && !sameValue(invocation.thisValue, receiver) || evalFrame)))
          throw new TypeError("Invalid iterator factory frame owner.");
      }
      if (invocation === rootInvocation && (expected?.kind === "for-of" || expected?.kind === "yield-delegate" || expected?.kind === "spread" || expected?.kind === "array-pattern")) {
        let iterator = expression.iterator as {kind: string; inner?: unknown; value: {id: number}; next?: {id: number}};
        const adapted = iterator.kind === "async-from-sync" ? iterator as unknown as {
          operation?: {lookup?: {id: number}}; read?: {iteration: {id: number}; getter?: {id: number}; lookup?: {id: number}}; cleanup?: {callee: {id: number}}
        } : undefined;
        const adaptedRead = adapted?.read;
        if (iterator.kind === "async-from-sync") iterator = iterator.inner as typeof iterator;
        const next = expected.kind === "spread" ? true : expected.kind === "array-pattern" ? expression.phase === "value" : expected.kind === "for-of" ? expression.phase === "next"
          : expression.phase === "await" && (expression.completion as {type: string}).type === "normal";
        const resultGetter = expression.iteration !== undefined || adaptedRead !== undefined;
        const receiver = adaptedRead?.iteration ?? (resultGetter ? expression.iteration as {id: number} : iterator.value);
        const property = (expression.closeProperty ?? expression.readProperty ?? expression.property ?? adaptedRead?.lookup ?? adapted?.operation?.lookup) as {id: number} | undefined;
        const proxyRead = (expected.kind === "array-pattern" || expected.kind === "for-of" || expected.kind === "yield-delegate") && property !== undefined &&
          (invocation.property as {id?: number} | undefined)?.id === property.id &&
          (heap[String(property.id)] as {entries: {phase: string}}).entries.phase !== "accessor";
        if ((expected.kind === "spread" ? false : expected.kind === "array-pattern" ? expression.phase !== "value" && expression.phase !== "close" : expected.kind === "for-of" ? expression.phase !== "next" && expression.phase !== "close" && expression.phase !== "read" : expression.phase !== "await" && expression.phase !== "close" && expression.phase !== "read") || iterator.kind !== "guest" ||
            (invocation.tail !== true && (invocation.proxyTarget === undefined && !proxyRead && receiver.id !== (invocation.thisValue as {id?: number})?.id ||
            (next && !resultGetter && adapted?.cleanup === undefined && iterator.next?.id !== (invocation.callee as {id: number}).id) ||
            (adaptedRead?.getter !== undefined && adaptedRead.getter.id !== (invocation.callee as {id: number}).id) ||
            (adapted?.cleanup !== undefined && adapted.cleanup.callee.id !== (invocation.callee as {id: number}).id) || evalFrame)))
          throw new TypeError("Invalid iterator operation frame owner.");
      }
      if (callee === undefined || Number(id) !== record.yieldNodeId || (expected?.kind !== "field" && expected?.kind !== "class" && expected?.kind !== "declaration" && expected?.kind !== "await" && expected?.kind !== "dynamic-import" && expected?.kind !== "binding" && expected?.kind !== "update" && expected?.kind !== "unary" && expected?.kind !== "template" && expected?.kind !== "identifier-assignment" && expected?.kind !== "member-assignment" && expected?.kind !== "binary" && expected?.kind !== "member" && expected?.kind !== "call" && expected?.kind !== "tagged" && expected?.kind !== "new" && expected?.kind !== "for-in" && expected?.kind !== "for-of" && expected?.kind !== "yield-delegate" && expected?.kind !== "spread" && expected?.kind !== "object-spread" && expected?.kind !== "object-rest" && expected?.kind !== "array-pattern" && expected?.kind !== "object-pattern" && expected?.kind !== "object" && expected?.kind !== "iterator-acquire") ||
          (record.joinedAwait === undefined && record.syncFrame === undefined && record.checkpoint !== true && (record.executionRoot as {checkpoint?: true} | undefined)?.checkpoint !== true) ||
          (generatorFrame ? callee.kind !== "intrinsic" || !["next", "return", "throw"].some(method => callee.id === JSON.stringify([child.async ? "%AsyncGeneratorPrototype%" : "%GeneratorPrototype%", method])) ||
            (invocation.tail !== true && !("conversion" in expected && expected.conversion === true) && !(expected.kind === "binary" && expected.operation === "instanceof") && expected.kind !== "class" && expected.kind !== "declaration" && expected.kind !== "await" && expected.kind !== "dynamic-import" && expected.kind !== "binding" && !(expected.kind === "identifier-assignment" && expected.operation === "Reflect.set") && expected.kind !== "call" && !(expected.kind === "new" && invocation !== rootInvocation) && expected.kind !== "tagged" && expected.kind !== "for-in" && expected.kind !== "for-of" && expected.kind !== "yield-delegate" && expected.kind !== "spread" && expected.kind !== "object-spread" && expected.kind !== "object-rest" && expected.kind !== "array-pattern" && expected.kind !== "object-pattern" && expected.kind !== "iterator-acquire") || (invocation.thisValue as {id?: number})?.id !== (invocation.frame as {id: number}).id :
          evalFrame ? callee?.kind !== "intrinsic" || callee.id !== '["eval"]' || (invocation.tail !== true && expected.kind !== "call" && !("conversion" in expected && expected.conversion === true)) :
            (callee?.kind !== "guest-function" && (callee?.kind !== "guest-class" || (!nativeConstruction && expected.kind !== "new" && !(expected.kind === "call" && expected.superCall === true)))) || child.astNodeId !== calleeNodeId ||
            (child.closureScope as {id: number}).id !== (callee.scope as {id: number}).id ||
            (child.dynamicSource as {id: number} | undefined)?.id !== (callee.dynamicSource as {id: number} | undefined)?.id) ||
          (!generatorFrame && child.realm !== callee.realm))
        throw new TypeError("Invalid synchronous call frame ownership.");
    }
    }
    if (expected?.kind === "regex-literal") {
      const slash = expected.raw.lastIndexOf("/"), units = (expected.raw.length - 2) * 2;
      if ((expression.index as number) > units) throw new TypeError("Invalid RegExp literal progress.");
      validateRegexParser(expression.parser, expected.raw.slice(1, slash), expected.raw.slice(slash + 1), (value, kinds) => {
        const target = heap[String((value as {id: number}).id)] as Record<string, unknown>;
        if (target === undefined || kinds !== undefined && !kinds.includes(String(target.kind))) throw new TypeError("Invalid RegExp parser reference.");
        return target;
      }, expression.index === units);
    }
    const compatibleKind = expected?.kind === expression.kind ||
      (expected?.kind === "for-of" && (expression.kind === "for-of-iterator" || (!expected.async && expression.kind === "for-of-array"))) ||
      (expected?.kind === "call" && expected.member === true && expression.kind === "array-call");
    if (expected === undefined || !compatibleKind ||
        ((expected.kind === "array" || expected.kind === "call" || expected.kind === "new" || expected.kind === "tagged" || expected.kind === "object") && expression.phase !== expected.phase) ||
        (expected.kind === "bigint-literal" && (expression.index as number) > expected.length) ||
        (expected.kind === "await" && expected.phase !== (expression.phase ?? "await")) ||
        (expected.kind === "update" && (expected.member !== (expression.referenceKind === "member") ||
          expected.privateName !== expression.privateName || expected.superReceiver !== Object.hasOwn(expression, "superReceiver") ||
          expected.conversion !== (expression.frame === undefined))) ||
        (expected.kind !== "regex-literal" && expected.kind !== "bigint-literal" && expected.kind !== "field" && expected.kind !== "await" && expected.kind !== "binding" && expected.kind !== "update" && expected.kind !== "unary" && expected.kind !== "iterator-acquire" && expected.kind !== "dynamic-import" && expected.kind !== "binary" && expected.kind !== "yield-delegate" && expected.kind !== "spread" && expected.kind !== "object-spread" && expected.kind !== "object-rest" && expected.kind !== "pattern-source" && expected.kind !== "identifier-assignment" && expected.kind !== "member" && expected.kind !== "member-assignment" && expected.kind !== "for" && expected.kind !== "for-in" && expected.kind !== "for-of" && expected.index !== expression.index) ||
        ((expected.kind === "yield-delegate" || expected.kind === "iterator-acquire") && expected.async !== expression.async) ||

        (expected.kind === "class" && (expected.phase !== expression.phase || expected.keys !== (expression.keys as unknown[]).length)) ||
        (expected.kind === "switch" && (expected.phase !== expression.phase || expected.statementIndex !== expression.statementIndex)) ||
        ((expected.kind === "for" || expected.kind === "for-of") && expected.phase !== expression.phase) ||
        (expected.kind === "for-in" && expected.phase !== (expression.phase ?? "body")) ||
        (expected.kind === "object-pattern" && expected.key !== (expression.phase === "key")) ||
        ((expected.kind === "object-pattern" || expected.kind === "array-pattern") &&
          (((expression.phase === "binding" || expression.phase === "value") ? expected.privateName : undefined) !== expression.privateName ||
            (Object.hasOwn(expression, "superReceiver") && expected.superReceiver !== true))) ||
        (expected.kind === "for-of" && expression.kind === "for-of-iterator" && expected.async !== expression.async) ||
        (expected.kind === "member-assignment" && (expected.key !== Object.hasOwn(expression, "key") ||
          expected.privateName !== expression.privateName ||
          expected.superReceiver !== Object.hasOwn(expression, "superReceiver"))) ||
        (expected.kind === "member" && expected.superReceiver !== Object.hasOwn(expression, "superReceiver")) ||
        (expected.kind === "object" && (expected.key !== Object.hasOwn(expression, "key") ||
          Object.hasOwn(expression, "current") && ((!checkpoint && record.syncFrame === undefined) ||
            (expression.lookup !== undefined ? expected.prototype !== record.yieldNodeId :
              expected.accessor !== record.yieldNodeId ||
              (heap[String((expression.current as {id: number}).id)] as {astNodeId: number}).astNodeId !== expected.accessor)))))
      throw new TypeError("Invalid generator AST identity: unrelated expression continuation");
  }
  if (!joinedAwaitOwner) throw new TypeError("Joined host wait does not match its suspended call.");
}
