import "./node-require-shim.js";
import {
  createServer,
  JSON_RPC_ERROR_CODES,
  ToolError,
  toContentBlocks,
  type CustomMethodHandler,
  type ContentItem,
  type ToolHandler,
  type ToolReturn,
  type SDKTransport,
  type Server as TinyServer,
  type TypedSchema,
  type TypedOutputSchema,
  type HandlerRequestContext
} from "tiny-stdio-mcp-server";
import { cloneDefaultValue, compileJsonSchema, formatIssues, isPlainRecord, nativeJsonSchema, toJsonSchema, unicodeLength, validate, type AnySchema, type JsonSchema, type NativeSchema, type ObjectSchema } from "toolcraft-schema";
import type {
  Command,
  Group,
  HandlerFs,
  LogLevel,
  RuntimeLoggerInput,
  ToolAnnotations
} from "./index.js";
import { createHttpErrorEnvelope, isHttpErrorLike } from "./api-error-summary.js";
import {
  ToolcraftBugError,
  UserError,
  assertCommandRequirements,
  resolveCommandSecrets
} from "./index.js";
import { writeErrorReport, type ErrorReportsOption } from "./error-report.js";
import {
  ApprovalDeclinedError,
  type HumanInLoopPending,
  type HumanInLoopRuntime
} from "./human-in-loop/types.js";
import { assertHumanInLoopWired, mergeApprovalsRoot } from "./human-in-loop/wiring.js";
import { hasMcpProxyGroups, resolveMcpProxies } from "./mcp-proxy.js";
import { isMCPResult } from "./mcp-result.js";
import { getExpectedNumberDescription, isValidNumberSchemaValue } from "./number-schema.js";
import { validateAppliedDefault } from "./applied-default.js";
import { findEntrypointPackageMetadata } from "./package-metadata.js";
import { filterSchemaForScope } from "./schema-scope.js";
import { validateCasedSchemaMembers } from "./schema-member-names.js";
import { enableSourceMaps } from "./stack-trim.js";
import { suggest } from "./suggest.js";
import { throwValidationErrors, type ValidationError } from "./validation-errors.js";
import { resolveDiscriminatedBranch } from "./discriminator.js";
import { validateUnionSchema } from "./union-validation.js";
import { createRuntimeLogger } from "./runtime-logging.js";
import { createEnv, createFs, validateServices } from "./runtime/io.js";
import { createManagedStream, type ToolcraftStream } from "./stream.js";

type Casing = "snake" | "camel";
type CmdkitServer = Omit<TinyServer, "connect"> & {
  connect(transport: SDKTransport): Promise<void>;
};
type InvocationServicesResolver<TServices extends object> = (
  context: unknown
) => Partial<TServices> | Promise<Partial<TServices>>;
interface MCPServerRuntime<TServices extends object> {
  supportsStreaming?: boolean;
  createServer?(options: {
    name: string;
    version: string;
    instructions?: string;
    validateToolArguments: false;
  }): TinyServer;
  getRequestContext?(): unknown;
  requestServices?: InvocationServicesResolver<TServices>;
  requestFs?(context: unknown): HandlerFs | Promise<HandlerFs>;
}
type ToolContent = ContentItem;

export const MCP_STREAM_METHODS = {
  list: "toolcraft/streams/list",
  subscribe: "toolcraft/streams/subscribe",
  unsubscribe: "toolcraft/streams/unsubscribe",
  notification: "notifications/toolcraft/stream"
} as const;

interface ToolDefinition<TServices extends object> {
  annotations?: ToolAnnotations;
  _meta?: Record<string, unknown>;
  command: Command<TServices, any, any, any>;
  commandPath: string;
  description: string;
  inputSchema: JsonSchema;
  paramsSchema: ObjectSchema<any>;
  name: string;
  title?: string;
  outputSchema?: JsonSchema;
  resultSchema?: AnySchema;
}

export interface RunMCPOptions<TServices extends object = Record<string, unknown>> {
  instructions?: string;
  apiVersion?: string;
  approvals?: boolean;
  env?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  fs?: HandlerFs;
  name: string;
  version?: string;
  humanInLoop?: HumanInLoopRuntime;
  projectRoot?: string;
  logLevel?: LogLevel;
  logger?: RuntimeLoggerInput;
  /**
   * Optional allowlist of MCP tool names or group prefixes.
   *
   * Tool names always use `__`-joined snake_case path segments, for example
   * `root__bot__create`.
   *
   * Passing a group prefix like `root__bot` includes every descendant tool in
   * that subtree.
   */
  tools?: string[];
  /**
   * Omit the root group name from MCP tool names for a single root group.
   *
   * Defaults to false, so existing MCP tool names keep the root group prefix.
   */
  omitRootToolNamePrefix?: boolean;
  services?: TServices;
  errorReports?: ErrorReportsOption;
  /**
   * Controls MCP input-schema key casing and accepted argument-key casing.
   *
   * This does not change tool names. Tool names always stay `__`-joined
   * snake_case path segments.
   */
  casing?: Casing;
}

function normalizeRoots<TServices extends object>(
  roots: Group<TServices> | Group<TServices>[]
): Group<TServices> {
  if (!Array.isArray(roots)) {
    return roots;
  }

  return {
    kind: "group",
    name: "",
    aliases: [],
    secrets: {},
    children: roots
  };
}

function splitWords(value: string): string[] {
  const words: string[] = [];
  let current = "";

  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    const lower = char.toLowerCase();
    const upper = char.toUpperCase();
    const isSeparator = char === "-" || char === "_" || char === " " || char === ".";

    if (isSeparator) {
      if (current.length > 0) {
        words.push(current.toLowerCase());
        current = "";
      }
      continue;
    }

    const isUppercase = char !== lower && char === upper;
    const previous = value[index - 1];
    const next = value[index + 1];
    const previousIsLowercase =
      previous !== undefined &&
      previous === previous.toLowerCase() &&
      previous !== previous.toUpperCase();
    const nextIsLowercase =
      next !== undefined && next === next.toLowerCase() && next !== next.toUpperCase();

    if (isUppercase && current.length > 0 && (previousIsLowercase || nextIsLowercase)) {
      words.push(current.toLowerCase());
      current = char;
      continue;
    }

    current += char;
  }

  if (current.length > 0) {
    words.push(current.toLowerCase());
  }

  return words;
}

function formatSegment(segment: string, casing: Casing): string {
  const words = splitWords(segment);

  if (casing === "snake") {
    return words.join("_");
  }

  return words
    .map((word, index) => (index === 0 ? word : `${word[0]?.toUpperCase() ?? ""}${word.slice(1)}`))
    .join("");
}

function unwrapOptional(schema: AnySchema): AnySchema {
  if (schema.kind === "optional") {
    return unwrapOptional(schema.inner);
  }

  return schema;
}

function isOptional(schema: AnySchema): boolean {
  return schema.kind === "optional";
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatAvailableList(values: Iterable<string>): string {
  return `Available: ${[...values].sort().join(", ")}.`;
}

function applySchemaCasing(
  source: AnySchema,
  casing: Casing,
  direction: "input" | "output" = "output",
  schema = toJsonSchema(source)
): JsonSchema {
  const canonical = unwrapOptional(source);
  if ((canonical as NativeSchema)[nativeJsonSchema] !== undefined) return schema;
  const branches = canonical.kind === "oneOf"
    ? Object.values(canonical.branches)
    : canonical.kind === "union" ? canonical.branches : [];
  const oneOf = schema.oneOf?.map((child, index) => {
    const branch = branches[index];
    if (branch === undefined) return child;
    const converted = applySchemaCasing(branch, casing, direction, child);
    if (canonical.kind === "oneOf" && child.default !== undefined) {
      converted.default = serializeResultValue(canonical, cloneDefaultValue(child.default), casing, "default", []);
      if (!validate({ kind: "json" }, converted.default).ok) delete converted.default;
    }
    return converted;
  });
  const additionalProperties =
    canonical.kind === "record"
      ? applySchemaCasing(canonical.value, casing, direction, schema.additionalProperties as JsonSchema)
      : schema.additionalProperties;
  const metadata: JsonSchema = { ...schema };
  if (schema.default !== undefined) {
    metadata.default = serializeResultValue(canonical, cloneDefaultValue(canonical.default), casing, "default", []);
    if (!validate({ kind: "json" }, metadata.default).ok) delete metadata.default;
  }

  if (canonical.kind !== "object") {
    if (canonical.kind === "array") {
      return {
        ...metadata,
        ...(additionalProperties === undefined ? {} : { additionalProperties }),
        items: applySchemaCasing(canonical.item, casing, direction, schema.items),
        ...(oneOf === undefined ? {} : { oneOf })
      };
    }

    return {
      ...metadata,
      ...(additionalProperties === undefined ? {} : { additionalProperties }),
      ...(oneOf === undefined ? {} : { oneOf })
    };
  }

  const properties = Object.fromEntries(
    Object.entries(schema.properties ?? {}).map(([key, value]) => [
      formatSegment(key, casing),
      Object.prototype.hasOwnProperty.call(canonical.shape, key)
        ? applySchemaCasing(canonical.shape[key] as AnySchema, casing, direction, value)
        : value
    ])
  );
  const required = schema.required
    ?.filter((key) => direction === "output"
      || !Object.hasOwn(canonical.shape, key)
      || unwrapOptional(canonical.shape[key] as AnySchema).default === undefined)
    .map((key) => formatSegment(key, casing));
  const aliasConditions: JsonSchema[] = direction === "input" && canonical.additionalProperties === true
    ? Object.entries(canonical.shape).flatMap(([key, child]) => {
      const childSchema = child as AnySchema;
      const callerKey = formatSegment(key, casing);
      return callerKey !== key && isOptional(childSchema) && unwrapOptional(childSchema).default === undefined
        ? [{ anyOf: [{ not: { required: [key] } }, { required: [callerKey] }] }]
        : [];
    })
    : [];

  return {
    ...metadata,
    ...(additionalProperties === undefined ? {} : { additionalProperties }),
    properties,
    ...(aliasConditions.length === 0 ? {} : { allOf: [...(schema.allOf ?? []), ...aliasConditions] }),
    ...(required === undefined ? {} : { required }),
    ...(oneOf === undefined ? {} : { oneOf })
  };
}

function collectParamSummaries(
  schema: ObjectSchema<any>,
  casing: Casing,
  path: string[] = [],
  inheritedOptional = false
): string[] {
  const summaries: string[] = [];

  for (const [key, rawChildSchema] of Object.entries(schema.shape) as Array<[string, AnySchema]>) {
    const childSchema = unwrapOptional(rawChildSchema);
    const nextPath = [...path, formatSegment(key, casing)];
    const optional = inheritedOptional || isOptional(rawChildSchema) || childSchema.default !== undefined;

    if (childSchema.kind === "object") {
      summaries.push(...collectParamSummaries(childSchema, casing, nextPath, optional));
      continue;
    }

    summaries.push(`${nextPath.join(".")}${optional ? "" : " (required)"}`);
  }

  return summaries;
}

function buildToolDescription(
  description: string | undefined,
  params: ObjectSchema<any>,
  examples: Command<any, any, any, any>["examples"],
  commandName: string,
  casing: Casing
): string {
  const summary = collectParamSummaries(params, casing);
  const parameterSummary = summary.length === 0 ? "" : `Parameters: ${summary.join(", ")}.`;
  const exampleSummary =
    examples.length === 0
      ? ""
      : `\n\nExamples:\n${examples
          .map(
            (example) =>
              `- ${example.title}: ${commandName} ${formatMcpExampleParams(example.params)}`
          )
          .join("\n")}`;

  if (description === undefined) {
    return `${parameterSummary}${exampleSummary}`;
  }

  if (parameterSummary.length === 0) {
    return `${description}${exampleSummary}`;
  }

  return `${description} ${parameterSummary}${exampleSummary}`;
}

function formatMcpExampleParams(params: Record<string, unknown>): string {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${formatMcpExampleValue(value)}`)
    .join(" ");
}

function formatMcpExampleValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  return JSON.stringify(value);
}

function matchesAllowlist(toolName: string, allowlist: string[] | undefined): boolean {
  if (allowlist === undefined) {
    return true;
  }

  const segments = toolName.split("__");
  const candidates = segments.map((_segment, index) => segments.slice(0, index + 1).join("__"));
  return candidates.some((candidate) => allowlist.includes(candidate));
}

function formatToolName(path: string[]): string {
  return path.map((segment) => formatSegment(segment, "snake")).join("__");
}

function enumerateTools<TServices extends object>(
  root: Group<TServices>,
  casing: Casing,
  allowlist: string[] | undefined,
  omitRootToolNamePrefix: boolean
): ToolDefinition<TServices>[] {
  const tools: ToolDefinition<TServices>[] = [];
  const commandPathsByToolName = new Map<string, string>();

  function visit(
    node: Command<TServices, any, any, any> | Group<TServices>,
    toolPath: string[],
    commandPath: string[]
  ): void {
    if (node.kind === "command") {
      if (!node.scope.includes("mcp")) {
        return;
      }

      const name = formatToolName([...toolPath, node.name]);
      const params = filterSchemaForScope(node.params, "mcp");
      if (!matchesAllowlist(name, allowlist)) {
        return;
      }

      if (params === undefined || params.kind !== "object") {
        throw new ToolcraftBugError(
          `command "${name}" must define an object params schema for MCP.`
        );
      }

      validateCasedSchemaMembers(params, (key) => formatSegment(key, casing), "MCP field");
      if (node.result !== undefined) {
        validateCasedSchemaMembers(node.result, (key) => formatSegment(key, casing), "MCP field");
      }
      if (node.stream !== undefined) {
        validateCasedSchemaMembers(node.stream.event, (key) => formatSegment(key, casing), "MCP field");
      }

      const resolvedCommandPath = [...commandPath, node.name].join(".");
      const existingPath = commandPathsByToolName.get(name);
      if (existingPath !== undefined) {
        throw new UserError(
          `MCP commands "${existingPath}" and "${resolvedCommandPath}" use conflicting tool name "${name}".`
        );
      }

      commandPathsByToolName.set(name, resolvedCommandPath);

      tools.push({
        ...(node.annotations === undefined ? {} : { annotations: { ...node.annotations } }),
        ...(node._meta === undefined ? {} : { _meta: cloneDefaultValue(node._meta) }),
        command: node,
        commandPath: resolvedCommandPath,
        name,
        ...(node.title === undefined ? {} : { title: node.title }),
        description: buildToolDescription(
          node.description,
          params,
          node.examples,
          node.name,
          casing
        ),
        inputSchema: applySchemaCasing(params, casing, "input"),
        paramsSchema: params,
        ...(node.result === undefined
          ? {}
          : {
              outputSchema: applySchemaCasing(node.result, casing),
              resultSchema: node.result
            })
      });
      return;
    }

    const nextToolPath = [...toolPath, node.name];
    const nextCommandPath = [...commandPath, node.name];

    for (const child of node.children) {
      visit(child, nextToolPath, nextCommandPath);
    }
  }

  const rootPath = omitRootToolNamePrefix || root.name.length === 0 ? [] : [root.name];

  for (const child of root.children) {
    visit(child, rootPath, []);
  }

  return tools;
}

function isHumanInLoopPending(result: unknown): result is HumanInLoopPending {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { status?: unknown }).status === "pending-approval" &&
    typeof (result as { approvalId?: unknown }).approvalId === "string" &&
    typeof (result as { message?: unknown }).message === "string" &&
    typeof (result as { enqueuedAt?: unknown }).enqueuedAt === "string"
  );
}

function renderPendingApproval(pending: HumanInLoopPending): {
  isError: false;
  content: ToolContent[];
} {
  return {
    isError: false,
    content: [
      {
        type: "text",
        text: `Queued for human approval (id: ${pending.approvalId}). Track with \`toolcraft approvals show --approval-id ${pending.approvalId}\`.`
      },
      {
        type: "text",
        text: JSON.stringify(pending)
      }
    ]
  };
}

function renderDeclinedApproval(error: ApprovalDeclinedError): {
  isError: true;
  content: ToolContent[];
} {
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: error.reason === undefined ? "Declined." : `Declined: ${error.reason}`
      },
      {
        type: "text",
        text: JSON.stringify({
          outcome: "declined",
          reason: error.reason,
          commandPath: error.commandPath
        })
      }
    ]
  };
}

function formatEnumError(
  value: unknown,
  schema: Extract<AnySchema, { kind: "enum" }>,
  label: string
): string {
  const suggestionLine =
    typeof value === "string"
      ? formatEnumSuggestionLine(
          value,
          schema.values.map((candidate) => String(candidate))
        )
      : " ";
  return `Invalid value for "${label}".${suggestionLine}Expected one of: ${schema.values.map((candidate) => String(candidate)).join(", ")}, got ${describeReceived(value)}.`;
}

function formatEnumSuggestionLine(value: string, values: readonly string[]): string {
  const suggestions = suggest(value, values);
  return suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?\n` : " ";
}

function describeReceived(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "missing";
  if (Array.isArray(value)) return `array(${value.length})`;
  if (typeof value === "object") return isPlainRecord(value) ? "object" : "non-plain object";
  if (typeof value === "string") {
    const s = value.length > 40 ? `${value.slice(0, 40)}…` : value;
    return `${JSON.stringify(s)}`;
  }
  return JSON.stringify(value);
}

function validateNativeMCPValue(schema: AnySchema, value: unknown, label: string, errors: ValidationError[]): unknown {
  const result = validate(schema, value);
  if (!result.ok) {
    errors.push(...result.issues.map((issue) => ({
      path: [label, ...issue.path].filter((part) => part !== "").join("."),
      message: formatIssues([issue])
    })));
  }
  return value;
}

function validateSchemaValue(
  schema: AnySchema,
  value: unknown,
  casing: Casing,
  label: string,
  errors: ValidationError[]
): unknown {
  const unwrappedSchema = unwrapOptional(schema);

  if (isOptional(schema) && value === undefined) {
    return validateAppliedDefault(unwrappedSchema, label, errors);
  }

  if ((unwrappedSchema as NativeSchema)[nativeJsonSchema] !== undefined) {
    return validateNativeMCPValue(unwrappedSchema, value, label, errors);
  }

  if (value === null && unwrappedSchema.nullable === true) {
    return null;
  }

  switch (unwrappedSchema.kind) {
    case "string":
      if (typeof value !== "string") {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected a string, got ${describeReceived(value)}.`
        });
      } else {
        validateStringConstraints(unwrappedSchema, value, label, errors);
      }
      return value;

    case "number":
      if (!isValidNumberSchemaValue(value, unwrappedSchema)) {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected ${getExpectedNumberDescription(unwrappedSchema)}, got ${describeReceived(value)}.`
        });
      }
      return value;

    case "boolean":
      if (typeof value !== "boolean") {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected a boolean, got ${describeReceived(value)}.`
        });
      }
      return value;

    case "enum":
      if (!unwrappedSchema.values.includes(value as never)) {
        errors.push({ path: label, message: formatEnumError(value, unwrappedSchema, label) });
      }
      return value;

    case "array":
      if (!Array.isArray(value)) {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected an array, got ${describeReceived(value)}.`
        });
        return value;
      }
      validateArrayConstraints(unwrappedSchema, value, label, errors);
      return value.map((item, index) =>
        validateSchemaValue(unwrappedSchema.item, item, casing, `${label}[${index}]`, errors)
      );

    case "object":
      return validateObjectSchema(unwrappedSchema, value, casing, label, errors);

    case "json": {
      const validation = validate(unwrappedSchema, value);
      if (!validation.ok) {
        errors.push(...validation.issues.map((issue) => ({ path: label, message: issue.message })));
      }
      return value;
    }

    case "record": {
      if (!isPlainRecord(value)) {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected an object, got ${describeReceived(value)}.`
        });
        return value;
      }
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          validateSchemaValue(unwrappedSchema.value, item, casing, `${label}.${key}`, errors)
        ])
      );
    }

    case "oneOf": {
      const resolved = resolveDiscriminatedBranch(
        unwrappedSchema, value, formatSegment(unwrappedSchema.discriminator, casing), label, errors
      );
      if (resolved === undefined) {
        return value;
      }
      return {
        ...validateObjectSchema(resolved.branch, resolved.value, casing, label, errors),
        [unwrappedSchema.discriminator]: resolved.discriminator
      };
    }

    case "union": {
      return validateUnionSchema(unwrappedSchema, value, label, errors, (branch, branchErrors) =>
        validateObjectSchema(branch, value, casing, label, branchErrors)
      );
    }
  }
}

function validateStringConstraints(
  schema: Extract<AnySchema, { kind: "string" }>,
  value: string,
  label: string,
  errors: ValidationError[]
): void {
  const length = unicodeLength(value);
  if (schema.minLength !== undefined && length < schema.minLength) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}". Expected a string with length at least ${schema.minLength}, got string with length ${length}.`
    });
  }

  if (schema.maxLength !== undefined && length > schema.maxLength) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}". Expected a string with length at most ${schema.maxLength}, got string with length ${length}.`
    });
  }

  if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}": "${value}" does not match pattern "${schema.pattern}".`
    });
  }
}

function validateArrayConstraints(
  schema: Extract<AnySchema, { kind: "array" }>,
  value: unknown[],
  label: string,
  errors: ValidationError[]
): void {
  if (schema.minItems !== undefined && value.length < schema.minItems) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}". Expected an array with at least ${schema.minItems} items, got array(${value.length}).`
    });
  }

  if (schema.maxItems !== undefined && value.length > schema.maxItems) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}". Expected an array with at most ${schema.maxItems} items, got array(${value.length}).`
    });
  }
}

function validateObjectSchema(
  schema: ObjectSchema<any>,
  value: unknown,
  casing: Casing,
  label: string,
  errors: ValidationError[]
): Record<string, unknown> {
  if ((schema as NativeSchema)[nativeJsonSchema] !== undefined) {
    return validateNativeMCPValue(schema, value, label, errors) as Record<string, unknown>;
  }
  if (!isPlainRecord(value)) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}". Expected an object, got ${describeReceived(value)}.`
    });
    return {};
  }

  const result: Record<string, unknown> = {};
  const expectedKeys = new Map<string, [string, AnySchema]>();

  for (const [key, childSchema] of Object.entries(schema.shape) as Array<[string, AnySchema]>) {
    expectedKeys.set(formatSegment(key, casing), [key, childSchema]);
  }

  for (const key of Object.keys(value)) {
    if (!expectedKeys.has(key)) {
      if (schema.additionalProperties === true) {
        Object.defineProperty(result, key, {
          value: value[key],
          enumerable: true,
          configurable: true,
          writable: true
        });
        continue;
      }
      const fieldLabel = label.length === 0 ? key : `${label}.${key}`;
      errors.push({
        path: fieldLabel,
        message: `Unexpected parameter "${fieldLabel}". ${formatAvailableList(
          [...expectedKeys.keys()].map((expectedKey) =>
            label.length === 0 ? expectedKey : `${label}.${expectedKey}`
          )
        )}`
      });
    }
  }

  for (const [inputKey, [outputKey, rawChildSchema]] of expectedKeys.entries()) {
    const childSchema = unwrapOptional(rawChildSchema);
    const hasValue = Object.prototype.hasOwnProperty.call(value, inputKey);
    const fieldLabel = label.length === 0 ? inputKey : `${label}.${inputKey}`;

    if (!hasValue || (isOptional(rawChildSchema) && value[inputKey] === undefined)) {
      if (childSchema.default !== undefined) {
        Object.defineProperty(result, outputKey, {
          value: validateAppliedDefault(childSchema, fieldLabel, errors),
          enumerable: true,
          configurable: true,
          writable: true
        });
        continue;
      }

      if (isOptional(rawChildSchema)) {
        if (inputKey !== outputKey && Object.hasOwn(result, outputKey)) {
          const aliasLabel = label.length === 0 ? outputKey : `${label}.${outputKey}`;
          errors.push({
            path: aliasLabel,
            message: `Unexpected parameter "${aliasLabel}". Use "${fieldLabel}" for this declared parameter.`
          });
        }
        continue;
      }

      errors.push({ path: fieldLabel, message: `Missing required parameter "${fieldLabel}".` });
      continue;
    }

    Object.defineProperty(result, outputKey, {
      value: validateSchemaValue(rawChildSchema, value[inputKey], casing, fieldLabel, errors),
      enumerable: true,
      configurable: true,
      writable: true
    });
  }

  return result;
}

function validateToolArguments(
  schema: ObjectSchema<any>,
  argumentsValue: Record<string, unknown> | undefined,
  casing: Casing
): Record<string, unknown> {
  const errors: ValidationError[] = [];
  const result = validateObjectSchema(schema, argumentsValue ?? {}, casing, "", errors);
  throwValidationErrors(errors);
  return result;
}

function serializeResultValue(
  schema: AnySchema,
  value: unknown,
  casing: Casing,
  label: string,
  errors: ValidationError[]
): unknown {
  const unwrappedSchema = unwrapOptional(schema);

  if ((unwrappedSchema as NativeSchema)[nativeJsonSchema] !== undefined) {
    return validateNativeMCPValue(unwrappedSchema, value, label, errors);
  }

  if (isOptional(schema) && value === undefined) {
    return unwrappedSchema.default === undefined
      ? undefined
      : serializeResultValue(unwrappedSchema, cloneDefaultValue(unwrappedSchema.default), casing, label, errors);
  }

  if (value === null && unwrappedSchema.nullable === true) {
    return null;
  }

  switch (unwrappedSchema.kind) {
    case "object":
      return serializeResultObject(unwrappedSchema, value, casing, label, errors);

    case "array":
      if (!Array.isArray(value)) {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected an array, got ${describeReceived(value)}.`
        });
        return value;
      }
      validateArrayConstraints(unwrappedSchema, value, label, errors);
      return value.map((item, index) =>
        serializeResultValue(unwrappedSchema.item, item, casing, `${label}[${index}]`, errors)
      );

    case "record":
      if (!isPlainRecord(value)) {
        errors.push({
          path: label,
          message: `Invalid value for "${label}". Expected an object, got ${describeReceived(value)}.`
        });
        return value;
      }
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [
          key,
          serializeResultValue(unwrappedSchema.value, item, casing, `${label}.${key}`, errors)
        ])
      );

    case "oneOf": {
      const resolved = resolveDiscriminatedBranch(
        unwrappedSchema, value, unwrappedSchema.discriminator, label, errors
      );
      if (resolved === undefined) {
        return value;
      }
      return {
        ...serializeResultObject(resolved.branch, resolved.value, casing, label, errors),
        [formatSegment(unwrappedSchema.discriminator, casing)]: resolved.discriminator
      };
    }

    case "union": {
      return validateUnionSchema(unwrappedSchema, value, label, errors, (branch, branchErrors) =>
        serializeResultObject(branch, value, casing, label, branchErrors)
      );
    }

    default:
      return validateSchemaValue(schema, value, casing, label, errors);
  }
}

function serializeResultObject(
  schema: ObjectSchema<any>,
  value: unknown,
  casing: Casing,
  label: string,
  errors: ValidationError[]
): Record<string, unknown> {
  if (!isPlainRecord(value)) {
    errors.push({
      path: label,
      message: `Invalid value for "${label}". Expected an object, got ${describeReceived(value)}.`
    });
    return {};
  }

  const result: Record<string, unknown> = {};
  const expectedKeys = new Set(Object.keys(schema.shape));

  for (const key of Object.keys(value)) {
    if (!expectedKeys.has(key) && schema.additionalProperties !== true) {
      const fieldLabel = label.length === 0 ? key : `${label}.${key}`;
      errors.push({
        path: fieldLabel,
        message: `Unexpected result field "${fieldLabel}". ${formatAvailableList(
          [...expectedKeys].map((expectedKey) =>
            label.length === 0 ? expectedKey : `${label}.${expectedKey}`
          )
        )}`
      });
    }
  }

  for (const [sourceKey, rawChildSchema] of Object.entries(schema.shape) as Array<
    [string, AnySchema]
  >) {
    const childSchema = unwrapOptional(rawChildSchema);
    const hasValue = Object.prototype.hasOwnProperty.call(value, sourceKey);
    const wireKey = formatSegment(sourceKey, casing);
    const fieldLabel = label.length === 0 ? sourceKey : `${label}.${sourceKey}`;

    if (!hasValue || (isOptional(rawChildSchema) && value[sourceKey] === undefined)) {
      if (childSchema.default !== undefined) {
        Object.defineProperty(result, wireKey, {
          value: serializeResultValue(childSchema, cloneDefaultValue(childSchema.default), casing, fieldLabel, errors),
          enumerable: true,
          configurable: true,
          writable: true
        });
        continue;
      }

      if (isOptional(rawChildSchema)) {
        continue;
      }

      errors.push({ path: fieldLabel, message: `Missing required result field "${fieldLabel}".` });
      continue;
    }

    Object.defineProperty(result, wireKey, {
      value: serializeResultValue(rawChildSchema, value[sourceKey], casing, fieldLabel, errors),
      enumerable: true,
      configurable: true,
      writable: true
    });
  }

  if (schema.additionalProperties === true) {
    const wireKeys = new Set([...expectedKeys].map((key) => formatSegment(key, casing)));
    for (const key of Object.keys(value)) {
      if (!expectedKeys.has(key) && !wireKeys.has(key)) {
        Object.defineProperty(result, key, {
          value: value[key],
          enumerable: true,
          configurable: true,
          writable: true
        });
      }
    }
  }

  return result;
}

function validateCommandResult(
  schema: AnySchema,
  value: unknown,
  casing: Casing
): unknown {
  const errors: ValidationError[] = [];
  const result = serializeResultValue(schema, value, casing, "", errors);
  throwResultValidationErrors(errors);
  return result;
}

function throwResultValidationErrors(errors: readonly ValidationError[]): void {
  if (errors.length === 0) {
    return;
  }

  if (errors.length === 1) {
    throw new ToolError(
      JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
      errors[0]?.message ?? "Invalid command result."
    );
  }

  const rendered = errors.slice(0, 10).map((error) => `  - ${error.path}: ${error.message}`);
  const remaining = errors.length - rendered.length;

  if (remaining > 0) {
    rendered.push(`  ... and ${remaining} more`);
  }

  throw new ToolError(
    JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
    `${errors.length} result errors:\n${rendered.join("\n")}`
  );
}

function toToolError(error: unknown, reportPath?: string): ToolError {
  if (error instanceof ToolError) {
    return error;
  }

  if (isHttpErrorLike(error)) {
    const code =
      error.response.status >= 400 && error.response.status < 500
        ? JSON_RPC_ERROR_CODES.INVALID_PARAMS
        : JSON_RPC_ERROR_CODES.INTERNAL_ERROR;
    const envelope = createHttpErrorEnvelope(error, reportPath);
    return new ToolError(code, envelope.message, envelope);
  }

  if (error instanceof UserError) {
    return new ToolError(JSON_RPC_ERROR_CODES.INVALID_PARAMS, error.message);
  }

  if (error instanceof Error) {
    return new ToolError(JSON_RPC_ERROR_CODES.INTERNAL_ERROR, error.message);
  }

  return new ToolError(JSON_RPC_ERROR_CODES.INTERNAL_ERROR, String(error));
}

function withToolErrorMapping(handler: CustomMethodHandler): CustomMethodHandler {
  return async (params, session) => {
    try {
      return await handler(params, session);
    } catch (error) {
      throw toToolError(error);
    }
  };
}

function createResolvedMCPServer<TServices extends object = Record<string, unknown>>(
  root: Group<TServices>,
  options: RunMCPOptions<TServices>,
  runtime: MCPServerRuntime<TServices> = {}
): CmdkitServer {
  const casing = options.casing ?? "snake";
  const services = (options.services ?? {}) as TServices;
  const humanInLoop = options.humanInLoop;
  const runtimeFetch = options.fetch ?? globalThis.fetch;
  const diagnostics = createRuntimeLogger({
    level: options.logLevel,
    logger: options.logger
  });
  validateServices(services as Record<string, unknown>);

  const tools = enumerateTools(
    root,
    casing,
    options.tools,
    options.omitRootToolNamePrefix ?? false
  );
  const streamTools = tools.filter((tool) => tool.command.stream !== undefined);
  if (runtime.supportsStreaming === false && streamTools.length > 0) {
    throw new UserError(
      "MCP streams require a transport with session-scoped notifications. " +
      `Unsupported streams: ${streamTools.map((tool) => JSON.stringify(tool.name)).join(", ")}. ` +
      "Use stateful HTTP or stdio, or exclude these streams with the tools option."
    );
  }
  const version = resolveMCPVersion(options.version);
  const server =
    runtime.createServer?.({
      name: options.name,
      version,
      instructions: options.instructions,
      validateToolArguments: false
    }) ??
    createServer({
      name: options.name,
      version,
      instructions: options.instructions,
      validateToolArguments: false
    });
  const subscriptions = new Map<
    string,
    { signal: AbortSignal; stream: ToolcraftStream<unknown> }
  >();
  let nextSubscriptionId = 0;

  server.method(MCP_STREAM_METHODS.list, () => ({
    streams: streamTools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      eventSchema: applySchemaCasing(tool.command.stream!.event, casing),
      bufferSize: tool.command.stream!.bufferSize
    }))
  }));

  server.method(MCP_STREAM_METHODS.subscribe, withToolErrorMapping(async (request, session) => {
    const name = typeof request?.name === "string" ? request.name : undefined;
    const tool = streamTools.find((candidate) => candidate.name === name);
    if (tool === undefined) {
      throw new UserError(`Stream not found: ${name ?? ""}`);
    }
    const streamDefinition = tool.command.stream;
    if (streamDefinition === undefined) {
      throw new ToolcraftBugError(`Command "${tool.commandPath}" is not a stream.`);
    }
    const eventSchema = applySchemaCasing(streamDefinition.event, casing);
    const eventValidator = compileJsonSchema(eventSchema);
    const argumentsValue = isObjectRecord(request?.arguments) ? request.arguments : {};
    const secrets = resolveCommandSecrets(tool.command, options.env);
    const requestServices = await runtime.requestServices?.(runtime.getRequestContext?.());
    const fs = runtime.requestFs === undefined ? createFs(options.fs) : await runtime.requestFs(runtime.getRequestContext?.());
    if (fs === undefined || fs === null) throw new Error("requestFs must return a filesystem adapter.");
    const baseContext = {
      ...services,
      ...requestServices,
      humanInLoop,
      root,
      secrets,
      fetch: runtimeFetch,
      fs,
      env: createEnv(options.env),
      diagnostics,
      progress(message: string): void {
        diagnostics.emit({ level: "info", message, category: "progress" });
      }
    };
    await assertCommandRequirements(
      tool.command,
      { ...baseContext, params: undefined },
      { apiVersion: options.apiVersion, env: options.env }
    );
    const params = validateToolArguments(tool.paramsSchema, argumentsValue, casing);
    const subscriptionId = `stream-${++nextSubscriptionId}`;
    let notificationQueue = Promise.resolve();
    let notificationFailed = false;
    const notify = (params: Record<string, unknown>): Promise<void> => {
      notificationQueue = notificationQueue.then(async () => {
        if (notificationFailed || session.signal.aborted) return;
        try {
          await session.notify(MCP_STREAM_METHODS.notification, params);
        } catch (error) {
          notificationFailed = true;
          subscriptions.delete(subscriptionId);
          void stream.cancel(error).catch(() => undefined);
          if (!session.signal.aborted) {
            diagnostics.emit({
              level: "error",
              category: "runtime",
              message: "MCP stream notification delivery failed.",
              data: { subscriptionId, notificationType: params.type }
            });
          }
        }
      }).catch(() => undefined);
      return notificationQueue;
    };
    const stream = createManagedStream({
      eventSchema: streamDefinition.event,
      signal: session.signal,
      onStatus(event) {
        void notify({
          subscriptionId,
          type: "status",
          status: event
        });
      },
      async create(signal, status) {
        return await tool.command.handler({
          ...baseContext,
          params,
          signal,
          status,
          async refreshSecrets() {
            return resolveCommandSecrets(tool.command, options.env);
          }
        } as never);
      }
    });
    if (!stream.signal.aborted) {
      subscriptions.set(subscriptionId, { signal: session.signal, stream });
      // A producer's pending next/return may never settle after cancellation.
      stream.signal.addEventListener("abort", () => subscriptions.delete(subscriptionId), { once: true });
    }
    void (async () => {
      try {
        for await (const event of stream) {
          const errors: ValidationError[] = [];
          const serialized = serializeResultValue(streamDefinition.event, event, casing, "", errors);
          throwResultValidationErrors(errors);
          const validation = eventValidator.validate(serialized);
          if (!validation.ok) {
            throw new ToolError(JSON_RPC_ERROR_CODES.INTERNAL_ERROR, `Invalid stream event: ${formatIssues(validation.issues)}`);
          }
          await notify({
            subscriptionId,
            type: "data",
            event: serialized
          });
        }
        if (!session.signal.aborted) {
          await notify({
            subscriptionId,
            type: "end"
          });
        }
      } catch (error) {
        if (!session.signal.aborted) {
          await notify({
            subscriptionId,
            type: "error",
            error: error instanceof Error ? error.message : String(error)
          });
        }
      } finally {
        subscriptions.delete(subscriptionId);
        await stream.cancel().catch(() => undefined);
      }
    })();
    return {
      subscriptionId,
      eventSchema
    };
  }));

  server.method(MCP_STREAM_METHODS.unsubscribe, async (request, session) => {
    const subscriptionId =
      typeof request?.subscriptionId === "string" ? request.subscriptionId : undefined;
    const subscription =
      subscriptionId === undefined ? undefined : subscriptions.get(subscriptionId);
    if (
      subscriptionId === undefined ||
      subscription === undefined ||
      subscription.signal !== session.signal
    ) {
      return { unsubscribed: false };
    }
    await subscription.stream.cancel();
    subscriptions.delete(subscriptionId);
    return { unsubscribed: true };
  });

  for (const tool of tools.filter((candidate) => candidate.command.stream === undefined)) {
    const handler = async (
      argumentsValue: Record<string, unknown>,
      transportContext?: HandlerRequestContext
    ) => {
      let params: unknown;
      let secrets: Record<string, string | undefined> | undefined;
      try {
        transportContext?.signal.throwIfAborted();
        secrets = resolveCommandSecrets(tool.command, options.env);
        const requestServices = await runtime.requestServices?.(transportContext);
        const fs = runtime.requestFs === undefined ? createFs(options.fs) : await runtime.requestFs(transportContext);
        if (fs === undefined || fs === null) throw new Error("requestFs must return a filesystem adapter.");
        transportContext?.signal.throwIfAborted();
        const baseContext = {
          ...services,
          ...requestServices,
          humanInLoop,
          root,
          secrets,
          fetch: runtimeFetch,
          fs,
          env: createEnv(options.env),
          diagnostics,
          signal: transportContext?.signal,
          progress(message: string): void {
            diagnostics.emit({ level: "info", message, category: "progress" });
          }
        };

        await assertCommandRequirements(
          tool.command,
          { ...baseContext, params: undefined },
          {
            apiVersion: options.apiVersion,
            env: options.env
          }
        );

        transportContext?.signal.throwIfAborted();
        params = validateToolArguments(tool.paramsSchema, argumentsValue, casing);
        const handlerContext = {
          ...baseContext,
          params
        } as Parameters<typeof tool.command.handler>[0];
        const result =
          humanInLoop === undefined
            ? await tool.command.handler(handlerContext)
            : await humanInLoop.invoke(tool.command, handlerContext, tool.commandPath);

        if (isHumanInLoopPending(result)) {
          return renderPendingApproval(result);
        }

        if (isMCPResult(result) && (result.isError === true || tool.resultSchema === undefined)) {
          return result;
        }

        if (tool.resultSchema !== undefined) {
          let mcpResult: unknown = isMCPResult(result) ? result.structuredContent : result;
          if (tool.command.mcpResult !== undefined) {
            try {
              mcpResult = tool.command.mcpResult(result);
            } catch (error) {
              throw new ToolError(
                JSON_RPC_ERROR_CODES.INTERNAL_ERROR,
                error instanceof Error ? error.message : String(error)
              );
            }
          }
          const structuredContent = validateCommandResult(tool.resultSchema, mcpResult, casing);
          if (isMCPResult(result)) {
            return { ...result, structuredContent };
          }
          return {
            content: [{ type: "text", text: JSON.stringify(structuredContent) }],
            structuredContent
          };
        }

        return toContentBlocks(result as ToolReturn);
      } catch (error) {
        if (transportContext?.signal.aborted) transportContext.signal.throwIfAborted();
        if (error instanceof ApprovalDeclinedError) {
          return renderDeclinedApproval(error);
        }

        const report = await writeErrorReport({
          command: tool.command,
          commandPath: tool.commandPath,
          env: process.env,
          error,
          errorReports: options.errorReports,
          params,
          projectRoot: options.projectRoot,
          secrets
        });
        throw toToolError(error, report?.displayPath);
      }
    };

    server.registerTool(
      {
        name: tool.name,
        ...(tool.title === undefined ? {} : { title: tool.title }),
        description: tool.description,
        inputSchema: tool.inputSchema as TypedSchema<Record<string, unknown>>,
        ...(tool.outputSchema === undefined
          ? {}
          : {
              outputSchema: tool.outputSchema as TypedOutputSchema<unknown>
            }),
        ...(tool.annotations === undefined ? {} : { annotations: tool.annotations }),
        ...(tool._meta === undefined ? {} : { _meta: tool._meta })
      },
      handler as ToolHandler<Record<string, unknown>, unknown>
    );
  }

  return {
    ...server,
    connect(transport: SDKTransport): Promise<void> {
      return server.connectSDK(transport);
    }
  };
}

function resolveMCPVersion(version: string | undefined): string {
  const resolvedVersion = version ?? findEntrypointPackageMetadata(process.argv[1])?.version;

  if (resolvedVersion === undefined) {
    throw new Error(
      'MCP server version is required. Pass version: "x.y.z" to createMCPServer / runMCP, or run toolcraft from a project whose package.json defines "version".'
    );
  }

  return resolvedVersion;
}

function createDeferredMCPServer<TServices extends object = Record<string, unknown>>(
  root: Group<TServices>,
  options: RunMCPOptions<TServices>
): CmdkitServer {
  let serverPromise: Promise<CmdkitServer> | undefined;

  const resolveServer = (): Promise<CmdkitServer> => {
    serverPromise ??= (async () => {
      await resolveMcpProxies(root, { projectRoot: options.projectRoot });
      return createResolvedMCPServer(root, options);
    })().catch((error: unknown) => {
      serverPromise = undefined;
      throw error;
    });

    return serverPromise;
  };

  return new Proxy(
    {
      listen(): Promise<void> {
        return resolveServer().then((server) => server.listen());
      },
      connect(transport: SDKTransport): Promise<void> {
        return resolveServer().then((server) => server.connect(transport));
      }
    } as CmdkitServer,
    {
      get(target, property, receiver) {
        if (property === "then") {
          return resolveServer().then.bind(resolveServer());
        }

        return Reflect.get(target, property, receiver);
      }
    }
  );
}

export function createMCPServer<TServices extends object = Record<string, unknown>>(
  roots: Group<TServices> | Group<TServices>[],
  options: RunMCPOptions<TServices>
): CmdkitServer {
  const normalizedRoot = normalizeRoots(roots);
  const root = mergeApprovalsRoot(normalizedRoot, options);
  assertHumanInLoopWired(root, options.humanInLoop);

  if (!hasMcpProxyGroups(root)) {
    return createResolvedMCPServer(root, options);
  }

  return createDeferredMCPServer(root, options);
}

/** @internal */
export async function createMCPServerForTransport<
  TServices extends object = Record<string, unknown>
>(
  roots: Group<TServices> | Group<TServices>[],
  options: RunMCPOptions<TServices>,
  runtime: MCPServerRuntime<TServices>
): Promise<void> {
  const normalizedRoot = normalizeRoots(roots);
  const root = mergeApprovalsRoot(normalizedRoot, options);
  assertHumanInLoopWired(root, options.humanInLoop);
  await resolveMcpProxies(root, { projectRoot: options.projectRoot });
  createResolvedMCPServer(root, options, runtime);
}

export async function runMCP<TServices extends object = Record<string, unknown>>(
  roots: Group<TServices> | Group<TServices>[],
  options: RunMCPOptions<TServices>
): Promise<void> {
  enableSourceMaps();
  const normalizedRoot = normalizeRoots(roots);
  const root = mergeApprovalsRoot(normalizedRoot, options);
  assertHumanInLoopWired(root, options.humanInLoop);
  await resolveMcpProxies(root, { projectRoot: options.projectRoot });
  const server = createResolvedMCPServer(root, options);
  await server.listen();
}
