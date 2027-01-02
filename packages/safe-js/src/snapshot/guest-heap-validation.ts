import {durationOptionKeys} from "../interp/intl-duration-options.js";
import {stringHtmlMethods} from "../interp/methods/string-html.js";
import {parseRegex} from "../interp/regex/parse.js";
import {admitJson, type JsonAdmissionState} from "../interp/globals/json-admission.js";
import {buildDynamicCompilationSyntax, parseSourceModule} from "../parse/parser.js";
import type {DynamicCompilationInput} from "../parse/dynamic-compilation.js";
import { validateRegexPattern } from "./regex-pattern.js";
import { localeBaseOptions, localeExtensionOptions } from "../interp/intl-locale.js";
import {dateTimeOptions} from "../interp/date-locale.js";
import {dateMethods} from "../interp/date.js";
import {budgetCheckpointOperations, reflectionPaths} from "../interp/reflection-frame.js";
import {builtinSources} from "../parse/function-source.js";
import {iteratorHelperPaths} from "../interp/iterator-helper-frame.js";
import {nativeStringPaths} from "../interp/native-string-frame.js";
import { realmScopeIntrinsics } from "../interp/function-realm.js";
import { Budget } from "../interp/budget.js";
import { sandboxErrorNames, type SandboxErrorName } from "../error/shape.js";
import { createRawJson } from "../interp/raw-json.js";
import { createSandboxLocale, localeTag } from "../interp/intl-locale.js";
import { createSandboxCollator, collatorState, collatorOptions } from "../interp/intl-collator.js";
import { createSandboxListFormat, listFormatState, listFormatOptions } from "../interp/intl-listformat.js";
import { createSandboxRelativeTimeFormat, relativeTimeFormatState, relativeTimeFormatOptions } from "../interp/intl-relativetimeformat.js";
import { createSandboxDisplayNames, displayNamesState, displayNamesOptions } from "../interp/intl-displaynames.js";
import { createSandboxPluralRules, pluralRulesState, type ResolvedPluralRulesOptions } from "../interp/intl-pluralrules.js";
import { resolveDurationLocale } from "../interp/intl-duration-locale.js";
import { createSandboxSegmenter, createSandboxSegments, findContainingSegment, segmenterState, segmentState, segmenterOptions } from "../interp/intl-segmenter.js";
import { createSandboxNumberFormat, numberFormatState, type NumberFormatOptions } from "../interp/intl-numberformat.js";
import { createSandboxDateTimeFormat, dateTimeFormatState, type DateTimeFormatOptions } from "../interp/intl-datetimeformat.js";
import { createBuiltinBindings } from "../interp/globals.js";
import { getIntrinsicIdentity, listIntrinsicIdentities, resolveIntrinsicIdentity } from "../interp/intrinsics.js";
import { releaseObjectPrototype } from "../interp/object-model.js";
import { isSandboxClosure } from "../interp/values.js";
import { validateStringIteratorState } from "../interp/string-iterator.js";
import { validateBigIntData } from "./bigint.js";
import { createSandboxTemporalInstant } from "../interp/temporal-instant.js";
import { createSandboxTemporalZonedDateTime, temporalZonedDateTimeFields } from "../interp/temporal-zoned-date-time.js";
import { createSandboxTemporalDuration, temporalDurationFieldNames, type TemporalDurationFields } from "../interp/temporal-duration.js";
import { createSandboxTemporalPlainTime, temporalPlainTimeFieldNames, type TemporalPlainTimeFields } from "../interp/temporal-plain-time.js";
import { createSandboxTemporalPlainDateTime, temporalPlainDateTimeFields, temporalPlainDateTimeNumericFields, type TemporalPlainDateTimeFields } from "../interp/temporal-plain-date-time.js";
import { createSandboxTemporalPlainDate, temporalPlainDateFields, temporalPlainDateNumericFields, type TemporalPlainDateFields } from "../interp/temporal-plain-date.js";
import { createSandboxTemporalPlainMonthDay, temporalPlainMonthDayFields, type TemporalPlainMonthDayFields } from "../interp/temporal-plain-month-day.js";
import { createSandboxTemporalPlainYearMonth, temporalPlainYearMonthFields, type TemporalPlainYearMonthFields } from "../interp/temporal-plain-year-month.js";

let intrinsicKinds: Map<string, { callable: boolean; constructible: boolean; restrictedArguments: boolean }> | undefined;

const objectKinds = ["host-constructor", "host-constructor-check", "host-object", "object", "array", "map", "set", "float32array", "typedarray", "arraybuffer", "sharedarraybuffer", "dataview",
  "arguments", "guest-arguments", "boxed", "date", "regex-object", "module-namespace", "raw-json", "guest-proxy", "guest-proxy-revoker",
  "host-function", "host-method", "module-function", "async-generator-handler", "async-function-handler", "async-cleanup-handler", "thenable-resolver",
  "aggregate-handler", "finally-handler", "adoption-resolver", "capability-executor", "intrinsic", "bound-function", "promise-resolver",
  "pending-promise", "promise-reaction", "guest-function", "guest-class", "guest-generator", "mapped-arguments",
  "guest-temporal-plain-year-month", "guest-temporal-plain-month-day", "guest-temporal-zoned-date-time", "guest-temporal-plain-date", "guest-temporal-plain-date-time", "guest-object", "guest-array", "guest-boxed", "guest-date", "guest-temporal-instant", "guest-temporal-duration", "guest-temporal-plain-time", "guest-locale", "guest-listformat", "guest-pluralrules",
  "guest-displaynames", "guest-relativetimeformat", "guest-datetimeformat", "guest-numberformat", "guest-collator",
  "guest-durationformat", "guest-segmenter", "guest-segments", "guest-regex", "guest-promise", "guest-weakcollection", "guest-weakref",
  "array-iterator", "string-iterator", "async-disposable-stack", "disposable-stack", "iterator-wrapper", "iterator-helper",
  "guest-collection-iterator", "guest-regexp-iterator", "guest-finalization-registry"];

function intrinsicCatalogue(): Map<string, { callable: boolean; constructible: boolean; restrictedArguments: boolean }> {
  if (intrinsicKinds !== undefined) return intrinsicKinds;
  const budget = new Budget();
  try {
    createBuiltinBindings({ budget });
    const kinds = new Map<string, { callable: boolean; constructible: boolean; restrictedArguments: boolean }>();
    const restricted = resolveIntrinsicIdentity(budget, '["%ThrowTypeError%"]');
    for (const id of listIntrinsicIdentities(budget)) {
      const value = resolveIntrinsicIdentity(budget, id);
      if (getIntrinsicIdentity(value) === id) kinds.set(id, { callable: isSandboxClosure(value), constructible: isSandboxClosure(value) && value.construct !== undefined, restrictedArguments: value === restricted });
    }
    intrinsicKinds = kinds;
    return kinds;
  } finally { releaseObjectPrototype(budget); }
}

// Guest function and module capability constructibility is resolved by restore.
// Envelopes contain only their identities, so leave that flag unresolved here.
function targetFlags(node: Record<string, unknown>): { callable: boolean; constructible?: boolean } | undefined {
  if (node.kind === "bound-function") return undefined;
  if (node.kind === "guest-proxy") return { callable: node.callable === true, constructible: node.constructible === true };
  if (node.kind === "intrinsic") return intrinsicCatalogue().get(String(node.id));
  if (node.kind === "guest-function" || node.kind === "host-function" || node.kind === "host-method" || node.kind === "module-function") return { callable: true };
  if (node.kind === "guest-class" || node.kind === "host-constructor") return { callable: true, constructible: true };
  if (node.kind === "host-constructor-check") return {callable: true, constructible: false};
  return { callable: ["guest-proxy-revoker", "async-generator-handler", "async-function-handler",
    "async-cleanup-handler", "thenable-resolver", "aggregate-handler", "finally-handler", "adoption-resolver", "capability-executor",
    "promise-resolver"].includes(String(node.kind)), constructible: false };
}

function validateProxyFlags(node: Record<string, unknown>, flags: { callable: boolean; constructible?: boolean }): void {
  if (node.callable !== flags.callable || (flags.constructible !== undefined && node.constructible !== flags.constructible))
    throw new TypeError("Inconsistent Proxy callable flags.");
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Expected a guest heap record.");
  return value as Record<string, unknown>;
}

function fields(value: Record<string, unknown>, required: string[], optional: string[] = []): void {
  if (required.some(key => !Object.hasOwn(value, key)) || Reflect.ownKeys(value).some(key =>
    typeof key !== "string" || (!required.includes(key) && !optional.includes(key)) ||
    !("value" in Object.getOwnPropertyDescriptor(value, key)!))) throw new TypeError("Invalid guest heap fields.");
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError("Expected a guest heap array.");
  return value;
}

function integer(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new TypeError("Invalid guest heap index.");
  return value;
}

function absent(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const node = record(value);
  return node.kind === "undefined" && Object.keys(node).length === 1;
}

function validateDurationSettings(settings: Record<string, unknown>, resolve: (value: unknown) => Record<string, unknown> = record): void {
    fields(settings, ["locale", "numberingSystem", "separator", "style", "units"], ["fractionalDigits"]);
    if (typeof settings.locale !== "string" || typeof settings.numberingSystem !== "string" ||
        !["long", "short", "narrow", "digital"].includes(settings.style as string) ||
        settings.fractionalDigits !== undefined && (!Number.isInteger(settings.fractionalDigits) || (settings.fractionalDigits as number) < 0 || (settings.fractionalDigits as number) > 9))
      throw new TypeError("Invalid duration settings.");
    const locale = resolveDurationLocale([settings.locale], { numberingSystem: settings.numberingSystem });
    if (locale.locale !== settings.locale || locale.numberingSystem !== settings.numberingSystem || locale.separator !== settings.separator)
      throw new TypeError("Invalid resolved duration locale.");
    const units = resolve(settings.units);
    const names = ["years", "months", "weeks", "days", "hours", "minutes", "seconds", "milliseconds", "microseconds", "nanoseconds"];
    fields(units, names);
    let previous = "";
    for (const name of names) {
      const unit = resolve(units[name]);
      fields(unit, ["style", "display"]);
      const clock = ["hours", "minutes", "seconds"].includes(name);
      const subsecond = ["milliseconds", "microseconds", "nanoseconds"].includes(name);
      const allowed = ["long", "short", "narrow", ...(clock ? ["numeric", "2-digit"] : []), ...(subsecond ? ["fractional"] : [])];
      if (typeof unit.style !== "string" || !allowed.includes(unit.style) || !["always", "auto"].includes(unit.display as string) ||
          unit.style === "fractional" && unit.display !== "auto" ||
          previous === "fractional" && unit.style !== "fractional" ||
          ["numeric", "2-digit"].includes(previous) && !["numeric", "2-digit", "fractional"].includes(unit.style) ||
          ["minutes", "seconds"].includes(name) && ["numeric", "2-digit"].includes(previous) && unit.style !== "2-digit")
        throw new TypeError("Invalid duration unit options.");
      if (clock || name === "milliseconds" || name === "microseconds") previous = unit.style;
    }
}

function validateHostOutput(value: unknown, reference: (value: unknown, kinds?: string[]) => Record<string, unknown>): void {
  const input = reference(value, ["host-input"]);
  fields(input, ["kind", "index", "copied", "frames", "copies", "names"]);
  const names = array(input.names);
  const frames = array(input.frames);
  const copied = record(reference(input.copied, ["object"]).entries);
  if (names.length !== 1 || names[0] !== "value" ||
      (input.index === 0 ? frames.length === 0 || Object.keys(copied).length !== 0
        : input.index !== 1 || frames.length !== 0 || Object.keys(copied).length !== 1 || !Object.hasOwn(copied, "value")))
    throw new TypeError("Invalid host output admission.");
}

function validateRelativeTimeMethod(node: Record<string, unknown>, reference: (value: unknown, kinds?: string[]) => Record<string, unknown>): void {
  if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid relative time frame.");
  const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
  fields(progress, ["phase", "index"], ["value", "unit", "result"]);
  if (!["number", "unit", "admit", "format"].includes(String(progress.phase))) throw new TypeError("Invalid relative time phase.");
  if (progress.phase === "number") {
    if (progress.value !== undefined) throw new TypeError("Unexpected relative time value.");
  } else if (typeof progress.value !== "number" && (progress.value === null || typeof progress.value !== "object" || record(progress.value).kind !== "number"))
    throw new TypeError("Invalid relative time value.");
  if (progress.phase === "admit" || progress.phase === "format") {
    if (typeof progress.unit !== "string" || (progress.phase === "admit" ? index !== 0 : index > progress.unit.length) || node.conversion !== undefined || node.call !== undefined)
      throw new TypeError("Invalid relative time scan.");
  } else if (progress.unit !== undefined || index !== 0 || node.conversion === undefined)
    throw new TypeError("Invalid relative time conversion.");
  if (progress.result !== undefined) {
    if (progress.phase !== "format" || index !== (progress.unit as string).length)
      throw new TypeError("Invalid relative time output position.");
    if (node.operation === "Intl.RelativeTimeFormat.formatToParts") reference(progress.result, ["array", "guest-array"]);
    else if (typeof progress.result !== "string") throw new TypeError("Invalid relative time output.");
  }
}

export function validateGuestHeapNode(raw: unknown, heap: Record<string, unknown>, maxArrayLength = Infinity): boolean {
  if (record(raw).kind === "builtin-source") {
    const source = record(raw);
    fields(source, ["kind", "name"]);
    if (typeof source.name !== "string" || !builtinSources.has(source.name)) throw new TypeError("Unknown built-in source revision.");
    return true;
  }
  if (record(raw).kind === "guest-script") {
    const source = record(raw);
    fields(source, ["kind", "body", "context"]);
    if (typeof source.body !== "string") throw new TypeError("Invalid eval source.");
    const context = record(source.context);
    const flags = ["strict", "newTarget", "superProperty", "superCall", "arguments"];
    fields(context, [...flags, "privateNames"]);
    if (flags.some(name => typeof context[name] !== "boolean")) throw new TypeError("Invalid eval syntax context.");
    const names = array(context.privateNames);
    if (names.some(name => typeof name !== "string" || name.length === 0) || new Set(names).size !== names.length)
      throw new TypeError("Invalid eval private-name context.");
    return true;
  }
  if (record(raw).kind === "guest-source") {
    const source = record(raw);
    fields(source, ["kind", "functionKind", "parameters", "body"]);
    if (!["normal", "async", "generator", "async-generator", "module", "source-module"].includes(String(source.functionKind))
      || typeof source.parameters !== "string" || typeof source.body !== "string") throw new TypeError("Invalid dynamic source.");
    if ((source.functionKind === "module" || source.functionKind === "source-module") && source.parameters !== "") throw new TypeError("Module sources cannot have parameters.");
    return true;
  }
  if (record(raw).kind === "guest-arguments") {
    const node = record(raw);
    fields(node, ["kind", "state", "nativeIterator", "restrictedCallee"]);
    if (typeof node.nativeIterator !== "boolean" || typeof node.restrictedCallee !== "boolean")
      throw new TypeError("Invalid arguments intrinsic flags.");
    validateGuestHeapNode({kind: "guest-object", state: node.state}, heap, maxArrayLength);
    const properties = array(record(record(node.state).properties).properties).map(array);
    if (node.nativeIterator) {
      const iterator = properties.find(([key]) => typeof key === "object" && key !== null
        && record(heap[String(record(key).id)]).wellKnown === "iterator");
      if (iterator === undefined || record(iterator[1]).kind !== "data" || !absent(record(iterator[1]).value))
        throw new TypeError("Invalid native arguments iterator descriptor.");
    }
    if (node.restrictedCallee) {
      const callee = record(properties.find(([key]) => key === "callee")?.[1]);
      const native = callee.kind === "data" && absent(callee.value) && callee.writable === false;
      const getter = callee.kind === "accessor" ? record(callee.get) : undefined;
      const setter = callee.kind === "accessor" ? record(callee.set) : undefined;
      const target = getter?.kind === "ref" ? record(heap[String(getter.id)]) : undefined;
      const guest = target?.kind === "intrinsic" && intrinsicCatalogue().get(String(target.id))?.restrictedArguments === true
        && setter?.kind === "ref" && getter!.id === setter.id;
      if ((!native && !guest) || callee.enumerable !== false || callee.configurable !== false)
        throw new TypeError("Invalid restricted arguments callee descriptor.");
    }
    return true;
  }
  if (record(raw).kind === "mapped-arguments") {
    const node = record(raw);
    fields(node, ["kind", "scope", "parameters", "state", "nativeIterator"]);
    const scopeRef = record(node.scope);
    fields(scopeRef, ["kind", "id"]);
    if (scopeRef.kind !== "ref") throw new TypeError("Invalid mapped arguments scope.");
    const scope = record(heap[String(integer(scopeRef.id))]);
    if (scope.kind !== "scope-frame") throw new TypeError("Invalid mapped arguments scope.");
    if (typeof node.nativeIterator !== "boolean") throw new TypeError("Invalid native arguments iterator flag.");
    validateGuestHeapNode({kind: "guest-object", state: node.state}, heap, maxArrayLength);
    const properties = array(record(record(node.state).properties).properties).map(array);
    if (node.nativeIterator) {
      const iterator = properties.find(([key]) => typeof key === "object" && key !== null
        && record(heap[String(record(key).id)]).wellKnown === "iterator");
      if (iterator === undefined || record(iterator[1]).kind !== "data" || !absent(record(iterator[1]).value))
        throw new TypeError("Invalid native arguments iterator descriptor.");
    }
    const indices = new Set<string>(), names = new Set<string>();
    for (const rawParameter of array(node.parameters)) {
      const parameter = array(rawParameter);
      const [key, name] = parameter;
      if (parameter.length !== 2 || typeof key !== "string" || typeof name !== "string" || indices.has(key) || names.has(name)
        || !Number.isInteger(Number(key)) || Number(key) < 0 || Number(key) >= 0xffffffff || String(Number(key)) !== key)
        throw new TypeError("Invalid mapped argument parameter.");
      indices.add(key); names.add(name);
      const property = properties.find(entry => entry[0] === key);
      const descriptor = record(property?.[1]);
      if (descriptor.kind !== "data" || descriptor.writable !== true) throw new TypeError("Mapped argument must be writable.");
      const binding = array(scope.bindings).map(array).find(entry => entry[0] === name);
      const cell = binding === undefined ? undefined : record(array(scope.cells)[integer(binding[1])]);
      if (cell?.initialized !== true || cell.kind === "const") throw new TypeError("Missing mutable mapped parameter cell.");
    }
    return true;
  }
  const node = record(raw);
  if (node.kind === "module-namespace") {
    fields(node,["kind","entries"],["bindings", "scope"]);
    if (node.scope !== undefined) {
      const ref = record(node.scope);
      fields(ref, ["kind", "id"]);
      if (ref.kind !== "ref" || !Number.isSafeInteger(ref.id) || record(heap[String(ref.id)]).kind !== "scope-frame")
        throw new TypeError("Invalid module namespace scope.");
    }
    const entries = array(node.entries);
    if (entries.length > maxArrayLength) throw new TypeError("Module namespace exceeds allocation limit.");
    const names = new Set<string>();
    for (const rawEntry of entries) {
      const entry = array(rawEntry);
      if (entry.length !== 2 || typeof entry[0] !== "string" || names.has(entry[0]))
        throw new TypeError("Invalid module namespace export.");
      names.add(entry[0]);
    }
    const bindings = Object.entries(node.bindings === undefined ? {} : record(node.bindings));
    if (entries.length + bindings.length > maxArrayLength) throw new TypeError("Module namespace exceeds allocation limit.");
    for (const [key, rawLink] of bindings) {
      if (names.has(key)) throw new TypeError("Duplicate module namespace export.");
      const link = record(rawLink);
      fields(link, ["scope", "name"]);
      if (typeof link.name !== "string") throw new TypeError("Invalid module export binding.");
      const ref = record(link.scope);
      fields(ref, ["kind", "id"]);
      const scope = record(heap[String(ref.id)]);
      if (ref.kind !== "ref" || !Number.isSafeInteger(ref.id) || scope.kind !== "scope-frame")
        throw new TypeError("Invalid module export scope.");
      const binding = array(scope.bindings).map(array).find(entry => entry[0] === link.name);
      const cell = binding === undefined ? undefined : record(array(scope.cells)[integer(binding[1])]);
      if (cell === undefined || cell.importTarget !== undefined) throw new TypeError("Module export must reference a local binding.");
    }
    return true;
  }
  if (node.kind === "sandbox-error") {
    fields(node, node.code === "budgetExceeded" ? ["kind", "code", "budget", "current", "limit"] : ["kind", "code"], ["stack"]);
    if (!["aborted", "reentry", "budgetExceeded"].includes(String(node.code)) ||
        node.stack !== undefined && typeof node.stack !== "string") throw new TypeError("Invalid runtime error.");
    if (node.code === "budgetExceeded") {
      if (!["steps", "deadline", "callDepth", "stringLength", "arrayLength", "dataSize", "dataDepth"].includes(String(node.budget)))
        throw new TypeError("Invalid runtime error budget.");
      for (const value of [node.current, node.limit]) {
        if (typeof value === "number" && Number.isFinite(value) && value >= 0) continue;
        const numeric = record(value);
        fields(numeric, ["kind", "value"]);
        if (numeric.kind !== "number" || numeric.value !== "Infinity") throw new TypeError("Invalid runtime error size.");
      }
    }
    return true;
  }
  if (node.kind === "raw-json") {
    fields(node, ["kind", "text"]);
    if (typeof node.text !== "string") throw new TypeError("Invalid raw JSON source.");
    createRawJson(node.text);
    return true;
  }
  if (node.kind !== "guest-temporal-plain-year-month" && node.kind !== "guest-temporal-plain-month-day" && node.kind !== "guest-temporal-zoned-date-time" && node.kind !== "guest-temporal-plain-date" && node.kind !== "guest-temporal-plain-date-time" && node.kind !== "guest-temporal-plain-time" && node.kind !== "guest-temporal-duration" && node.kind !== "guest-temporal-instant" && node.kind !== "guest-proxy" && node.kind !== "guest-proxy-revoker" && !["host-constructor", "host-constructor-check", "host-object", "host-input", "dynamic-compilation", "source-module-graph", "guest-finalization-registry", "guest-weakref", "guest-weakcollection", "guest-durationformat", "guest-segmenter", "guest-segments", "host-function", "host-method", "module-function", "async-generator-driver", "async-generator-handler", "async-function-driver", "async-function-handler", "thenable-state", "thenable-resolver", "construction-environment", "iterator-consumer", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame", "capability-executor", "promise-aggregate", "aggregate-entry", "aggregate-handler", "finally-handler", "intrinsic", "symbol-registry", "bound-function", "promise-resolver", "pending-promise", "promise-reaction", "promise-adoption", "adoption-resolver", "guest-function", "guest-class", "guest-generator", "scope-frame", "guest-object", "guest-array", "guest-boxed", "guest-date", "guest-locale", "guest-listformat", "guest-pluralrules", "guest-displaynames", "guest-relativetimeformat", "guest-datetimeformat", "guest-numberformat", "guest-collator", "guest-regex", "guest-promise", "array-iterator", "string-iterator", "async-disposable-stack", "async-cleanup", "async-cleanup-handler", "disposable-stack", "iterator-wrapper", "iterator-helper", "guest-collection-iterator", "guest-regexp-iterator", "map", "set"].includes(String(node.kind))) return false;
  const reference = (value: unknown, kinds?: string[]) => {
    const ref = record(value);
    fields(ref, ["kind", "id"]);
    if (ref.kind !== "ref" || integer(ref.id) < 1 || !Object.hasOwn(heap, String(ref.id))) throw new TypeError("Invalid guest heap reference.");
    const target = record(heap[String(ref.id)]);
    if (kinds !== undefined && !kinds.includes(String(target.kind))) throw new TypeError("Wrong guest heap reference kind.");
    return target;
  };
  const builtinIterator = (iterator: Record<string, unknown>, kinds: string[]) => {
    fields(iterator, ["kind", "value", "index"], ["exhausted"]);
    integer(iterator.index);
    const target = typeof iterator.value === "string" ? undefined : reference(iterator.value, ["host-object", ...kinds]);
    if (target?.kind === "host-object" ? typeof iterator.exhausted !== "boolean" : Object.hasOwn(iterator, "exhausted"))
      throw new TypeError("Invalid host iterator exhaustion state.");
    return target;
  };
  if (node.kind === "host-input") {
    fields(node, ["kind", "index", "copied", "frames", "copies"], ["names", "section", "previous", "moduleName", "modules", "entry"]);
    if (node.section !== undefined) {
      if (node.section !== "importMeta" && node.section !== "module" && node.section !== "entry") throw new TypeError("Invalid host input section.");
      if (node.previous !== undefined || node.section !== "entry") {
        const previous = reference(node.previous, ["host-input"]);
        if (node.section === "importMeta" && previous.section !== undefined || previous.index !== array(previous.names ?? []).length || array(previous.frames).length !== 0)
          throw new TypeError("Incomplete preceding host inputs.");
      }
    } else if (node.previous !== undefined) throw new TypeError("Unexpected preceding host inputs.");
    if (node.section === "module" ? typeof node.moduleName !== "string" : node.moduleName !== undefined)
      throw new TypeError("Invalid host input module.");
    const names = node.names === undefined ? [] : array(node.names);
    if (!names.every(name => typeof name === "string") || new Set(names).size !== names.length || integer(node.index) > names.length)
      throw new TypeError("Invalid host input binding position.");
    reference(node.copied, node.section === "entry" ? ["array", "guest-array"] : ["object"]);
    const native = (value: unknown) => {
      const input = record(value);
      if (Object.hasOwn(input, "id")) {
        fields(input, ["id"]);
        if (typeof input.id !== "string" || input.id.length === 0) throw new TypeError("Invalid host input identity.");
      } else {
        fields(input, ["value"]);
        if (typeof input.value === "object" && input.value !== null && record(input.value).kind === "ref") reference(input.value, ["symbol"]);
        else if (typeof input.value === "object" && input.value !== null &&
            !["undefined", "bigint", "number", "symbol"].includes(String(record(input.value).kind)))
          throw new TypeError("Host input objects require identities.");
      }
    };
    if (node.section === "entry") for (const value of array(node.entry)) native(value);
    else if (node.entry !== undefined) throw new TypeError("Unexpected entry arguments.");
    if (node.modules !== undefined) {
      if (node.section !== undefined) throw new TypeError("Module inputs belong to the first preparation frame.");
      const modules = new Set<string>();
      for (const entry of array(node.modules)) {
        const pair = array(entry);
        if (pair.length !== 2 || typeof pair[0] !== "string" || modules.has(pair[0])) throw new TypeError("Invalid pending module inputs.");
        modules.add(pair[0]);
        const exports = new Set<string>();
        for (const value of array(pair[1])) {
          const exported = array(value);
          if (exported.length !== 2 || typeof exported[0] !== "string" || exports.has(exported[0])) throw new TypeError("Invalid pending module exports.");
          exports.add(exported[0]);
          native(exported[1]);
        }
      }
    }
    for (const entry of array(node.copies)) {
      const pair = array(entry);
      if (pair.length !== 2) throw new TypeError("Invalid host input identity mapping.");
      native(pair[0]);
      if (typeof record(pair[0]).id !== "string") throw new TypeError("Expected host input object identity.");
    }
    const frames = array(node.frames);
    if (frames.length > 0 && node.index === names.length) throw new TypeError("Completed host inputs have pending copies.");
    for (const entry of frames) {
      const frame = record(entry);
      fields(frame, ["input", "kind", "index", "descriptorUnits"], ["copy", "scalar", "phase", "diagnostics", "properties", "keys", "length", "regex", "name", "cursor", "entry", "result"]);
      native(frame.input);
      if (!["value", "object", "array", "boxed", "temporal", "error", "arraybuffer", "typed-array", "data-view", "regex", "function", "date", "host-promise", "guest-error", "map", "set"].includes(String(frame.kind))) throw new TypeError("Invalid host input copy.");
      if (frame.regex !== undefined) {
        const regex = record(frame.regex);
        fields(regex, ["source", "flags"], ["parser"]);
        if (frame.kind !== "regex" || typeof regex.source !== "string" || typeof regex.flags !== "string")
          throw new TypeError("Invalid host RegExp input.");
        if (regex.parser !== undefined) validateRegexParser(regex.parser, regex.source, regex.flags, reference);
      }
      if (frame.name !== undefined && (typeof frame.name !== "string" || frame.kind !== "function")) throw new TypeError("Invalid host function name.");
      integer(frame.descriptorUnits);
      const properties = frame.properties === undefined ? [] : array(frame.properties);
      if (integer(frame.index) > properties.length) throw new TypeError("Invalid host input property position.");
      if (frame.keys !== undefined) {
        const keys = array(frame.keys);
        if (properties.length > keys.length) throw new TypeError("Invalid host input property list.");
        for (const key of keys) if (typeof key !== "string") reference(key, ["symbol"]);
      }
      if (frame.length !== undefined) integer(frame.length);
      if (frame.phase !== undefined && !["prototype", "properties", "metadata", "data", "buffer", "entries", "key", "value", "commit"].includes(String(frame.phase))) throw new TypeError("Invalid host input copy phase.");
      if (frame.kind === "map" || frame.kind === "set") {
        native(frame.cursor);
        if (typeof record(frame.cursor).id !== "string") throw new TypeError("Missing collection cursor identity.");
        integer(frame.length);
        if (!["properties", "entries", "key", "value", "commit"].includes(String(frame.phase)) || frame.kind === "set" && frame.phase === "key")
          throw new TypeError("Invalid collection input phase.");
        if (frame.phase === "key" || frame.phase === "value" || frame.phase === "commit") {
          const values = array(frame.entry);
          if (values.length !== (frame.kind === "map" ? 2 : 1)) throw new TypeError("Invalid collection input entry.");
          for (const value of values) native(value);
        } else if (frame.entry !== undefined) throw new TypeError("Unexpected collection input entry.");
      } else if (frame.cursor !== undefined || frame.entry !== undefined || frame.result !== undefined || ["entries", "key", "value", "commit"].includes(String(frame.phase)))
        throw new TypeError("Unexpected collection input state.");
      if (frame.diagnostics !== undefined) {
        const diagnostics = record(frame.diagnostics);
        fields(diagnostics, ["name", "message"]);
        if (typeof diagnostics.name !== "string" || typeof diagnostics.message !== "string") throw new TypeError("Invalid host Error diagnostics.");
      }
      if (frame.copy !== undefined) reference(frame.copy, frame.kind === "array" ? ["array", "guest-array"]
        : frame.kind === "map" ? ["map"] : frame.kind === "set" ? ["set"]
        : frame.kind === "host-promise" ? ["pending-promise", "guest-promise", "promise-reaction"] : frame.kind === "date" ? ["date", "guest-date"] : frame.kind === "function" ? ["host-function", "host-method", "module-function"] : frame.kind === "regex" ? ["guest-regex", "regex-object"] : frame.kind === "boxed" ? ["boxed", "guest-boxed"] : frame.kind === "arraybuffer" ? ["arraybuffer", "sharedarraybuffer"] : frame.kind === "typed-array" ? ["float32array", "typedarray"] : frame.kind === "data-view" ? ["dataview"] : frame.kind === "temporal" ? ["guest-temporal-instant", "guest-temporal-duration", "guest-temporal-plain-time", "guest-temporal-plain-date", "guest-temporal-plain-date-time", "guest-temporal-plain-month-day", "guest-temporal-plain-year-month", "guest-temporal-zoned-date-time"] : ["object", "guest-object"]);
      for (const value of properties) {
        const property = record(value);
        fields(property, ["key", "enumerable"], ["value", "writable", "configurable"]);
        if (typeof property.enumerable !== "boolean" || ["writable", "configurable"].some(key => property[key] !== undefined && typeof property[key] !== "boolean")) throw new TypeError("Invalid host input property descriptor.");
        if (typeof property.key !== "string") reference(property.key, ["symbol"]);
        if (Object.hasOwn(property, "value")) native(property.value);
      }
    }
    return true;
  }
  if (node.kind === "dynamic-compilation") {
    fields(node, ["kind", "index"], ["parsing", "syntax", "task", "operation", "allocation", "scan", "scratch", "guard", "parser"]);
    integer(node.index);
    if (node.parsing !== undefined && node.parsing !== true) throw new TypeError("Invalid compilation completion.");
    if (node.syntax === undefined) {
      if (["task", "operation", "allocation", "scan", "scratch", "guard", "parser"].some(key => node[key] !== undefined))
        throw new TypeError("Missing pending compilation syntax.");
      return true;
    }
    if (node.parsing !== undefined) throw new TypeError("Completed compilation has pending syntax.");
    const input = record(node.syntax);
    if (input.kind === "eval") {
      fields(input, ["kind", "body", "context"], ["compactAst"]);
      if (input.compactAst !== undefined && input.compactAst !== true) throw new TypeError("Invalid syntax storage.");
      validateGuestHeapNode({kind: "guest-script", body: input.body, context: input.context}, heap);
    } else if (input.kind === "module" || input.kind === "executable") {
      fields(input, ["kind", "body"], input.kind === "module" ? ["compactAst", "sharedPositions"] : ["importSpecifiers"]);
      if (typeof input.body !== "string") throw new TypeError("Invalid compilation source.");
      for (const key of ["compactAst", "sharedPositions"])
        if (input[key] !== undefined && input[key] !== true) throw new TypeError("Invalid syntax storage.");
      if (input.importSpecifiers !== undefined && !array(input.importSpecifiers).every(value => typeof value === "string"))
        throw new TypeError("Invalid compilation import specifiers.");
    } else {
      fields(input, ["kind", "body", "parameters"]);
      if (!["normal", "async", "generator", "async-generator"].includes(String(input.kind))) throw new TypeError("Invalid compiler kind.");
      validateGuestHeapNode({kind: "guest-source", body: input.body, parameters: input.parameters, functionKind: input.kind}, heap);
    }
    const prefix = `${input.kind === "async" || input.kind === "async-generator" ? "async " : ""}function${input.kind === "generator" || input.kind === "async-generator" ? "*" : ""}`;
    const length = (input.body as string).length + (["eval", "module", "executable"].includes(String(input.kind)) ? 0 : prefix.length + " anonymous(\n) {\n\n}".length + (input.parameters as string).length);
    if (input.kind === "module" && (node.index as number) < length) {
      if (["task", "operation", "allocation", "scan", "scratch", "guard", "parser"].some(key => node[key] !== undefined))
        throw new TypeError("Compiler work precedes its source charge.");
      return true;
    }
    if (node.index !== length) throw new TypeError("Incomplete syntax source charge.");
    const syntax = buildDynamicCompilationSyntax({index: node.index as number}, input as DynamicCompilationInput);
    const taskIndex = integer(node.task ?? 0), operationIndex = integer(node.operation ?? 0);
    const task = syntax.tasks[taskIndex];
    for (const completed of syntax.tasks.slice(0, taskIndex)) {
      if (completed.literal === undefined) continue;
      const raw = completed.literal.raw, slash = raw.lastIndexOf("/");
      try {parseRegex(raw.slice(1, slash), raw.slice(slash + 1));}
      catch {throw new TypeError("Invalid completed RegExp syntax.");}
    }
    if (task === undefined || task.nesting !== undefined || operationIndex > task.operations.length || node.guard === undefined)
      throw new TypeError("Invalid pending compilation position.");
    const guard = record(node.guard);
    fields(guard, ["allocations", "depth", "work"]);
    for (const value of Object.values(guard)) integer(value);
    if (guard.depth !== 0 || guard.allocations !== task.operations.slice(0, operationIndex).reduce((n, op) => n + (op.kind === "allocate" ? op.units : 0), 0))
      throw new TypeError("Invalid compiler scratch accounting.");
    const allocating = node.allocation === true;
    const scanning = node.scan !== undefined;
    const current = task.operations[operationIndex];
    if (scanning && (allocating || (current?.kind !== "scan" && current?.kind !== "scan-flags") ||
        integer(node.scan) === 0 || (node.scan as number) > current.units)) throw new TypeError("Invalid compiler scan position.");
    const previous = task.operations[operationIndex - (allocating ? 0 : 1)];
    if (node.allocation !== undefined && (!allocating || previous?.kind !== "allocate"))
      throw new TypeError("Invalid compiler allocation admission.");
    if ((guard.work as number) > (scanning ? 1 : previous?.kind === "work" || allocating ? previous.units : 0))
      throw new TypeError("Invalid pending compiler work.");
    const retained = syntax.tasks.slice(0, taskIndex).reduce((n, previous) => n + (previous.scratch
      ? previous.operations.reduce((total, op) => total + (op.kind === "allocate" ? op.units : 0), 0) : 0), 0);
    if (integer(node.scratch ?? 0) !== retained) throw new TypeError("Invalid retained compiler scratch.");
    if (node.parser !== undefined) {
      if (task.literal === undefined || operationIndex !== task.operations.length || guard.work !== 0 || allocating || scanning)
        throw new TypeError("Unexpected RegExp compilation state.");
      const slash = task.literal.raw.lastIndexOf("/");
      validateRegexParser(node.parser, task.literal.raw.slice(1, slash), task.literal.raw.slice(slash + 1), reference);
    }
    return true;
  }
  const sourceReference = (value: unknown) => {
    if (value === undefined) return;
    const entries = record(reference(value, ["object"]).entries);
    fields(entries, ["referrer"]);
    if (typeof entries.referrer !== "string") throw new TypeError("Invalid source referrer.");
  };
  const weakTarget = (value: unknown) => {
    if (absent(value)) return undefined;
    const target = reference(value, [...objectKinds, "symbol"]);
    if (target.kind === "symbol") {
      for (const rawOwner of Object.values(heap)) {
        const owner = record(rawOwner);
        if (owner.kind !== "intrinsic" || owner.symbolRegistry === undefined) continue;
        const entries = Array.isArray(owner.symbolRegistry) ? owner.symbolRegistry : reference(owner.symbolRegistry, ["symbol-registry"]).entries;
        for (const rawRegistered of array(entries)) {
          const registered = array(rawRegistered);
          if (registered.length !== 2) throw new TypeError("Invalid symbol registry entry.");
          if (reference(registered[1]) === target) throw new TypeError("Registered symbols cannot be weak targets.");
        }
      }
    }
    return target;
  };
  const symbolRegistryEntries = (value: unknown) => {
    const keys = new Set<string>();
    const symbols = new Set<unknown>();
    for (const entry of array(value)) {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string" || keys.has(entry[0]))
        throw new TypeError("Invalid symbol registry entry.");
      const symbol = reference(entry[1], ["symbol"]);
      if (symbol.wellKnown !== undefined || symbol.description !== entry[0] || symbols.has(symbol))
        throw new TypeError("Invalid registered symbol identity.");
      keys.add(entry[0]);
      symbols.add(symbol);
    }
  };
  if (node.kind === "source-module-graph") {
    fields(node, ["kind", "scope", "records", "requests", "imports"], ["entry", "evaluationStack", "groups", "entryGroup", "loading", "preparing", "linking", "namespaces", "resolutions"]);
    reference(node.scope, ["scope-frame"]);
    const attributes = (value: unknown) => {
      const names = new Set<string>();
      for (const raw of array(value)) {
        const pair = array(raw);
        if (pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "string" || names.has(pair[0]))
          throw new TypeError("Invalid module attributes.");
        names.add(pair[0]);
      }
    };
    const records = array(node.records).map(record);
    const tokens = node.groups === undefined ? [] : array(node.groups);
    const groups = tokens.length;
    const identities = new Set(tokens.map(token => reference(token, ["object", "guest-object"])));
    if (identities.size !== groups) throw new TypeError("Duplicate module import groups.");
    if (node.entryGroup !== undefined && (node.entry === undefined || integer(node.entryGroup) >= groups))
      throw new TypeError("Invalid module entry group.");
    const ids = new Set(records.map(entry => entry.id));
    if (ids.size !== records.length || records.length > maxArrayLength ||
      records.some(entry => typeof entry.id !== "string" || entry.id.length === 0))
      throw new TypeError("Invalid module graph identities.");
    const source = (value: unknown) => {
      const source = record(value);
      fields(source, ["id", "source"], ["type"]);
      if (typeof source.id !== "string" || source.id.length === 0 || typeof source.source !== "string" ||
          source.type !== undefined && source.type !== "json" && source.type !== "text") throw new TypeError("Invalid pending module source.");
      return source;
    };
    const preparing = new Set<unknown>();
    for (const raw of array(node.preparing ?? [])) {
      const progress = record(raw);
      fields(progress, ["source"], ["charged", "compilation", "json"]);
      const input = source(progress.source);
      if (preparing.has(input.id) || ids.has(input.id) || progress.charged !== undefined && progress.charged !== true)
        throw new TypeError("Invalid pending module identity.");
      preparing.add(input.id);
      if (progress.compilation !== undefined) {
        const compiler = reference(progress.compilation, ["dynamic-compilation"]), syntax = record(compiler.syntax);
        if (input.type !== undefined || progress.charged !== true || syntax.kind !== "module" || syntax.body !== input.source ||
            syntax.compactAst !== true || syntax.sharedPositions !== true || compiler.parsing !== undefined)
          throw new TypeError("Invalid pending source compilation.");
      }
      if (progress.json !== undefined) {
        if (input.type !== "json" || progress.charged !== true) throw new TypeError("Unexpected JSON module admission.");
        const json = record(progress.json);
        fields(json, ["charged", "index", "quoted", "escaped", "frames"]);
        const length = (input.source as string).length;
        if (integer(json.charged) > length || integer(json.index) > length ||
            json.index !== 0 && json.charged !== length || typeof json.quoted !== "boolean" || typeof json.escaped !== "boolean")
          throw new TypeError("Invalid JSON module admission cursor.");
        for (const rawFrame of array(json.frames)) {
          const frame = record(rawFrame);
          fields(frame, ["array", "entries", "expectingValue"]);
          if (typeof frame.array !== "boolean" || typeof frame.expectingValue !== "boolean") throw new TypeError("Invalid JSON module admission frame.");
          integer(frame.entries);
        }
        const expected: JsonAdmissionState = {charged: 0, index: 0, quoted: false, escaped: false, frames: []};
        admitJson((input.source as string).slice(0, json.index as number), new Budget(), expected);
        if (json.quoted !== expected.quoted || json.escaped !== expected.escaped || array(json.frames).length !== expected.frames.length ||
            expected.frames.some((frame, index) => {
              const saved = record(array(json.frames)[index]);
              return saved.array !== frame.array || saved.entries !== frame.entries || saved.expectingValue !== frame.expectingValue;
            })) throw new TypeError("JSON admission does not match its source prefix.");
      }
    }
    if (node.entry !== undefined && !ids.has(node.entry) && !preparing.has(node.entry)) throw new TypeError("Unknown module entry.");
    if (groups > records.length + array(node.imports).length + (preparing.has(node.entry) ? 1 : 0))
      throw new TypeError("Invalid module import groups.");
    const metadata = new Map<unknown, Pick<ReturnType<typeof parseSourceModule>, "exports" | "imports" | "moduleRequests">>();
    const syntax = (id: unknown) => {
      let parsed = metadata.get(id);
      if (parsed === undefined) {
        const entry = records.find(entry => entry.id === id);
        if (entry === undefined || typeof entry.source !== "string" || entry.registration !== undefined)
          throw new TypeError("Module preparation requires completed registration.");
        parsed = entry.type === "json" || entry.type === "text" ? {exports: [{exported: "default", local: "default"}], imports: [], moduleRequests: []}
          : parseSourceModule(entry.source);
        metadata.set(id, parsed);
      }
      return parsed;
    };
    const requestIdentity = (specifier: string, attributes: Array<[string, string]>) =>
      JSON.stringify([specifier, [...attributes].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)]);
    const loads = new Set<unknown>();
    for (const raw of array(node.loading ?? [])) {
      const pair = array(raw), progress = record(pair[1]);
      fields(progress, ["records", "visited", "waiting"]);
      const visited = array(progress.visited), frames = array(progress.records).map(record);
      if (pair.length !== 2 || !ids.has(pair[0]) || loads.has(pair[0]) || !visited.includes(pair[0]) ||
          visited.some(id => !ids.has(id)) || new Set(visited).size !== visited.length)
        throw new TypeError("Invalid module loading owner.");
      loads.add(pair[0]);
      const requests = new Map(visited.map(id => [id, [...new Set(syntax(id).moduleRequests.map(request => requestIdentity(request.specifier, request.attributes)))]]));
      if (frames.length === 0 && array(progress.waiting).length === 0) throw new TypeError("Empty module loading continuation.");
      const positions = new Set<unknown>();
      for (const [position, frame] of frames.entries()) {
        fields(frame, ["id", "index"], ["entered"]);
        if (!visited.includes(frame.id) || positions.has(frame.id) || frame.entered !== undefined && frame.entered !== true ||
            frame.entered !== true && frame.index !== 0) throw new TypeError("Invalid module loading cursor.");
        if (integer(frame.index) > requests.get(frame.id)!.length || position !== 0 && frame.entered)
          throw new TypeError("Invalid module loading position.");
        positions.add(frame.id);
      }
      const edges = new Set<string>();
      for (const rawEdge of array(progress.waiting)) {
        const edge = record(rawEdge);
        fields(edge, ["id", "key"]);
        const identity = JSON.stringify([edge.id, edge.key]);
        const index = requests.get(edge.id)?.indexOf(edge.key as string);
        const frame = frames.find(frame => frame.id === edge.id);
        if (!visited.includes(edge.id) || typeof edge.key !== "string" || edges.has(identity) ||
            index === undefined || index < 0 || frame !== undefined && index >= integer(frame.index))
          throw new TypeError("Invalid pending module edge.");
        edges.add(identity);
      }
      for (const id of visited) {
        const frame = frames.find(frame => frame.id === id), names = requests.get(id)!;
        const completed = new Set(array(records.find(entry => entry.id === id)!.dependencies).map(raw => {
          const request = array(raw)[0];
          if (typeof request === "string") return requestIdentity(request, []);
          const value = record(request);
          return requestIdentity(value.specifier as string, value.attributes as Array<[string, string]>);
        }));
        for (const name of names.slice(0, frame === undefined ? names.length : integer(frame.index)))
          if (!completed.has(name) && !edges.has(JSON.stringify([id, name])))
            throw new TypeError("Missing issued module dependency.");
      }
    }
    const linkOwners = new Set<unknown>();
    for (const raw of array(node.linking ?? [])) {
      const pair = array(raw), progress = record(pair[1]);
      if (pair.length !== 2 || !ids.has(pair[0]) || linkOwners.has(pair[0])) throw new TypeError("Invalid linking owner.");
      linkOwners.add(pair[0]);
      fields(progress, ["phase", "pending", "records", "index", "element"], ["charged"]);
      if (!["visit", "instantiate", "exports", "imports", "namespaces"].includes(String(progress.phase)) ||
          array(progress.pending).some(id => !ids.has(id)) || array(progress.records).some(id => !ids.has(id)) ||
          integer(progress.index) > array(progress.records).length ||
          progress.charged !== undefined && progress.charged !== true) throw new TypeError("Invalid linking cursor.");
      const visited = array(progress.records), pending = array(progress.pending);
      const index = integer(progress.index), element = integer(progress.element);
      if (new Set(visited).size !== visited.length ||
          progress.phase !== "visit" && (pending.length !== 0 || !visited.includes(pair[0])) ||
          progress.phase === "visit" && (index !== 0 || !pending.includes(pair[0]) && !visited.includes(pair[0])))
        throw new TypeError("Invalid linking traversal.");
      if (progress.phase === "exports" || progress.phase === "imports") {
        if (index >= visited.length) throw new TypeError("Invalid linking record cursor.");
        const parsed = syntax(visited[index]);
        const length = progress.phase === "exports" ? parsed.exports.length : parsed.imports.length;
        if (element > length || progress.charged && element === length) throw new TypeError("Invalid linking element cursor.");
      } else if (element !== 0 || progress.charged !== undefined) throw new TypeError("Unexpected linking element cursor.");
    }
    const validateBinding = (binding: Record<string, unknown>) => {
      if (typeof binding.name !== "string") throw new TypeError("Invalid module binding name.");
      if (binding.record !== undefined) {
        fields(binding, ["record", "name"]);
        if (!ids.has(binding.record)) throw new TypeError("Unknown namespace binding module.");
      } else {
        fields(binding, ["namespace", "name"], ["whole"]);
        reference(binding.namespace, ["module-namespace"]);
        if (binding.whole !== undefined && binding.whole !== true) throw new TypeError("Invalid namespace binding.");
      }
    };
    const resolutionOwners = new Set<unknown>();
    for (const raw of array(node.resolutions ?? [])) {
      const pair = array(raw), progress = record(pair[1]);
      if (pair.length !== 2 || typeof pair[0] !== "string" || resolutionOwners.has(pair[0]))
        throw new TypeError("Invalid export resolution owner.");
      resolutionOwners.add(pair[0]);
      fields(progress, ["frames", "visited"]);
      const frames = array(progress.frames).map(record);
      if (frames.length === 0 || pair[0] !== JSON.stringify([frames[0].id, frames[0].name]) ||
          !array(progress.visited).every(key => typeof key === "string")) throw new TypeError("Invalid export resolution cursor.");
      const visited = array(progress.visited);
      if (new Set(visited).size !== visited.length) throw new TypeError("Duplicate export resolution visit.");
      for (const key of visited) {
        const identity = JSON.parse(key as string);
        if (!Array.isArray(identity) || identity.length !== 2 || !ids.has(identity[0]) || typeof identity[1] !== "string" ||
            key !== JSON.stringify(identity)) throw new TypeError("Invalid export resolution visit.");
      }
      for (const [position, frame] of frames.entries()) {
        fields(frame, ["id", "name", "index"], ["entered", "direct", "candidate"]);
        if (!ids.has(frame.id) || typeof frame.name !== "string" ||
            frame.entered !== undefined && frame.entered !== true || frame.direct !== undefined && frame.direct !== true)
          throw new TypeError("Invalid export resolution frame.");
        const index = integer(frame.index);
        if (index > syntax(frame.id).exports.filter(entry => entry.exported === undefined).length ||
            (frame.entered ? !visited.includes(JSON.stringify([frame.id, frame.name]))
              : position !== frames.length - 1 || index !== 0 || frame.direct !== undefined || frame.candidate !== undefined))
          throw new TypeError("Invalid export resolution position.");
        if (frame.direct && (index !== 0 || position === frames.length - 1 || frame.candidate !== undefined))
          throw new TypeError("Invalid direct export resolution.");
        if (frame.candidate !== undefined) validateBinding(record(frame.candidate));
      }
    }
    const namespaceOwners = new Set<unknown>();
    for (const raw of array(node.namespaces ?? [])) {
      const pair = array(raw), progress = record(pair[1]);
      if (pair.length !== 2 || !ids.has(pair[0]) || namespaceOwners.has(pair[0])) throw new TypeError("Invalid namespace owner.");
      namespaceOwners.add(pair[0]);
      fields(progress, ["names", "index", "bindings"]);
      integer(progress.index);
      const names = record(progress.names);
      fields(names, ["frames", "visited"], ["result"]);
      if (array(names.visited).some(id => !ids.has(id)) ||
          names.result !== undefined && !array(names.result).every(name => typeof name === "string"))
        throw new TypeError("Invalid namespace names.");
      const frames = array(names.frames).map(record), visited = array(names.visited);
      const completed = names.result === undefined ? undefined : array(names.result);
      if (new Set(visited).size !== visited.length ||
          (completed === undefined ? frames.length === 0 || frames[0].id !== pair[0] || progress.index !== 0
            : frames.length !== 0 || new Set(completed).size !== completed.length || integer(progress.index) > completed.length))
        throw new TypeError("Invalid namespace name cursor.");
      for (const [position, frame] of frames.entries()) {
        fields(frame, ["id", "index", "names"], ["entered"]);
        if (!ids.has(frame.id) || !array(frame.names).every(name => typeof name === "string") ||
            frame.entered !== undefined && frame.entered !== true) throw new TypeError("Invalid namespace traversal.");
        if (integer(frame.index) > syntax(frame.id).exports.length || new Set(array(frame.names)).size !== array(frame.names).length ||
            (frame.entered ? !visited.includes(frame.id) : position !== frames.length - 1 || frame.index !== 0 || array(frame.names).length !== 0))
          throw new TypeError("Invalid namespace traversal cursor.");
      }
      const bound = new Set<unknown>();
      for (const rawBinding of array(progress.bindings)) {
        const entry = array(rawBinding), binding = record(entry[1]);
        if (entry.length !== 2 || typeof entry[0] !== "string" || typeof binding.name !== "string")
          throw new TypeError("Invalid namespace binding.");
        if (bound.has(entry[0]) || completed === undefined || completed.indexOf(entry[0]) < 0 ||
            completed.indexOf(entry[0]) >= integer(progress.index)) throw new TypeError("Invalid completed namespace binding.");
        bound.add(entry[0]);
        validateBinding(binding);
      }
    }
    const stack = node.evaluationStack === undefined ? [] : array(node.evaluationStack);
    const stacked = new Set(stack);
    if (stacked.size !== stack.length || stack.some(id => !ids.has(id)))
      throw new TypeError("Invalid module evaluation stack.");
    for (const entry of records) {
      fields(entry, ["id", "source", "scope", "dependencies", "waitingOn", "started", "linked", "async", "completed"],
        ["rejectionOwner", "namespace", "execution", "failure", "cycleRoot", "dfsIndex", "dfsAncestor", "dependencyIndex", "group", "type", "json", "registration", "loaded"]);
      if (entry.loaded !== undefined && entry.loaded !== true) throw new TypeError("Invalid module loading state.");
      if (entry.rejectionOwner !== undefined) reference(entry.rejectionOwner, ["object", "guest-object"]);
      if (entry.registration !== undefined) {
        integer(entry.registration);
        if (entry.loaded || entry.started || entry.linked || entry.completed || entry.namespace !== undefined || entry.execution !== undefined ||
            array(entry.dependencies).length !== 0 || array(entry.waitingOn).length !== 0)
          throw new TypeError("Incomplete module registration has execution state.");
      }
      if (entry.type !== undefined && entry.type !== "json" && entry.type !== "text" || (entry.type === "json") !== (entry.json !== undefined))
        throw new TypeError("Invalid typed module record.");
      if (entry.group !== undefined && integer(entry.group) >= groups) throw new TypeError("Invalid module evaluation group.");
      if (typeof entry.source !== "string" || ["started", "linked", "async", "completed"].some(key => typeof entry[key] !== "boolean") ||
        entry.cycleRoot !== undefined && !ids.has(entry.cycleRoot)) throw new TypeError("Invalid module graph record.");
      if (entry.dfsIndex !== undefined) integer(entry.dfsIndex);
      if (stacked.has(entry.id) && (entry.started !== true || entry.dfsIndex === undefined || entry.dfsAncestor === undefined))
        throw new TypeError("Invalid module evaluation stack.");
      if (entry.dfsAncestor !== undefined) {
        const ancestor = integer(entry.dfsAncestor);
        if (entry.dfsIndex === undefined || ancestor > integer(entry.dfsIndex))
          throw new TypeError("Invalid module ancestor.");
      }
      if (entry.dependencyIndex !== undefined) {
        const index = integer(entry.dependencyIndex);
        if (entry.started !== true || entry.dfsAncestor === undefined || !stacked.has(entry.id) ||
          index > array(entry.dependencies).length)
          throw new TypeError("Invalid module dependency cursor.");
      }
      if (entry.started === true && entry.dfsIndex === undefined) throw new TypeError("Missing module evaluation order.");
      reference(entry.scope, ["scope-frame"]);
      if (entry.namespace !== undefined) reference(entry.namespace, ["module-namespace"]);
      if (entry.execution !== undefined) reference(entry.execution, ["pending-promise", "guest-promise"]);
      if (array(entry.waitingOn).some(id => !ids.has(id))) throw new TypeError("Unknown module dependency.");
      for (const raw of array(entry.dependencies)) {
        const pair = array(raw);
        if (pair.length !== 2) throw new TypeError("Invalid module dependency.");
        if (typeof pair[0] !== "string") {
          const request = record(pair[0]);
          fields(request, ["specifier", "attributes"]);
          if (typeof request.specifier !== "string") throw new TypeError("Invalid module specifier.");
          attributes(request.attributes);
        }
        const target = record(pair[1]);
        if (target.id !== undefined) {
          fields(target, ["id"]);
          if (!ids.has(target.id)) throw new TypeError("Unknown module dependency.");
        } else { fields(target, ["namespace"]); reference(target.namespace, ["module-namespace"]); }
      }
      if (entry.loaded || entry.linked) {
        const available = new Set(array(entry.dependencies).map(raw => {
          const request = array(raw)[0];
          if (typeof request === "string") return requestIdentity(request, []);
          const value = record(request);
          return requestIdentity(value.specifier as string, value.attributes as Array<[string, string]>);
        }));
        if (syntax(entry.id).moduleRequests.some(request => !available.has(requestIdentity(request.specifier, request.attributes))))
          throw new TypeError("Loaded module is missing a requested dependency.");
      }
      if (entry.failure !== undefined) fields(record(entry.failure), ["reason"]);
    }
    for (const raw of array(node.imports)) {
      const entry = record(raw);
      fields(entry, ["specifier", "referrer", "capability"], ["group", "attributes"]);
      if (entry.attributes !== undefined) attributes(entry.attributes);
      if (entry.group !== undefined && integer(entry.group) >= groups) throw new TypeError("Invalid module import group.");
      if (typeof entry.specifier !== "string" || typeof entry.referrer !== "string") throw new TypeError("Invalid saved import.");
      const capability = record(entry.capability);
      fields(capability, ["promise", "resolve", "reject"]);
      reference(capability.promise, ["pending-promise", "guest-promise", "promise-reaction"]);
      reference(capability.resolve, ["promise-resolver"]);
      reference(capability.reject, ["promise-resolver"]);
    }
    for (const raw of array(node.requests)) {
      const pair = array(raw);
      if (pair.length !== 2 || typeof pair[0] !== "string") throw new TypeError("Invalid module request.");
      const target = record(pair[1]);
      if (target.id !== undefined) {
        fields(target, ["id"]);
        if (!ids.has(target.id)) throw new TypeError("Unknown module request.");
      } else if (target.source !== undefined) {
        fields(target, ["source"]);
        // Resolution can finish before its registration job checks canonical
        // identity. Preserve that input so registration reports any conflict.
        source(target.source);
      } else fields(target, ["failure"]);
    }
    return true;
  }
  const callable = (value: unknown) => {
    if (absent(value)) return;
    const target = reference(value, ["host-constructor", "host-constructor-check", "guest-proxy", "guest-proxy-revoker", "host-function", "host-method", "module-function", "async-generator-handler", "async-function-handler", "async-cleanup-handler", "thenable-resolver", "aggregate-handler", "finally-handler", "capability-executor", "intrinsic", "bound-function", "promise-resolver", "guest-function", "guest-class"]);
    if (target.kind === "guest-proxy" && target.callable !== true)
      throw new TypeError("Guest accessor Proxy is not callable.");
    if (target.kind === "intrinsic" && intrinsicCatalogue().get(String(target.id))?.callable !== true)
      throw new TypeError("Guest accessor reference is not callable.");
  };
  const validateCallEntry = (call: Record<string, unknown>) => {
    if (call.enter !== true || call.frame !== undefined || call.consumer !== undefined)
      throw new TypeError("Invalid call admission continuation.");
  };
  const disposableResources = (value: unknown, async: boolean) => {
    const inline = Array.isArray(value);
    const resources = inline ? value : array(reference(value, ["array"]).items);
    if (resources.length > maxArrayLength) throw new TypeError("Too many disposable resources.");
    for (const raw of resources) {
      const resource = inline ? record(raw) : record(reference(raw, ["object"]).entries);
      fields(resource, ["method", "receiver", "args", ...(async ? ["syncFallback"] : [])], async ? ["synchronous"] : []);
      const args = array(inline || Array.isArray(resource.args) ? resource.args : reference(resource.args, ["array"]).items);
      if (args.length > 1 || (async && typeof resource.syncFallback !== "boolean")) throw new TypeError("Invalid disposer arguments.");
      if (resource.synchronous !== undefined && (resource.synchronous !== true || resource.syncFallback || absent(resource.method)))
        throw new TypeError("Invalid synchronous resource.");
      if (absent(resource.method)) {
        if (!async) throw new TypeError("Missing disposer.");
        if (!absent(resource.receiver) || args.length !== 0 || resource.syncFallback) throw new TypeError("Invalid nullish resource.");
      } else callable(resource.method);
    }
  };
  if ((node.kind === "pending-promise" || node.kind === "guest-promise") && Object.hasOwn(node, "generatorOwner")) {
    const owner = reference(node.generatorOwner, ["async-generator-driver"]);
    if (![...array(owner.requests), ...(owner.settling === undefined ? [] : [owner.settling])].some(value => reference(record(record(value).capability).promise) === node))
      throw new TypeError("Invalid async generator request ownership.");
  }
  const privateIdentity = (value: unknown, expected?: string) => {
    const identity = reference(value, ["object"]);
    fields(identity, ["kind", "entries"], ["nullPrototype"]);
    const entries = record(identity.entries);
    fields(entries, ["description"]);
    if (typeof entries.description !== "string" || entries.description.length === 0 ||
        (expected !== undefined && entries.description !== expected)) throw new TypeError("Invalid private-name identity.");
  };
  const privateState = (value: unknown, methodsOnly = false) => {
    const names = new Set<number>();
    for (const raw of array(value)) {
      const element = record(raw);
      fields(element, element.kind === "accessor" ? ["name", "kind", "get", "set"] : ["name", "kind", "value"]);
      privateIdentity(element.name);
      const id = integer(record(element.name).id);
      if (names.has(id)) throw new TypeError("Duplicate private element.");
      names.add(id);
      if (element.kind === "accessor") { callable(element.get); callable(element.set); }
      else if (element.kind === "method") { if (absent(element.value)) throw new TypeError("Missing private method."); callable(element.value); }
      else if (element.kind !== "field" || methodsOnly) throw new TypeError("Invalid private element kind.");
    }
  };
  const state = (value: unknown) => {
    const object = record(value);
    fields(object, ["properties"], ["prototype", "privateElements"]);
    if (object.privateElements !== undefined) privateState(object.privateElements);
    if (Object.hasOwn(object, "prototype") && object.prototype !== null) reference(object.prototype);
    const properties = record(object.properties);
    fields(properties, ["properties", "extensible"]);
    if (typeof properties.extensible !== "boolean") throw new TypeError("Invalid guest extensibility.");
    const keys = new Set<string>();
    for (const rawEntry of array(properties.properties)) {
      const entry = array(rawEntry);
      if (entry.length !== 2) throw new TypeError("Invalid guest property entry.");
      let key: string;
      if (typeof entry[0] === "string") key = `string:${entry[0]}`;
      else {
        const symbol = reference(entry[0], ["symbol"]);
        key = symbol.wellKnown === undefined ? `symbol:${record(entry[0]).id}` : `well-known:${symbol.wellKnown}`;
      }
      if (keys.has(key)) throw new TypeError("Duplicate guest property key.");
      keys.add(key);
      const descriptor = record(entry[1]);
      if (descriptor.kind === "data") {
        fields(descriptor, ["kind", "value", "writable", "enumerable", "configurable"]);
        if (typeof descriptor.writable !== "boolean") throw new TypeError("Invalid guest writable flag.");
      } else if (descriptor.kind === "accessor") {
        fields(descriptor, ["kind", "get", "set", "enumerable", "configurable"]);
        callable(descriptor.get);
        callable(descriptor.set);
      } else throw new TypeError("Invalid guest descriptor kind.");
      if (typeof descriptor.enumerable !== "boolean" || typeof descriptor.configurable !== "boolean") throw new TypeError("Invalid guest descriptor flags.");
    }
  };
  if (Object.hasOwn(node, "producers")) {
    const producers = new Set<unknown>();
    for (const entry of array(node.producers)) {
      const producer = reference(entry, ["promise-reaction"]);
      const capabilityOwner = producer.capability === undefined ? undefined : reference(record(producer.capability).promise);
      const aggregateOwner = producer.aggregate === undefined ? undefined : reference(producer.aggregate);
      if (producers.has(producer) || (capabilityOwner !== node && aggregateOwner !== node))
        throw new TypeError("Invalid promise producer ownership.");
      producers.add(producer);
    }
  }
  if (node.kind === "map" || node.kind === "set") {
    fields(node, ["kind", node.kind === "map" ? "entries" : "values"], ["propertyState", "prototype", "privateElements"]);
    if (node.privateElements !== undefined) privateState(node.privateElements);
    state({ properties: Object.hasOwn(node, "propertyState") ? node.propertyState : { properties: [], extensible: true },
      ...(Object.hasOwn(node, "prototype") ? { prototype: node.prototype } : {}) });
    return false;
  }
  if (node.kind === "guest-proxy") {
    fields(node, ["kind", "target", "handler", "callable", "constructible"], ["privateElements"]);
    if (typeof node.callable !== "boolean" || typeof node.constructible !== "boolean" ||
        (node.constructible && !node.callable)) throw new TypeError("Invalid Proxy callable flags.");
    if ((node.target === null) !== (node.handler === null)) throw new TypeError("Invalid revoked Proxy state.");
    if (node.target !== null) {
      reference(node.handler, objectKinds);
      const target = reference(node.target, objectKinds);
      const flags = targetFlags(target);
      if (flags !== undefined) validateProxyFlags(node, flags);
    }
    if (node.privateElements !== undefined) privateState(node.privateElements);
  } else if (node.kind === "guest-proxy-revoker") {
    fields(node, ["kind", "proxy", "state"]);
    if (node.proxy !== null) reference(node.proxy, ["guest-proxy"]);
    state(node.state);
  } else if (node.kind === "thenable-state") {
    fields(node, ["kind", "source", "owner", "completed"], ["rejectionOwner", "settlement", "queued", "call", "order", "importGroup", "resolutionTarget", "resolution"]);
    if (node.rejectionOwner !== undefined) reference(node.rejectionOwner, ["object", "guest-object"]);
    if (node.resolutionTarget !== undefined) reference(node.resolutionTarget, ["pending-promise", "guest-promise", "promise-reaction"]);
    if (node.call !== undefined) {
      if (node.queued!==undefined) throw new TypeError("Invalid active thenable invocation.");
      integer(node.order);
      if (node.importGroup!==undefined) reference(node.importGroup,["object","guest-object"]);
      const call=record(node.call);
      fields(call,["callee","thisValue","args"],["enter", "frame","consumer","sourceReference", "tail","constructThis","construction"]);
      if (call.enter !== undefined) validateCallEntry(call);
      sourceReference(call.sourceReference);
      callable(call.callee);reference(call.args,["array"]);
      if (call.enter !== true && (call.frame===undefined)===(call.consumer===undefined)) throw new TypeError("Invalid thenable call frame.");
      if(call.frame!==undefined) reference(call.frame,["guest-generator","native-string-frame","promise-then-frame","iterator-helper-frame", "reflection-frame"]);
      if(call.consumer!==undefined) reference(call.consumer,["iterator-consumer"]);
      if(call.tail!==undefined && call.tail!==true) throw new TypeError("Invalid thenable tail call.");
      if(call.construction!==undefined) reference(call.construction,["construction-environment"]);
    } else if(node.order!==undefined || node.importGroup!==undefined) throw new TypeError("Unexpected thenable job state.");
    if (node.queued !== undefined) {
      const queued = record(node.queued);
      fields(queued, ["then", "order"], ["importGroup"]);
      if (queued.importGroup !== undefined) reference(queued.importGroup, ["object", "guest-object"]);
      callable(queued.then);
      if (!Number.isSafeInteger(queued.order) || (queued.order as number) < 0 || node.completed !== false || node.settlement !== undefined)
        throw new TypeError("Invalid queued thenable invocation.");
    }
    reference(node.source);
    if (!absent(node.owner)) {
      const owner = reference(node.owner, ["pending-promise", "promise-reaction", "guest-promise"]);
      if (node.completed === false && (owner.kind !== "pending-promise" || owner.thenable === undefined ||
          reference(owner.thenable, ["thenable-state"]) !== node)) throw new TypeError("Invalid thenable owner linkage.");
    }
    if (node.resolution !== undefined) {
      const frame = reference(node.resolution, ["reflection-frame"]);
      const progress = record(reference(frame.state, ["object"]).entries);
      const resolver = reference(progress.thenable, ["thenable-resolver"]);
      if (node.completed !== false || node.settlement === undefined || frame.operation !== "Promise.fulfill" ||
          reference(resolver.continuation) !== node || resolver.action !== "fulfilled")
        throw new TypeError("Invalid thenable resolution frame.");
    }
    if (typeof node.completed !== "boolean" || (node.resolution === undefined && node.completed !== Object.hasOwn(node, "settlement")))
      throw new TypeError("Invalid thenable settlement phase.");
    if (node.settlement !== undefined) {
      const settlement = record(node.settlement);
      fields(settlement, ["state", "value"]);
      if (settlement.state !== "fulfilled" && settlement.state !== "rejected") throw new TypeError("Invalid thenable settlement status.");
    }
  } else if (node.kind === "thenable-resolver") {
    fields(node, ["kind", "continuation", "action", "state"]);
    reference(node.continuation, ["thenable-state"]);
    if (node.action !== "fulfilled" && node.action !== "rejected") throw new TypeError("Invalid thenable resolver action.");
    state(node.state);
  } else if (node.kind === "construction-environment") {
    fields(node, ["kind", "constructor", "newTarget", "prototype", "thisValue", "thisScope", "initialized"], ["fields"]);
    const owner = reference(node.constructor, ["guest-class"]);
    if (node.fields !== undefined) {
      const progress = record(node.fields);
      fields(progress, ["index", "scope"]);
      if (!node.initialized || integer(progress.index) >= array(owner.fields).length) throw new TypeError("Invalid instance field position.");
      const scope = reference(progress.scope, ["scope-frame"]);
      if (scope === reference(node.thisScope, ["scope-frame"]) ||
          reference(scope.parent, ["scope-frame"]) !== reference(owner.scope, ["scope-frame"]) || scope.functionBoundary !== true)
        throw new TypeError("Invalid instance field scope.");
      const binding = array(scope.bindings).map(array).find(entry => entry[0] === "this");
      const cell = binding === undefined ? undefined : record(array(scope.cells)[integer(binding[1])]);
      if (cell?.kind !== "const" || cell.initialized !== true || reference(cell.value) !== reference(node.thisValue))
        throw new TypeError("Invalid instance field this binding.");
    }
    callable(node.newTarget);
    const prototype = reference(node.prototype);
    const scope = reference(node.thisScope, ["scope-frame"]);
    if (typeof node.initialized !== "boolean") throw new TypeError("Invalid construction initialization flag.");
    if (!node.initialized && !absent(node.thisValue)) throw new TypeError("Uninitialized construction cannot have this value.");
    const property = array(record(record(owner.state).properties).properties).map(array).find(entry => entry[0] === "prototype");
    if (property === undefined || record(property[1]).kind !== "data" || reference(record(property[1]).value) !== prototype)
      throw new TypeError("Invalid construction prototype ownership.");
    if (absent(scope.parent) || reference(scope.parent, ["scope-frame"]) !== reference(owner.scope, ["scope-frame"]))
      throw new TypeError("Invalid construction scope ownership.");
    const binding = array(scope.bindings).map(array).find(entry => entry[0] === "this");
    if (binding === undefined) throw new TypeError("Invalid construction this binding.");
    const cell = record(array(scope.cells)[integer(binding[1])]);
    if (cell.kind !== "const" || cell.initialized !== node.initialized ||
        (node.initialized && reference(cell.value) !== reference(node.thisValue)))
      throw new TypeError("Invalid construction this binding.");
  } else if (node.kind === "capability-executor") {
    fields(node, ["kind", "resolve", "reject", "state"]);
    state(node.state);
  } else if (node.kind === "promise-aggregate") {
    fields(node, ["kind", "method", "capability", "values", "remaining", "size", "iteration"]);
    if (!["all", "allSettled", "race", "any"].includes(String(node.method))) throw new TypeError("Invalid promise aggregate method.");
    const size = integer(node.size);
    if (size > maxArrayLength || !["active", "complete", "abrupt"].includes(String(node.iteration))) throw new TypeError("Invalid promise aggregate iteration.");
    if (integer(node.remaining) > size + (node.iteration !== "complete" ? 1 : 0)) throw new TypeError("Invalid promise aggregate remaining count.");
    reference(node.values, ["array", "guest-array"]);
    const capability = record(node.capability);
    fields(capability, ["promise", "resolve", "reject"]);
    if (absent(capability.resolve) || absent(capability.reject)) throw new TypeError("Missing promise aggregate resolver.");
    callable(capability.resolve);
    callable(capability.reject);
  } else if (node.kind === "aggregate-entry") {
    fields(node, ["kind", "aggregate", "index", "called"]);
    const aggregate = reference(node.aggregate, ["promise-aggregate"]);
    if (integer(node.index) >= integer(aggregate.size) || typeof node.called !== "boolean") throw new TypeError("Invalid promise aggregate entry.");
  } else if (node.kind === "aggregate-handler") {
    fields(node, ["kind", "entry", "action", "state"]);
    state(node.state);
    const entry = reference(node.entry, ["aggregate-entry"]);
    const aggregate = reference(entry.aggregate, ["promise-aggregate"]);
    if ((node.action !== "fulfilled" && node.action !== "rejected") ||
        (aggregate.method === "all" && node.action !== "fulfilled") ||
        (aggregate.method === "any" && node.action !== "rejected") || aggregate.method === "race")
      throw new TypeError("Invalid promise aggregate handler action.");
  } else if (node.kind === "finally-handler") {
    fields(node, ["kind", "action", "handler", "state"]);
    if (node.action !== "fulfilled" && node.action !== "rejected") throw new TypeError("Invalid finally handler action.");
    const handler = record(node.handler);
    if (handler.kind === "callback") {
      fields(handler, ["kind", "callback", "constructor", "prototype"]);
      if (absent(handler.callback) || absent(handler.constructor)) throw new TypeError("Missing finally callback or constructor.");
      callable(handler.callback);
      callable(handler.constructor);
      reference(handler.prototype);
    } else if (handler.kind === "value") {
      fields(handler, ["kind", "value"]);
    } else throw new TypeError("Invalid finally handler kind.");
    state(node.state);
  } else if (node.kind === "promise-adoption") {
    fields(node, ["kind", "owner", "source"]);
    const owner = reference(node.owner, ["pending-promise"]);
    if (reference(owner.adoption, ["promise-adoption"]) !== node) throw new TypeError("Invalid promise adoption owner.");
    const source = reference(node.source, ["pending-promise", "promise-reaction", "guest-promise"]);
    if (source === owner)
      throw new TypeError("A promise cannot adopt itself.");
    let matchingCallbacks = 0;
    for (const entry of array(source.reactions)) {
      const reaction = reference(entry, ["promise-reaction"]);
      const handlers = [reaction.onFulfilled, reaction.onRejected].map(value => {
        if (value === null || typeof value !== "object" || record(value).kind !== "ref") return undefined;
        const handler = reference(value);
        return handler.kind === "adoption-resolver" && reference(handler.bridge, ["promise-adoption"]) === node ? handler : undefined;
      });
      if (handlers.every(handler => handler === undefined)) continue;
      if (handlers[0]?.action !== "fulfilled" || handlers[1]?.action !== "rejected")
        throw new TypeError("Invalid promise adoption callbacks.");
      matchingCallbacks++;
    }
    if (matchingCallbacks !== 1) throw new TypeError("Invalid promise adoption callbacks.");
  } else if (node.kind === "adoption-resolver") {
    fields(node, ["kind", "bridge", "action"]);
    reference(node.bridge, ["promise-adoption"]);
    if (node.action !== "fulfilled" && node.action !== "rejected") throw new TypeError("Invalid adoption resolver action.");
  } else if (node.kind === "promise-resolver") {
    fields(node, ["kind", "promise", "state"], ["action"]);
    const target = reference(node.promise, ["guest-promise", "pending-promise", "promise-reaction"]);
    if ((target.kind !== "guest-promise" || Object.hasOwn(node, "action")) && node.action !== "fulfilled" && node.action !== "rejected")
      throw new TypeError("Invalid promise resolver action.");
    state(node.state);
  } else if (node.kind === "pending-promise" || node.kind === "promise-reaction") {
    fields(node, node.kind === "pending-promise" ? ["kind", "reactions", "state"] : ["kind", "source", "onFulfilled", "onRejected", "reactions", "state"], node.kind === "pending-promise" ? ["rejectionOwner", "handled", "imported", "hostCall", "atomicWait", "adoption", "thenable", "resolution", "producers", "generatorOwner", "cancellationOwned", "asyncOwner", "importGroup"] : ["rejectionOwner", "handled", "capability", "aggregate", "producers", "iterator", "cancellationOwned", "queuedOrder", "importGroup", "call", "settlement"]);
    if (node.importGroup !== undefined) reference(node.importGroup, ["object", "guest-object"]);
    if (node.rejectionOwner !== undefined) reference(node.rejectionOwner, ["object", "guest-object"]);
    if (node.handled !== undefined && node.handled !== true) throw new TypeError("Invalid promise observation state.");
    if (Object.hasOwn(node, "cancellationOwned") && node.cancellationOwned !== true)
      throw new TypeError("Invalid Promise cancellation ownership.");
    if (node.kind === "pending-promise" && node.asyncOwner !== undefined) reference(node.asyncOwner, ["async-function-driver"]);
    if (Object.hasOwn(node, "iterator")) {
      const iterator = record(node.iterator);
      fields(iterator, ["done"], ["close", "lookup"]);
      if (typeof iterator.done !== "boolean" || !absent(node.onFulfilled) || !absent(node.onRejected) || node.capability !== undefined)
        throw new TypeError("Invalid async-from-sync reaction.");
      if (iterator.close !== undefined) {
        if (iterator.done) throw new TypeError("Completed iterator cannot require closing.");
        const close = record(iterator.close);
        if (close.kind === "guest") {
          fields(close, ["kind", "value", "next", "async"]);
          if (close.async !== false) throw new TypeError("Invalid synchronous iterator source.");
          reference(close.value); callable(close.next);
        } else if (close.kind === "builtin") {
          builtinIterator(close, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid iterator close continuation.");
      }
      if (iterator.lookup !== undefined) {
        const lookup = record(reference(iterator.lookup, ["object"]).entries);
        if (iterator.close === undefined || node.settlement !== undefined ||
            !["init", "accessor", "invariant"].includes(String(lookup.phase)) ||
            lookup.phase === "accessor" && (node.call === undefined || record(node.call).getter !== true))
          throw new TypeError("Invalid promise iterator close lookup.");
      }
    }
    if (node.kind === "pending-promise" && Object.hasOwn(node, "imported")) {
      const imported = record(node.imported);
      fields(imported, ["callId", "node"]);
      if (typeof imported.callId !== "string" || integer(imported.node) < 0 ||
          ["hostCall", "atomicWait", "adoption", "thenable"].some(key => Object.hasOwn(node, key)))
        throw new TypeError("Invalid imported Promise continuation.");
    }
    if (node.kind === "pending-promise" && Object.hasOwn(node, "hostCall")) {
      const invocation = record(node.hostCall);
      fields(invocation, ["id", "capability", "args", "callbacks"], ["nested", "output", "retainedFrom", "retainedRecovery", "promiseProperties"]);
      if (invocation.output !== undefined) validateHostOutput(invocation.output, reference);
      if (invocation.promiseProperties !== undefined) {
        const promises = new Set<unknown>();
        for (const entry of array(invocation.promiseProperties)) {
          const pair = array(entry);
          if (pair.length !== 2) throw new TypeError("Invalid host Promise properties.");
          const promise = reference(pair[0], ["pending-promise", "guest-promise", "promise-reaction"]);
          reference(pair[1], ["object", "guest-object"]);
          if (promises.has(promise)) throw new TypeError("Duplicate host Promise properties.");
          promises.add(promise);
        }
      }
      if (invocation.nested !== undefined) for (const raw of array(invocation.nested)) {
        const frame = record(raw);
        if (typeof frame.source !== "string") throw new TypeError("Invalid nested source.");
        if (frame.compilation !== undefined) {
          fields(frame, ["source", "compilation"]);
          const compiler = reference(frame.compilation, ["dynamic-compilation"]);
          if ((compiler.index as number) > frame.source.length || compiler.syntax !== undefined &&
              (record(compiler.syntax).body !== frame.source || !["eval", "executable"].includes(String(record(compiler.syntax).kind))))
            throw new TypeError("Nested compilation does not match its source.");
          continue;
        }
        if (frame.queued !== undefined) {
          fields(frame, ["source", "queued"]);
          if (frame.queued !== true) throw new TypeError("Invalid queued nested execution.");
          continue;
        }
        if (frame.status !== undefined) {
          fields(frame, ["source", "status", "value"]);
          if (frame.status !== "rejected") throw new TypeError("Invalid nested failure.");
          continue;
        }
        fields(frame, ["source", "execution"]);
        const execution = reference(frame.execution, ["pending-promise", "guest-promise"]);
        const driver = reference(execution.asyncOwner, ["async-function-driver"]);
        const generator = reference(driver.generator, ["guest-generator"]);
        const source = reference(generator.dynamicSource, ["guest-source", "guest-script"]);
        if (generator.executionRoot === undefined || generator.astNodeId !== 0 || source.body !== frame.source)
          throw new TypeError("Nested execution does not match its source root.");
      }
      if (typeof invocation.id !== "string" ||
          Object.hasOwn(node, "atomicWait") || Object.hasOwn(node, "adoption") || Object.hasOwn(node, "thenable"))
        throw new TypeError("Invalid host invocation.");
      callable(invocation.capability);
      const args = array(invocation.args);
      if (invocation.retainedRecovery !== undefined && invocation.retainedRecovery !== true) throw new TypeError("Invalid retained resource recovery declaration.");
      if (invocation.retainedFrom !== undefined && integer(invocation.retainedFrom) >= args.length)
        throw new TypeError("Invalid retained host argument position.");
      for (const entry of array(invocation.callbacks)) {
        const callback = record(entry);
        if (callback.callbackIds !== undefined && array(callback.callbackIds).some(id => integer(id) < 1))
          throw new TypeError("Invalid exported callback identity.");
        if (Object.hasOwn(callback, "pending")) {
          fields(callback, ["pending"], ["callbackIds"]);
          reference(callback.pending, ["pending-promise", "guest-promise", "promise-reaction"]);
          continue;
        }
        fields(callback, ["status", "value"], ["callbackIds"]);
        if (callback.status !== "fulfilled" && callback.status !== "rejected")
          throw new TypeError("Invalid host callback completion.");
      }
    }
    if (node.kind === "pending-promise" && Object.hasOwn(node, "atomicWait")) {
      const wait = record(node.atomicWait);
      fields(wait, ["view", "index", "remaining", "order"]);
      reference(wait.view);
      if (integer(wait.index) < 0 || integer(wait.order) < 1 ||
          (wait.remaining !== null && (typeof wait.remaining !== "number" || !Number.isFinite(wait.remaining) || wait.remaining < 0)) ||
          Object.hasOwn(node, "adoption") || Object.hasOwn(node, "thenable"))
        throw new TypeError("Invalid atomic wait continuation.");
    }
    if (node.kind === "pending-promise" && Object.hasOwn(node, "thenable")) {
      const continuation = reference(node.thenable, ["thenable-state"]);
      if (Object.hasOwn(node, "adoption") || continuation.completed !== false || reference(continuation.owner) !== node)
        throw new TypeError("Invalid thenable promise owner.");
    }
    if (node.kind === "pending-promise" && node.resolution !== undefined) {
      const frame = reference(node.resolution, ["reflection-frame"]);
      const progress = record(reference(frame.state, ["object"]).entries);
      if (frame.operation !== "Promise.fulfill" || reference(progress.promise) !== node ||
          ["thenable", "adoption", "atomicWait", "hostCall", "imported"].some(key => node[key] !== undefined))
        throw new TypeError("Invalid active promise resolution.");
    }
    if (node.kind === "pending-promise" && Object.hasOwn(node, "adoption")) {
      const bridge = reference(node.adoption, ["promise-adoption"]);
      if (reference(bridge.owner, ["pending-promise"]) !== node) throw new TypeError("Invalid promise adoption owner.");
    }
    if (node.kind === "promise-reaction") {
      if (node.settlement !== undefined) {
        const settlement = record(node.settlement);
        fields(settlement, ["status", "value"]);
        if (!["fulfilled", "rejected"].includes(String(settlement.status)) || node.call === undefined && node.queuedOrder === undefined)
          throw new TypeError("Invalid promise reaction settlement.");
        // A completed handler can be queued to deliver its result without
        // having entered the capability's resolve/reject call yet.
        reference(node.source, ["guest-promise"]);
      }
      if (node.call !== undefined) {
        const call = record(node.call);
        fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "constructThis", "construction"]);
        if (call.enter !== undefined) validateCallEntry(call);
        if (call.property !== undefined && (node.iterator === undefined || call.getter !== true ||
            reference(call.property) !== reference(record(node.iterator).lookup)))
          throw new TypeError("Invalid promise iterator property call.");
        sourceReference(call.sourceReference);
        if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid promise callback child frame.");
        if (call.construction !== undefined) reference(call.construction, ["construction-environment"]);
        if (call.getter !== undefined && call.getter !== true) throw new TypeError("Invalid promise cleanup getter.");
        if (call.tail !== undefined && call.tail !== true) throw new TypeError("Invalid promise callback tail call.");
        callable(call.callee);
        const callee = reference(call.callee);
        const args = array(reference(call.args, ["array"]).items);
        const frame = call.enter === true ? undefined : reference(call.frame ?? call.consumer, call.consumer === undefined
          ? ["guest-generator", "reflection-frame", "native-string-frame", "promise-then-frame", "iterator-helper-frame"] : ["iterator-consumer"]);
        if (frame !== undefined) {
          if (frame.kind === "guest-generator") {
            if (frame.syncFrame !== undefined && frame.executionRoot !== undefined) {
              const source = reference(frame.dynamicSource, ["guest-script"]);
              const scope = reference(frame.scope, ["scope-frame"]);
              const parent = reference(frame.closureScope, ["scope-frame"]);
              if (callee.kind !== "intrinsic" || callee.id !== '["eval"]' || frame.state !== "suspended" || frame.realm !== callee.realm ||
                  args[0] !== source.body || scope.functionBoundary !== record(frame.executionRoot).strict ||
                  reference(scope.parent) !== parent || (callee.globalScope !== undefined ? reference(callee.globalScope) !== parent
                    : parent.globalEnvironment !== true && !absent(parent.parent)))
                throw new TypeError("Invalid promise eval frame owner.");
            } else if (callee.kind !== "guest-function" || frame.syncFrame === undefined || frame.state !== "suspended" || frame.astNodeId !== callee.astNodeId || frame.realm !== callee.realm ||
                reference(frame.closureScope) !== reference(callee.scope) ||
                (frame.dynamicSource === undefined ? callee.dynamicSource !== undefined : reference(frame.dynamicSource) !== reference(callee.dynamicSource)))
              throw new TypeError("Invalid promise callback frame owner.");
          } else if (frame.kind === "reflection-frame" && frame.operation === "Proxy.apply") {
            if (callee.kind !== "guest-proxy") throw new TypeError("Invalid promise Proxy callback owner.");
          } else if (frame.kind === "reflection-frame" && frame.operation === "AsyncGenerator.resume") {
            const driver = reference(frame.state, ["async-generator-driver"]);
            if (callee.kind !== "async-generator-handler" || reference(callee.driver) !== driver || callee.generation !== driver.generation)
              throw new TypeError("Invalid async generator callback owner.");
          } else if (frame.kind === "reflection-frame" && frame.operation === "AsyncCleanup") {
            const cleanup = reference(frame.state, ["async-cleanup"]);
            if (callee.kind !== "async-cleanup-handler" || reference(callee.cleanup) !== cleanup ||
                callee.generation !== integer(cleanup.generation) - (cleanup.preparation === undefined ? 0 : 1))
              throw new TypeError("Invalid async cleanup callback owner.");
          } else if (frame.kind === "reflection-frame" && frame.operation === "Promise.finally") {
            if (callee.kind !== "finally-handler" || record(callee.handler).kind !== "callback")
              throw new TypeError("Invalid cleanup callback frame owner.");
            const handler = record(callee.handler);
            const progress = record(reference(frame.state, ["object"]).entries);
            const child = frame.call === undefined ? {} : record(frame.call);
            if (child.tail !== true && (progress.phase === "callback" && reference(child.callee) !== reference(handler.callback) ||
                progress.phase === "resolve" && reference(child.thisValue) !== reference(handler.constructor)))
              throw new TypeError("Invalid cleanup continuation owner.");
            if (progress.phase === "invoke") {
              const finish = reference(progress.handler, ["finally-handler"]);
              if (finish.action !== callee.action) throw new TypeError("Invalid cleanup completion action.");
              const value = record(finish.handler).value;
              if (!Object.is(value, args[0])) {
                const actual = record(value);
                const expected = record(args[0]);
                if (Object.keys(actual).length !== Object.keys(expected).length ||
                    Object.entries(expected).some(([key, entry]) => !Object.is(actual[key], entry)))
                  throw new TypeError("Invalid cleanup completion value.");
              }
            }
          } else if (frame.kind === "reflection-frame" && frame.operation === "Promise.aggregate") {
            const progress = record(reference(frame.state, ["object"]).entries);
            const entry = reference(callee.entry, ["aggregate-entry"]);
            const aggregate = reference(entry.aggregate, ["promise-aggregate"]);
            const child = frame.call === undefined ? undefined : record(frame.call);
            const capability = record(aggregate.capability);
            if (callee.kind !== "aggregate-handler" || (child === undefined
              ? progress.value !== undefined || !(aggregate.method === "allSettled" && entry.called === false && integer(aggregate.remaining) > 0 ||
                  aggregate.method === "any" && entry.called === true && aggregate.remaining === 0)
              : entry.called !== true || aggregate.remaining !== 0 ||
                (aggregate.method === "any" ? reference(progress.value).errorType !== "AggregateError" : reference(progress.value) !== reference(aggregate.values)) ||
                child.tail !== true && reference(child.callee) !== reference(capability[aggregate.method === "any" ? "reject" : "resolve"])))
              throw new TypeError("Invalid aggregate settlement callback owner.");
          } else if (frame.kind === "reflection-frame" && frame.operation === "Promise.fulfill") {
            const progress = record(reference(frame.state, ["object"]).entries);
            if (callee.action !== "fulfilled" || (callee.kind === "thenable-resolver"
              ? reference(progress.thenable) !== callee
              : callee.kind !== "promise-resolver" || reference(callee.promise) !== reference(progress.promise)))
              throw new TypeError("Invalid promise resolution callback owner.");
          } else if (frame.kind === "reflection-frame" && (frame.operation === "Host.await" || frame.operation === "Host.output")) {
            if (!["host-function", "host-method", "module-function"].includes(String(callee.kind)))
              throw new TypeError("Invalid joined host callback owner.");
          } else {
            const path = frame.kind === "reflection-frame" ? reflectionPaths[frame.operation as keyof typeof reflectionPaths]
              : frame.kind === "native-string-frame" ? nativeStringPaths[frame.method as keyof typeof nativeStringPaths]
              : frame.kind === "iterator-helper-frame" ? iteratorHelperPaths[frame.operation as keyof typeof iteratorHelperPaths]
              : frame.kind === "promise-then-frame" ? ["Promise", "prototype", "then"] : ["%IteratorPrototype%", frame.method];
            if (path === undefined || callee.kind !== "intrinsic" || callee.id !== JSON.stringify(path))
              throw new TypeError("Invalid native promise callback owner.");
          }
        }
        const source = reference(node.source, ["guest-promise"]);
        if (node.iterator !== undefined && node.settlement === undefined) {
          const iterator = record(node.iterator);
          if (source.status !== "rejected" || iterator.close === undefined)
            throw new TypeError("Invalid promise iterator cleanup invocation.");
          if (call.tail !== true && (call.property === undefined || record(reference(call.property, ["object"]).entries).phase === "accessor") &&
              (args.length !== 0 || reference(call.thisValue) !== reference(record(iterator.close).value)))
            throw new TypeError("Invalid promise iterator cleanup arguments.");
        } else if (node.settlement !== undefined) {
          const settlement = record(node.settlement);
          const resolver = node.capability === undefined ? reference(call.callee, ["promise-resolver"]) : undefined;
          const expected = node.capability === undefined ? resolver
            : reference(record(node.capability)[settlement.status === "fulfilled" ? "resolve" : "reject"]);
          if (resolver !== undefined && (reference(resolver.promise) !== node || resolver.action !== settlement.status) ||
              call.getter !== undefined || call.tail !== true && (!absent(call.thisValue) || args.length !== 1 || reference(call.callee) !== expected))
            throw new TypeError("Invalid promise reaction settlement invocation.");
          if (call.tail !== true && !Object.is(args[0], settlement.value)) {
            const actual = record(args[0]);
            const expected = record(settlement.value);
            const entries = Object.entries(expected);
            if (entries.length !== Object.keys(actual).length || entries.some(([key, value]) => !Object.is(actual[key], value)))
              throw new TypeError("Invalid promise reaction settlement argument.");
          }
        } else {
          if (call.getter !== undefined) throw new TypeError("Unexpected promise callback getter.");
          const handler = reference(source.status === "fulfilled" ? node.onFulfilled : node.onRejected);
          const finallyHandler = handler.kind === "finally-handler" && frame !== undefined && !(frame.kind === "reflection-frame" && frame.operation === "Promise.finally") ? record(handler.handler) : undefined;
          if (finallyHandler !== undefined && finallyHandler.kind !== "callback") throw new TypeError("Invalid finally callback invocation.");
          if (call.tail !== true) {
            if (callee !== (finallyHandler === undefined ? handler : reference(finallyHandler.callback)) || !absent(call.thisValue) ||
                args.length !== (finallyHandler === undefined ? 1 : 0))
              throw new TypeError("Invalid promise callback invocation.");
            if (finallyHandler === undefined && !Object.is(args[0], source.value)) {
              const actual = record(args[0]);
              const expected = record(source.value);
              const entries = Object.entries(expected);
              if (entries.length !== Object.keys(actual).length || entries.some(([key, value]) => !Object.is(actual[key], value)))
                throw new TypeError("Invalid promise callback argument.");
            }
          }
        }
      }
      if (Object.hasOwn(node, "queuedOrder")) integer(node.queuedOrder);
      if (Object.hasOwn(node, "aggregate")) {
        const aggregate = reference(node.aggregate, ["pending-promise", "guest-promise", "promise-reaction"]);
        if (aggregate === node || !Array.isArray(aggregate.producers) || !aggregate.producers.some(entry => reference(entry, ["promise-reaction"]) === node))
          throw new TypeError("Invalid promise aggregate producer ownership.");
        for (const value of [node.onFulfilled, node.onRejected]) {
          if (absent(value)) continue;
          const handler = reference(value);
          let owner: Record<string, unknown> | undefined;
          if (handler.kind === "promise-resolver") owner = reference(handler.promise);
          else if (handler.kind === "aggregate-handler") {
            const entry = reference(handler.entry, ["aggregate-entry"]);
            const state = reference(entry.aggregate, ["promise-aggregate"]);
            owner = reference(record(state.capability).promise);
          }
          else if (handler.kind === "async-cleanup-handler") {
            const cleanup = reference(handler.cleanup, ["async-cleanup"]);
            owner = reference(record(cleanup.capability).promise);
          }
          else if (handler.kind === "async-function-handler") {
            const driver = reference(handler.driver, ["async-function-driver"]);
            owner = reference(record(driver.capability).promise);
          }
          else if (handler.kind === "async-generator-handler") owner = reference(handler.owner);
          if (owner !== undefined && owner !== aggregate) throw new TypeError("Invalid promise aggregate handler ownership.");
        }
      }
      if (Object.hasOwn(node, "capability")) {
        const capability = record(node.capability);
        fields(capability, ["promise", "resolve", "reject"]);
        const result = reference(capability.promise, ["pending-promise", "guest-promise", "promise-reaction"]);
        if (result === node) throw new TypeError("Invalid promise producer ownership.");
        if (!Array.isArray(result.producers) || !result.producers.some(entry => reference(entry, ["promise-reaction"]) === node))
          throw new TypeError("Unlisted promise producer.");
        if (absent(capability.resolve) || absent(capability.reject)) throw new TypeError("Missing promise producer resolver.");
        callable(capability.resolve);
        callable(capability.reject);
      }
      const source = reference(node.source, ["pending-promise", "promise-reaction", "guest-promise"]);
      if (!Array.isArray(source.reactions) || !source.reactions.some(entry => reference(entry, ["promise-reaction"]) === node))
        throw new TypeError("Unlisted promise reaction.");
    }
    if (!Array.isArray(node.reactions)) throw new TypeError("Invalid promise reactions.");
    const reactions = new Set<unknown>();
    for (const entry of node.reactions) {
      const reaction = reference(entry, ["promise-reaction"]);
      if (reactions.has(reaction)) throw new TypeError("Duplicate promise reaction.");
      if (reference(reaction.source) !== node) throw new TypeError("Invalid promise reaction source.");
      reactions.add(reaction);
    }
    state(node.state);
  } else if (node.kind === "guest-promise") {
    fields(node, ["kind", "status", "value", "state"], ["rejectionOwner", "reactions", "producers", "generatorOwner", "asyncOwner", "hostCallId", "handled", "cancellationOwned", "importGroup"]);
    if (node.importGroup !== undefined) reference(node.importGroup, ["object", "guest-object"]);
    if (node.rejectionOwner !== undefined) reference(node.rejectionOwner, ["object", "guest-object"]);
    if (Object.hasOwn(node, "cancellationOwned") && node.cancellationOwned !== true)
      throw new TypeError("Invalid Promise cancellation ownership.");
    if (Object.hasOwn(node, "reactions")) {
      if (!Array.isArray(node.reactions)) throw new TypeError("Invalid promise reactions.");
      const reactions = new Set<unknown>();
      for (const entry of node.reactions) {
        const reaction = reference(entry, ["promise-reaction"]);
        if (reactions.has(reaction) || reference(reaction.source) !== node) throw new TypeError("Invalid promise reaction source.");
        reactions.add(reaction);
      }
    }
    if (node.asyncOwner !== undefined) reference(node.asyncOwner, ["async-function-driver"]);
    if (node.hostCallId !== undefined && typeof node.hostCallId !== "string") throw new TypeError("Invalid settled host call identity.");
    if (node.handled !== undefined && node.handled !== true) throw new TypeError("Invalid promise observation state.");
    if (node.status !== "fulfilled" && node.status !== "rejected") throw new TypeError("Invalid guest promise settlement.");
    if (node.status === "fulfilled" && node.value !== null && typeof node.value === "object" &&
        record(node.value).kind === "ref" && reference(node.value) === node)
      throw new TypeError("A promise cannot fulfill with itself.");
    state(node.state);
  } else if (node.kind === "guest-regex") {
    fields(node, ["kind", "source", "flags", "state"], ["pattern"]);
    if (typeof node.source !== "string" || typeof node.flags !== "string") throw new TypeError("Invalid guest RegExp payload.");
    if (node.pattern !== undefined) validateRegexPattern(node.pattern, node.source, node.flags, heap);
    state(node.state);
  } else if (node.kind === "guest-datetimeformat") {
    fields(node, ["kind", "options", "state"], ["format", "requestedOptions"]);
    const options = record(node.options);
    fields(options, ["locale", "calendar", "numberingSystem", "timeZone"], ["hourCycle", "hour12", "weekday", "era", "year", "month", "day", "dayPeriod", "hour", "minute", "second", "fractionalSecondDigits", "timeZoneName", "dateStyle", "timeStyle"]);
    if (typeof options.locale !== "string" || Object.values(options).some(value => !["string", "number", "boolean"].includes(typeof value)))
      throw new TypeError("Invalid DateTimeFormat option type.");
    const restored = dateTimeFormatState(createSandboxDateTimeFormat(options.locale, options as DateTimeFormatOptions, true)).options;
    if (Object.keys(options).length !== Object.keys(restored).length || Object.keys(restored).some(key => options[key] !== restored[key]))
      throw new TypeError("Invalid resolved DateTimeFormat options.");
    if (node.requestedOptions !== undefined) {
      const requested = record(node.requestedOptions);
      fields(requested, [], ["localeMatcher", "calendar", "numberingSystem", "hourCycle", "hour12", "timeZone", "weekday", "era", "year", "month", "day", "dayPeriod", "hour", "minute", "second", "fractionalSecondDigits", "timeZoneName", "formatMatcher", "dateStyle", "timeStyle"]);
      if (Object.entries(requested).some(([key, value]) => key === "hour12" ? typeof value !== "boolean"
        : key === "fractionalSecondDigits" ? typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 3
        : typeof value !== "string"))
        throw new TypeError("Invalid requested DateTimeFormat option type.");
      const requestedOptions = { timeZone: options.timeZone, ...requested } as DateTimeFormatOptions;
      // Already-created formatters keep their saved calendar when loading an older checkpoint.
      const legacy = options.calendar === "islamic" || options.calendar === "islamic-rgsa"
        ? new Intl.DateTimeFormat(options.locale, requestedOptions as Intl.DateTimeFormatOptions) : undefined;
      const actual = legacy === undefined ? dateTimeFormatState(createSandboxDateTimeFormat(options.locale, requestedOptions))
        : {native: legacy, options: {...legacy.resolvedOptions()} as DateTimeFormatOptions};
      // Older snapshots stored ICU's primary zone while retaining the requested alias.
      if (Object.keys(options).length !== Object.keys(actual.options).length || Object.keys(actual.options).some(key =>
        options[key] !== actual.options[key] && !(key === "timeZone" && options[key] === actual.native.resolvedOptions().timeZone)))
        throw new TypeError("Requested DateTimeFormat options do not match resolved options.");
    }
    if (node.format !== undefined) {
      const format = reference(node.format, ["bound-function"]);
      if (reference(format.thisValue) !== node || array(format.args).length !== 0 || format.name !== "" || format.length !== 1 ||
          reference(format.target, ["intrinsic"]).id !== '["%DateTimeFormatFormat%"]')
        throw new TypeError("Invalid cached DateTimeFormat function.");
    }
    state(node.state);
  } else if (node.kind === "guest-numberformat") {
    fields(node, ["kind", "options", "state"], ["format"]);
    const options = record(node.options);
    fields(options, ["locale"], ["numberingSystem", "style", "currency", "currencyDisplay", "currencySign", "unit", "unitDisplay", "minimumIntegerDigits", "minimumFractionDigits", "maximumFractionDigits", "minimumSignificantDigits", "maximumSignificantDigits", "useGrouping", "notation", "compactDisplay", "signDisplay", "roundingIncrement", "roundingMode", "roundingPriority", "trailingZeroDisplay"]);
    if (typeof options.locale !== "string" || Object.values(options).some(value => !["string", "number", "boolean"].includes(typeof value)))
      throw new TypeError("Invalid NumberFormat option type.");
    const restored = numberFormatState(createSandboxNumberFormat(options.locale, options as NumberFormatOptions)).options;
    if (Object.keys(options).length !== Object.keys(restored).length || Object.keys(restored).some(key => options[key] !== restored[key]))
      throw new TypeError("Invalid resolved NumberFormat options.");
    if (node.format !== undefined) {
      const format = reference(node.format, ["bound-function"]);
      if (reference(format.thisValue) !== node || array(format.args).length !== 0 || format.name !== "" || format.length !== 1 ||
          reference(format.target, ["intrinsic"]).id !== '["%NumberFormatFormat%"]')
        throw new TypeError("Invalid cached NumberFormat function.");
    }
    state(node.state);
  } else if (node.kind === "guest-listformat") {
    fields(node, ["kind", "options", "state"]);
    const options = record(node.options);
    const names = ["locale", "type", "style"] as const;
    fields(options, [...names]);
    if (names.some(key => typeof options[key] !== "string")) throw new TypeError("Invalid ListFormat option type.");
    const restored = listFormatState(createSandboxListFormat(options.locale as string, options as Intl.ListFormatOptions)).options;
    if (names.some(key => options[key] !== restored[key])) throw new TypeError("Invalid resolved ListFormat options.");
    state(node.state);
  } else if (node.kind === "guest-segmenter") {
    fields(node, ["kind", "options", "state"]);
    const options = record(node.options);
    fields(options, ["locale", "granularity"]);
    if (typeof options.locale !== "string" || typeof options.granularity !== "string") throw new TypeError("Invalid Segmenter options.");
    const restored = segmenterState(createSandboxSegmenter(options.locale, options as Intl.SegmenterOptions)).options;
    if (options.locale !== restored.locale || options.granularity !== restored.granularity) throw new TypeError("Invalid resolved Segmenter options.");
    state(node.state);
  } else if (node.kind === "guest-segments") {
    fields(node, ["kind", "segmenter", "input", "state"], ["index"]);
    const segmenter = reference(node.segmenter, ["guest-segmenter"]);
    if (typeof node.input !== "string") throw new TypeError("Invalid segments input.");
    if (node.index !== undefined) {
      if (!Number.isSafeInteger(node.index) || (node.index as number) < 0 || (node.index as number) > node.input.length)
        throw new TypeError("Invalid segment iterator index.");
      const options = record(segmenter.options);
      const owner = createSandboxSegmenter(options.locale as string, options as Intl.SegmenterOptions);
      const value = createSandboxSegments({ segmenter: owner, input: node.input });
      if ((node.index as number) < node.input.length && findContainingSegment(segmentState(value).native, node.input.length, node.index as number)?.index !== node.index)
        throw new TypeError("Invalid segment iterator boundary.");
    }
    state(node.state);
  } else if (node.kind === "guest-weakref") {
    fields(node, ["kind", "target", "state"]);
    weakTarget(node.target);
    state(node.state);
  } else if (node.kind === "guest-finalization-registry") {
    fields(node,["kind","callback","cells","state"]);
    if (absent(node.callback)) throw new TypeError("Missing finalization cleanup callback.");
    callable(node.callback);
    const cells = array(node.cells);
    if (cells.length > maxArrayLength) throw new TypeError("Too many finalization cells.");
    for (const rawCell of cells) {
      const cell = record(rawCell);
      fields(cell,["target","token","heldValue"]);
      const target = weakTarget(cell.target);
      weakTarget(cell.token);
      if (target !== undefined && cell.heldValue !== null && typeof cell.heldValue === "object" &&
          record(cell.heldValue).kind === "ref" && reference(cell.heldValue) === target)
        throw new TypeError("Finalization target and held value must differ.");
    }
    state(node.state);
  } else if (node.kind === "guest-weakcollection") {
    fields(node, ["kind", "collectionKind", "entries", "state"]);
    if (node.collectionKind !== "map" && node.collectionKind !== "set") throw new TypeError("Invalid weak collection kind.");
    const keys = new Set<unknown>();
    for (const rawEntry of array(node.entries)) {
      const entry = array(rawEntry);
      if (entry.length !== 2) throw new TypeError("Invalid weak collection entry.");
      const target = weakTarget(entry[0]);
      if (target === undefined || keys.has(target)) throw new TypeError("Invalid weak collection key.");
      keys.add(target);
      if (node.collectionKind === "set" && !absent(entry[1])) throw new TypeError("Invalid weak set value.");
    }
    state(node.state);
  } else if (node.kind === "guest-durationformat") {
    fields(node, ["kind", "settings", "state"]);
    validateDurationSettings(record(node.settings));
    state(node.state);
  } else if (node.kind === "guest-pluralrules") {
    fields(node, ["kind", "options", "state"]);
    const options = record(node.options);
    fields(options, ["locale", "type", "minimumIntegerDigits", "pluralCategories", "roundingIncrement", "roundingMode", "roundingPriority", "trailingZeroDisplay"],
      ["notation", "compactDisplay", "minimumFractionDigits", "maximumFractionDigits", "minimumSignificantDigits", "maximumSignificantDigits"]);
    if (typeof options.locale !== "string" || !Array.isArray(options.pluralCategories) ||
        options.pluralCategories.some(value => typeof value !== "string") ||
        Object.entries(options).some(([key, value]) => key !== "pluralCategories" && typeof value !== "string" && typeof value !== "number"))
      throw new TypeError("Invalid PluralRules option type.");
    const restored = pluralRulesState(createSandboxPluralRules(options.locale, options as ResolvedPluralRulesOptions)).options;
    if (Object.keys(options).length + (options.notation === undefined ? 1 : 0) !== Object.keys(restored).length || Object.keys(restored).some(key => {
      const value = restored[key];
      if (key === "notation" && options.notation === undefined) return value !== "standard";
      return Array.isArray(value) ? (options[key] as string[]).length !== value.length || value.some((item, index) => (options[key] as string[])[index] !== item)
        : options[key] !== value;
    })) throw new TypeError("Invalid resolved PluralRules options.");
    state(node.state);
  } else if (node.kind === "guest-displaynames") {
    fields(node, ["kind", "options", "state"]);
    const options = record(node.options);
    fields(options, ["locale", "style", "type", "fallback"], ["languageDisplay"]);
    if (Object.values(options).some(value => typeof value !== "string")) throw new TypeError("Invalid DisplayNames option type.");
    const restored = displayNamesState(createSandboxDisplayNames(options.locale as string, options as unknown as Intl.DisplayNamesOptions)).options;
    if (Object.keys(options).length !== Object.keys(restored).length ||
        Object.keys(restored).some(key => options[key] !== restored[key as keyof typeof restored]))
      throw new TypeError("Invalid resolved DisplayNames options.");
    state(node.state);
  } else if (node.kind === "guest-relativetimeformat") {
    fields(node, ["kind", "options", "state"]);
    const options = record(node.options);
    const names = ["locale", "numberingSystem", "style", "numeric"] as const;
    fields(options, [...names]);
    if (names.some(key => typeof options[key] !== "string")) throw new TypeError("Invalid RelativeTimeFormat option type.");
    const restored = relativeTimeFormatState(createSandboxRelativeTimeFormat(options.locale as string, options as Intl.RelativeTimeFormatOptions)).options;
    if (names.some(key => options[key] !== restored[key])) throw new TypeError("Invalid resolved RelativeTimeFormat options.");
    state(node.state);
  } else if (node.kind === "guest-collator") {
    fields(node, ["kind", "options", "state"], ["compare"]);
    const options = record(node.options);
    const names = ["locale", "usage", "sensitivity", "ignorePunctuation", "collation", "numeric", "caseFirst"];
    fields(options, names);
    for (const key of names)
      if (typeof options[key] !== (key === "numeric" || key === "ignorePunctuation" ? "boolean" : "string"))
        throw new TypeError("Invalid Collator option type.");
    const restored = collatorState(createSandboxCollator(options.locale as string, options as Record<string, string | boolean>)).options;
    for (const key of names)
      if (options[key] !== restored[key as keyof typeof restored]) throw new TypeError("Invalid resolved Collator options.");
    if (node.compare !== undefined) {
      const compare = reference(node.compare, ["bound-function"]);
      if (reference(compare.thisValue) !== node || array(compare.args).length !== 0 || compare.name !== "" || compare.length !== 2 ||
          reference(compare.target, ["intrinsic"]).id !== '["%CollatorCompare%"]')
        throw new TypeError("Invalid cached Collator comparison.");
    }
    state(node.state);
  } else if (node.kind === "guest-locale") {
    fields(node, ["kind", "tag", "state"]);
    if (typeof node.tag !== "string" || localeTag(createSandboxLocale(node.tag)) !== node.tag)
      throw new TypeError("Invalid canonical Locale tag.");
    state(node.state);
  } else if (node.kind === "guest-temporal-plain-date") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, [...temporalPlainDateNumericFields, "calendar"]);
    for (const name of temporalPlainDateNumericFields) {
      if (typeof slots[name] !== "number" || Object.is(slots[name], -0))
        throw new TypeError("Invalid canonical PlainDate field.");
    }
    const value = createSandboxTemporalPlainDate(slots as TemporalPlainDateFields);
    if (temporalPlainDateFields(value).calendar !== slots.calendar)
      throw new TypeError("Invalid canonical PlainDate calendar.");
    state(node.state);
  } else if (node.kind === "guest-temporal-plain-year-month") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, [...temporalPlainDateNumericFields, "calendar"]);
    for (const name of temporalPlainDateNumericFields) {
      if (typeof slots[name] !== "number" || Object.is(slots[name], -0))
        throw new TypeError("Invalid canonical PlainYearMonth field.");
    }
    const value = createSandboxTemporalPlainYearMonth(slots as TemporalPlainYearMonthFields);
    if (temporalPlainYearMonthFields(value).calendar !== slots.calendar)
      throw new TypeError("Invalid canonical PlainYearMonth calendar.");
    state(node.state);
  } else if (node.kind === "guest-temporal-plain-month-day") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, [...temporalPlainDateNumericFields, "calendar"]);
    for (const name of temporalPlainDateNumericFields) {
      if (typeof slots[name] !== "number" || Object.is(slots[name], -0))
        throw new TypeError("Invalid canonical PlainMonthDay field.");
    }
    const value = createSandboxTemporalPlainMonthDay(slots as TemporalPlainMonthDayFields);
    if (temporalPlainMonthDayFields(value).calendar !== slots.calendar)
      throw new TypeError("Invalid canonical PlainMonthDay calendar.");
    state(node.state);
  } else if (node.kind === "guest-temporal-plain-date-time") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, [...temporalPlainDateTimeNumericFields, "calendar"]);
    for (const name of temporalPlainDateTimeNumericFields) {
      if (typeof slots[name] !== "number" || Object.is(slots[name], -0))
        throw new TypeError("Invalid canonical PlainDateTime field.");
    }
    const value = createSandboxTemporalPlainDateTime(slots as TemporalPlainDateTimeFields);
    if (temporalPlainDateTimeFields(value).calendar !== slots.calendar)
      throw new TypeError("Invalid canonical PlainDateTime calendar.");
    state(node.state);
  } else if (node.kind === "guest-temporal-plain-time") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, [...temporalPlainTimeFieldNames]);
    for (const name of temporalPlainTimeFieldNames) {
      if (typeof slots[name] !== "number" || Object.is(slots[name], -0))
        throw new TypeError("Invalid canonical PlainTime field.");
    }
    createSandboxTemporalPlainTime(slots as TemporalPlainTimeFields);
    state(node.state);
  } else if (node.kind === "guest-temporal-duration") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, [...temporalDurationFieldNames]);
    for (const name of temporalDurationFieldNames) {
      if (typeof slots[name] !== "number" || Object.is(slots[name], -0))
        throw new TypeError("Invalid canonical Duration field.");
    }
    createSandboxTemporalDuration(slots as TemporalDurationFields);
    state(node.state);
  } else if (node.kind === "guest-temporal-zoned-date-time") {
    fields(node, ["kind", "slots", "state"]);
    const slots = record(node.slots);
    fields(slots, ["epochNanoseconds", "timeZone", "calendar"]);
    if (typeof slots.epochNanoseconds !== "string" || slots.epochNanoseconds.length === 0 || slots.epochNanoseconds.length > 23 ||
        typeof slots.timeZone !== "string" || typeof slots.calendar !== "string")
      throw new TypeError("Invalid ZonedDateTime slot types.");
    const epochNanoseconds = BigInt(slots.epochNanoseconds);
    if (epochNanoseconds.toString() !== slots.epochNanoseconds) throw new TypeError("Noncanonical ZonedDateTime epoch.");
    const value = createSandboxTemporalZonedDateTime({ epochNanoseconds, timeZone: slots.timeZone, calendar: slots.calendar });
    const canonical = temporalZonedDateTimeFields(value);
    if (canonical.timeZone !== slots.timeZone || canonical.calendar !== slots.calendar)
      throw new TypeError("Noncanonical ZonedDateTime identifiers.");
    state(node.state);
  } else if (node.kind === "guest-temporal-instant") {
    fields(node, ["kind", "epochNanoseconds", "state"]);
    if (typeof node.epochNanoseconds !== "string" || node.epochNanoseconds.length > 23 ||
        node.epochNanoseconds.length === 0) throw new TypeError("Invalid Instant epoch encoding.");
    const epoch = BigInt(node.epochNanoseconds);
    if (epoch.toString() !== node.epochNanoseconds) throw new TypeError("Non-canonical Instant epoch encoding.");
    createSandboxTemporalInstant(epoch);
    state(node.state);
  } else if (node.kind === "guest-boxed" || node.kind === "guest-date") {
    fields(node, ["kind", "value", "state"]);
    if (node.kind === "guest-date") {
      if (typeof node.value !== "number" && record(node.value).kind !== "number") throw new TypeError("Invalid guest date time.");
    } else if (!["number", "string", "boolean"].includes(typeof node.value)) {
      const payload = record(node.value);
      if (payload.kind === "ref") reference(node.value, ["symbol"]);
      else if (payload.kind !== "number" && payload.kind !== "bigint") throw new TypeError("Invalid guest boxed payload.");
    }
    state(node.state);
  } else if (node.kind === "iterator-helper") {
    fields(node, ["kind", "method", "status", "callback", "remaining", "index", "state"], ["outer", "inner", "iterables", "joint", "batch", "creator"]);
    const isFramed=Object.hasOwn(iteratorHelperPaths,String(node.method));
    if(node.creator!==undefined){
      const creator=reference(node.creator,["intrinsic"]);
      if(!isFramed || creator.id!==JSON.stringify(iteratorHelperPaths[node.method as keyof typeof iteratorHelperPaths]))throw new TypeError("Invalid helper creator.");
    }
    const isBatch=node.method==="chunks" || node.method==="windows";
    if (!["map", "filter", "take", "drop", "flatMap", "concat", "zip", "zipKeyed", "chunks", "windows"].includes(String(node.method)) ||
        !["start", "yield", "done", ...(isFramed?["executing"]:[])].includes(String(node.status))) throw new TypeError("Invalid iterator helper mode.");
    if(isBatch && (node.status!=="done" || node.batch!==undefined)){
      const batch=record(node.batch);
      fields(batch,["size","partial","buffer","exhausted","creator"]);
      if(integer(batch.size)<1 || Number(batch.size)>0xffffffff || typeof batch.partial!=="boolean" || typeof batch.exhausted!=="boolean" ||
          (node.method==="chunks" && batch.partial!==true) || array(batch.buffer).length>Number(batch.size) || array(batch.buffer).length>maxArrayLength ||
          node.remaining!==0 || node.index!==0 || node.inner!==undefined || node.joint!==undefined)
        throw new TypeError("Invalid iterator batch state.");
      const creator=reference(batch.creator,["intrinsic"]);
      if(creator.id!==JSON.stringify(["%IteratorPrototype%",node.method]))throw new TypeError("Invalid iterator batch creator.");
    }else if(node.batch!==undefined)throw new TypeError("Unexpected iterator batch state.");
    integer(node.index);
    if (node.remaining !== "Infinity" && (typeof node.remaining !== "number" || !Number.isInteger(node.remaining) || node.remaining < 0))
      throw new TypeError("Invalid iterator helper limit.");
    for (const key of ["outer", "inner"]) {
      if (!Object.hasOwn(node, key)) continue;
      const cursor = record(node[key]);
      fields(cursor, ["iterator", "next"]);
      const target = reference(cursor.iterator);
      if (target.kind === "symbol" || target.kind === "scope-frame") throw new TypeError("Invalid helper iterator.");
    }
    if (node.method === "concat") {
      if (node.remaining !== 0 || node.index !== 0 || Object.hasOwn(node,"inner") ||
          (node.status === "yield" && !Object.hasOwn(node,"outer")) ||
          ((node.status === "start" || node.status === "done") && Object.hasOwn(node,"outer")) ||
          Object.hasOwn(node,"iterables") !== (node.status !== "done"))
        throw new TypeError("Invalid concat cursor state.");
      if (Object.hasOwn(node,"iterables")) {
        const inputs=array(node.iterables);
        if (inputs.length > maxArrayLength) throw new TypeError("Invalid concat input count.");
        for (const entry of inputs) {
          const input=record(entry);
          fields(input,["iterable","open"]);
          const target=reference(input.iterable);
          if (target.kind === "symbol" || target.kind === "scope-frame") throw new TypeError("Invalid concat iterable.");
          callable(input.open);
        }
      }
    } else if (Object.hasOwn(node,"iterables")) throw new TypeError("Unexpected concat inputs.");
    const isJoint=node.method === "zip" || node.method === "zipKeyed";
    if (isJoint) {
      if (node.remaining !== 0 || node.index !== 0 || Object.hasOwn(node,"outer") || Object.hasOwn(node,"inner") ||
          Object.hasOwn(node,"joint") !== (node.status !== "done" || node.creator!==undefined)) throw new TypeError("Invalid joint iterator state.");
      if (Object.hasOwn(node,"joint")) {
        const joint=record(node.joint);
        fields(joint,["mode","cursors","padding",node.method === "zipKeyed" ? "keys" : "arrayPrototype"]);
        if (node.method === "zip") {
          const prototype=reference(joint.arrayPrototype);
          if (prototype.kind === "symbol" || prototype.kind === "scope-frame") throw new TypeError("Invalid joint array prototype.");
        }
        if (!["shortest","longest","strict"].includes(String(joint.mode))) throw new TypeError("Invalid joint iterator mode.");
        const cursors=array(joint.cursors), padding=array(joint.padding);
        if (cursors.length > maxArrayLength || padding.length !== (joint.mode === "longest" ? cursors.length : 0))
          throw new TypeError("Invalid joint iterator padding.");
        for (const entry of cursors) {
          if (entry === null) {
            if (node.status === "start" || (node.status === "yield" && joint.mode !== "longest")) throw new TypeError("Invalid exhausted joint iterator.");
          } else {
            const input=record(entry);
            fields(input,["iterator","next"]);
            const target=reference(input.iterator);
            if (target.kind === "symbol" || target.kind === "scope-frame") throw new TypeError("Invalid joint iterator.");
          }
        }
        if (node.status === "yield" && cursors.every(cursor=>cursor === null)) throw new TypeError("Exhausted joint helper must be completed.");
        if (node.method === "zipKeyed") {
          const keys=array(joint.keys);
          if (keys.length !== cursors.length) throw new TypeError("Invalid joint key count.");
          const seen=new Set<string>();
          for (const key of keys) {
            let identity: string;
            if (typeof key === "string") identity=`string:${key}`;
            else {
              const symbol=reference(key,["symbol"]);
              identity=symbol.wellKnown === undefined ? `symbol:${record(key).id}` : `well-known:${symbol.wellKnown}`;
            }
            if (seen.has(identity)) throw new TypeError("Duplicate joint key.");
            seen.add(identity);
          }
        }
      }
    } else if (Object.hasOwn(node,"joint")) throw new TypeError("Unexpected joint iterator state.");
    if ((node.method !== "concat" && !isJoint && (node.status === "done" && node.batch===undefined && node.creator===undefined) === Object.hasOwn(node, "outer")) ||
        (Object.hasOwn(node, "inner") && (node.method !== "flatMap" || (node.status !== "yield" && node.status !== "executing"))))
      throw new TypeError("Invalid iterator helper cursor state.");
    if (node.status === "done" || node.method === "take" || node.method === "drop" || node.method === "concat" || isJoint || isBatch) {
      if (!absent(node.callback)) throw new TypeError("Unexpected iterator helper callback.");
    } else {
      if (absent(node.callback)) throw new TypeError("Missing iterator helper callback.");
      callable(node.callback);
    }
    state(node.state);
  } else if (node.kind === "iterator-wrapper") {
    fields(node,["kind","iterator","next","state"]);
    const iterator=reference(node.iterator);
    if (iterator.kind === "symbol" || iterator.kind === "scope-frame") throw new TypeError("Invalid wrapped iterator.");
    state(node.state);
  } else if (node.kind === "disposable-stack") {
    fields(node, ["kind", "disposed", "resources", "state"], ["cleanup"]);
    if (node.cleanup !== undefined && (node.disposed !== true || reference(node.cleanup, ["reflection-frame"]).operation !== "DisposableStack.dispose"))
      throw new TypeError("Invalid synchronous cleanup frame.");
    if (typeof node.disposed !== "boolean") throw new TypeError("Invalid disposable stack state.");
    disposableResources(node.resources, false);
    state(node.state);
  } else if (node.kind === "async-disposable-stack" || node.kind === "async-cleanup") {
    fields(node, node.kind === "async-disposable-stack" ? ["kind", "disposed", "resources", "state"] :
      ["kind", "resources", "capability", "phase", "failed", "failure", "needsAwait", "hasAwaited", "generation"], node.kind === "async-cleanup" ? ["current", "preparation", "frame", "checkpoint"] : []);
    disposableResources(node.resources, true);
    if (node.kind === "async-disposable-stack") {
      if (typeof node.disposed !== "boolean") throw new TypeError("Invalid async stack state.");
      state(node.state);
    } else {
      if (!["running", "waiting", "done"].includes(String(node.phase)) || typeof node.failed !== "boolean" ||
          typeof node.needsAwait !== "boolean" || typeof node.hasAwaited !== "boolean" || (!node.failed && !absent(node.failure)))
        throw new TypeError("Invalid async cleanup state.");
      if (node.current !== undefined) {
        const current = record(reference(node.current, ["object"]).entries);
        disposableResources([{...current, args: Array.isArray(current.args) ? current.args : reference(current.args, ["array"]).items}], true);
        if (node.phase !== "running" || absent(current.method) && node.checkpoint !== true || node.preparation !== undefined) throw new TypeError("Invalid active cleanup resource.");
      }
      if (node.preparation !== undefined) {
        const preparation = record(reference(node.preparation, ["object"]).entries);
        fields(preparation, ["method", "value"]);
        reference(preparation.method, ["promise-resolver"]);
        if (node.phase !== "waiting") throw new TypeError("Invalid cleanup preparation.");
      }
      if (node.frame !== undefined) {
        const frame = reference(node.frame, ["reflection-frame"]);
        if (!["AsyncDisposableStack.disposeAsync", "AsyncCleanup", "Scope.dispose"].includes(String(frame.operation)) || reference(frame.state) !== node || frame.call === undefined && node.checkpoint !== true ||
            (node.current === undefined && node.preparation === undefined)) throw new TypeError("Invalid active cleanup frame.");
      } else if (node.phase === "running" || node.current !== undefined || node.preparation !== undefined) throw new TypeError("Missing active cleanup frame.");
      if (node.checkpoint !== undefined && (node.checkpoint !== true || node.frame === undefined || node.phase === "done"))
        throw new TypeError("Invalid cleanup checkpoint.");
      integer(node.generation);
      const capability = record(node.capability);
      fields(capability, ["promise", "resolve", "reject"]);
      const owner = reference(capability.promise, ["pending-promise", "guest-promise"]);
      for (const key of ["resolve", "reject"]) {
        if (absent(capability[key])) throw new TypeError("Missing cleanup resolver.");
        const resolver = reference(capability[key], ["promise-resolver"]);
        if (reference(resolver.promise) !== owner ||
            (resolver.action !== undefined && resolver.action !== (key === "resolve" ? "fulfilled" : "rejected")))
          throw new TypeError("Invalid async cleanup resolver ownership.");
      }
    }
  } else if (node.kind === "async-generator-driver") {
    fields(node, ["kind", "generator", "requests", "phase", "suspension", "awaitKind", "generation"], ["settlement", "settling", "frame", "preparation"]);
    const generator = reference(node.generator, ["guest-generator"]);
    if (generator.async !== true || generator.asyncFunction !== undefined || reference(generator.driver) !== node ||
        !["idle", "waiting"].includes(String(node.phase)) || !["await", "yield"].includes(String(node.suspension)) ||
        !["body", "return"].includes(String(node.awaitKind))) throw new TypeError("Invalid async generator driver.");
    integer(node.generation);
    if (!Array.isArray(node.requests) || (node.phase === "idle") !== (node.requests.length === 0 && node.settling === undefined)) throw new TypeError("Invalid async generator request queue.");
    if ((node.settling === undefined) !== (node.settlement === undefined)) throw new TypeError("Invalid async generator settling request.");
    if (generator.checkpoint === true && (node.phase !== "waiting" || node.awaitKind !== "body"))
      throw new TypeError("Invalid async generator checkpoint position.");
    if (node.phase === "waiting" && node.settlement === undefined && generator.checkpoint !== true && (node.awaitKind === "body"
      ? generator.state !== "suspended" || generator.awaitPhase === undefined || node.suspension !== "await"
      : generator.state !== "done")) throw new TypeError("Invalid async generator wait position.");
    if (node.settlement !== undefined || node.preparation !== undefined) {
      if (node.settlement !== undefined) reference(node.settlement, ["object", "guest-object"]);
      if (node.preparation !== undefined) {
        if (node.settlement !== undefined || node.awaitKind !== "return") throw new TypeError("Invalid async generator return preparation.");
        const preparation = record(reference(node.preparation, ["object"]).entries);
        fields(preparation, ["value", "state", "property"]);
        const request = record(node.requests[0]);
        const value = preparation.value, original = request.value;
        if (request.method !== "return" || value !== original && (value === null || original === null || typeof value !== "object" || typeof original !== "object" ||
            Object.keys(value).length !== Object.keys(original).length || Object.entries(value).some(([key, entry]) => record(original)[key] !== entry)))
          throw new TypeError("Invalid async generator return input.");
        const capability = record(reference(preparation.state, ["object"]).entries);
        fields(capability, [], ["promise", "resolve", "reject"]);
        if (capability.promise === undefined) {
          if (capability.resolve !== undefined || capability.reject !== undefined) throw new TypeError("Missing async generator return promise.");
        } else {
          const promise = reference(capability.promise, ["pending-promise", "guest-promise"]);
          for (const key of ["resolve", "reject"]) {
            const resolver = reference(capability[key], ["promise-resolver"]);
            if (reference(resolver.promise) !== promise || (resolver.action !== undefined && resolver.action !== (key === "resolve" ? "fulfilled" : "rejected")))
              throw new TypeError("Invalid async generator return resolver.");
          }
        }
        reference(preparation.property, ["object"]);
      }
      const frame = reference(node.frame, ["reflection-frame"]);
      if (node.phase !== "waiting" || !String(frame.operation).startsWith("AsyncGenerator.") || reference(frame.state) !== node || frame.call === undefined)
        throw new TypeError("Invalid async generator settlement frame.");
      if (node.preparation !== undefined && frame.operation === "AsyncGenerator.return") {
        const returned = reference(frame.returnValue, ["pending-promise", "guest-promise"]);
        // An abrupt preparation can settle this call and synchronously start
        // the next queued request before returning the original promise.
        if (returned !== reference(record(record(node.requests[0]).capability).promise) && returned.kind !== "guest-promise")
          throw new TypeError("Invalid async generator return promise owner.");
      }
    } else if (node.frame !== undefined) throw new TypeError("Unexpected async generator settlement frame.");
    const owners = new Set<object>();
    for (const value of [...node.requests, ...(node.settling === undefined ? [] : [node.settling])]) {
      const request = record(value);
      fields(request, ["method", "value", "capability"], ["resultPrototype"]);
      if (request.resultPrototype !== undefined && request.resultPrototype !== null) reference(request.resultPrototype);
      if (!["next", "return", "throw"].includes(String(request.method))) throw new TypeError("Invalid async generator request operation.");
      const capability = record(request.capability);
      fields(capability, ["promise", "resolve", "reject"]);
      const owner = reference(capability.promise, ["pending-promise", "guest-promise"]);
      if (owners.has(owner)) throw new TypeError("Duplicate async generator request owner.");
      if (reference(owner.generatorOwner, ["async-generator-driver"]) !== node) throw new TypeError("Invalid async generator request ownership.");
      owners.add(owner);
      for (const key of ["resolve", "reject"]) {
        const resolver = reference(capability[key], ["promise-resolver"]);
        if (reference(resolver.promise) !== owner || (resolver.action !== undefined && resolver.action !== (key === "resolve" ? "fulfilled" : "rejected")))
          throw new TypeError("Invalid async generator resolver ownership.");
      }
    }
  } else if (node.kind === "async-generator-handler") {
    fields(node, ["kind", "driver", "owner", "action", "generation", "state"]);
    const driver = reference(node.driver, ["async-generator-driver"]);
    const owner = reference(node.owner, ["pending-promise", "guest-promise"]);
    if (!["fulfilled", "rejected"].includes(String(node.action)) || integer(node.generation) > integer(driver.generation)) throw new TypeError("Invalid async generator handler.");
    const generator = reference(driver.generator, ["guest-generator"]);
    if (node.generation === driver.generation && generator.checkpoint === true)
      throw new TypeError("Checkpoint frame has an active await reaction.");
    if (driver.phase === "waiting" && driver.settlement === undefined && driver.preparation === undefined && node.generation === driver.generation &&
        reference(record(record((driver.requests as unknown[])[0]).capability).promise) !== owner) throw new TypeError("Invalid async generator active handler owner.");
    state(node.state);
  } else if (node.kind === "async-function-driver") {
    fields(node, ["kind", "generator", "capability", "phase", "generation"]);
    const generator = reference(node.generator, ["guest-generator"]);
    if (generator.asyncFunction !== true || generator.syncFrame !== undefined || !["waiting", "done"].includes(String(node.phase)) ||
        (node.phase === "done" && generator.state !== "done") ||
        ((generator.checkpoint === true || (generator.executionRoot as {checkpoint?: true} | undefined)?.checkpoint === true) && node.phase !== "waiting"))
      throw new TypeError("Invalid async function frame.");
    integer(node.generation);
    const capability = record(node.capability);
    fields(capability, ["promise", "resolve", "reject"]);
    const owner = reference(capability.promise, ["pending-promise", "guest-promise"]);
    for (const key of ["resolve", "reject"]) {
      const resolver = reference(capability[key], ["promise-resolver"]);
      if (reference(resolver.promise) !== owner || (resolver.action !== undefined && resolver.action !== (key === "resolve" ? "fulfilled" : "rejected")))
        throw new TypeError("Invalid async function resolver ownership.");
    }
  } else if (node.kind === "async-function-handler") {
    fields(node, ["kind", "driver", "action", "generation", "state"]);
    const driver = reference(node.driver, ["async-function-driver"]);
    if ((node.action !== "fulfilled" && node.action !== "rejected") || integer(node.generation) > integer(driver.generation)) throw new TypeError("Invalid async function handler.");
    const generator = reference(driver.generator, ["guest-generator"]);
    if (node.generation === driver.generation && (generator.checkpoint === true || (generator.executionRoot as {checkpoint?: true} | undefined)?.checkpoint === true))
      throw new TypeError("Checkpoint frame has an active await reaction.");
    state(node.state);
  } else if (node.kind === "async-cleanup-handler") {
    fields(node, ["kind", "cleanup", "action", "generation", "state"]);
    const cleanup = reference(node.cleanup, ["async-cleanup"]);
    if ((node.action !== "fulfilled" && node.action !== "rejected") || integer(node.generation) > integer(cleanup.generation))
      throw new TypeError("Invalid async cleanup handler.");
    state(node.state);
  } else if (node.kind === "host-constructor") {
    fields(node, ["kind", "identity", "state"], ["check"]);
    if (typeof node.identity !== "string" || node.identity.length === 0) throw new TypeError("Invalid host constructor identity.");
    if (node.check !== undefined) {
      const check = reference(node.check, ["host-constructor-check"]);
      if (reference(check.constructor, ["host-constructor"]) !== node) throw new TypeError("Invalid host constructor check.");
    }
    state(node.state);
  } else if (node.kind === "host-constructor-check") {
    fields(node, ["kind", "constructor", "state"]);
    const owner = reference(node.constructor, ["host-constructor"]);
    if (owner.check === undefined || reference(owner.check, ["host-constructor-check"]) !== node)
      throw new TypeError("Invalid host constructor check identity.");
    state(node.state);
  } else if (node.kind === "host-object") {
    fields(node, ["kind", "identity", "methods"], ["prototype", "expandos"]);
    if (typeof node.identity !== "string" || node.identity.length === 0) throw new TypeError("Invalid host object identity.");
    if (node.prototype !== undefined && node.prototype !== null) reference(node.prototype, objectKinds.filter(kind => kind !== "host-object"));
    if (node.expandos !== undefined) {
      const expandos = reference(node.expandos, ["object", "guest-object"]);
      if (expandos.kind === "guest-object" && array(record(record(expandos.state).properties).properties)
        .some(entry => record(array(entry)[1]).kind !== "data")) throw new TypeError("Host expandos require data properties.");
    }
    const names = new Set<string>();
    for (const entry of array(node.methods)) {
      const pair = array(entry);
      if (pair.length !== 2 || typeof pair[0] !== "string" || names.has(pair[0])) throw new TypeError("Invalid host object methods.");
      names.add(pair[0]);
      reference(pair[1], ["host-method"]);
    }
  } else if (node.kind === "host-method") {
    fields(node, ["kind", "object", "method", "state"], ["name"]);
    const owner = reference(node.object, ["host-object"]);
    if (typeof node.method !== "string" || (node.name !== undefined && typeof node.name !== "string") ||
      !array(owner.methods).some(entry => {const pair = array(entry); return pair[0] === node.method && reference(pair[1]) === node;}))
      throw new TypeError("Invalid host method identity.");
    state(node.state);
  } else if (node.kind === "host-function") {
    fields(node, ["kind", "capability", "state"], ["name"]);
    if (typeof node.capability !== "string" || (node.name !== undefined && typeof node.name !== "string"))
      throw new TypeError("Invalid host function identity.");
    state(node.state);
  } else if (node.kind === "module-function") {
    fields(node, ["kind", "module", "path", "state"], ["name"]);
    if (typeof node.module !== "string" || !Array.isArray(node.path) || node.path.length === 0 ||
        node.path.some(key => typeof key !== "string") || (node.name !== undefined && typeof node.name !== "string"))
      throw new TypeError("Invalid module function identity.");
    state(node.state);
  } else if (node.kind === "symbol-registry") {
    fields(node, ["kind", "entries"]);
    symbolRegistryEntries(node.entries);
  } else if (node.kind === "intrinsic") {
    fields(node, ["kind", "id"], ["state", "symbolRegistry", "realm", "globalScope"]);
    if (Object.hasOwn(node, "realm") && (!Number.isSafeInteger(node.realm) || (node.realm as number) < 1))
      throw new TypeError("Invalid intrinsic realm identity.");
    if (typeof node.id !== "string" || !intrinsicCatalogue().has(node.id)) throw new TypeError("Unknown intrinsic identity.");
    if (node.globalScope !== undefined) {
      if (!realmScopeIntrinsics.has(node.id)) throw new TypeError("Invalid intrinsic global scope owner.");
      reference(node.globalScope, ["scope-frame"]);
    }
    if (Object.hasOwn(node, "symbolRegistry")) {
      if (![JSON.stringify(["Symbol"]), JSON.stringify(["Symbol", "for"]), JSON.stringify(["Symbol", "keyFor"])].includes(node.id))
        throw new TypeError("Invalid symbol registry owner.");
      if (Array.isArray(node.symbolRegistry)) symbolRegistryEntries(node.symbolRegistry);
      else reference(node.symbolRegistry, ["symbol-registry"]);
    }
    if (Object.hasOwn(node, "state")) state(node.state);
  } else if (node.kind === "guest-regexp-iterator") {
    fields(node, ["kind", "matcher", "input", "exhausted", "state"], ["global", "unicode"]);
    if (typeof node.exhausted !== "boolean" || (typeof node.input !== "string" && !absent(node.input)))
      throw new TypeError("Invalid RegExp iterator state.");
    if ((Object.hasOwn(node, "global") || Object.hasOwn(node, "unicode")) &&
        (typeof node.global !== "boolean" || typeof node.unicode !== "boolean"))
      throw new TypeError("Invalid RegExp iterator modes.");
    if (absent(node.matcher)) {
      if (!node.exhausted) throw new TypeError("Live RegExp iterator requires a matcher.");
    } else {
      const matcher = reference(node.matcher);
      if (matcher.kind === "symbol" || matcher.kind === "scope-frame") throw new TypeError("Invalid RegExp iterator matcher.");
    }
    if (!node.exhausted && absent(node.input)) throw new TypeError("Live RegExp iterator requires input.");
    state(node.state);
  } else if (node.kind === "guest-collection-iterator") {
    fields(node, ["kind", "collectionKind", "method", "collection", "index", "exhausted", "state"]);
    if (!["map", "set"].includes(String(node.collectionKind)) || !["keys", "values", "entries"].includes(String(node.method)) || typeof node.exhausted !== "boolean")
      throw new TypeError("Invalid collection iterator state.");
    integer(node.index);
    if (absent(node.collection)) {
      if (!node.exhausted || node.index !== 0) throw new TypeError("Invalid exhausted collection iterator.");
    } else reference(node.collection, [String(node.collectionKind)]);
    state(node.state);
  } else if (node.kind === "string-iterator") {
    fields(node, ["kind", "input", "index", "state"]);
    const index = integer(node.index);
    if (typeof node.input !== "string" && !absent(node.input))
      throw new TypeError("Invalid String iterator state.");
    validateStringIteratorState({ input: typeof node.input === "string" ? node.input : undefined, index });
    state(node.state);
  } else if (node.kind === "array-iterator") {
    fields(node, ["kind", "source", "index", "method", "state"]);
    integer(node.index);
    if (!["keys", "values", "entries"].includes(String(node.method))) throw new TypeError("Invalid Array iterator method.");
    if (!absent(node.source)) {
      const source = reference(node.source);
      if (source.kind === "scope-frame" || source.kind === "symbol") throw new TypeError("Invalid Array iterator source.");
    }
    state(node.state);
  } else if (node.kind === "guest-object" || node.kind === "guest-array") {
    fields(node, ["kind", "state"], node.kind === "guest-array" ? ["templateNodeId", "templateOwner", "dynamicSource", "realm"] : ["errorType", "nullPrototype", "textEncoder"]);
    if (Object.hasOwn(node, "textEncoder") && node.textEncoder !== true) throw new TypeError("Invalid TextEncoder brand.");
    if (Object.hasOwn(node, "realm") && (node.templateNodeId === undefined || !Number.isSafeInteger(node.realm) || (node.realm as number) < 1))
      throw new TypeError("Invalid template realm identity.");
    if (node.dynamicSource !== undefined) {
      reference(node.dynamicSource, ["guest-source", "guest-script", "builtin-source"]);
      if (node.templateNodeId === undefined) throw new TypeError("Dynamic template source requires a template identity.");
    }
    if (Object.hasOwn(node, "nullPrototype") && node.nullPrototype !== false)
      throw new TypeError("Invalid object prototype.");
    if (Object.hasOwn(node, "errorType") && !sandboxErrorNames.includes(node.errorType as SandboxErrorName))
      throw new TypeError("Invalid guest error type.");
    if (Object.hasOwn(node, "templateOwner")) reference(node.templateOwner, ["guest-array"]);
    if (Object.hasOwn(node, "templateNodeId") && integer(node.templateNodeId) < 1)
      throw new TypeError("Invalid template source identity.");
    state(node.state);
    if (node.kind === "guest-array") {
      const properties = array(record(record(node.state).properties).properties).map(entry => array(entry));
      const length = properties.find(entry => entry[0] === "length");
      if (length === undefined) throw new TypeError("Missing guest array length.");
      const descriptor = record(length[1]);
      if (descriptor.kind !== "data" || descriptor.configurable !== false || descriptor.enumerable !== false ||
          integer(descriptor.value) > 0xffffffff) throw new TypeError("Invalid guest array length.");
      if ((descriptor.value as number) > maxArrayLength) throw new TypeError("Guest array length exceeds allocation limit.");
      for (const [key] of properties) {
        if (typeof key !== "string") continue;
        const index = Number(key);
        if (Number.isInteger(index) && index >= 0 && index < 0xffffffff && String(index) === key &&
            index >= (descriptor.value as number)) throw new TypeError("Guest array index exceeds length.");
      }
    }
  } else if (node.kind === "guest-class") {
    fields(node, ["kind", "astNodeId", "scope", "state", "fields"], ["name", "privateMethods", "dynamicSource", "realm", "sourceReference"]);
    sourceReference(node.sourceReference);
    if (Object.hasOwn(node, "realm") && (!Number.isSafeInteger(node.realm) || (node.realm as number) < 1))
      throw new TypeError("Invalid class realm identity.");
    if (node.dynamicSource !== undefined) reference(node.dynamicSource, ["guest-source", "guest-script", "builtin-source"]);
    if (node.privateMethods !== undefined) privateState(node.privateMethods, true);
    if (integer(node.astNodeId) < 1) throw new TypeError("Invalid class AST identity.");
    reference(node.scope, ["scope-frame"]);
    if (Object.hasOwn(node, "name") && typeof node.name !== "string") throw new TypeError("Invalid class name.");
    let previous = -1;
    for (const item of array(node.fields)) {
      const field = record(item);
      fields(field, ["index", "key"], ["privateName"]);
      if (field.privateName !== undefined) {
        if (typeof field.key !== "string" || !field.key.startsWith("#")) throw new TypeError("Invalid private field key.");
        privateIdentity(field.privateName, field.key.slice(1));
      }
      const index = integer(field.index);
      if (index <= previous) throw new TypeError("Invalid class field order.");
      previous = index;
      if (typeof field.key !== "string") reference(field.key, ["symbol"]);
    }
    state(node.state);
    const prototype = array(record(record(node.state).properties).properties).map(item => array(item)).find(entry => entry[0] === "prototype");
    if (prototype === undefined) throw new TypeError("Missing class prototype descriptor.");
    const descriptor = record(prototype[1]);
    if (descriptor.kind !== "data" || descriptor.writable !== false || descriptor.enumerable !== false || descriptor.configurable !== false)
      throw new TypeError("Invalid class prototype descriptor.");
    reference(descriptor.value, ["object", "guest-object"]);
  } else if (node.kind === "bound-function") {
    fields(node, ["kind", "target", "thisValue", "args", "length", "state"], ["name"]);
    if (Object.hasOwn(node, "name") && typeof node.name !== "string") throw new TypeError("Invalid bound function name.");
    if (array(node.args).length > maxArrayLength) throw new TypeError("Bound arguments exceed allocation limit.");
    if (!absent(node.length) && !(typeof node.length === "number" && node.length >= 0) &&
        !(record(node.length).kind === "number" && record(node.length).value === "Infinity"))
      throw new TypeError("Invalid bound function length.");
    callable(node.target);
    reference(node.target);
    state(node.state);
  } else if (node.kind === "iterator-helper-frame") {
    fields(node,["kind","operation","phase","receiver","result","closeMethod","error"],["call","value","inner","skipping","throwing","conversion","position","checking","creation","property","visited","checkpoint"]);
    if (node.visited !== undefined && node.visited !== true || node.checkpoint !== undefined && node.checkpoint !== true) throw new TypeError("Invalid helper checkpoint flag.");
    if (node.checkpoint !== undefined && (!["next", "return", "concat", "zip", "zipKeyed"].includes(String(node.operation)) || node.call !== undefined)) throw new TypeError("Invalid helper checkpoint invocation.");
    if(node.position!==undefined && !(node.position===-1 && (node.operation==="zip" || node.operation==="zipKeyed")))integer(node.position);
    if(node.checking!==undefined && node.checking!==true)throw new TypeError("Invalid joint exhaustion check.");
    for(const key of ["inner","skipping"])if(node[key]!==undefined && typeof node[key]!=="boolean")throw new TypeError("Invalid helper progress flag.");
    if(node.throwing!==undefined && node.throwing!==true)throw new TypeError("Invalid helper completion.");
    if(node.conversion!==undefined){
      const conversion=record(node.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
      if (conversion.property !== undefined) reference(conversion.property, ["object", "guest-object"]);
      if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid primitive conversion entry.");
      if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
          (conversion.fallback!==undefined && conversion.fallback!=="string" && conversion.fallback!=="value"))throw new TypeError("Invalid helper conversion.");
    }
    if(!Object.hasOwn(iteratorHelperPaths,String(node.operation)) ||
        !["zip-mode","zip-padding","zip-keys","zip-descriptor","zip-input","zip-padding-prepare","zip-padding-value","zip-finish","acquire-method","acquire-call","acquire-next","limit","prepare","concat-method","concat-open","concat-next","next-method","next","done","value","callback","inner-method","inner-call","inner-next","close-method","close"].includes(String(node.phase)))throw new TypeError("Invalid iterator helper frame.");
    const receiver=["concat","zip","zipKeyed"].includes(String(node.operation))?undefined:reference(node.receiver,objectKinds);
    if(node.operation==="zip" || node.operation==="zipKeyed"){
      reference(node.creation,["object","guest-object"]);
    }else if(node.operation==="concat"){
      const helper=reference(node.result,["iterator-helper"]);
      if(node.phase!=="concat-method" || helper.method!=="concat" || helper.status!=="start")throw new TypeError("Invalid concat creation.");
    }else if(node.operation==="next" || node.operation==="return"){
      if(receiver===undefined || receiver.kind!=="iterator-helper" || (receiver.status!=="executing" && !(node.operation==="return" && receiver.status==="done")) || (!Object.hasOwn(iteratorHelperPaths,String(receiver.method))) ||
          (node.operation==="next"?!["prepare","concat-open","concat-next","next","done","value","callback","inner-method","inner-call","inner-next","close-method","close"].includes(String(node.phase)):!["close-method","close"].includes(String(node.phase))))
        throw new TypeError("Invalid iterator helper invocation.");
    }else if(!["limit","next-method","close-method","close"].includes(String(node.phase)))throw new TypeError("Invalid iterator helper creation.");
    if (node.property !== undefined) {
      if (!["next-method", "close-method", "done", "value", "concat-method", "concat-next", "inner-method", "inner-next"].includes(String(node.phase))) throw new TypeError("Unexpected helper property lookup.");
      reference(node.property, ["object"]);
    }
    if (node.conversion !== undefined && node.phase !== "limit") throw new TypeError("Unexpected helper conversion.");
    if (["take", "drop"].includes(String(node.operation)) && node.phase === "next-method" &&
        !(typeof node.value === "number" && Number.isSafeInteger(node.value) && node.value >= 0) &&
        !(record(node.value).kind === "number" && record(node.value).value === "Infinity"))
      throw new TypeError("Invalid completed helper limit.");
    if (node.call === undefined && node.checkpoint !== true) {
      if (["next", "return", "concat", "zip", "zipKeyed"].includes(String(node.operation))) throw new TypeError("Missing helper execution call.");
      if (node.phase === "limit" ? !["take", "drop"].includes(String(node.operation)) || node.conversion === undefined ||
          !["exotic-get", "ordinary-get"].includes(String(record(node.conversion).phase))
        : !["next-method", "close-method"].includes(String(node.phase)) || node.property === undefined ||
          record(reference(node.property, ["object"]).entries).phase === "accessor")
        throw new TypeError("Invalid iterator helper preparation checkpoint.");
    } else if (node.call !== undefined) {
    const call=record(node.call);
    fields(call,["callee","thisValue","args"],["enter", "frame","consumer","sourceReference", "tail","getter","property","proxyTarget","construct","newTarget","constructThis","construction"]);
    if (call.enter !== undefined) validateCallEntry(call);
    sourceReference(call.sourceReference);
    if (call.property !== undefined) {
      if (call.getter !== true) throw new TypeError("Invalid saved property read.");
      reference(call.property, ["object", "guest-object"]);
    }
    callable(call.callee);reference(call.args,["array","guest-array"]);
    if(call.enter !== true && (call.frame===undefined)===(call.consumer===undefined))throw new TypeError("Invalid iterator helper child frame.");
    if(call.frame!==undefined)reference(call.frame,["guest-generator","native-string-frame","promise-then-frame","iterator-helper-frame", "reflection-frame"]);
    if(call.consumer!==undefined)reference(call.consumer,["iterator-consumer"]);
    for(const key of ["tail","getter","construct"])if(call[key]!==undefined && call[key]!==true)throw new TypeError("Invalid iterator helper call flag.");
    if(call.newTarget!==undefined)callable(call.newTarget);
    if(call.construction!==undefined)reference(call.construction,["construction-environment"]);
    if(call.proxyTarget!==undefined)reference(call.proxyTarget,objectKinds);
    }
  } else if (node.kind === "reflection-frame") {
    fields(node,["kind","operation","phase","key","property","state"],["call","conversion","aggregate","returnValue"]);
    if (["AsyncGenerator.next", "AsyncGenerator.return", "AsyncGenerator.throw"].includes(String(node.operation)))
      reference(node.returnValue, ["pending-promise", "guest-promise"]);
    else if (node.returnValue !== undefined) throw new TypeError("Unexpected native return value.");
    if((!Object.hasOwn(reflectionPaths,String(node.operation)) && node.operation !== "Proxy.apply" && node.operation !== "Proxy.construct" && node.operation !== "Bound.construct" && node.operation !== "Class.construct" && node.operation !== "Function.construct" && node.operation !== "Promise.fulfill" && node.operation !== "Promise.aggregate" && node.operation !== "Promise.finally" && node.operation !== "Import" && node.operation !== "AsyncCleanup" && node.operation !== "AsyncGenerator.resume" && node.operation !== "Scope.dispose" && node.operation !== "Class.heritage" && node.operation !== "Class.key" && node.operation !== "Host.await" && node.operation !== "Host.output") || !["key","key-admit","read"].includes(String(node.phase)))throw new TypeError("Invalid reflection frame.");
    if (node.phase === "key-admit" && !["Reflect.get", "Reflect.has", "Reflect.set", "Reflect.deleteProperty", "Reflect.defineProperty",
        "Reflect.getOwnPropertyDescriptor", "Object.hasOwn", "Object.hasOwnProperty", "Object.propertyIsEnumerable", "Object.getOwnPropertyDescriptor", "Object.defineProperty",
        "Object.__defineGetter__", "Object.__defineSetter__", "Object.__lookupGetter__", "Object.__lookupSetter__"].includes(String(node.operation)))
      throw new TypeError("Invalid property key admission operation.");
    reference(node.property,["object","guest-object"]);
    if(!absent(node.state))reference(node.state, node.operation === "Host.output" ? ["host-input"] : node.operation === "Host.await" ? ["pending-promise", "guest-promise"] : node.operation === "Eval.parse" ? ["object", "dynamic-compilation"] : node.operation === "Class.key" ? objectKinds : String(node.operation).startsWith("AsyncGenerator.") ? ["async-generator-driver"] : node.operation === "AsyncCleanup" || node.operation === "AsyncDisposableStack.disposeAsync" || node.operation === "Scope.dispose" ? ["async-cleanup"] : ["object","guest-object"]);
    if ((node.operation === "String.replace" || node.operation === "String.replaceAll") && !absent(node.state)) {
      const literal = record(reference(node.state, ["object"]).entries).literal;
      if (literal !== undefined) {
        const progress = record(reference(literal, ["object"]).entries);
        fields(progress, ["offset", "count", "positions", "index", "literal", "matches", "prefixes", "suffixes"], ["length"]);
        if (progress.offset !== -1) integer(progress.offset);
        for (const key of ["count", "index", "literal", "matches", "prefixes", "suffixes"]) integer(progress[key]);
        for (const key of ["positions", "length"]) {
          if (key === "length" && progress[key] === undefined) continue;
          // Derived sizes may exceed the safe integer range before output admission.
          if (typeof progress[key] !== "number" || !Number.isInteger(progress[key]) || progress[key] < 0)
            throw new TypeError("Invalid literal replacement size.");
        }
      }
    }
    const createdPattern = ["String.match", "String.search", "String.matchAll"].includes(String(node.operation)) && !absent(node.state)
      ? record(reference(node.state, ["object"]).entries).created : undefined;
    if (["RegExp.create", "RegExp.source", "RegExp.flags", "RegExp.escape", "RegExp.compile"].includes(String(node.operation)) || createdPattern !== undefined) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid RegExp frame.");
      const progress = record(reference(createdPattern ?? node.state, ["object"]).entries);
      if (node.operation === "RegExp.escape") {
        fields(progress, ["index", "text"]);
        integer(progress.index);
        if (typeof progress.text !== "string" || node.call !== undefined) throw new TypeError("Invalid RegExp escaping progress.");
      } else if (node.operation === "RegExp.source") {
        fields(progress, ["index", "text", "escaped", "inClass"]);
        integer(progress.index);
        if (typeof progress.text !== "string" || typeof progress.escaped !== "boolean" || typeof progress.inClass !== "boolean" || node.call !== undefined)
          throw new TypeError("Invalid RegExp source escaping progress.");
      } else if (node.operation === "RegExp.flags") {
        fields(progress, ["phase", "index", "text"], ["property"]);
        if (!["flags", "read"].includes(String(progress.phase)) || integer(progress.index) > 8 || typeof progress.text !== "string")
          throw new TypeError("Invalid RegExp flags progress.");
        if (progress.property !== undefined) {
          if (progress.phase !== "read") throw new TypeError("Unexpected RegExp flag lookup.");
          reference(progress.property, ["object"]);
        }
      } else {
        const phase = String(progress.phase);
        if (createdPattern !== undefined) {
          fields(progress, ["phase", "property"], ["conversion", "source", "parser", "regex", "hook"]);
          if (!["source", "source-admit", "compile", "hook", "call"].includes(phase)) throw new TypeError("Invalid string pattern construction phase.");
          reference(progress.property, ["object"]);
          if (phase === "source-admit" || phase === "compile" ? typeof progress.source !== "string" : progress.source !== undefined)
            throw new TypeError("Invalid string pattern source.");
          if (phase === "source-admit" && node.call !== undefined) throw new TypeError("Unexpected string pattern conversion call.");
          if (phase === "hook" || phase === "call") reference(progress.regex, ["guest-regex", "regex-object"]);
          else if (progress.regex !== undefined) throw new TypeError("Unexpected compiled string pattern.");
          if (phase === "call") callable(progress.hook);
        } else if (node.operation === "RegExp.compile") {
          fields(progress, ["phase", "pattern", "flags", "source"], ["conversion", "parser"]);
          if (!["init", "source", "flags", "compile"].includes(phase) || typeof progress.source !== "string")
            throw new TypeError("Invalid RegExp recompilation progress.");
        } else {
          fields(progress, ["phase", "property", "regexLike", "source"], ["conversion", "sourceValue", "flagsValue", "prototype", "flags", "parser"]);
          if (!["match", "constructor", "source", "flags", "prototype", "source-string", "flags-string", "compile"].includes(phase) ||
              typeof progress.regexLike !== "boolean" || typeof progress.source !== "string") throw new TypeError("Invalid RegExp construction progress.");
          reference(progress.property, ["object"]);
        }
        if (progress.conversion !== undefined) {
          if (!(createdPattern !== undefined ? ["source"] : node.operation === "RegExp.compile" ? ["source", "flags"] : ["source-string", "flags-string"]).includes(phase))
            throw new TypeError("Unexpected RegExp conversion.");
          const conversion = record(reference(progress.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1)
            throw new TypeError("Invalid RegExp conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
        if (phase === "compile") {
          const flagsText = createdPattern === undefined ? progress.flags : node.operation === "String.matchAll" ? "g" : "";
          if (typeof flagsText !== "string" || typeof progress.source !== "string" || progress.conversion !== undefined || progress.sourceValue !== undefined ||
              progress.flagsValue !== undefined || node.call !== undefined) throw new TypeError("Invalid RegExp compilation phase.");
          validateRegexParser(progress.parser, progress.source, flagsText, reference);
        } else if (node.operation !== "RegExp.compile" && progress.flags !== undefined || progress.parser !== undefined) throw new TypeError("Unexpected RegExp parser.");
      }
    }
    if (["RegExp.exec", "RegExp.test", "RegExp.match", "RegExp.replace", "RegExp.search", "RegExp.split", "RegExpIterator.next"].includes(String(node.operation)) && !absent(node.state)) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid RegExp execution frame.");
      const states: unknown[] = [], matchers: unknown[] = [];
      const execLookup = (value: unknown) => {
        const exec = record(reference(value, ["object"]).entries);
        fields(exec, ["phase", "property"], ["method", "builtin"]);
        if (!["read", "call", "builtin"].includes(String(exec.phase))) throw new TypeError("Invalid RegExp exec lookup.");
        reference(exec.property, ["object"]);
        if (exec.phase === "call") callable(exec.method);
        if (exec.builtin !== undefined) {
          if (exec.phase !== "builtin") throw new TypeError("Unexpected builtin RegExp fallback.");
          states.push(exec.builtin);
        }
      };
      if (node.operation === "RegExp.exec" || node.operation === "RegExp.test") states.push(node.state);
      else {
        const progress = record(reference(node.state, ["object"]).entries);
        if (progress.exec !== undefined) execLookup(progress.exec);
        if (node.operation === "RegExp.match" && progress.fast !== undefined) states.push(progress.fast);
        const collectionValue = node.operation === "RegExp.match" ? progress.collection
          : node.operation === "RegExp.replace" && progress.fast !== undefined ? record(reference(progress.fast, ["object"]).entries).collection : undefined;
        if (collectionValue !== undefined) {
          const collection = record(reference(collectionValue, ["object"]).entries);
          fields(collection, ["matches", "lastIndex"], ["matcher"]);
          for (const value of array(reference(collection.matches, ["array"]).items)) {
            const match = record(reference(value, ["object"]).entries);
            fields(match, ["index", "text", "captures"], ["indices", "groups", "indicesGroups"]);
            integer(match.index);
            const captures = reference(match.captures, ["array"]);
            if (typeof match.text !== "string" || (captures.items === undefined ? Object.values(record(captures.entries)) : array(captures.items)).some(value => typeof value !== "string" && !absent(value)))
              throw new TypeError("Invalid collected RegExp match.");
          }
          if (typeof collection.lastIndex !== "number") {
            const number = record(collection.lastIndex); fields(number, ["kind", "value"]);
            if (number.kind !== "number" || !["Infinity", "-Infinity", "NaN", "-0"].includes(String(number.value))) throw new TypeError("Invalid RegExp collection index.");
          }
          if (collection.matcher !== undefined) matchers.push(collection.matcher);
        }
      }
      const executionStates = new Set<unknown>();
      while (states.length > 0) {
        const progress = record(reference(states.pop(), ["object"]).entries);
        if (executionStates.has(progress)) throw new TypeError("Cyclic RegExp execution progress.");
        executionStates.add(progress);
        fields(progress, ["phase"], ["input", "cursor", "conversion", "exec", "lastIndex", "matcher"]);
        if (!["input", "input-admit", "exec", "cursor", "match", "result"].includes(String(progress.phase)) || progress.input !== undefined && typeof progress.input !== "string")
          throw new TypeError("Invalid RegExp execution phase.");
        if (progress.conversion !== undefined) {
          if (progress.phase !== "input" && progress.phase !== "cursor") throw new TypeError("Unexpected RegExp execution conversion.");
          const conversion = record(reference(progress.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1)
            throw new TypeError("Invalid RegExp execution conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
        if (progress.exec !== undefined) {
          if (progress.phase !== "exec") throw new TypeError("Unexpected RegExp exec lookup.");
          execLookup(progress.exec);
        }
        if (progress.phase !== "match" && progress.phase !== "result") {
          if (progress.matcher !== undefined || progress.lastIndex !== undefined) throw new TypeError("Unexpected RegExp matcher.");
          continue;
        }
        if (progress.cursor !== undefined || progress.conversion !== undefined || progress.exec !== undefined) throw new TypeError("Unexpected RegExp matching preparation.");
        if (typeof progress.lastIndex !== "number") {
          const number = record(progress.lastIndex);
          fields(number, ["kind", "value"]);
          if (number.kind !== "number" || !["Infinity", "-Infinity", "NaN", "-0"].includes(String(number.value))) throw new TypeError("Invalid RegExp starting index.");
        }
        if ((reference(progress.matcher, ["object"]).entries as Record<string, unknown>).phase === "done" !== (progress.phase === "result"))
          throw new TypeError("Invalid RegExp result phase.");
        matchers.push(progress.matcher);
      }
      for (const value of matchers) {
        const matcher = record(reference(value, ["object"]).entries);
        fields(matcher, ["phase", "attempt", "active", "pattern"], ["outcome", "match"]);
        if (!["start", "match", "done"].includes(String(matcher.phase)) || (matcher.phase === "done") !== (matcher.match !== undefined)) throw new TypeError("Invalid pending RegExp matcher.");
        const pattern = record(reference(matcher.pattern, ["object"]).entries);
        const owner = Object.values(heap).map(record).find(candidate =>
          (candidate.kind === "guest-regex" || candidate.kind === "regex-object") && candidate.pattern !== undefined &&
          record(candidate.pattern).id === record(matcher.pattern).id);
        if (owner === undefined || typeof owner.source !== "string" || typeof owner.flags !== "string")
          throw new TypeError("Missing RegExp matcher pattern owner.");
        const astNodes = validateRegexPattern(matcher.pattern, owner.source, owner.flags, heap);
        integer(matcher.attempt);
        const active = array(reference(matcher.active, ["array"]).items), frames = [...active], visited = new Set<unknown>();
        if (matcher.phase === "done") {
          if (active.length !== 0 || matcher.match === null) throw new TypeError("Invalid retained RegExp result.");
          const match = record(reference(matcher.match, ["object"]).entries);
          fields(match, ["index", "text", "captures"], ["indices", "groups", "indicesGroups"]);
          integer(match.index);
          const captures = reference(match.captures, ["array"]);
          const count = captures.items === undefined ? integer(captures.length) : array(captures.items).length;
          if (count !== integer(pattern.captureCount) || typeof match.text !== "string" ||
              (captures.items === undefined ? Object.values(record(captures.entries)) : array(captures.items)).some(value => typeof value !== "string" && !absent(value)))
            throw new TypeError("Invalid retained RegExp captures.");
          const hasIndices = record(reference(pattern.flags, ["object"]).entries).hasIndices === true;
          const names = pattern.groups === undefined ? [] : Object.keys(record(reference(pattern.groups, ["object"]).entries));
          if ((match.indices !== undefined) !== hasIndices || (match.groups !== undefined) !== (names.length > 0) ||
              (match.indicesGroups !== undefined) !== (hasIndices && names.length > 0))
            throw new TypeError("RegExp result fields do not match the pattern.");
          const interval = (value: unknown) => {
            if (absent(value)) return;
            const pair = array(reference(value, ["array"]).items);
            if (pair.length !== 2 || integer(pair[0]) > integer(pair[1])) throw new TypeError("Invalid RegExp result interval.");
          };
          if (match.indices !== undefined) {
            const indices = array(reference(match.indices, ["array"]).items);
            if (indices.length !== count + 1 || absent(indices[0])) throw new TypeError("Invalid RegExp result indices.");
            for (const value of indices) interval(value);
          }
          for (const key of ["groups", "indicesGroups"]) if (match[key] !== undefined) {
            const groups = record(reference(match[key], ["object"]).entries);
            if (Object.keys(groups).length !== names.length || names.some(name => !Object.hasOwn(groups, name)))
              throw new TypeError("RegExp result groups do not match the pattern.");
            for (const value of Object.values(groups)) {
              if (key === "indicesGroups") interval(value);
              else if (typeof value !== "string" && !absent(value)) throw new TypeError("Invalid RegExp result group.");
            }
          }
        }
        const frameLinks = new Map<object, object[]>();
        const matchState = (value: unknown) => {
          const state = record(reference(value, ["object"]).entries);
          fields(state, ["position", "captures"]); integer(state.position);
          const captures = reference(state.captures, ["array"]);
          for (const value of captures.items === undefined ? Object.values(record(captures.entries)) : array(captures.items)) {
            if (absent(value)) continue;
            const capture = record(reference(value, ["object"]).entries);
            fields(capture, ["start", "end"]);
            if (integer(capture.start) > integer(capture.end)) throw new TypeError("Invalid RegExp capture interval.");
          }
        };
        if (matcher.outcome !== undefined) {
          const outcome = record(reference(matcher.outcome, ["object"]).entries);
          fields(outcome, ["done"], ["value"]);
          if (typeof outcome.done !== "boolean" || outcome.done !== (outcome.value === undefined)) throw new TypeError("Invalid RegExp child outcome.");
          if (outcome.value !== undefined) matchState(outcome.value);
        }
        const lengthSet = (value: unknown) => {
          const lengths = record(reference(value, ["object"]).entries);
          fields(lengths, ["values", "members"]);
          const values = array(reference(lengths.values, ["array"]).items), members = record(reference(lengths.members, ["object"]).entries);
          if (values.length !== Object.keys(members).length || values.some(value => members[String(integer(value))] !== true)) throw new TypeError("Invalid Unicode match lengths.");
        };
        while (frames.length > 0) {
          const frame = record(reference(frames.pop(), ["object"]).entries);
          if (visited.has(frame)) continue;
          visited.add(frame);
          const links: object[] = [];
          frameLinks.set(frame, links);
          fields(frame, ["node", "state", "flags", "direction", "phase", "index", "done"],
            ["groups", "child", "continuation", "pending", "position", "reference", "end", "capture", "lengths", "unicodeSet"]);
          const ast = record(reference(frame.node, ["object"]).entries);
          if (astNodes.get(ast) !== "node") throw new TypeError("Invalid RegExp matcher node.");
          const phase = integer(frame.phase);
          const lastPhase = ast.type === "sequence" ? 5
            : ["group", "alternation", "backreference", "namedBackreference"].includes(String(ast.type)) ? 3
            : ["lookahead", "lookbehind", "characterClass"].includes(String(ast.type)) ? 2 : 1;
          if (phase > lastPhase && phase !== 99 || frame.direction !== 1 && frame.direction !== -1 || typeof frame.done !== "boolean") throw new TypeError("Invalid RegExp backtracking position.");
          if ((["sequence", "group", "alternation"].includes(String(ast.type)) && (phase === 2 || phase === 3) ||
              ["lookahead", "lookbehind"].includes(String(ast.type)) && phase === 2) && frame.child === undefined ||
              ast.type === "sequence" && (phase === 4 || phase === 5) && frame.continuation === undefined)
            throw new TypeError("Missing RegExp child frame.");
          const childPhase = ast.type === "sequence" ? phase === 3 || phase === 5
            : ast.type === "group" || ast.type === "alternation" ? phase === 3
            : ast.type === "lookahead" || ast.type === "lookbehind" ? phase === 2 : false;
          const activeFrame = active.length > 0 && reference(active[active.length - 1], ["object"]).entries === frame;
          if (activeFrame && childPhase && matcher.outcome === undefined)
            throw new TypeError("Missing RegExp child outcome.");
          integer(frame.index); matchState(frame.state);
          const flags = record(reference(frame.flags, ["object"]).entries);
          fields(flags, ["hasIndices", "global", "sticky", "unicode", "unicodeSets", "ignoreCase", "multiline", "dotAll"]);
          if (Object.values(flags).some(value => typeof value !== "boolean")) throw new TypeError("Invalid RegExp matching flags.");
          if (ast.type === "characterClass" && flags.unicodeSets === true && phase === 2 && frame.lengths === undefined)
            throw new TypeError("Missing Unicode class match lengths.");
          if (frame.groups !== undefined && !absent(frame.groups)
            ? pattern.groups === undefined || record(frame.groups).id !== record(pattern.groups).id
            : pattern.groups !== undefined) throw new TypeError("Invalid RegExp named capture table.");
          for (const key of ["position", "reference", "end"]) if (frame[key] !== undefined) integer(frame[key]);
          if (frame.capture !== undefined && !absent(frame.capture)) {
            const capture = record(reference(frame.capture, ["object"]).entries);
            fields(capture, ["start", "end"]);
            if (integer(capture.start) > integer(capture.end)) throw new TypeError("Invalid saved RegExp backreference.");
          }
          if (frame.lengths !== undefined) for (const length of array(reference(frame.lengths, ["array"]).items)) integer(length);
          for (const key of ["child", "continuation"]) if (frame[key] !== undefined) {
            frames.push(frame[key]); links.push(record(reference(frame[key], ["object"]).entries));
          }
          if (frame.pending !== undefined) {
            if (ast.type !== "quantifier") throw new TypeError("Unexpected RegExp repetition stack.");
            const repetitions = array(reference(frame.pending, ["array"]).items);
            for (const value of repetitions) {
              const pending = record(reference(value, ["object"]).entries);
              fields(pending, ["state", "count", "phase"], ["child"]);
              matchState(pending.state);
              if (typeof pending.count === "number") integer(pending.count);
              else {
                const count = record(pending.count); fields(count, ["kind", "value"]);
                if (count.kind !== "bigint") throw new TypeError("Invalid RegExp repetition count.");
                validateBigIntData(count.value);
                if (count.value.startsWith("-")) throw new TypeError("Invalid RegExp repetition count.");
              }
              if (integer(pending.phase) > 5) throw new TypeError("Invalid RegExp repetition phase.");
              if ((pending.phase === 3 || pending.phase === 4) && pending.child === undefined)
                throw new TypeError("Missing RegExp repetition child.");
              if (activeFrame && value === repetitions[repetitions.length - 1] && pending.phase === 4 && matcher.outcome === undefined)
                throw new TypeError("Missing RegExp repetition outcome.");
              if (pending.child !== undefined) {
                frames.push(pending.child); links.push(record(reference(pending.child, ["object"]).entries));
              }
            }
          }
          if (frame.unicodeSet !== undefined) {
            if (ast.type !== "characterClass" || flags.unicodeSets !== true || frame.phase !== 1) throw new TypeError("Unexpected Unicode set matcher.");
            const set = record(reference(frame.unicodeSet, ["object"]).entries);
            fields(set, ["frames"], ["value"]);
            if (set.value !== undefined) lengthSet(set.value);
            const pending = array(reference(set.frames, ["array"]).items);
            if (pending.length === 0) throw new TypeError("Empty Unicode set continuation.");
            for (const value of pending) {
              const entry = record(reference(value, ["object"]).entries);
              if (value === pending[pending.length - 1] && entry.phase === 2 && set.value === undefined)
                throw new TypeError("Missing Unicode set child outcome.");
              if (entry.kind === "set") {
                fields(entry, ["kind", "set", "phase", "index", "mergeIndex", "lengths"], ["next", "kept"]);
                const setNode = record(reference(entry.set, ["object"]).entries);
                if (astNodes.get(setNode) !== "set" && !(astNodes.get(setNode) === "node" && setNode.type === "characterClass"))
                  throw new TypeError("Invalid Unicode set node.");
                integer(entry.mergeIndex);
                for (const key of ["next", "kept"]) if (entry[key] !== undefined) lengthSet(entry[key]);
                if (integer(entry.phase) > 3) throw new TypeError("Invalid Unicode set phase.");
              } else if (entry.kind === "item") {
                fields(entry, ["kind", "item", "phase", "index", "reference", "cursor", "end", "consumed", "lengths"], ["longest"]);
                if (astNodes.get(record(reference(entry.item, ["object"]).entries)) !== "item") throw new TypeError("Invalid Unicode set item.");
                for (const key of ["reference", "cursor", "end", "consumed"]) integer(entry[key]);
                if (integer(entry.phase) > 5 || entry.longest !== undefined && typeof entry.longest !== "string") throw new TypeError("Invalid Unicode set item phase.");
                if (entry.phase === 5 && entry.longest === undefined) throw new TypeError("Missing Unicode property match.");
              } else throw new TypeError("Invalid Unicode set frame.");
              integer(entry.index); lengthSet(entry.lengths);
            }
          }
        }
        const ancestors = new Set<object>(), complete = new Set<object>();
        for (const root of frameLinks.keys()) {
          const pending = [{frame: root, exit: false}];
          while (pending.length > 0) {
            const {frame, exit} = pending.pop()!;
            if (exit) { ancestors.delete(frame); complete.add(frame); continue; }
            if (ancestors.has(frame)) throw new TypeError("Cyclic RegExp backtracking frames.");
            if (complete.has(frame)) continue;
            ancestors.add(frame); pending.push({frame, exit: true});
            for (const child of frameLinks.get(frame)!) pending.push({frame: child, exit: false});
          }
        }
      }
    }
    validateClassOperation();
    function validateClassOperation(): void {
      if (node.operation !== "Class.key" && node.operation !== "Class.heritage") return;
      if (node.operation === "Class.key" && node.phase === "read") {
        if (typeof node.key !== "string" || !absent(node.state) || node.call !== undefined || node.conversion !== undefined)
          throw new TypeError("Invalid completed class key.");
      } else if (node.phase !== "key" || !absent(node.key) || node.operation === "Class.heritage" && node.call === undefined ||
          (node.operation === "Class.key" ? absent(node.state) || node.conversion === undefined
            : !absent(node.state) || node.conversion !== undefined))
        throw new TypeError("Invalid active class operation.");
    }
    if (String(node.operation).startsWith("AsyncGenerator.")) {
      const driver = reference(node.state, ["async-generator-driver"]);
      const call = record(node.call);
      const args = array(reference(call.args, ["array"]).items);
      if (driver.preparation !== undefined) {
        if (reference(driver.frame) !== node || call.construct !== undefined)
          throw new TypeError("Invalid async generator return preparation call.");
        const preparation = record(reference(driver.preparation, ["object"]).entries);
        const capability = record(reference(preparation.state, ["object"]).entries);
        if (capability.promise !== undefined && (reference(call.callee) !== reference(capability.resolve) ||
            !absent(call.thisValue) || args.length !== 1 || call.getter !== undefined || call.tail !== undefined))
          throw new TypeError("Invalid async generator return resolution target.");
        const value = args[0], original = preparation.value;
        if (capability.promise !== undefined && value !== original && (value === null || original === null || typeof value !== "object" || typeof original !== "object" ||
            Object.keys(value).length !== Object.keys(original).length || Object.entries(value).some(([key, entry]) => record(original)[key] !== entry)))
          throw new TypeError("Invalid async generator return resolution value.");
      } else {
      const request = record(driver.settling);
      if (reference(driver.frame) !== node || reference(call.callee) !== reference(record(request.capability).resolve) ||
          !absent(call.thisValue) || args.length !== 1 || reference(args[0]) !== reference(driver.settlement) ||
          call.getter !== undefined || call.construct !== undefined || call.tail !== undefined)
        throw new TypeError("Invalid async generator settlement target.");
      }
    }
    if (node.operation === "AsyncCleanup" || node.operation === "AsyncDisposableStack.disposeAsync" || node.operation === "Scope.dispose") {
      const cleanup = reference(node.state, ["async-cleanup"]);
      if (reference(cleanup.frame, ["reflection-frame"]) !== node) throw new TypeError("Invalid cleanup frame ownership.");
      const call = node.call === undefined ? undefined : record(node.call);
      if (call === undefined ? cleanup.checkpoint !== true : call.getter !== undefined || call.construct !== undefined) throw new TypeError("Invalid async cleanup call.");
      const preparation = cleanup.preparation === undefined ? undefined : record(reference(cleanup.preparation, ["object"]).entries);
      if (preparation !== undefined && call?.tail === true) throw new TypeError("Invalid cleanup preparation tail call.");
      const current = preparation === undefined ? record(reference(cleanup.current, ["object"]).entries) : undefined;
      const expected = preparation === undefined
        ? [current!.method, current!.receiver, ...array(Array.isArray(current!.args) ? current!.args : reference(current!.args, ["array"]).items)]
        : [preparation.method, {kind: "undefined"}, preparation.value];
      if (call !== undefined && call.tail !== true) {
        const actual = [call.callee, call.thisValue, ...array(reference(call.args, ["array"]).items)];
        if (actual.length !== expected.length || expected.some((value, index) => {
          const candidate = actual[index];
          if (Object.is(candidate, value)) return false;
          if (value === null || candidate === null || typeof value !== "object" || typeof candidate !== "object") return true;
          return Object.keys(candidate).length !== Object.keys(value).length ||
            Object.entries(value).some(([key, entry]) => !Object.is(record(candidate)[key], entry));
        })) throw new TypeError("Invalid async cleanup target.");
      }
    }
    if (["DisposableStack.create", "AsyncDisposableStack.create", "WeakRef.create", "FinalizationRegistry.create"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state) || node.conversion !== undefined)
        throw new TypeError("Invalid prototype construction frame.");
    }
    function validateDurationInput(progress: Record<string, unknown>, partial: boolean, result: boolean, activeCall: boolean): void {
      fields(progress, ["phase", "index", "cursor", "fields"], ["source", "current", "property", "conversion", "result", "lookup"]);
      const phase = String(progress.phase);
      const keys = ["days","hours","microseconds","milliseconds","minutes","months","nanoseconds","seconds","weeks","years"];
      const index = integer(progress.index), cursor = integer(progress.cursor);
      if (!["input", "fields", "done"].includes(phase) || index > keys.length ||
          phase === "input" && (index !== 0 || partial))
        throw new TypeError("Invalid Duration input position.");
      if (progress.source !== undefined ? typeof progress.source !== "string" || cursor > progress.source.length ||
          phase === "fields" || partial : cursor !== 0) throw new TypeError("Invalid Duration input string.");
      const values = record(reference(progress.fields, ["object"]).entries);
      fields(values, [], keys.slice(0, index));
      if (Object.values(values).some(value => typeof value !== "number" || !Number.isInteger(value))) throw new TypeError("Invalid Duration input field.");
      if (progress.current !== undefined || progress.property !== undefined || progress.conversion !== undefined || node.call !== undefined && activeCall) {
        if (phase !== "fields" || index >= keys.length) throw new TypeError("Unexpected Duration field operation.");
      }
      if (progress.property !== undefined) {
        if (Object.hasOwn(progress, "current") || progress.conversion !== undefined) throw new TypeError("Invalid Duration field lookup.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (!Object.hasOwn(progress, "current")) throw new TypeError("Missing Duration field value.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid Duration field conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (phase === "done" && result) reference(progress.result, ["guest-temporal-duration"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected Duration result.");
      if (progress.lookup !== undefined) {
        if (phase !== "done") throw new TypeError("Unexpected Duration prototype lookup.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
    }
    validateDurationOptions();
    function validateDurationOptions(): void {
      const round = node.operation === "Temporal.Duration.round";
      const compare = node.operation === "Temporal.Duration.compare";
      if (!round && !compare && node.operation !== "Temporal.Duration.total") return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Duration total frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const roundKeys = ["largestUnit", "relativeTo", "roundingIncrement", "roundingMode", "smallestUnit"];
      const optionIndex = round ? integer(progress.index) : 0;
      if (round) {
        fields(progress, ["phase", "index", "normalized"], ["field", "input", "result", "lookup"]);
        if (!["options", "done"].includes(phase) || optionIndex > roundKeys.length || phase === "done" && optionIndex !== roundKeys.length)
          throw new TypeError("Invalid Duration rounding position.");
        const normalized = record(reference(progress.normalized, ["object"]).entries);
        fields(normalized, [], ["largestUnit", "roundingIncrement", "roundingMode", "smallestUnit"]);
        for (const [key, value] of Object.entries(normalized)) {
          if (key === "roundingIncrement") {
            if (integer(value) < 1 || Number(value) > 1000000000) throw new TypeError("Invalid saved rounding increment.");
          } else if (!(key === "roundingMode" ? ["ceil", "floor", "expand", "trunc", "halfCeil", "halfFloor", "halfExpand", "halfTrunc", "halfEven"]
            : [...(key === "largestUnit" ? ["auto"] : []), "year", "month", "week", "day", "hour", "minute", "second", "millisecond", "microsecond", "nanosecond"]).includes(String(value)))
            throw new TypeError("Invalid saved rounding option.");
        }
        if (progress.field !== undefined) {
          if (phase !== "options" || optionIndex === roundKeys.length) throw new TypeError("Unexpected rounding option.");
          field(progress.field, roundKeys[optionIndex]);
        }
        if (phase === "done") reference(progress.result, ["guest-temporal-duration"]);
        else if (progress.result !== undefined || progress.lookup !== undefined) throw new TypeError("Unexpected rounded Duration result.");
        if (progress.lookup !== undefined) {
          const lookup = record(reference(progress.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
      } else if (compare) {
        fields(progress, ["phase"], ["first", "second", "duration", "current", "input", "field"]);
        if (!["first", "second", "relative-get", "relative"].includes(phase)) throw new TypeError("Invalid Duration comparison phase.");
        if (phase !== "first") reference(progress.first, ["guest-temporal-duration"]);
        else if (progress.first !== undefined) throw new TypeError("Unexpected first Duration.");
        if (phase === "relative-get" || phase === "relative") reference(progress.second, ["guest-temporal-duration"]);
        else if (progress.second !== undefined) throw new TypeError("Unexpected second Duration.");
        if (phase === "first" || phase === "second") {
          validateDurationInput(record(reference(progress.duration, ["object"]).entries), false, false, true);
          if (progress.current !== undefined || progress.input !== undefined || progress.field !== undefined)
            throw new TypeError("Unexpected Duration comparison options.");
        } else if (progress.duration !== undefined) throw new TypeError("Unexpected Duration argument progress.");
        if (Object.hasOwn(progress, "current") !== (phase === "relative")) throw new TypeError("Invalid Duration relative input value.");
        if (progress.field !== undefined) {
          if (phase !== "relative-get") throw new TypeError("Unexpected Duration comparison field.");
          field(progress.field, "relativeTo");
        }
      } else {
        fields(progress, ["phase"], ["current", "input", "field", "text"]);
        if (!["relative-get", "relative", "unit", "compute"].includes(phase)) throw new TypeError("Invalid Duration total phase.");
        if (progress.field !== undefined) {
          if (phase !== "relative-get" && phase !== "unit") throw new TypeError("Unexpected Duration total field.");
          field(progress.field, phase === "relative-get" ? "relativeTo" : "unit");
        }
        if (progress.text !== undefined && typeof progress.text !== "string" || phase === "compute" && (typeof progress.text !== "string" || node.call !== undefined))
          throw new TypeError("Invalid Duration total unit.");
      }
      if (progress.input === undefined) {
        if (!round && !compare && phase !== "relative-get" && phase !== "relative") throw new TypeError("Missing Duration relative input.");
        return;
      }
      if (phase === "relative-get" || round && optionIndex < 1) throw new TypeError("Unexpected Duration relative input.");
      const input = record(reference(progress.input, ["object"]).entries), inputPhase = String(input.phase);
      fields(input, ["phase", "index", "cursor", "normalized"], ["source", "hasEra", "calendar", "field", "result"]);
      const keys = ["day", ...(input.hasEra === true ? ["era", "eraYear"] : []), "hour", "microsecond", "millisecond", "minute", "month", "monthCode", "nanosecond", "offset", "second", "timeZone", "year"];
      const index = integer(input.index);
      integer(input.cursor);
      if (!["input", "calendar", "fields", "compute", "done"].includes(inputPhase) || index > keys.length ||
          input.hasEra !== undefined && typeof input.hasEra !== "boolean" || input.source !== undefined && typeof input.source !== "string" ||
          (phase === "unit" || phase === "compute" || round && optionIndex > 1) && inputPhase !== "done") throw new TypeError("Invalid relativeTo input progress.");
      const normalized = record(reference(input.normalized, ["object"]).entries);
      fields(normalized, [], ["calendar", ...keys]);
      for (const [key, value] of Object.entries(normalized)) {
        if (["calendar", "era", "monthCode", "offset", "timeZone"].includes(key) ? typeof value !== "string"
          : typeof value !== "number" || !Number.isInteger(value) || (key === "day" || key === "month") && value <= 0)
          throw new TypeError("Invalid normalized relativeTo field.");
      }
      if (input.calendar !== undefined) {
        if (inputPhase !== "calendar") throw new TypeError("Unexpected relativeTo calendar progress.");
        const calendar = record(reference(input.calendar, ["object"]).entries);
        fields(calendar, ["phase", "cursor"], ["current", "property", "identifier"]);
        if (calendar.identifier !== undefined && (typeof calendar.identifier !== "string" || calendar.identifier.length === 0 ||
            calendar.phase !== "identifier" || typeof calendar.current !== "string" || calendar.cursor !== calendar.current.length))
          throw new TypeError("Invalid saved calendar identifier.");
        if (!["get", "identifier"].includes(String(calendar.phase))) throw new TypeError("Invalid relativeTo calendar phase.");
        integer(calendar.cursor);
        if (calendar.phase === "identifier" && (typeof calendar.current === "string" ? Number(calendar.cursor) > calendar.current.length : calendar.cursor !== 0))
          throw new TypeError("Invalid relativeTo calendar cursor.");
        if (calendar.property !== undefined) {
          if (calendar.phase !== "get") throw new TypeError("Unexpected relativeTo calendar lookup.");
          reference(calendar.property, ["object"]);
        }
      }
      if (input.field !== undefined) {
        if (inputPhase !== "fields" || index === keys.length) throw new TypeError("Unexpected relativeTo field.");
        field(input.field, keys[index]);
      }
      if (inputPhase === "done") {
        if (!absent(input.result)) reference(input.result, ["guest-temporal-plain-date", "guest-temporal-zoned-date-time"]);
      } else if (input.result !== undefined) throw new TypeError("Unexpected relativeTo result.");
      function field(raw: unknown, key: string): void {
        const value = record(reference(raw, ["object"]).entries), fieldPhase = String(value.phase);
        fields(value, ["phase", "cursor"], ["current", "property", "conversion"]);
        const cursor = integer(value.cursor);
        if (!["get", "convert", "string", "text", "zone", "done"].includes(fieldPhase) || key === "relativeTo" && fieldPhase !== "get" && !(round && fieldPhase === "done"))
          throw new TypeError("Invalid Duration total field phase.");
        if (fieldPhase === "text" && (!["monthCode", "offset", "timeZone"].includes(key) || typeof value.current !== "string" || cursor > value.current.length) ||
            fieldPhase === "string" && (!["unit", "era", "largestUnit", "roundingMode", "smallestUnit"].includes(key) || cursor !== 0 || !Object.hasOwn(value, "current") ||
              value.current !== null && typeof value.current === "object" && !["undefined", "bigint", "number"].includes(String(record(value.current).kind))))
          throw new TypeError("Invalid Duration total string progress.");
        if (fieldPhase === "zone" && (key !== "timeZone" || cursor !== 0 || typeof value.current !== "string" || value.current.length === 0 || node.call !== undefined))
          throw new TypeError("Invalid saved time zone admission.");
        if (fieldPhase === "done" && key !== "relativeTo" && !absent(value.current)) {
          if (["unit", "era", "monthCode", "offset", "timeZone", "largestUnit", "roundingMode", "smallestUnit"].includes(key) ? typeof value.current !== "string"
            : typeof value.current !== "number" || !Number.isInteger(value.current) || (key === "day" || key === "month") && value.current <= 0)
            throw new TypeError("Invalid completed Duration total field.");
        }
        if (value.property !== undefined) {
          if (fieldPhase !== "get") throw new TypeError("Unexpected Duration total property lookup.");
          reference(value.property, ["object"]);
        }
        if (value.conversion !== undefined) {
          if (fieldPhase !== "convert") throw new TypeError("Unexpected Duration total conversion.");
          const conversion = record(reference(value.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
              conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
              conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid Duration total conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
      }
    }
    validateUint8Base64();
    function validateUint8Base64(): void {
      if (!["Uint8Array.fromBase64", "Uint8Array.toBase64", "Uint8Array.setFromBase64"].includes(String(node.operation))) return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined)
        throw new TypeError("Invalid base64 conversion frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      const encode = node.operation === "Uint8Array.toBase64";
      fields(progress, encode ? ["options", "phase", "index", "result"] : ["options"], encode ? ["length", "pending"] : node.operation === "Uint8Array.fromBase64" ? ["decode", "value", "lookup"] : ["decode"]);
      const options = record(reference(progress.options, ["object"]).entries);
      fields(options, ["phase"], ["alphabet", encode ? "omitPadding" : "mode", "property"]);
      if (!["alphabet", "option", "done"].includes(String(options.phase))) throw new TypeError("Invalid base64 options phase.");
      if (options.phase !== "alphabet" && !["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"].includes(String(options.alphabet)))
        throw new TypeError("Invalid base64 alphabet.");
      if (options.phase === "done") {
        if (options.property !== undefined || node.call !== undefined || (encode ? typeof options.omitPadding !== "boolean" : !["loose", "strict", "stop-before-partial"].includes(String(options.mode))))
          throw new TypeError("Invalid completed base64 options.");
      } else if (options.property !== undefined) reference(options.property, ["object"]);
      if (encode) {
        const index = integer(progress.index);
        if (!["options", "reserve", "read", "admit"].includes(String(progress.phase))) throw new TypeError("Invalid base64 output phase.");
        if (progress.phase === "options") {
          if (index !== 0 || progress.result !== "" || progress.pending !== undefined || progress.length !== undefined)
            throw new TypeError("Unexpected base64 output progress.");
          return;
        }
        const length = integer(progress.length);
        if (options.phase !== "done" || index > length || index !== length && index % 3 !== 0 || progress.phase === "reserve" && index !== 0)
          throw new TypeError("Invalid base64 output cursor.");
        const outputLength = (count: number) => options.omitPadding ? Math.ceil(count * 4 / 3) : Math.ceil(count / 3) * 4;
        if (typeof progress.result !== "string" || progress.result.length !== outputLength(index)) throw new TypeError("Invalid base64 output length.");
        if (progress.phase === "admit") {
          if (index === length || typeof progress.pending !== "string" || progress.pending.length !== outputLength(Math.min(index + 3, length)) || !progress.pending.startsWith(progress.result))
            throw new TypeError("Invalid pending base64 output.");
        } else if (progress.pending !== undefined) throw new TypeError("Unexpected pending base64 output.");
        for (const text of [progress.result, progress.pending]) if (typeof text === "string") {
          for (const char of text) if (!(String(options.alphabet) + "=").includes(char)) throw new TypeError("Invalid base64 output character.");
        }
        return;
      }
      if (progress.decode === undefined) {
        if (progress.value !== undefined || progress.lookup !== undefined) throw new TypeError("Missing base64 decoding progress.");
        return;
      }
      if (options.phase !== "done") throw new TypeError("Unexpected base64 decoding progress.");
      const decode = record(reference(progress.decode, ["object"]).entries);
      fields(decode, ["phase", "bytes", "chunk", "read", "index", "maxLength"], ["final", "error"]);
      const index = integer(decode.index), read = integer(decode.read), maxLength = integer(decode.maxLength);
      const bytes = array(reference(decode.bytes, ["array"]).items), chunk = array(reference(decode.chunk, ["array"]).items);
      if (read > index || bytes.length > maxLength || bytes.some(byte => integer(byte) > 255) || chunk.length > 4 || chunk.some(digit => integer(digit) > 63) ||
          !["read", "padding", "trailing", "append", "done"].includes(String(decode.phase))) throw new TypeError("Invalid base64 decoding cursor.");
      if (decode.phase === "append" ? typeof decode.final !== "boolean" || chunk.length < 2 || (decode.final ? chunk.length > 3 : chunk.length !== 4) : decode.final !== undefined)
        throw new TypeError("Invalid base64 chunk admission.");
      if ((decode.phase === "padding" || decode.phase === "trailing") && (chunk.length < 2 || chunk.length > 3) || decode.phase === "read" && chunk.length > 3 ||
          decode.error !== undefined && (decode.phase !== "done" || typeof decode.error !== "string")) throw new TypeError("Invalid base64 decoding phase.");
      if (node.operation === "Uint8Array.fromBase64" && maxLength !== Number.MAX_SAFE_INTEGER) throw new TypeError("Invalid base64 allocation limit.");
      if (progress.value !== undefined) {
        const value = reference(progress.value, ["typedarray"]);
        if (decode.phase !== "done" || decode.error !== undefined || value.arrayType !== "Uint8Array" || value.length !== bytes.length)
          throw new TypeError("Invalid base64 result storage.");
      }
      if (progress.lookup !== undefined) {
        if (progress.value === undefined) throw new TypeError("Missing base64 result storage.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.depth !== undefined) integer(lookup.depth);
        if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
      }
    }
    validateUint8Hex();
    function validateUint8Hex(): void {
      if (!["Uint8Array.fromHex", "Uint8Array.toHex", "Uint8Array.setFromHex"].includes(String(node.operation))) return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid hexadecimal conversion frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      const index = integer(progress.index), length = integer(progress.length);
      if (index > length) throw new TypeError("Invalid hexadecimal conversion cursor.");
      if (node.operation === "Uint8Array.toHex") {
        fields(progress, ["phase", "index", "length", "result"], ["pending"]);
        if (!["reserve", "read", "admit"].includes(String(progress.phase)) ||
            progress.phase === "reserve" && index !== 0 ||
            typeof progress.result !== "string" || progress.result.length !== index * 2 || !/^[0-9a-f]*$/.test(progress.result))
          throw new TypeError("Invalid hexadecimal output progress.");
        if (progress.phase === "admit") {
          if (index === length || typeof progress.pending !== "string" || progress.pending.length !== (index + 1) * 2 ||
              !progress.pending.startsWith(progress.result) || !/^[0-9a-f]*$/.test(progress.pending))
            throw new TypeError("Invalid pending hexadecimal output.");
        } else if (progress.pending !== undefined) throw new TypeError("Unexpected pending hexadecimal output.");
      } else {
        fields(progress, ["index", "length"], node.operation === "Uint8Array.fromHex" ? ["value", "lookup"] : []);
        if (node.operation === "Uint8Array.fromHex") {
          if (progress.value === undefined) {
            if (index !== 0 || progress.lookup !== undefined) throw new TypeError("Missing hexadecimal result storage.");
          } else {
            const value = reference(progress.value, ["typedarray"]);
            if (value.arrayType !== "Uint8Array" || value.length !== length) throw new TypeError("Invalid hexadecimal result storage.");
          }
          if (progress.lookup !== undefined) {
            if (index !== length) throw new TypeError("Unexpected hexadecimal result prototype progress.");
            const lookup = record(reference(progress.lookup, ["object"]).entries);
            fields(lookup, [], ["value", "depth"]);
            if (lookup.depth !== undefined) integer(lookup.depth);
            if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
          }
        }
      }
    }
    validateTextEncoder();
    function validateTextEncoder(): void {
      if (!["TextEncoder.create", "TextEncoder.encode", "TextEncoder.encodeInto"].includes(String(node.operation))) return;
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid TextEncoder frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      const phase = String(progress.phase);
      if (node.operation === "TextEncoder.create") {
        fields(progress, ["phase"], ["selected", "result", "property", "lookup"]);
        if (!["prototype", "link", "admit"].includes(phase) || node.conversion !== undefined)
          throw new TypeError("Invalid TextEncoder construction phase.");
        if (phase !== "prototype") {
          reference(progress.selected, objectKinds);
          const result = reference(progress.result, ["object", "guest-object"]);
          if (phase === "admit" && result.textEncoder !== true) throw new TypeError("Missing TextEncoder result brand.");
        }
        if (progress.property !== undefined) {
          if (phase !== "prototype") throw new TypeError("Unexpected TextEncoder prototype lookup.");
          reference(progress.property, ["object"]);
        }
        if (progress.lookup !== undefined) {
          if (phase !== "link") throw new TypeError("Unexpected TextEncoder prototype progress.");
          const lookup = record(reference(progress.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.depth !== undefined) integer(lookup.depth);
          if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
        }
        if (node.call !== undefined && phase !== "prototype") throw new TypeError("Unexpected TextEncoder constructor call.");
        return;
      }
      fields(progress, ["phase", "value", "index", "length"], ["text"]);
      const index = integer(progress.index), length = integer(progress.length);
      const into = node.operation === "TextEncoder.encodeInto";
      if (!(into ? ["convert", "string", "destination", "charge"] : ["convert", "string", "count"]).includes(phase))
        throw new TypeError("Invalid TextEncoder encoding phase.");
      if (phase !== "convert" && (node.call !== undefined || node.conversion !== undefined))
        throw new TypeError("Unexpected TextEncoder conversion call.");
      if (phase !== "convert" && progress.value !== null && typeof progress.value === "object") {
        const value = record(progress.value);
        if (value.kind === "ref") reference(value, ["symbol"]);
        else if (!["undefined", "number", "bigint"].includes(String(value.kind)))
          throw new TypeError("Invalid TextEncoder converted value.");
      }
      if (phase === "convert" || phase === "string") {
        if (index !== 0 || length !== 0 || progress.text !== undefined) throw new TypeError("Unexpected TextEncoder encoding progress.");
        return;
      }
      if (typeof progress.text !== "string") throw new TypeError("Missing TextEncoder text.");
      const text = progress.text;
      if (into) {
        if (index > length || length > text.length || phase === "destination" && (index !== 0 || length !== 0))
          throw new TypeError("Invalid TextEncoder write charge.");
      } else {
        let position = 0, bytes = 0;
        while (position < index && position < text.length) {
          const code = text.codePointAt(position)!;
          bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
          position += code > 0xffff ? 2 : 1;
        }
        if (position !== index || bytes !== length) throw new TypeError("Invalid TextEncoder byte count.");
      }
    }
    validateStructuredClone();
    function validateStructuredClone(): void {
      if (node.operation !== "structuredClone") return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined)
        throw new TypeError("Invalid structured clone frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index", "size", "items", "transfers", "graph"], ["value", "entry", "result", "stringValue", "iterator", "acquisition", "property", "conversion"]);
      const phase = String(progress.phase), index = integer(progress.index);
      integer(progress.size);
      if (!["options", "acquire", "step", "next", "done", "value", "append", "validate", "prepare", "reserve", "clone", "bytes", "admit", "checkpoint", "charge"].includes(phase))
        throw new TypeError("Invalid structured clone phase.");
      if (["bytes", "admit", "checkpoint", "charge"].includes(phase) && !Object.hasOwn(progress, "result"))
        throw new TypeError("Missing structured clone result.");
      const items = array(reference(progress.items, ["array"]).items);
      const transfers = array(reference(progress.transfers, ["array"]).items);
      const seen = new Set<object>();
      for (const item of transfers) {
        const buffer = reference(item, ["arraybuffer"]);
        if (seen.has(buffer)) throw new TypeError("Duplicate structured clone transfer.");
        seen.add(buffer);
      }
      if (phase === "validate" && index > items.length || ["prepare", "reserve", "bytes", "admit", "checkpoint"].includes(phase) && index > transfers.length ||
          phase === "charge" && index > (progress.size as number) + transfers.length)
        throw new TypeError("Invalid structured clone position.");
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.conversion !== undefined) reference(progress.conversion, ["object"]);
      if (Object.hasOwn(progress, "stringValue") && (phase !== "clone" || progress.conversion !== undefined ||
          progress.stringValue !== null && typeof progress.stringValue === "object" && !["undefined", "number", "bigint"].includes(String(record(progress.stringValue).kind))))
        throw new TypeError("Invalid structured clone message conversion.");
      if (progress.acquisition !== undefined) {
        if (phase !== "acquire") throw new TypeError("Unexpected structured clone acquisition.");
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["method", "factory", "iteratorObject", "phase", "lookup"]);
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid structured clone acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.iteratorObject !== undefined) reference(acquisition.iteratorObject, objectKinds);
        if (acquisition.lookup !== undefined) reference(acquisition.lookup, ["object"]);
      }
      if (progress.iterator !== undefined) {
        if (!["step", "next", "done", "value", "append"].includes(phase)) throw new TypeError("Unexpected structured clone iterator.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (phase !== "step" && phase !== "next") callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid structured clone async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid structured clone iterator.");
      } else if (["step", "next", "done", "value", "append"].includes(phase)) throw new TypeError("Missing structured clone iterator.");
      if (["done", "value"].includes(phase)) reference(progress.entry, objectKinds);
      const graph = record(reference(progress.graph, ["object"]).entries);
      fields(graph, ["frames", "copies", "buffers"]);
      const copies = array(reference(graph.copies, ["array"]).items);
      const originals = new Set<object>();
      for (const item of copies) {
        const pair = array(reference(item, ["array"]).items);
        if (pair.length !== 2) throw new TypeError("Invalid structured clone identity pair.");
        const original = reference(pair[0], objectKinds);
        reference(pair[1], objectKinds);
        if (originals.has(original)) throw new TypeError("Duplicate structured clone identity.");
        originals.add(original);
      }
      const buffers = array(reference(graph.buffers, ["array"]).items);
      const storage = new Set<object>();
      for (const item of buffers) {
        const pair = array(reference(item, ["array"]).items);
        if (pair.length !== 2) throw new TypeError("Invalid structured clone storage pair.");
        const original = reference(pair[0], ["arraybuffer", "sharedarraybuffer"]);
        reference(pair[1], [String(original.kind)]);
        if (storage.has(original)) throw new TypeError("Duplicate structured clone storage.");
        storage.add(original);
      }
      if (["clone", "bytes", "admit", "checkpoint", "charge"].includes(phase)) {
        if (buffers.length < transfers.length) throw new TypeError("Missing structured clone transfer storage.");
        for (let cursor = 0; cursor < transfers.length; cursor++)
          if (reference(array(reference(buffers[cursor], ["array"]).items)[0]) !== reference(transfers[cursor]))
            throw new TypeError("Invalid structured clone transfer order.");
      }
      const frames = array(reference(graph.frames, ["array"]).items);
      if (phase !== "clone" && frames.length !== 0) throw new TypeError("Unexpected structured clone traversal.");
      if ((Object.hasOwn(progress, "stringValue") || progress.conversion !== undefined) &&
          (frames.length === 0 || record(reference(frames.at(-1), ["object"]).entries).phase !== "message-string"))
        throw new TypeError("Unexpected structured clone message conversion.");
      for (const value of frames) {
        const frame = record(reference(value, ["object"]).entries);
        fields(frame, ["value", "phase", "index"], ["copy", "keys", "entries", "current", "key", "getter", "parser", "lookup"]);
        const position = integer(frame.index), phase = String(frame.phase);
        if (!["start", "create", "leaf-prototype", "admit", "name", "name-read", "message", "message-string", "stack", "cause", "cause-copy", "map-entries", "map-key", "map-value", "set-entries", "set-value", "keys", "keys-admit", "property", "property-read", "property-copy", "done"].includes(phase))
          throw new TypeError("Invalid structured clone traversal phase.");
        if (!["start", "create"].includes(phase) && !Object.hasOwn(frame, "copy")) throw new TypeError("Missing structured clone result.");
        if (frame.getter !== undefined && !absent(frame.getter)) {
          if (phase !== "name-read" && phase !== "property-read") throw new TypeError("Unexpected structured clone getter.");
          callable(frame.getter);
        }
        if (frame.keys !== undefined) {
          const keys = array(reference(frame.keys, ["array"]).items);
          if (keys.some(key => typeof key !== "string") || position > keys.length ||
              ["property-read", "property-copy"].includes(phase) && position === keys.length) throw new TypeError("Invalid structured clone keys.");
        } else if (["keys-admit", "property", "property-read", "property-copy"].includes(phase)) throw new TypeError("Missing structured clone keys.");
        if (frame.entries !== undefined) {
          const entries = array(reference(frame.entries, ["array"]).items);
          if (position > entries.length || phase === "map-value" && position === entries.length ||
              ["map-key", "map-value"].includes(phase) && (position % 2 !== 0 || entries.length % 2 !== 0))
            throw new TypeError("Invalid structured clone collection position.");
        } else if (["map-key", "map-value", "set-value"].includes(phase)) throw new TypeError("Missing structured clone entries.");
        if (frame.parser !== undefined) {
          if (phase !== "create") throw new TypeError("Unexpected structured clone parser.");
          const regex = reference(frame.value, ["guest-regex", "regex-object"]);
          validateRegexParser(frame.parser, String(regex.source), String(regex.flags), reference);
        }
        if (frame.lookup !== undefined) {
          if (phase !== "name-read") throw new TypeError("Unexpected structured clone prototype progress.");
          const lookup = record(reference(frame.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.depth !== undefined) integer(lookup.depth);
          if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
        }
      }
      if (node.call !== undefined && !["options", "acquire", "next", "done", "value", "clone"].includes(phase))
        throw new TypeError("Unexpected structured clone child call.");
    }
    if (node.operation === "FinalizationRegistry.unregister") validateFinalizationUnregister();
    function validateFinalizationUnregister(): void {
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined)
        throw new TypeError("Invalid finalization unregister frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["index", "size"]);
      if (integer(progress.index) > integer(progress.size)) throw new TypeError("Invalid finalization unregister position.");
    }
    if (node.operation === "DisposableStack.use" || node.operation === "AsyncDisposableStack.use") {
      const async = node.operation === "AsyncDisposableStack.use";
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["resources", ...(async ? ["phase"] : [])]);
      if (async && progress.phase !== "async" && progress.phase !== "sync") throw new TypeError("Invalid stack acquisition phase.");
      reference(progress.resources, ["array"]);
      disposableResources(progress.resources, async);
    }
    if (node.operation === "DisposableStack.dispose") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["failed", "failure", "current"]);
      if (typeof progress.failed !== "boolean" || (!progress.failed && !absent(progress.failure)))
        throw new TypeError("Invalid synchronous cleanup completion.");
      const current = record(reference(progress.current, ["object"]).entries);
      fields(current, ["method", "receiver", "args"]);
      if (absent(current.method)) throw new TypeError("Missing active disposer.");
      callable(current.method);
      const args = array(Array.isArray(current.args) ? current.args : reference(current.args, ["array"]).items);
      if (args.length > 1)
        throw new TypeError("Invalid active disposer arguments.");
      const call = node.call === undefined ? undefined : record(node.call);
      if (call !== undefined && (call.getter !== undefined || call.construct !== undefined)) throw new TypeError("Invalid synchronous cleanup call.");
      if (call !== undefined && call.tail !== true) {
        const expected = [current.method, current.receiver, ...args];
        const actual = [call.callee, call.thisValue, ...array(reference(call.args, ["array"]).items)];
        if (actual.length !== expected.length || expected.some((value, index) => {
          const candidate = actual[index];
          if (Object.is(candidate, value)) return false;
          if (value === null || candidate === null || typeof value !== "object" || typeof candidate !== "object") return true;
          return Object.keys(candidate).length !== Object.keys(value).length ||
            Object.entries(value).some(([key, entry]) => !Object.is(record(candidate)[key], entry));
        })) throw new TypeError("Invalid synchronous cleanup target.");
      }
    }
    const aggregateFactory = ["Promise.all", "Promise.allSettled", "Promise.race", "Promise.any"].includes(String(node.operation));
    if (!aggregateFactory && node.aggregate !== undefined) throw new TypeError("Unexpected aggregate factory owner.");
    if (aggregateFactory) {
      const progress = record(reference(node.state, ["object"]).entries);
      const phase = String(progress.phase);
      const phaseFields: Record<string, string[]> = {
        capability: ["executor"], resolve: [], acquire: ["promiseResolve", "acquisition"],
        step: ["promiseResolve", "iterator"], next: ["promiseResolve", "iterator"],
        done: ["promiseResolve", "iterator", "result"], value: ["promiseResolve", "iterator", "result"],
        entry: ["promiseResolve", "iterator", "value"], "resolve-entry": ["promiseResolve", "iterator", "value", "handlers"],
        then: ["promiseResolve", "iterator", "entry", "handlers"],
        invoke: ["promiseResolve", "iterator", "entry", "handlers", "value", "previousReactions"],
        finish: ["promiseResolve", "iterator", "result"], settle: ["promiseResolve", "iterator"],
        close: ["promiseResolve", "iterator", "failure"], "close-call": ["promiseResolve", "iterator", "failure", "closeMethod"], reject: ["failure"]
      };
      if (!Object.hasOwn(phaseFields, phase)) throw new TypeError("Invalid aggregate factory phase.");
      fields(progress, ["phase", ...(phase === "capability" ? [] : ["represented"]), ...phaseFields[phase]!],
        phase === "reject" ? ["promiseResolve", "iterator"] : phase === "settle" ? ["value"] : []);
      let aggregate: Record<string, unknown> | undefined;
      if (phase === "capability") {
        reference(progress.executor, ["capability-executor"]);
        if (node.aggregate !== undefined) throw new TypeError("Unexpected aggregate capability.");
      } else {
        aggregate = reference(node.aggregate, ["promise-aggregate"]);
        if (node.operation !== `Promise.${String(aggregate.method)}` || typeof progress.represented !== "boolean" ||
            aggregate.iteration !== (["close", "close-call", "reject"].includes(phase) ? "abrupt" : phase === "settle" ? "complete" : "active"))
          throw new TypeError("Invalid aggregate factory ownership.");
      }
      if (phase === "settle" && node.call === undefined &&
          (progress.value !== undefined || aggregate!.method !== "any" || aggregate!.remaining !== 0))
        throw new TypeError("Invalid aggregate output admission.");
      if (progress.promiseResolve !== undefined) callable(progress.promiseResolve);
      if (progress.closeMethod !== undefined) callable(progress.closeMethod);
      if (progress.acquisition !== undefined) {
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.lookup !== undefined) {
          const lookup = record(reference(acquisition.lookup, ["object"]).entries);
          fields(lookup, ["value", "depth"]);
          if (integer(lookup.depth) < 1) throw new TypeError("Invalid iterator lookup depth.");
          reference(lookup.value, objectKinds);
        }
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next" ||
            acquisition.phase === "method" && acquisition.factory !== undefined)
          throw new TypeError("Invalid aggregate iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        else if (acquisition.iteratorObject !== undefined) throw new TypeError("Unexpected aggregate iterator object.");
      }
      if (progress.iterator !== undefined) {
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds); callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid aggregate async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid aggregate iterator.");
      }
      if (progress.result !== undefined) reference(progress.result, objectKinds);
      if (progress.handlers !== undefined) {
        const handlers = array(reference(progress.handlers, ["array"]).items);
        if (handlers.length !== 2) throw new TypeError("Invalid aggregate handlers.");
        const capability = record(aggregate!.capability);
        for (const [index, handler] of handlers.entries()) {
          callable(handler);
          const direct = aggregate!.method === "race" || aggregate!.method === "all" && index === 1 || aggregate!.method === "any" && index === 0;
          if (direct) {
            if (reference(handler) !== reference(capability[index === 0 ? "resolve" : "reject"]))
              throw new TypeError("Invalid aggregate capability handler.");
          } else {
            const closure = reference(handler, ["aggregate-handler"]);
            const entry = reference(closure.entry, ["aggregate-entry"]);
            if (reference(entry.aggregate) !== aggregate || entry.index !== Number(aggregate!.size) - 1 ||
                closure.action !== (index === 0 ? "fulfilled" : "rejected"))
              throw new TypeError("Invalid aggregate entry handler.");
          }
        }
      }
      if (progress.previousReactions !== undefined) {
        for (const reaction of array(reference(progress.previousReactions, ["array"]).items))
          reference(reaction, ["pending-promise", "promise-reaction", "guest-promise"]);
        callable(progress.value);
      }
      if (node.call !== undefined) {
        const child = record(node.call);
        if (["step", "entry", "finish"].includes(phase)) throw new TypeError("Unexpected aggregate factory call.");
        if (phase === "capability" ? child.construct !== true : child.construct !== undefined)
          throw new TypeError("Invalid aggregate factory construction.");
        if (phase !== "acquire" && phase !== "close" && (child.getter === true) !== ["resolve", "done", "value", "then"].includes(phase))
          throw new TypeError("Invalid aggregate factory property read.");
        if (phase === "settle" && (aggregate!.remaining !== 0 || aggregate!.method === "race" ||
            (aggregate!.method === "any" ? reference(progress.value).errorType !== "AggregateError" : reference(progress.value) !== reference(aggregate!.values))))
          throw new TypeError("Invalid aggregate settlement value.");
        if (child.tail !== true) {
          const capability = aggregate === undefined ? undefined : record(aggregate.capability);
          const target = phase === "resolve-entry" ? progress.promiseResolve : phase === "invoke" ? progress.value
            : phase === "settle" ? capability![aggregate!.method === "any" ? "reject" : "resolve"]
            : phase === "reject" ? capability!.reject : phase === "close-call" ? progress.closeMethod : undefined;
          if (target !== undefined && reference(child.callee) !== reference(target))
            throw new TypeError("Invalid aggregate factory call target.");
          const expectedArgs = phase === "capability" ? [progress.executor]
            : phase === "resolve-entry" || phase === "settle" ? [progress.value]
            : phase === "invoke" ? [progress.entry, ...array(reference(progress.handlers, ["array"]).items)]
            : phase === "reject" ? [progress.failure] : phase === "close-call" ? [record(reference(progress.iterator, ["object"]).entries).value] : undefined;
          if (expectedArgs !== undefined) {
            const values = array(reference(child.args, ["array"]).items);
            const args = phase === "invoke" || phase === "close-call" ? [child.thisValue, ...values] : values;
            if (args.length !== expectedArgs.length || expectedArgs.some((expected, index) => {
              const actual = args[index];
              if (Object.is(actual, expected)) return false;
              if (actual === null || expected === null || typeof actual !== "object" || typeof expected !== "object") return true;
              return Object.keys(actual).length !== Object.keys(expected).length ||
                Object.entries(expected).some(([key, value]) => !Object.is(record(actual)[key], value));
            })) throw new TypeError("Invalid aggregate factory call arguments.");
          }
          if (["capability", "settle", "reject"].includes(phase) && !absent(child.thisValue))
            throw new TypeError("Invalid aggregate resolver receiver.");
        }
      }
    }
    if (node.operation === "Promise.finally") {
      const progress = record(reference(node.state, ["object"]).entries);
      if (!["callback", "resolve", "then", "invoke"].includes(String(progress.phase)))
        throw new TypeError("Invalid cleanup continuation phase.");
      fields(progress, ["phase", ...(progress.phase === "callback" ? [] : ["result"]),
        ...(["then", "invoke"].includes(String(progress.phase)) ? ["pending"] : []),
        ...(progress.phase === "invoke" ? ["then", "handler"] : [])]);
      if (node.call === undefined) {
        if (progress.phase !== "then") throw new TypeError("Invalid cleanup lookup checkpoint.");
      } else {
      const child = record(node.call);
      const args = array(reference(child.args, ["array"]).items);
      if (child.construct !== undefined || (child.getter === true) !== (progress.phase === "then"))
        throw new TypeError("Invalid cleanup continuation call.");
      if (progress.phase === "invoke") {
        callable(progress.then);
        const finish = reference(progress.handler, ["finally-handler"]);
        if (record(finish.handler).kind !== "value") throw new TypeError("Invalid cleanup completion handler.");
      }
      if (child.tail !== true) {
        if (progress.phase === "callback" && (!absent(child.thisValue) || args.length !== 0))
          throw new TypeError("Invalid cleanup callback arguments.");
        if (progress.phase === "resolve") {
          const callee = reference(child.callee, ["intrinsic"]);
          if (callee.id !== '["Promise","resolve"]' || args.length !== 1)
            throw new TypeError("Invalid cleanup resolution call.");
          if (!Object.is(args[0], progress.result)) {
            const actual = record(args[0]);
            const expected = record(progress.result);
            if (Object.keys(actual).length !== Object.keys(expected).length ||
                Object.entries(expected).some(([key, value]) => !Object.is(actual[key], value)))
              throw new TypeError("Invalid cleanup resolution value.");
          }
        }
        if (progress.phase === "then" && reference(child.thisValue) !== reference(progress.pending)) {
          const receiver = reference(child.thisValue);
          let property = child.property;
          const visited = new Set<Record<string, unknown>>();
          let matched = false;
          while (property !== undefined && !absent(property)) {
            const read = record(reference(property, ["object"]).entries);
            if (visited.has(read)) break;
            visited.add(read);
            if (read.proxy !== undefined && reference(record(reference(read.proxy, ["object"]).entries).handler) === receiver) {
              matched = true;
              break;
            }
            property = read.child;
          }
          if (!matched) throw new TypeError("Invalid cleanup then receiver.");
        }
        if (progress.phase === "invoke" && (reference(child.callee) !== reference(progress.then) ||
            reference(child.thisValue) !== reference(progress.pending) || args.length !== 1 ||
            reference(args[0]) !== reference(progress.handler)))
          throw new TypeError("Invalid cleanup completion invocation.");
      }
      }
    }
    if (node.operation === "Promise.aggregate") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, [], ["value"]);
      if (node.call === undefined) {
        if (progress.value !== undefined) throw new TypeError("Invalid aggregate admission frame.");
      } else {
        reference(progress.value, objectKinds);
        const child = record(node.call);
        const args = array(reference(child.args, ["array"]).items);
        if (child.getter !== undefined || child.construct !== undefined || child.tail !== true &&
            (!absent(child.thisValue) || args.length !== 1 || reference(args[0]) !== reference(progress.value)))
          throw new TypeError("Invalid aggregate settlement frame.");
      }
    }
    if (node.operation === "Promise.fulfill") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, [progress.thenable === undefined ? "promise" : "thenable", "value"]);
      const resolver = progress.thenable === undefined ? undefined : reference(progress.thenable, ["thenable-resolver"]);
      const owner = resolver === undefined ? reference(progress.promise, ["pending-promise", "promise-reaction"])
        : reference(resolver.continuation, ["thenable-state"]);
      const active = owner.kind === "promise-reaction" ? record(owner.call).frame : owner.resolution;
      if (active === undefined || reference(active) !== node || node.call !== undefined && record(node.call).getter !== true)
        throw new TypeError("Invalid promise resolution frame.");
    }
    if (String(node.operation).startsWith("Math.") && node.operation !== "Math.sumPrecise") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["numbers", "phase"]);
      if (node.phase !== "key" || !absent(node.key) || !["step", "convert"].includes(String(progress.phase)) ||
          (progress.phase === "convert") !== (node.conversion !== undefined) || progress.phase === "step" && node.call !== undefined)
        throw new TypeError("Invalid Math numeric conversion progress.");
      const numbers = array(reference(progress.numbers, ["array"]).items);
      if (numbers.some(value => typeof value !== "number" && record(value).kind !== "number"))
        throw new TypeError("Invalid Math numeric arguments.");
    }
    if (["Promise.reject", "Promise.try", "Promise.withResolvers"].includes(String(node.operation))) {
      const progress = record(reference(node.state, ["object"]).entries);
      const call = node.call === undefined ? undefined : record(node.call);
      fields(progress, node.operation === "Promise.try" ? ["phase"] : [], ["executor", "capability", ...(node.operation === "Promise.try" ? ["value"] : [])]);
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined)
        throw new TypeError("Invalid Promise factory frame.");
      if (node.operation === "Promise.try") {
        if (!["callback", "fulfilled", "rejected"].includes(String(progress.phase)) ||
            (progress.phase !== "callback") !== Object.hasOwn(progress, "value") ||
            progress.phase !== "rejected" && (progress.executor !== undefined || progress.capability !== undefined))
          throw new TypeError("Invalid Promise.try progress.");
      }
      if (progress.executor !== undefined) {
        reference(progress.executor, ["capability-executor"]);
        if (progress.capability !== undefined || call?.construct !== true) throw new TypeError("Invalid Promise factory construction.");
      } else if (progress.capability !== undefined) {
        const capability = record(reference(progress.capability, ["object", "guest-object"]).entries);
        fields(capability, ["promise", "resolve", "reject"]);
        reference(capability.promise, objectKinds);
        callable(capability.resolve); callable(capability.reject);
        if (call !== undefined && (call.getter !== undefined || call.construct !== undefined))
          throw new TypeError("Invalid Promise factory settlement.");
      } else if (node.operation !== "Promise.try" || call !== undefined && (call.getter !== undefined || call.construct !== undefined)) {
        throw new TypeError("Missing Promise factory capability.");
      }
    }
    if (node.operation === "Math.sumPrecise") {
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "sum", "sumSize", "special", "minusZero", "count"], ["iterator", "acquisition", "property", "current", "closeMethod", "error"]);
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined ||
          !["acquire", "step", "next", "done", "value", "sum", "close-method", "close", "throw", "finish"].includes(phase) ||
          typeof progress.minusZero !== "boolean") throw new TypeError("Invalid Math.sumPrecise progress.");
      const sum = record(progress.sum);
      fields(sum, ["kind", "value"]);
      if (sum.kind !== "bigint") throw new TypeError("Invalid Math.sumPrecise sum.");
      validateBigIntData(sum.value);
      integer(progress.sumSize); integer(progress.count);
      if (progress.sumSize === 0) throw new TypeError("Invalid Math.sumPrecise sum size.");
      if (!absent(progress.special) && typeof progress.special !== "number" && record(progress.special).kind !== "number")
        throw new TypeError("Invalid Math.sumPrecise special value.");
      if (["done", "value", "sum"].includes(phase) !== Object.hasOwn(progress, "current"))
        throw new TypeError("Invalid Math.sumPrecise current value.");
      if (["close-method", "close", "throw"].includes(phase) ? progress.error !== "count" && progress.error !== "type" : progress.error !== undefined)
        throw new TypeError("Invalid Math.sumPrecise completion.");
      if (phase !== "acquire" && phase !== "finish" && progress.iterator === undefined)
        throw new TypeError("Missing Math.sumPrecise iterator.");
      for (const key of ["iterator", "acquisition", "property"]) if (progress[key] !== undefined) reference(progress[key], ["object"]);
      if (progress.closeMethod !== undefined) callable(progress.closeMethod);
      if (phase === "close" && progress.closeMethod === undefined) throw new TypeError("Missing Math.sumPrecise close method.");
    }
    if (node.operation === "Promise.resolve") {
      const progress = record(reference(node.state, ["object"]).entries);
      const call = node.call === undefined ? undefined : record(node.call);
      if (Object.keys(progress).length === 0) {
        if (call !== undefined && call.getter !== true) throw new TypeError("Invalid Promise.resolve constructor lookup.");
      } else if (progress.executor !== undefined) {
        fields(progress, ["executor"]);
        reference(progress.executor, ["capability-executor"]);
        if (call?.construct !== true) throw new TypeError("Invalid Promise.resolve capability construction.");
      } else {
        fields(progress, ["promise", "resolve", "reject"]);
        reference(progress.promise, objectKinds);
        callable(progress.resolve); callable(progress.reject);
        if (call !== undefined && (call.getter !== undefined || call.construct !== undefined)) throw new TypeError("Invalid Promise.resolve resolution.");
      }
    }
    if (node.operation !== "Array.create" && String(node.operation).endsWith("Array.create")) {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid typed array construction frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "values", "index"], ["prototype", "result", "current", "nextResult", "offset", "length", "iterable", "acquisition", "iterator", "property", "conversion", "lookup", "cost"]);
      const phase = String(progress.phase);
      if (!["prototype", "initialize", "offset", "buffer-length", "buffer", "copy", "acquire", "step", "next", "done", "value", "append", "check", "length", "length-number", "allocate", "element-step", "element", "element-number", "element-bigint", "install"].includes(phase))
        throw new TypeError("Invalid typed array construction phase.");
      const values = array(reference(progress.values, ["array"]).items);
      const index = integer(progress.index);
      if (phase !== "prototype") reference(progress.prototype, objectKinds);
      else if (progress.prototype !== undefined) throw new TypeError("Unexpected typed array prototype.");
      if (progress.iterable !== undefined && progress.iterable !== true || progress.iterable === undefined && values.length !== 0)
        throw new TypeError("Invalid typed array input list.");
      if (progress.length !== undefined) {
        const length = integer(progress.length);
        if (index > length || ["element", "element-number", "element-bigint"].includes(phase) && index >= length || progress.iterable === true && values.length !== length)
          throw new TypeError("Invalid typed array construction position.");
      } else if (index !== 0 || ["copy", "allocate", "element-step", "element", "element-number", "element-bigint"].includes(phase))
        throw new TypeError("Missing typed array construction length.");
      if (progress.offset !== undefined) integer(progress.offset);
      if (["buffer-length", "buffer"].includes(phase) && progress.offset === undefined) throw new TypeError("Missing typed array buffer offset.");
      if (progress.result !== undefined) {
        const result = reference(progress.result, ["float32array", "typedarray"]);
        const name = String(node.operation).slice(0, -".create".length);
        if ((result.kind === "float32array" ? "Float32Array" : result.arrayType) !== name)
          throw new TypeError("Invalid typed array construction result.");
      } else if (["copy", "element-step", "element", "element-number", "element-bigint", "install"].includes(phase))
        throw new TypeError("Missing typed array construction result.");
      if (["length-number", "element-number", "element-bigint", "append", "check"].includes(phase) && !Object.hasOwn(progress, "current"))
        throw new TypeError("Missing typed array input value.");
      if (["done", "value"].includes(phase)) reference(progress.nextResult, objectKinds);
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.lookup !== undefined) {
        if (phase !== "install") throw new TypeError("Invalid typed array prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.conversion !== undefined) {
        if (!["offset", "buffer-length", "length-number", "element-number"].includes(phase)) throw new TypeError("Invalid typed array conversion phase.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid typed array conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array conversion entry.");
      }
      if (phase === "element-bigint") {
        const cost = record(reference(progress.cost, ["object"]).entries);
        fields(cost, ["index"]);
        if (!["BigInt64Array.create", "BigUint64Array.create"].includes(String(node.operation)) ||
            node.call !== undefined || progress.conversion !== undefined || progress.property !== undefined ||
            !(typeof progress.current === "string" || typeof progress.current === "boolean") ||
            integer(cost.index) >= (typeof progress.current === "string" ? progress.current.length : 256))
          throw new TypeError("Invalid typed array construction BigInt cost.");
      } else if (progress.cost !== undefined) throw new TypeError("Unexpected typed array construction BigInt cost.");
      if (phase === "acquire") {
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.lookup !== undefined) {
          const lookup = record(reference(acquisition.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid typed array iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
      } else if (progress.acquisition !== undefined) throw new TypeError("Unexpected typed array iterator acquisition.");
      if (["step", "next", "done", "value", "append", "check"].includes(phase)) {
        if (progress.iterable !== true) throw new TypeError("Missing typed array iterable input.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          // IteratorStep checks callability after the saved step budget charge.
          if (phase !== "step" && phase !== "next") callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid typed array async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid typed array iterator snapshot.");
      } else if (progress.iterator !== undefined) throw new TypeError("Unexpected typed array iterator.");
    }
    if (node.operation === "DataView.create") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid DataView construction frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], ["offset", "length", "size", "prototype", "result", "conversion", "property", "lookup"]);
      const phase = String(progress.phase);
      if (!["offset", "size", "prototype", "allocate", "install"].includes(phase)) throw new TypeError("Invalid DataView construction phase.");
      if (phase === "offset") {
        if (progress.offset !== undefined || progress.length !== undefined) throw new TypeError("Unexpected DataView offset.");
      } else if (integer(progress.offset) > integer(progress.length)) throw new TypeError("Invalid DataView offset.");
      if (progress.size !== undefined && (!["prototype", "allocate", "install"].includes(phase) || integer(progress.offset) + integer(progress.size) > integer(progress.length)))
        throw new TypeError("Invalid DataView size.");
      if (["allocate", "install"].includes(phase)) reference(progress.prototype, objectKinds);
      else if (progress.prototype !== undefined) throw new TypeError("Unexpected DataView construction prototype.");
      if (phase === "install") reference(progress.result, ["dataview"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected DataView construction result.");
      if (progress.property !== undefined) {
        if (phase !== "prototype") throw new TypeError("Unexpected DataView construction property.");
        reference(progress.property, ["object"]);
      }
      if (progress.lookup !== undefined) {
        if (phase !== "install") throw new TypeError("Unexpected DataView construction prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "offset" && phase !== "size") throw new TypeError("Unexpected DataView construction conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid DataView construction conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid DataView construction conversion entry.");
      }
    }
    if (node.operation === "ArrayBuffer.create" || node.operation === "SharedArrayBuffer.create") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid buffer construction frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], ["length", "maximum", "current", "prototype", "result", "conversion", "property", "lookup"]);
      const phase = String(progress.phase);
      if (!["length", "options", "maximum", "prototype", "allocate", "install"].includes(phase)) throw new TypeError("Invalid buffer construction phase.");
      if (phase === "length") {
        if (progress.length !== undefined) throw new TypeError("Unexpected buffer construction length.");
      } else integer(progress.length);
      if (progress.maximum !== undefined && (!["prototype", "allocate", "install"].includes(phase) || integer(progress.maximum) < integer(progress.length)))
        throw new TypeError("Invalid buffer construction maximum.");
      if (Object.hasOwn(progress, "current") && phase !== "maximum") throw new TypeError("Unexpected buffer capacity value.");
      if (["allocate", "install"].includes(phase)) reference(progress.prototype, objectKinds);
      else if (progress.prototype !== undefined) throw new TypeError("Unexpected buffer construction prototype.");
      if (phase === "install") reference(progress.result, [node.operation === "ArrayBuffer.create" ? "arraybuffer" : "sharedarraybuffer"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected buffer construction result.");
      if (progress.property !== undefined) {
        if (phase !== "options" && phase !== "prototype") throw new TypeError("Unexpected buffer construction property.");
        reference(progress.property, ["object"]);
      }
      if (progress.lookup !== undefined) {
        if (phase !== "install") throw new TypeError("Unexpected buffer construction prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "length" && phase !== "maximum") throw new TypeError("Unexpected buffer construction conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid buffer construction conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid buffer construction conversion entry.");
      }
    }
    if (node.operation === "ArrayBuffer.slice") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid buffer slice frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index", "length"], ["start", "size", "count", "candidate", "result", "conversion", "property", "lookup"]);
      const phase = String(progress.phase);
      if (!["start", "end", "constructor", "species", "allocate", "install", "validate", "copy"].includes(phase)) throw new TypeError("Invalid buffer slice phase.");
      const length = integer(progress.length), index = integer(progress.index);
      if (phase === "start" ? progress.start !== undefined : integer(progress.start) > length) throw new TypeError("Invalid buffer slice start.");
      if (["start", "end"].includes(phase) ? progress.size !== undefined : integer(progress.size) > length) throw new TypeError("Invalid buffer slice size.");
      if (phase === "copy") {
        if (index > integer(progress.count) || integer(progress.count) > integer(progress.size)) throw new TypeError("Invalid buffer slice position.");
      } else if (index !== 0 || progress.count !== undefined) throw new TypeError("Unexpected buffer slice position.");
      if (["install", "validate", "copy"].includes(phase)) reference(progress.result, ["arraybuffer"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected buffer slice result.");
      if (progress.property !== undefined) {
        if (phase !== "constructor" && phase !== "species") throw new TypeError("Unexpected buffer slice property.");
        reference(progress.property, ["object"]);
      }
      if (progress.lookup !== undefined) {
        if (phase !== "install") throw new TypeError("Unexpected buffer slice prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "start" && phase !== "end") throw new TypeError("Unexpected buffer slice conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid buffer slice conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid buffer slice conversion entry.");
      }
    }
    if (node.operation === "SharedArrayBuffer.slice") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid buffer slice frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index", "length"], ["start", "size", "candidate", "result", "conversion", "property", "lookup"]);
      const phase = String(progress.phase);
      if (!["start", "end", "constructor", "species", "allocate", "install", "validate", "copy"].includes(phase)) throw new TypeError("Invalid buffer slice phase.");
      const length = integer(progress.length), index = integer(progress.index);
      if (phase === "start" ? progress.start !== undefined : integer(progress.start) > length) throw new TypeError("Invalid buffer slice start.");
      if (["start", "end"].includes(phase) ? progress.size !== undefined : integer(progress.size) > length) throw new TypeError("Invalid buffer slice size.");
      if (phase === "copy") {
        if (index > integer(progress.size)) throw new TypeError("Invalid buffer slice position.");
      } else if (index !== 0) throw new TypeError("Unexpected buffer slice position.");
      if (["install", "validate", "copy"].includes(phase)) reference(progress.result, ["sharedarraybuffer"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected buffer slice result.");
      if (progress.property !== undefined) {
        if (phase !== "constructor" && phase !== "species") throw new TypeError("Unexpected buffer slice property.");
        reference(progress.property, ["object"]);
      }
      if (progress.lookup !== undefined) {
        if (phase !== "install") throw new TypeError("Unexpected buffer slice prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "start" && phase !== "end") throw new TypeError("Unexpected buffer slice conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid buffer slice conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid buffer slice conversion entry.");
      }
    }
    if (node.operation === "ArrayBuffer.transfer" || node.operation === "ArrayBuffer.transferToFixedLength") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid buffer transfer frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index"], ["length", "count", "result", "conversion", "lookup"]);
      const phase = String(progress.phase);
      if (!["length", "step", "allocate", "prototype", "copy", "detach"].includes(phase)) throw new TypeError("Invalid buffer transfer phase.");
      const index = integer(progress.index);
      if (phase !== "copy" && phase !== "detach" && index !== 0) throw new TypeError("Invalid buffer transfer position.");
      if (phase === "length") {
        if (progress.length !== undefined) throw new TypeError("Unexpected buffer transfer length.");
      } else integer(progress.length);
      if (["prototype", "copy", "detach"].includes(phase)) {
        reference(progress.result, ["arraybuffer"]);
        const count = integer(progress.count);
        if (count > integer(progress.length) || (phase === "detach" ? index < count : index > count)) throw new TypeError("Invalid buffer transfer copy position.");
      } else if (progress.result !== undefined || progress.count !== undefined) throw new TypeError("Unexpected buffer transfer result.");
      if (progress.lookup !== undefined) {
        if (phase !== "prototype") throw new TypeError("Unexpected buffer transfer prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "length") throw new TypeError("Unexpected buffer transfer length conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid buffer transfer conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid buffer transfer conversion entry.");
      }
    }
    if (["Error.create", "TypeError.create", "RangeError.create", "ReferenceError.create", "SyntaxError.create", "URIError.create", "EvalError.create", "AggregateError.create", "SuppressedError.create"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Error construction frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {
        prototype: [], message: ["prototype"], "message-admit": ["prototype", "text"], create: ["prototype", "text"],
        "cause-has": ["error"], cause: ["error"], errors: ["error"],
        acquire: ["error", "errors", "acquisition"], step: ["error", "errors", "iterator"], next: ["error", "errors", "iterator"],
        done: ["error", "errors", "iterator", "result"], value: ["error", "errors", "iterator", "result"],
        append: ["error", "errors", "iterator", "value"], finish: ["error", ...(node.operation === "AggregateError.create" ? ["errors", "iterator"] : [])]
      };
      if (!Object.hasOwn(phases, phase) || node.operation !== "AggregateError.create" && ["acquire", "step", "next", "done", "value", "append"].includes(phase))
        throw new TypeError("Invalid Error construction phase.");
      fields(progress, ["phase", ...phases[phase]], ["property", "conversion", ...(phase === "create" ? ["stack"] : [])]);
      if (progress.prototype !== undefined) reference(progress.prototype, objectKinds);
      if (progress.text !== undefined && !absent(progress.text) && typeof progress.text !== "string") throw new TypeError("Invalid Error message.");
      if (progress.stack !== undefined && typeof progress.stack !== "string") throw new TypeError("Invalid Error stack.");
      if (progress.error !== undefined && reference(progress.error, ["guest-object"]).errorType !== String(node.operation).slice(0, -7))
        throw new TypeError("Invalid constructed Error brand.");
      if (progress.errors !== undefined) reference(progress.errors, ["array", "guest-array"]);
      if (progress.result !== undefined) reference(progress.result, objectKinds);
      if (progress.property !== undefined) {
        if (!["prototype", "cause-has", "cause", "done", "value"].includes(phase)) throw new TypeError("Unexpected Error property read.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "message") throw new TypeError("Unexpected Error message conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid Error message conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid Error conversion entry.");
      }
      if (progress.acquisition !== undefined) {
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.lookup !== undefined) {
          const lookup = record(reference(acquisition.lookup, ["object"]).entries);
          fields(lookup, ["value", "depth"]);
          if (integer(lookup.depth) < 1) throw new TypeError("Invalid Error iterator lookup depth.");
          reference(lookup.value, objectKinds);
        }
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next" ||
            acquisition.phase === "method" && acquisition.factory !== undefined) throw new TypeError("Invalid Error iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        else if (acquisition.iteratorObject !== undefined) throw new TypeError("Unexpected Error iterator object.");
      }
      if (progress.iterator !== undefined) {
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (phase !== "step" && phase !== "next") callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid Error async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid Error iterator snapshot.");
      }
      if (["create", "errors", "step", "append", "finish"].includes(phase) && node.call !== undefined) throw new TypeError("Unexpected Error child call.");
    }
    validateStringLocale();
    function validateStringLocale(): void {
      if (!["String.toLocaleLowerCase", "String.toLocaleUpperCase", "String.localeCompare"].includes(String(node.operation))) return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string locale frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase), index = integer(progress.index);
      const compare = node.operation === "String.localeCompare";
      fields(progress, ["phase", "index"], ["value", "text", "comparison", "result", "conversion", "locales", "options"]);
      if (!["receiver", "receiver-string", "comparison", "comparison-string", "locales", "options", "charge", "result"].includes(phase) ||
          !compare && ["comparison-string", "options"].includes(phase) || compare && phase === "result")
        throw new TypeError("Invalid string locale phase.");
      if (["receiver", "receiver-string", "comparison-string"].includes(phase) !== Object.hasOwn(progress, "value"))
        throw new TypeError("Invalid string locale input.");
      if (phase.endsWith("-string") && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid string locale primitive.");
      if (phase === "receiver" || phase === "receiver-string") {
        if (progress.text !== undefined) throw new TypeError("Unexpected string locale receiver.");
      } else if (typeof progress.text !== "string") throw new TypeError("Invalid string locale receiver.");
      if (compare && ["locales", "options", "charge"].includes(phase) ? typeof progress.comparison !== "string" : progress.comparison !== undefined)
        throw new TypeError("Invalid string locale comparison.");
      if (phase === "charge" || phase === "result") {
        if (index > String(progress.text).length + (compare ? String(progress.comparison).length : 0)) throw new TypeError("Invalid string locale cursor.");
      } else if (index !== 0) throw new TypeError("Unexpected string locale cursor.");
      if (phase === "result" ? typeof progress.result !== "string" || index !== String(progress.text).length : progress.result !== undefined)
        throw new TypeError("Invalid string locale result.");
      if (["locales", "options", "charge", "result"].includes(phase)) {
        const locales = record(reference(progress.locales, ["object"]).entries);
        if (array(reference(locales.locales, ["array"]).items).some(value => typeof value !== "string")) throw new TypeError("Invalid string locale list.");
      } else if (progress.locales !== undefined) throw new TypeError("Unexpected string locale list.");
      if (progress.options !== undefined) {
        if (!compare || phase !== "options" && phase !== "charge") throw new TypeError("Unexpected string locale options.");
        const options = record(reference(progress.options, ["object"]).entries);
        if (phase === "charge" && (options.phase !== "step" || options.index !== collatorOptions.length)) throw new TypeError("Incomplete string locale options.");
        reference(options.options, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "receiver" && phase !== "comparison") throw new TypeError("Unexpected string locale conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid string locale conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && !["receiver", "comparison", "locales", "options"].includes(phase)) throw new TypeError("Unexpected string locale child call.");
    }
    validateStringTransform();
    function validateStringTransform(): void {
      if (!["String.toLowerCase", "String.toUpperCase", "String.trim", "String.trimStart", "String.trimEnd"].includes(String(node.operation))) return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string transform frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], string: ["value"], apply: ["text"], result: ["text", "result"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid string transform phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid string transform receiver.");
      if (phase === "result") {
        const method = String(node.operation).slice(7) as "toLowerCase" | "toUpperCase" | "trim" | "trimStart" | "trimEnd";
        if (progress.result !== (progress.text as string)[method]()) throw new TypeError("Invalid string transform result.");
      }
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid string transform primitive.");
      if (progress.conversion !== undefined) {
        if (phase !== "receiver") throw new TypeError("Unexpected string transform conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid string transform conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "receiver") throw new TypeError("Unexpected string transform child call.");
    }
    validateStringWellFormed();
    function validateStringWellFormed(): void {
      if (node.operation !== "String.isWellFormed" && node.operation !== "String.toWellFormed") return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid well-formed string frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], string: ["value"], apply: ["text"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid well-formed string phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid well-formed string receiver.");
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid well-formed string primitive.");
      if (progress.conversion !== undefined) {
        if (phase !== "receiver") throw new TypeError("Unexpected well-formed string conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid well-formed string conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "receiver") throw new TypeError("Unexpected well-formed string child call.");
    }
    if (["String.repeat", "String.at", "String.charAt", "String.charCodeAt", "String.codePointAt"].includes(String(node.operation))) validateIndexedString();
    function validateIndexedString(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid indexed string frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], string: ["value"], number: ["text"], apply: ["text", "number"], result: ["text", "number", "result"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid indexed string phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid indexed string receiver.");
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid indexed string primitive.");
      if (phase === "apply" || phase === "result") {
        let number = progress.number;
        if (number !== null && typeof number === "object") {
          const encoded = record(number); fields(encoded, ["kind", "value"]);
          if (encoded.kind !== "number" || !["NaN", "Infinity", "-Infinity", "-0"].includes(String(encoded.value))) throw new TypeError("Invalid string index.");
          number = Number(encoded.value);
        }
        if (typeof number !== "number") throw new TypeError("Invalid string index.");
        if (phase === "result") {
          const method = String(node.operation).slice("String.".length) as "repeat" | "at" | "charAt" | "charCodeAt" | "codePointAt";
          let expected: string | number | undefined;
          try {expected = (progress.text as string)[method](number);}
          catch {throw new TypeError("Invalid indexed string result.");}
          const result = progress.result;
          if (expected === undefined ? !absent(result) : Number.isNaN(expected)
            ? result === null || typeof result !== "object" || record(result).kind !== "number" || record(result).value !== "NaN"
            : result !== expected) throw new TypeError("Invalid indexed string result.");
        }
      }
      if (progress.conversion !== undefined) {
        if (phase !== "receiver" && phase !== "number") throw new TypeError("Unexpected indexed string conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid indexed string conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "receiver" && phase !== "number") throw new TypeError("Unexpected indexed string child call.");
    }
    if (["String.slice", "String.substring", "String.substr"].includes(String(node.operation))) validateStringRange();
    function validateStringRange(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string range frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], string: ["value"], start: ["text"], end: ["text", "start"], apply: ["text", "start", "end"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid string range phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid string range receiver.");
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid string range primitive.");
      for (const key of ["start", "end"]) if (Object.hasOwn(progress, key)) {
        const value = progress[key];
        if (key === "end" && absent(value)) continue;
        if (typeof value === "number") continue;
        const encoded = record(value); fields(encoded, ["kind", "value"]);
        if (encoded.kind !== "number" || !["NaN", "Infinity", "-Infinity", "-0"].includes(String(encoded.value))) throw new TypeError("Invalid string range index.");
      }
      if (progress.conversion !== undefined) {
        if (!["receiver", "start", "end"].includes(phase)) throw new TypeError("Unexpected string range conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid string range conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && (phase === "string" || phase === "apply")) throw new TypeError("Unexpected string range child call.");
    }
    if (node.operation === "String.normalize") validateStringNormalization();
    function validateStringNormalization(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid normalization frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], "receiver-string": ["value"], form: ["text", "value"],
        "form-string": ["text", "value"], apply: ["text", "form"], result: ["text", "form", "result"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid normalization phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid normalization receiver.");
      if (progress.form !== undefined && !absent(progress.form) && typeof progress.form !== "string") throw new TypeError("Invalid normalization form.");
      if (phase === "result") {
        let expected: string;
        try {expected = (progress.text as string).normalize(absent(progress.form) ? undefined : progress.form as string);}
        catch {throw new TypeError("Invalid completed normalization form.");}
        if (progress.result !== expected) throw new TypeError("Invalid normalization result.");
      }
      if ((phase === "receiver-string" || phase === "form-string") && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid normalization primitive.");
      if (progress.conversion !== undefined) {
        if (phase !== "receiver" && phase !== "form") throw new TypeError("Unexpected normalization conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid normalization conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "receiver" && phase !== "form") throw new TypeError("Unexpected normalization child call.");
    }
    if (node.operation === "String.padStart" || node.operation === "String.padEnd") validateStringPadding();
    function validateStringPadding(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string padding frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], "receiver-string": ["value"], length: ["text"],
        filler: ["text", "length", "value"], "filler-string": ["text", "length", "value"],
        apply: ["text", "length", "filler"], result: ["text", "length", "filler", "result"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid string padding phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid padding receiver.");
      if (progress.length !== undefined) integer(progress.length);
      if (progress.filler !== undefined && !absent(progress.filler) && typeof progress.filler !== "string") throw new TypeError("Invalid padding filler.");
      if (phase === "result") {
        const text = progress.text as string, length = progress.length as number;
        const filler = absent(progress.filler) ? undefined : progress.filler as string;
        if (typeof progress.result !== "string" || progress.result.length !== (length <= text.length || filler === "" ? text.length : length) ||
            progress.result !== text[node.operation === "String.padStart" ? "padStart" : "padEnd"](length, filler))
          throw new TypeError("Invalid padding result.");
      }
      if ((phase === "filler" || phase === "filler-string" || phase === "apply") && (progress.length as number) <= (progress.text as string).length)
        throw new TypeError("Unexpected padding filler conversion.");
      if ((phase === "receiver-string" || phase === "filler-string") && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid padding primitive.");
      if (progress.conversion !== undefined) {
        if (!["receiver", "length", "filler"].includes(phase)) throw new TypeError("Unexpected padding conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid padding conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && !["receiver", "length", "filler"].includes(phase)) throw new TypeError("Unexpected padding child call.");
    }
    if (["String.startsWith", "String.endsWith", "String.includes", "String.indexOf", "String.lastIndexOf"].includes(String(node.operation))) validateStringSearch();
    function validateStringSearch(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string search frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], "receiver-string": ["value"], match: ["text"],
        search: ["text", "value"], "search-string": ["text", "value"], position: ["text", "search"], apply: ["text", "search", "position"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid string search phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion", "property"]);
      for (const key of ["text", "search"]) if (progress[key] !== undefined && typeof progress[key] !== "string") throw new TypeError("Invalid string search text.");
      if (progress.position !== undefined && !absent(progress.position) && typeof progress.position !== "number") {
        const encoded = record(progress.position); fields(encoded, ["kind", "value"]);
        if (encoded.kind !== "number" || !["NaN", "Infinity", "-Infinity", "-0"].includes(String(encoded.value))) throw new TypeError("Invalid string search position.");
      }
      if ((phase === "receiver-string" || phase === "search-string") && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid string search primitive.");
      if (progress.property !== undefined) {
        if (phase !== "match" || node.operation === "String.indexOf" || node.operation === "String.lastIndexOf") throw new TypeError("Unexpected string search property lookup.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (!["receiver", "search", "position"].includes(phase)) throw new TypeError("Unexpected string search conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid string search conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && !["receiver", "match", "search", "position"].includes(phase)) throw new TypeError("Unexpected string search child call.");
    }
    validateStringHtml();
    function validateStringHtml(): void {
      const method = String(node.operation).slice(7);
      if (!String(node.operation).startsWith("String.") || !Object.hasOwn(stringHtmlMethods, method)) return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid HTML string frame.");
      const [tag, attributeName] = stringHtmlMethods[method as keyof typeof stringHtmlMethods];
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {receiver: ["value"], "receiver-string": ["value"], attribute: ["text", "value"],
        "attribute-string": ["text", "value"], charge: ["text", "attribute", "index"],
        apply: ["text", "attribute", "index"], result: ["text", "attribute", "index", "result"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid HTML string phase.");
      fields(progress, ["phase", ...phases[phase]], ["conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid HTML receiver.");
      if (progress.attribute !== undefined && (typeof progress.attribute !== "string" || attributeName === "" && progress.attribute !== "")) throw new TypeError("Invalid HTML attribute.");
      if (attributeName === "" && (phase === "attribute" || phase === "attribute-string")) throw new TypeError("Unexpected HTML attribute conversion.");
      if (progress.index !== undefined) {
        const index = integer(progress.index), length = (progress.text as string).length + (progress.attribute as string).length;
        if (index > length || phase !== "charge" && index !== length) throw new TypeError("Invalid HTML string charge position.");
      }
      if (phase === "result") {
        const opening = attributeName === "" ? `<${tag}>` : `<${tag} ${attributeName}="${(progress.attribute as string).replaceAll('"', "&quot;")}">`;
        if (progress.result !== `${opening}${progress.text}</${tag}>`) throw new TypeError("Invalid HTML string result.");
      }
      if ((phase === "receiver-string" || phase === "attribute-string") && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid HTML string primitive.");
      if (progress.conversion !== undefined) {
        if (phase !== "receiver" && phase !== "attribute") throw new TypeError("Unexpected HTML string conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid HTML string conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "receiver" && phase !== "attribute") throw new TypeError("Unexpected HTML string child call.");
    }
    if (node.operation === "String.concat") validateStringConcat();
    function validateStringConcat(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string concatenation frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase), index = integer(progress.index);
      const phases: Record<string, string[]> = {step: [], primitive: ["value"], string: ["value"], append: ["part"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid string concatenation phase.");
      fields(progress, ["phase", "index", "result", ...phases[phase]], ["conversion"]);
      if (typeof progress.result !== "string" || index === 0 && progress.result !== "") throw new TypeError("Invalid string concatenation prefix.");
      if (phase === "append" && typeof progress.part !== "string") throw new TypeError("Invalid string concatenation part.");
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid string concatenation primitive.");
      if (progress.conversion !== undefined) {
        if (phase !== "primitive") throw new TypeError("Unexpected string concatenation conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid string concatenation conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "primitive") throw new TypeError("Unexpected string concatenation child call.");
    }
    if (node.operation === "String.fromCharCode" || node.operation === "String.fromCodePoint") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid string code frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase), index = integer(progress.index);
      fields(progress, ["phase", "index", "result"], ["value", "part", "conversion"]);
      if (!["step", "convert", "append"].includes(phase) || typeof progress.result !== "string" ||
          progress.result.length < index || progress.result.length > index * (node.operation === "String.fromCodePoint" ? 2 : 1))
        throw new TypeError("Invalid string code position.");
      if (phase === "append") {
        let value = progress.value;
        if (value !== null && typeof value === "object") {
          const encoded = record(value);
          fields(encoded, ["kind", "value"]);
          if (encoded.kind !== "number" || !["NaN", "Infinity", "-Infinity", "-0"].includes(String(encoded.value)))
            throw new TypeError("Invalid string code number.");
          value = Number(encoded.value);
        }
        if (typeof value !== "number" || typeof progress.part !== "string") throw new TypeError("Missing string code value.");
        let expected: string;
        try {expected = node.operation === "String.fromCodePoint" ? String.fromCodePoint(value) : String.fromCharCode(value);}
        catch {throw new TypeError("Invalid completed string code.");}
        if (progress.part !== expected || progress.conversion !== undefined) throw new TypeError("Invalid string code output.");
      } else if (progress.value !== undefined || progress.part !== undefined) throw new TypeError("Unexpected string code output.");
      if (progress.conversion !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected string code conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid string code conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && phase !== "convert") throw new TypeError("Unexpected string code child call.");
    }
    if (["encodeURI", "encodeURIComponent", "decodeURI", "decodeURIComponent", "escape", "unescape"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid URI conversion frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      fields(progress, ["index"], ["text", "primitive", "conversion", "result"]);
      if (progress.text === undefined ? index !== 0 || progress.result !== undefined
        : typeof progress.text !== "string" || index > progress.text.length || progress.conversion !== undefined || Object.hasOwn(progress, "primitive"))
        throw new TypeError("Invalid URI input cursor.");
      if (progress.result !== undefined && (typeof progress.result !== "string" || index !== String(progress.text).length))
        throw new TypeError("Invalid URI result.");
      if (progress.result !== undefined) {
        const convert = {encodeURI, encodeURIComponent, decodeURI, decodeURIComponent, escape, unescape}[node.operation as "encodeURI"];
        let expected: string;
        try {expected = convert(progress.text as string);}
        catch {throw new TypeError("Invalid completed URI input.");}
        if (progress.result !== expected) throw new TypeError("Invalid completed URI result.");
      }
      if (Object.hasOwn(progress, "primitive") && (progress.conversion !== undefined ||
          progress.primitive !== null && typeof progress.primitive === "object" && !["undefined", "bigint", "number"].includes(String(record(progress.primitive).kind)) &&
          reference(progress.primitive).kind !== "symbol")) throw new TypeError("Invalid URI primitive.");
      if (progress.conversion !== undefined) {
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value")
          throw new TypeError("Invalid URI primitive conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid URI conversion entry.");
      } else if (node.call !== undefined) throw new TypeError("Unexpected URI child call.");
    }
    if (node.operation === "String.raw") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid String.raw frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase), index = integer(progress.index);
      const phases: Record<string, string[]> = {
        raw: [], length: ["raw"], "length-number": ["raw", "value"], step: ["raw", "length"],
        element: ["raw", "length"], primitive: ["raw", "length", "value"],
        string: ["raw", "length", "value"], append: ["raw", "length", "part"]
      };
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid String.raw phase.");
      fields(progress, ["phase", "cooked", "index", "result", "substitution", ...phases[phase]], ["property", "conversion"]);
      reference(progress.cooked);
      if (progress.raw !== undefined) reference(progress.raw);
      if (typeof progress.result !== "string" || typeof progress.substitution !== "boolean") throw new TypeError("Invalid String.raw output.");
      if (progress.length === undefined ? index !== 0 || progress.result !== "" :
          integer(progress.length) > Number.MAX_SAFE_INTEGER || index > Number(progress.length) ||
          phase !== "step" && index === Number(progress.length)) throw new TypeError("Invalid String.raw position.");
      if (progress.substitution && (!["primitive", "string", "append"].includes(phase) || index + 1 >= Number(progress.length)))
        throw new TypeError("Invalid String.raw substitution.");
      if (phase === "append" && typeof progress.part !== "string") throw new TypeError("Invalid String.raw part.");
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          !["undefined", "bigint", "number"].includes(String(record(progress.value).kind)) && reference(progress.value).kind !== "symbol")
        throw new TypeError("Invalid String.raw primitive.");
      if (progress.property !== undefined) {
        if (!["raw", "length", "element"].includes(phase)) throw new TypeError("Unexpected String.raw property read.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "length-number" && phase !== "primitive") throw new TypeError("Unexpected String.raw conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid String.raw conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && ["step", "string", "append"].includes(phase)) throw new TypeError("Unexpected String.raw child call.");
    }
    if (node.operation === "parseInt" || node.operation === "parseFloat") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid numeric parser frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, [], node.operation === "parseInt" ? ["text", "primitive", "conversion"] : ["primitive", "conversion"]);
      if (progress.text !== undefined && typeof progress.text !== "string") throw new TypeError("Invalid numeric parser input.");
      if (Object.hasOwn(progress, "primitive") && (progress.text !== undefined || progress.conversion !== undefined ||
          progress.primitive !== null && typeof progress.primitive === "object" && !["undefined", "bigint", "number"].includes(String(record(progress.primitive).kind)) &&
          reference(progress.primitive).kind !== "symbol")) throw new TypeError("Invalid numeric parser primitive.");
      if (progress.conversion !== undefined) {
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value")
          throw new TypeError("Invalid numeric parser conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid numeric parser conversion entry.");
      }
    }
    if (node.operation === "Error.toString") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Error.toString frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      const phases: Record<string, string[]> = {name: [], "name-string": ["value"], "name-admit": ["value"],
        message: ["name"], "message-string": ["name", "value"], "message-admit": ["name", "value"], finish: ["value"]};
      if (!Object.hasOwn(phases, phase)) throw new TypeError("Invalid Error.toString phase.");
      fields(progress, ["phase", ...phases[phase]], ["property", "conversion"]);
      if (progress.name !== undefined && typeof progress.name !== "string") throw new TypeError("Invalid saved Error name.");
      if (["name-admit", "message-admit", "finish"].includes(phase) && typeof progress.value !== "string")
        throw new TypeError("Invalid saved Error text.");
      if (progress.property !== undefined) {
        if (phase !== "name" && phase !== "message") throw new TypeError("Unexpected Error.toString property read.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "name-string" && phase !== "message-string") throw new TypeError("Unexpected Error.toString conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid Error.toString conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid Error.toString conversion entry.");
      }
    }
    if (node.operation === "Map.create" || node.operation === "Set.create" || node.operation === "WeakMap.create" || node.operation === "WeakSet.create") {
      const progress = record(reference(node.state, ["object"]).entries);
      const map = node.operation === "Map.create" || node.operation === "WeakMap.create";
      const weak = node.operation === "WeakMap.create" || node.operation === "WeakSet.create";
      const collection = reference(progress.collection, [weak ? "guest-weakcollection" : map ? "map" : "set"]);
      if (weak && collection.collectionKind !== (map ? "map" : "set")) throw new TypeError("Invalid weak collection construction kind.");
      const phases: Record<string, string[]> = {
        prototype: [], install: ["prototype"], adder: [], acquire: ["acquisition"], acquired: ["iterator"], next: ["iterator"], charge: ["iterator", "entry"],
        done: ["iterator", "result"], value: ["iterator", "result"], key: ["iterator", "entry"],
        "entry-value": ["iterator", "entry", "key"], append: ["iterator", "entry", ...(map ? ["key", "value"] : [])],
        check: ["iterator"], finish: [], "close-method": ["iterator", "failure"], close: ["iterator", "failure", "closeMethod"]
      };
      const phase = String(progress.phase);
      if (!Object.hasOwn(phases, phase) || !map && (phase === "key" || phase === "entry-value"))
        throw new TypeError("Invalid collection construction phase.");
      fields(progress, ["phase", "collection", ...phases[phase]], phase === "prototype" || phase === "adder" ? [] :
        ["adder", ...(phase === "check" ? ["growth"] : []), ...(phase === "finish" ? ["iterator"] : [])]);
      if (progress.growth !== undefined) integer(progress.growth);
      if (weak && !["prototype", "install", "adder"].includes(phase) && (phase !== "finish" || progress.iterator !== undefined) && progress.adder === undefined)
        throw new TypeError("Missing weak collection construction adder.");
      if (progress.adder !== undefined) callable(progress.adder);
      if (progress.closeMethod !== undefined) callable(progress.closeMethod);
      if (progress.acquisition !== undefined) {
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.lookup !== undefined) {
          const lookup = record(reference(acquisition.lookup, ["object"]).entries);
          fields(lookup, ["value", "depth"]);
          if (integer(lookup.depth) < 1) throw new TypeError("Invalid iterator lookup depth.");
          reference(lookup.value, objectKinds);
        }
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next" ||
            acquisition.phase === "method" && acquisition.factory !== undefined)
          throw new TypeError("Invalid collection iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        else if (acquisition.iteratorObject !== undefined) throw new TypeError("Unexpected collection iterator object.");
      }
      if (progress.iterator !== undefined) {
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds); callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid collection async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "guest-arguments", "map", "set", "typed-array", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid collection iterator snapshot.");
      }
      const child = node.call === undefined ? undefined : record(node.call);
      if (child !== undefined && (["acquired", "check", "finish"].includes(phase) || child.construct !== undefined || phase !== "acquire" &&
          (child.getter === true) !== ["prototype", "adder", "done", "value", "key", "entry-value", "close-method"].includes(phase)))
        throw new TypeError("Invalid collection constructor child call.");
      if (child !== undefined && child.tail !== true && (phase === "append" || phase === "close")) {
        const target = phase === "append" ? progress.adder : progress.closeMethod;
        const receiver = phase === "append" ? progress.collection : record(reference(progress.iterator, ["object"]).entries).value;
        if (target === undefined || reference(child.callee) !== reference(target) || reference(child.thisValue) !== reference(receiver))
          throw new TypeError("Invalid collection constructor callback owner.");
      }
    }
    if (node.operation === "Promise.prototype.finally") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], ["constructor", "then", "handlers"]);
      if (!["constructor", "species", "then", "invoke"].includes(String(progress.phase))) throw new TypeError("Invalid Promise.finally preparation.");
      if (progress.phase === "then" || progress.phase === "invoke") callable(progress.constructor);
      const child = node.call === undefined ? undefined : record(node.call);
      if (progress.phase === "invoke") {
        callable(progress.then);
        if (child === undefined || child.getter === true) throw new TypeError("Missing Promise.finally invocation.");
        const handlers = array(reference(progress.handlers, ["array"]).items);
        const args = array(reference(child.args, ["array"]).items);
        if (handlers.length !== 2) throw new TypeError("Invalid Promise.finally handlers.");
        if (child.tail !== true && (reference(child.callee) !== reference(progress.then) ||
            JSON.stringify(handlers) !== JSON.stringify(args))) throw new TypeError("Invalid Promise.finally invocation owner.");
      } else if (progress.then !== undefined || progress.handlers !== undefined || child !== undefined && child.getter !== true)
        throw new TypeError("Unexpected Promise.finally invocation.");
    }
    if (node.operation === "Promise.create") {
      const progress = record(reference(node.state, ["object"]).entries);
      if ((Object.keys(progress).length === 0) !== (node.call === undefined || record(node.call).getter === true))
        throw new TypeError("Invalid Promise constructor phase.");
      if (Object.keys(progress).length !== 0) {
        fields(progress, ["promise", "resolve", "reject"]);
        const owner = reference(progress.promise, ["pending-promise", "guest-promise"]);
        for (const key of ["resolve", "reject"]) {
          const resolver = reference(progress[key], ["promise-resolver"]);
          if (reference(resolver.promise) !== owner ||
              ((owner.kind === "pending-promise" || resolver.action !== undefined) &&
                resolver.action !== (key === "resolve" ? "fulfilled" : "rejected")))
            throw new TypeError("Invalid Promise constructor resolver ownership.");
        }
      }
    }
    if (["Function.create", "AsyncFunction.create", "GeneratorFunction.create", "AsyncGeneratorFunction.create"].includes(String(node.operation))) {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "compilation", ...(progress.phase === "arguments" ? ["strings"] : ["parameters", "body"])], ["closure"]);
      if (!["arguments", "compile", "prototype"].includes(String(progress.phase))) throw new TypeError("Invalid dynamic function phase.");
      if (progress.phase === "arguments") {
        for (const value of array(reference(progress.strings, ["array"]).items))
          if (typeof value !== "string") throw new TypeError("Invalid dynamic function argument.");
      } else if (typeof progress.parameters !== "string" || typeof progress.body !== "string")
        throw new TypeError("Invalid dynamic function source.");
      const saved = reference(progress.compilation, ["object", "dynamic-compilation"]);
      const compilation = saved.kind === "object" ? record(saved.entries) : saved;
      if (saved.kind === "object") fields(compilation, ["index"], ["parsing"]);
      integer(compilation.index);
      if (compilation.syntax !== undefined) {
        const input = record(compilation.syntax);
        const kind = node.operation === "Function.create" ? "normal" : node.operation === "AsyncFunction.create" ? "async"
          : node.operation === "GeneratorFunction.create" ? "generator" : "async-generator";
        if (progress.phase !== "compile" || input.kind !== kind || input.parameters !== progress.parameters || input.body !== progress.body)
          throw new TypeError("Mismatched dynamic compilation source.");
      }
      if (progress.phase === "prototype") {
        reference(progress.closure, ["guest-function"]);
        if (compilation.parsing !== true || node.conversion !== undefined) throw new TypeError("Invalid compiled dynamic function.");
      } else if (progress.closure !== undefined || compilation.parsing !== undefined ||
          progress.phase === "arguments" && compilation.index !== 0 || progress.phase === "compile" && node.conversion !== undefined)
        throw new TypeError("Invalid dynamic function compilation progress.");
    }
    if (String(node.operation).startsWith("DataView.") && node.operation !== "DataView.create") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid DataView access frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], ["offset", "value", "index"]);
      const phase = String(progress.phase), setter = String(node.operation).startsWith("DataView.set");
      if (!["offset", "value", "bigint"].includes(phase) || !setter && (phase === "value" || phase === "bigint"))
        throw new TypeError("Invalid DataView access phase.");
      if (phase === "offset") {
        if (progress.offset !== undefined) throw new TypeError("Unexpected DataView access offset.");
      } else integer(progress.offset);
      if (phase === "bigint") {
        if (!String(node.operation).startsWith("DataView.setBig") || node.call !== undefined || node.conversion !== undefined ||
            !(typeof progress.value === "string" || typeof progress.value === "boolean") ||
            integer(progress.index) >= (typeof progress.value === "string" ? progress.value.length : 256))
          throw new TypeError("Invalid DataView BigInt conversion cost.");
      } else if (progress.index !== undefined) throw new TypeError("Unexpected DataView BigInt conversion position.");
      if ((phase === "offset" || phase === "value" || !setter) && Object.hasOwn(progress, "value"))
        throw new TypeError("Unexpected DataView access value.");
      if (phase !== "bigint" && node.conversion === undefined) throw new TypeError("Missing DataView access conversion.");
    }
    if (["Intl.Segmenter.segment", "Segments.containing", "Segments.iterator", "SegmentIterator.next"].includes(String(node.operation))) validateSegmenterMethod();
    function validateSegmenterMethod(): void {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Segmenter method frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      const segment = node.operation === "Intl.Segmenter.segment", containing = node.operation === "Segments.containing";
      fields(progress, ["index", ...(segment || containing ? ["phase"] : []), ...(segment ? [] : ["source"])],
        segment ? ["text"] : containing ? ["offset", "result"] : node.operation === "SegmentIterator.next" ? ["result"] : []);
      let length = 0;
      if (!segment) {
        const source = reference(progress.source, ["guest-segments"]);
        if ((source.index !== undefined) !== (node.operation === "SegmentIterator.next") || typeof source.input !== "string")
          throw new TypeError("Invalid Segmenter method receiver.");
        length = source.input.length + (node.operation === "Segments.iterator" ? 0 : 1);
      }
      if (Object.hasOwn(progress, "result")) {
        if (index !== length || containing && progress.phase !== "cost") throw new TypeError("Invalid completed segment position.");
        if (!containing || !absent(progress.result)) reference(progress.result, ["object", "guest-object"]);
      }
      if (segment || containing) {
        if (progress.phase !== "input" && progress.phase !== "cost" && !(segment && progress.phase === "admit"))
          throw new TypeError("Invalid Segmenter method phase.");
        if (progress.phase === "input") {
          if (index !== 0 || progress.text !== undefined || progress.offset !== undefined || node.conversion === undefined)
            throw new TypeError("Invalid Segmenter input conversion.");
        } else if (segment) {
          if (typeof progress.text !== "string") throw new TypeError("Missing Segmenter input string.");
          if (progress.phase === "admit" && index !== 0) throw new TypeError("Invalid Segmenter admission position.");
          length = progress.text.length;
        } else if (!(typeof progress.offset === "number" && Number.isInteger(progress.offset)) &&
            !(progress.offset !== null && typeof progress.offset === "object" && record(progress.offset).kind === "number" && ["Infinity", "-Infinity", "-0"].includes(String(record(progress.offset).value))))
          throw new TypeError("Invalid Segmenter containing offset.");
      }
      if (progress.phase !== "input" && (index > length || node.conversion !== undefined || node.call !== undefined))
        throw new TypeError("Invalid Segmenter work position.");
    }
    if (node.operation === "Intl.RelativeTimeFormat.format" || node.operation === "Intl.RelativeTimeFormat.formatToParts")
      validateRelativeTimeMethod(node, reference);
    if (node.operation === "Intl.Collator.compare") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Collator comparison frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index), cursor = integer(progress.cursor);
      fields(progress, ["index", "cursor", "values"]);
      const values = array(reference(progress.values, ["array"]).items);
      if (index > values.length || values.length > index + 1 || values.length > 2 || values.some(value => typeof value !== "string"))
        throw new TypeError("Invalid Collator comparison inputs.");
      if (index < 2) {
        if (cursor !== 0 || (index === values.length ? node.conversion === undefined : node.conversion !== undefined || node.call !== undefined))
          throw new TypeError("Invalid Collator comparison conversion.");
      } else if (cursor > (values[0] as string).length + (values[1] as string).length || node.call !== undefined || node.conversion !== undefined)
        throw new TypeError("Invalid Collator comparison cursor.");
    }
    if (["Intl.NumberFormat.format", "Intl.NumberFormat.formatToParts", "Intl.NumberFormat.formatRange", "Intl.NumberFormat.formatRangeToParts",
      "Intl.PluralRules.select", "Intl.PluralRules.selectRange"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid NumberFormat input frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      const output = progress.result !== undefined;
      fields(progress, output ? ["index", "values", "result"] : ["index", "values", "current"]);
      const values = array(reference(progress.values, ["array"]).items);
      const count = String(node.operation).includes("Range") ? 2 : 1;
      if (index !== values.length || (output ? index !== count : index >= count)) throw new TypeError("Invalid NumberFormat input position.");
      for (const value of values) if (!(typeof value === "number" || typeof value === "string" || ["number", "bigint"].includes(String(record(value).kind))))
        throw new TypeError("Invalid NumberFormat converted input.");
      if (output) {
        if (node.call !== undefined) throw new TypeError("Unexpected NumberFormat output call.");
        if (String(node.operation).endsWith("ToParts")) reference(progress.result, ["array", "guest-array"]);
        else if (typeof progress.result !== "string") throw new TypeError("Invalid NumberFormat output.");
        if (String(node.operation).startsWith("Intl.PluralRules.") && !["zero", "one", "two", "few", "many", "other"].includes(String(progress.result)))
          throw new TypeError("Invalid PluralRules output.");
      } else {
        const current = record(reference(progress.current, ["object"]).entries), cursor = integer(current.index);
        fields(current, ["phase", "index"], ["value", "conversion"]);
        if (current.phase === "primitive") {
          if (cursor !== 0 || current.value !== undefined) throw new TypeError("Unexpected NumberFormat primitive input.");
          const conversion = record(reference(current.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1)
            throw new TypeError("Invalid NumberFormat primitive conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
          if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid NumberFormat conversion entry.");
        } else {
          if (current.phase !== "cost" || current.conversion !== undefined || node.call !== undefined ||
              !(typeof current.value === "string" || record(current.value).kind === "bigint"))
            throw new TypeError("Invalid NumberFormat input cost.");
          const size = typeof current.value === "string" ? current.value.length : BigInt(String(record(current.value).value)).toString(16).length * 4;
          if (cursor >= size) throw new TypeError("Invalid NumberFormat input cursor.");
        }
      }
    }
    if (["Intl.DateTimeFormat.format", "Intl.DateTimeFormat.formatToParts", "Intl.DateTimeFormat.formatRange", "Intl.DateTimeFormat.formatRangeToParts"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid DateTimeFormat input frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      const output = progress.result !== undefined;
      fields(progress, output ? ["index", "values", "result"] : ["index", "values"]);
      const values = array(reference(progress.values, ["array"]).items);
      const count = String(node.operation).includes("Range") ? 2 : 1;
      if (index !== values.length || (output ? index !== count : index >= count)) throw new TypeError("Invalid DateTimeFormat input position.");
      for (const value of values) {
        if (typeof value === "number" || typeof value === "object" && value !== null && record(value).kind === "number") continue;
        reference(value, ["guest-temporal-instant", "guest-temporal-plain-time", "guest-temporal-plain-date-time", "guest-temporal-plain-date",
          "guest-temporal-plain-month-day", "guest-temporal-plain-year-month", "guest-temporal-zoned-date-time"]);
      }
      if (output) {
        if (node.call !== undefined || node.conversion !== undefined) throw new TypeError("Unexpected DateTimeFormat output conversion.");
        if (String(node.operation).endsWith("ToParts")) reference(progress.result, ["array", "guest-array"]);
        else if (typeof progress.result !== "string") throw new TypeError("Invalid DateTimeFormat output.");
      }
    }
    if (String(node.operation).startsWith("Temporal.Now.")) validateTemporalNow();
    function validateTemporalNow(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined)
        throw new TypeError("Invalid Temporal.Now frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index"], ["zone", "result", "lookup"]);
      const instant = node.operation === "Temporal.Now.instant", zoneId = node.operation === "Temporal.Now.timeZoneId";
      if (!(zoneId ? ["zone", "admit"] : instant ? ["clock", "install"] : ["zone", "cost", "admit", "resolve", "clock", "install"]).includes(phase))
        throw new TypeError("Invalid Temporal.Now phase.");
      if (node.call !== undefined && phase !== "zone") throw new TypeError("Unexpected Temporal.Now call.");
      const index = integer(progress.index);
      if (phase !== "cost" && index !== 0 || phase === "cost" && (typeof progress.zone !== "string" || index > progress.zone.length))
        throw new TypeError("Invalid Temporal.Now scan position.");
      if (!instant && phase !== "zone" && phase !== "install") {
        if (typeof progress.zone !== "string") throw new TypeError("Missing Temporal.Now time zone.");
      } else if (progress.zone !== undefined) throw new TypeError("Unexpected Temporal.Now time zone.");
      if (phase === "install") {
        reference(progress.result, [instant ? "guest-temporal-instant" : node.operation === "Temporal.Now.zonedDateTimeISO" ? "guest-temporal-zoned-date-time"
          : node.operation === "Temporal.Now.plainDateTimeISO" ? "guest-temporal-plain-date-time" : node.operation === "Temporal.Now.plainDateISO" ? "guest-temporal-plain-date" : "guest-temporal-plain-time"]);
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      } else if (progress.result !== undefined || progress.lookup !== undefined) throw new TypeError("Unexpected Temporal.Now result.");
    }
    if (String(node.operation).startsWith("Intl.") && String(node.operation).endsWith(".resolvedOptions")) validateIntlResolvedOptions();
    function validateIntlResolvedOptions(): void {
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined)
        throw new TypeError("Invalid Intl resolved options frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["result"]);
      reference(progress.result, ["object", "guest-object"]);
    }
    if (["Intl.Locale.getCalendars", "Intl.Locale.getCollations", "Intl.Locale.getHourCycles", "Intl.Locale.getNumberingSystems",
      "Intl.Locale.getTimeZones", "Intl.Locale.getTextInfo", "Intl.Locale.getWeekInfo",
      "Intl.Locale.toString", "Intl.Locale.baseName", "Intl.Locale.language", "Intl.Locale.script",
      "Intl.Locale.region", "Intl.Locale.variants", "Intl.Locale.calendar", "Intl.Locale.collation",
      "Intl.Locale.firstDayOfWeek", "Intl.Locale.hourCycle", "Intl.Locale.caseFirst", "Intl.Locale.numberingSystem"].includes(String(node.operation))) validateLocaleQuery();
    function validateLocaleQuery(): void {
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined)
        throw new TypeError("Invalid Locale query frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["result"]);
      if (!String(node.operation).startsWith("Intl.Locale.get")) {
        const required = ["Intl.Locale.toString", "Intl.Locale.baseName", "Intl.Locale.language"].includes(String(node.operation));
        if (typeof progress.result !== "string" && (required || !absent(progress.result)))
          throw new TypeError("Invalid Locale string output.");
        return;
      }
      if (node.operation === "Intl.Locale.getTimeZones" && absent(progress.result)) return;
      reference(progress.result, node.operation === "Intl.Locale.getWeekInfo" || node.operation === "Intl.Locale.getTextInfo"
        ? ["object", "guest-object"] : ["array", "guest-array"]);
    }
    if (node.operation === "Intl.Locale.maximize" || node.operation === "Intl.Locale.minimize") {
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined) throw new TypeError("Invalid Locale result frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["result", "lookup"]);
      reference(progress.result, ["guest-locale"]);
      const lookup = record(reference(progress.lookup, ["object"]).entries);
      fields(lookup, [], ["value", "depth"]);
      if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
      if (lookup.depth !== undefined) integer(lookup.depth);
    }
    if (node.operation === "Intl.Locale.create") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Locale construction frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase"], ["prototype", "property", "tag", "result", "lookup"]);
      if (!["prototype", "tag", "install"].includes(phase)) throw new TypeError("Invalid Locale construction phase.");
      if (phase === "prototype") {
        reference(progress.property, ["object"]);
        if (progress.prototype !== undefined) throw new TypeError("Unexpected Locale prototype.");
      } else {
        reference(progress.prototype, objectKinds);
        if (progress.property !== undefined) throw new TypeError("Unexpected Locale property lookup.");
      }
      if (phase === "install") {
        reference(progress.result, ["guest-locale"]);
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
        if (node.call !== undefined) throw new TypeError("Unexpected Locale installation call.");
      } else if (progress.result !== undefined || progress.lookup !== undefined) throw new TypeError("Unexpected Locale result.");
      if (phase !== "tag") {
        if (progress.tag !== undefined) throw new TypeError("Unexpected Locale tag state.");
      } else {
        const tag = record(reference(progress.tag, ["object"]).entries), phase = String(tag.phase);
        const index = integer(tag.index), cursor = integer(tag.cursor);
        fields(tag, ["phase", "index", "cursor"], ["tag", "options", "base", "extensions", "current", "conversion", "property", "option"]);
        if (!["init", "string", "tag", "result", "base-step", "base-get", "base-convert", "extension-step", "extension-get", "weekday", "weekday-string", "extension-convert"].includes(phase))
          throw new TypeError("Invalid Locale tag phase.");
        const base = phase.startsWith("base-"), extension = phase.startsWith("extension-") || phase === "weekday" || phase === "weekday-string";
        if (base ? index >= localeBaseOptions.length : extension ? index >= localeExtensionOptions.length : index !== 0)
          throw new TypeError("Invalid Locale option position.");
        if (phase === "init" || phase === "string") {
          if (tag.tag !== undefined || tag.options !== undefined) throw new TypeError("Unexpected Locale tag.");
        } else {
          if (typeof tag.tag !== "string") throw new TypeError("Invalid Locale tag.");
          if (phase === "result") {
            if (tag.options !== undefined) throw new TypeError("Unexpected Locale result options.");
            if (localeTag(createSandboxLocale(tag.tag)) !== tag.tag) throw new TypeError("Invalid canonical Locale result.");
          } else reference(tag.options, objectKinds);
        }
        if (phase === "tag" ? cursor > String(tag.tag).length : cursor !== 0) throw new TypeError("Invalid Locale tag cursor.");
        if (base || extension) {
          const saved = record(reference(tag.base, ["object"]).entries);
          fields(saved, [...localeBaseOptions]);
          if (Object.values(saved).some(value => typeof value !== "string" && !absent(value))) throw new TypeError("Invalid Locale base options.");
        } else if (tag.base !== undefined) throw new TypeError("Unexpected Locale base options.");
        if (extension) {
          const saved = record(reference(tag.extensions, ["object"]).entries);
          const keys = localeExtensionOptions.slice(0, index).map(([,key]) => key);
          if (Object.entries(saved).some(([key, value]) => !keys.includes(key) || typeof value !== "string"))
            throw new TypeError("Invalid Locale extension options.");
        } else if (tag.extensions !== undefined) throw new TypeError("Unexpected Locale extensions.");
        const conversion = (value: unknown) => {
          const saved = record(reference(value, ["object"]).entries);
          fields(saved, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(saved.phase)) || integer(saved.index) > 1 ||
              saved.fallback !== undefined && !absent(saved.fallback) && saved.fallback !== "string" && saved.fallback !== "value")
            throw new TypeError("Invalid Locale conversion.");
          if (saved.property !== undefined) reference(saved.property, ["object"]);
          if (saved.visited !== undefined && saved.visited !== true) throw new TypeError("Invalid Locale conversion entry.");
        };
        if (phase.endsWith("-get")) reference(tag.property, ["object"]);
        else if (tag.property !== undefined) throw new TypeError("Unexpected Locale option lookup.");
        if (phase === "init" || phase === "weekday") conversion(tag.conversion);
        else if (tag.conversion !== undefined) throw new TypeError("Unexpected Locale conversion.");
        if ((phase === "weekday" || phase === "weekday-string") && index !== 2) throw new TypeError("Invalid Locale weekday position.");
        if (phase === "string" || phase === "weekday-string") {
          if (!Object.hasOwn(tag, "current") || tag.current !== null && typeof tag.current === "object" &&
              !["undefined", "bigint", "number"].includes(String(record(tag.current).kind)) && reference(tag.current).kind !== "symbol")
            throw new TypeError("Invalid Locale string primitive.");
        } else if (phase.endsWith("-convert") || phase === "weekday") {
          if (!Object.hasOwn(tag, "current") || absent(tag.current)) throw new TypeError("Missing Locale option value.");
        } else if (tag.current !== undefined) throw new TypeError("Unexpected Locale option value.");
        if (phase.endsWith("-convert")) {
          if (extension && localeExtensionOptions[index][2] === "boolean") throw new TypeError("Unexpected Locale boolean conversion.");
          const option = record(reference(tag.option, ["object"]).entries), cursor = integer(option.cursor);
          fields(option, ["cursor"], ["text", "conversion", "primitive"]);
          validateIntlOptionPrimitive(option);
          if (option.text === undefined) {
            if (cursor !== 0) throw new TypeError("Invalid Locale option cursor.");
            if (!Object.hasOwn(option, "primitive")) conversion(option.conversion);
          } else if (typeof option.text !== "string" || cursor > option.text.length || option.conversion !== undefined || node.call !== undefined)
            throw new TypeError("Invalid Locale option text.");
        } else if (tag.option !== undefined) throw new TypeError("Unexpected Locale option conversion.");
        if ((phase.endsWith("-step") || phase === "tag" || phase === "string" || phase === "weekday-string" || phase === "result") && node.call !== undefined) throw new TypeError("Unexpected Locale child call.");
      }
    }
    if (node.operation === "Intl.DisplayNames.of") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid DisplayNames input frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      fields(progress, ["index"], ["code", "admit", "result"]);
      if (progress.admit !== undefined && (progress.admit !== true || index !== 0 || typeof progress.code !== "string"))
        throw new TypeError("Invalid DisplayNames input admission.");
      if (progress.code === undefined) {
        if (index !== 0 || node.conversion === undefined) throw new TypeError("Invalid DisplayNames conversion.");
      } else if (typeof progress.code !== "string" || index > progress.code.length || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid DisplayNames cursor.");
      if (progress.result !== undefined && (typeof progress.result !== "string" || typeof progress.code !== "string" ||
          progress.admit !== undefined || index !== progress.code.length))
        throw new TypeError("Invalid DisplayNames output.");
    }
    if (node.operation === "Intl.supportedValuesOf") validateSupportedValues();
    function validateSupportedValues(): void {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid supported values frame.");
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      fields(progress, ["phase", "index"], ["text", "result"]);
      if (progress.phase === "convert") {
        if (index !== 0 || progress.text !== undefined || node.conversion === undefined) throw new TypeError("Invalid supported values conversion.");
      } else if (progress.phase === "admit") {
        if (index !== 0 || typeof progress.text !== "string" || node.conversion !== undefined || node.call !== undefined)
          throw new TypeError("Invalid supported values admission.");
      } else if (progress.phase !== "scan" || typeof progress.text !== "string" || index > progress.text.length || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid supported values scan.");
      if (progress.result !== undefined) {
        if (progress.phase !== "scan" || typeof progress.text !== "string" || index !== progress.text.length ||
            !["calendar", "collation", "currency", "numberingSystem", "timeZone", "unit"].includes(progress.text))
          throw new TypeError("Invalid supported values output.");
        reference(progress.result, ["array", "guest-array"]);
      }
    }
    function validateIntlOptionPrimitive(option: Record<string, unknown>): void {
      if (!Object.hasOwn(option, "primitive")) return;
      const value = option.primitive;
      if (option.text !== undefined || option.conversion !== undefined || option.cursor !== 0 || node.call !== undefined ||
          value !== null && typeof value === "object" && !["undefined", "bigint", "number"].includes(String(record(value).kind)) && reference(value).kind !== "symbol")
        throw new TypeError("Invalid Intl option primitive.");
    }
    const supportedLocales = String(node.operation).startsWith("Intl.") && String(node.operation).endsWith(".supportedLocalesOf");
    const localeListResult = (node.operation === "Intl.getCanonicalLocales" || supportedLocales) &&
      record(reference(node.state, ["object"]).entries).phase === "result";
    if (localeListResult) validateIntlLocaleListResult();
    function validateIntlLocaleListResult(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid Intl locale list result frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "result"]);
      reference(progress.result, ["array", "guest-array"]);
    }
    const stringLocale = ["String.toLocaleLowerCase", "String.toLocaleUpperCase", "String.localeCompare"].includes(String(node.operation));
    const stringCompare = node.operation === "String.localeCompare";
    const collatorConstructor = node.operation === "Intl.Collator.create";
    const displayNamesConstructor = node.operation === "Intl.DisplayNames.create";
    const durationConstructor = node.operation === "Intl.DurationFormat.create";
    const durationLocale = node.operation === "Temporal.Duration.toLocaleString";
    const durationMethod = node.operation === "Intl.DurationFormat.format" || node.operation === "Intl.DurationFormat.formatToParts";
    const numberConstructor = node.operation === "Intl.NumberFormat.create";
    const pluralConstructor = node.operation === "Intl.PluralRules.create";
    const relativeConstructor = node.operation === "Intl.RelativeTimeFormat.create";
    const listConstructor = node.operation === "Intl.ListFormat.create";
    const segmenterConstructor = node.operation === "Intl.Segmenter.create";
    const intlConstructor = durationConstructor || node.operation === "Intl.DateTimeFormat.create" || collatorConstructor || displayNamesConstructor || numberConstructor || pluralConstructor || listConstructor || relativeConstructor || segmenterConstructor;
    const temporalLocale = ["Temporal.PlainTime.toLocaleString", "Temporal.PlainDate.toLocaleString", "Temporal.PlainDateTime.toLocaleString", "Temporal.PlainMonthDay.toLocaleString", "Temporal.PlainYearMonth.toLocaleString", "Temporal.ZonedDateTime.toLocaleString"].includes(String(node.operation));
    const dateLocale = temporalLocale || ["Date.toLocaleString", "Date.toLocaleDateString", "Date.toLocaleTimeString", "Temporal.Instant.toLocaleString"].includes(String(node.operation));
    const numericLocale = node.operation === "Number.toLocaleString" || node.operation === "BigInt.toLocaleString";
    validateIntlLocales();
    function validateIntlLocales(): void {
      if (node.operation === "Intl.getCanonicalLocales" && !localeListResult || (durationLocale || dateLocale || numericLocale || intlConstructor || supportedLocales || stringLocale) && record(reference(node.state, ["object"]).entries).phase === "locales") {
        if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Intl locales frame.");
        const saved = record(reference(node.state, ["object"]).entries);
        const progress = durationLocale || dateLocale || numericLocale || intlConstructor || supportedLocales || stringLocale ? record(reference(saved.locales, ["object"]).entries) : saved, phase = String(progress.phase);
        fields(progress, ["phase", "locales", "length", "index", "cursor"], ["list", "current", "tag", "canonical", "found", "property", "conversion"]);
        const locales = array(reference(progress.locales, ["array"]).items);
        const length = integer(progress.length), index = integer(progress.index), cursor = integer(progress.cursor);
        if (!["length-step", "length-get", "length-convert", "step", "has", "value-step", "value", "convert", "tag-string", "tag", "scan"].includes(phase) ||
            index > length || locales.some(value => typeof value !== "string") || locales.length > index)
          throw new TypeError("Invalid Intl locales position.");
        reference(progress.list, objectKinds);
        if (phase.startsWith("length-") && (length !== 0 || index !== 0 || locales.length !== 0)) throw new TypeError("Unexpected Intl locales length.");
        if (!phase.startsWith("length-") && index >= length) throw new TypeError("Completed Intl locales frame.");
        if (phase === "tag" ? typeof progress.tag !== "string" || cursor > progress.tag.length : progress.tag !== undefined)
          throw new TypeError("Invalid Intl locale tag.");
        if (phase === "scan" ? typeof progress.canonical !== "string" || typeof progress.found !== "boolean" || cursor > locales.length
          : progress.canonical !== undefined || progress.found !== undefined) throw new TypeError("Invalid Intl locale comparison.");
        if (phase !== "tag" && phase !== "scan" && cursor !== 0) throw new TypeError("Unexpected Intl locales cursor.");
        if (phase !== "length-convert" && phase !== "convert" && phase !== "tag-string" && progress.current !== undefined) throw new TypeError("Unexpected Intl locale value.");
        if (phase === "tag-string" && (!Object.hasOwn(progress, "current") || progress.current !== null && typeof progress.current === "object" &&
            !["undefined", "bigint", "number"].includes(String(record(progress.current).kind)) && reference(progress.current).kind !== "symbol"))
          throw new TypeError("Invalid Intl locale primitive.");
        if (["length-get", "has", "value"].includes(phase) && progress.property === undefined) throw new TypeError("Missing Intl locales property.");
        if ((phase === "length-convert" || phase === "convert") && progress.conversion === undefined) throw new TypeError("Missing Intl locales conversion.");
        if (progress.property !== undefined) {
          if (!["length-get", "has", "value"].includes(phase)) throw new TypeError("Unexpected Intl locales property.");
          reference(progress.property, ["object"]);
        }
        if (progress.conversion !== undefined) {
          if (phase !== "length-convert" && phase !== "convert") throw new TypeError("Unexpected Intl locales conversion.");
          const conversion = record(reference(progress.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
              conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid Intl locales conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
          if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid Intl locales conversion entry.");
        }
        if (!["length-get", "length-convert", "has", "value", "convert"].includes(phase) && node.call !== undefined)
          throw new TypeError("Unexpected Intl locales child call.");
      }
    }
    if (supportedLocales && !localeListResult) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid supported locales frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "locales"], ["source", "current", "property", "option"]);
      if (!["locales", "step", "get", "convert"].includes(phase)) throw new TypeError("Invalid supported locales phase.");
      const locales = record(reference(progress.locales, ["object"]).entries);
      if (array(reference(locales.locales, ["array"]).items).some(value => typeof value !== "string")) throw new TypeError("Invalid supported locales list.");
      if (phase === "locales") {
        if (progress.source !== undefined) throw new TypeError("Unexpected supported locales options.");
      } else reference(progress.source, objectKinds);
      if (phase === "get") reference(progress.property, ["object"]);
      else if (progress.property !== undefined) throw new TypeError("Unexpected supported locales property.");
      if (phase === "convert") {
        if (!Object.hasOwn(progress, "current") || absent(progress.current)) throw new TypeError("Missing locale matcher value.");
        const option = record(reference(progress.option, ["object"]).entries), cursor = integer(option.cursor);
        fields(option, ["cursor"], ["text", "conversion", "primitive"]);
        validateIntlOptionPrimitive(option);
        if (option.text === undefined) {
          if (cursor !== 0) throw new TypeError("Invalid locale matcher cursor.");
          if (!Object.hasOwn(option, "primitive")) {
            const conversion = record(reference(option.conversion, ["object"]).entries);
            fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
            if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
                conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid locale matcher conversion.");
            if (conversion.property !== undefined) reference(conversion.property, ["object"]);
            if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid locale matcher conversion entry.");
          }
        } else if (typeof option.text !== "string" || cursor > option.text.length || option.conversion !== undefined || node.call !== undefined)
          throw new TypeError("Invalid locale matcher text.");
      } else if (progress.current !== undefined || progress.option !== undefined || phase === "step" && node.call !== undefined)
        throw new TypeError("Unexpected locale matcher state.");
    }
    validateNumericLocaleResult();
    function validateNumericLocaleResult(): void {
      if (!numericLocale) return;
      const progress = record(reference(node.state, ["object"]).entries);
      if (progress.phase !== "result") return;
      fields(progress, ["phase", "index", "result"]);
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined || node.call !== undefined ||
          progress.index !== 0 || typeof progress.result !== "string") throw new TypeError("Invalid numeric locale result.");
    }
    if (numericLocale && record(reference(node.state, ["object"]).entries).phase !== "result" || (numberConstructor || pluralConstructor) && record(reference(node.state, ["object"]).entries).phase === "options") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid numeric locale frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      if (numericLocale) {
        const index = integer(progress.index);
        fields(progress, ["phase", "index", "locales"], ["options"]);
        if (!["locales", "options", "format"].includes(String(progress.phase)) || progress.phase !== "format" && index !== 0)
          throw new TypeError("Invalid numeric locale phase.");
      }
      reference(progress.locales, ["object"]);
      if (progress.phase === "locales") {
        if (progress.options !== undefined) throw new TypeError("Unexpected numeric locale options.");
      } else {
        const options = record(reference(progress.options, ["object"]).entries), position = integer(options.index);
        fields(options, ["phase", "index", "options"], ["input", "current", "property", "option", "digits"]);
        if (!(pluralConstructor ? ["step", "get", "convert", "digits"] : ["init", "step", "get", "convert", "digits", "validate"]).includes(String(options.phase)) || position > (pluralConstructor ? 4 : 12) ||
            ["digits", "validate"].includes(String(options.phase)) && position !== (pluralConstructor ? 4 : 9) || progress.phase === "format" && position !== 12)
          throw new TypeError("Invalid numeric option position.");
        reference(options.options, ["object"]);
        if (options.phase !== "init") reference(options.input, objectKinds);
        if (options.property !== undefined) reference(options.property, ["object"]);
        const optionState = (value: unknown) => {
          const saved = record(reference(value, ["object"]).entries);
          fields(saved, ["cursor"], ["text", "conversion", "primitive"]);
          validateIntlOptionPrimitive(saved);
          const cursor = integer(saved.cursor);
          if (saved.text === undefined ? cursor !== 0 : typeof saved.text !== "string" || cursor > saved.text.length)
            throw new TypeError("Invalid numeric option cursor.");
          if (saved.conversion !== undefined) reference(saved.conversion, ["object"]);
        };
        if (options.option !== undefined) optionState(options.option);
        if (options.digits !== undefined) {
          if (options.phase !== "digits") throw new TypeError("Unexpected numeric digit options.");
          const digits = record(reference(options.digits, ["object"]).entries), position = integer(digits.index);
          fields(digits, ["phase", "index", "options", "digits"], ["current", "property", "conversion", "option", "minimum", "maximum"]);
          if (!["step", "get", "convert"].includes(String(digits.phase)) || position > 13 || position >= 9 && digits.phase !== "step")
            throw new TypeError("Invalid numeric digit position.");
          reference(digits.options, ["object"]); reference(digits.digits, ["object"]);
          for (const key of ["property", "conversion"]) if (digits[key] !== undefined) reference(digits[key], ["object"]);
          if (digits.option !== undefined) optionState(digits.option);
          for (const key of ["minimum", "maximum"]) if (digits[key] !== undefined && !absent(digits[key]) && integer(digits[key]) > 100)
            throw new TypeError("Invalid numeric fraction digits.");
        }
      }
    }
    if (dateLocale || intlConstructor || stringCompare && record(reference(node.state, ["object"]).entries).phase === "options") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Date locale frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      if (intlConstructor) {
        fields(progress, ["phase"], ["prototype", "property", "locales", "options", "result", "lookup"]);
        if (!["prototype", "locales", "options", "install"].includes(phase)) throw new TypeError("Invalid DateTimeFormat construction phase.");
        if (phase === "prototype") {
          reference(progress.property, ["object"]);
          if (progress.prototype !== undefined || progress.locales !== undefined) throw new TypeError("Unexpected DateTimeFormat prototype.");
        } else {
          reference(progress.prototype, objectKinds);
          if (progress.property !== undefined) throw new TypeError("Unexpected DateTimeFormat property lookup.");
        }
        if (phase === "install") {
          reference(progress.result, [durationConstructor ? "guest-durationformat" : segmenterConstructor ? "guest-segmenter" : relativeConstructor ? "guest-relativetimeformat" : listConstructor ? "guest-listformat" : pluralConstructor ? "guest-pluralrules" : numberConstructor ? "guest-numberformat" : displayNamesConstructor ? "guest-displaynames" : collatorConstructor ? "guest-collator" : "guest-datetimeformat"]);
          const lookup = record(reference(progress.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
          if (progress.locales !== undefined || node.call !== undefined) throw new TypeError("Unexpected DateTimeFormat installation state.");
        } else if (progress.result !== undefined || progress.lookup !== undefined) throw new TypeError("Unexpected DateTimeFormat result.");
      } else if (!stringCompare) {
        fields(progress, temporalLocale ? ["phase"] : ["phase", "time"], ["locales", "options", "result"]);
        if (!["step", "locales", "options", "result"].includes(phase) || temporalLocale && phase === "step" ||
            !temporalLocale && !(typeof progress.time === "number" && Number.isInteger(progress.time) && Math.abs(progress.time) <= 8.64e15 ||
              node.operation !== "Temporal.Instant.toLocaleString" && typeof progress.time === "object" && progress.time !== null && record(progress.time).kind === "number" && record(progress.time).value === "NaN"))
          throw new TypeError("Invalid Date locale progress.");
        if (phase === "result" ? typeof progress.result !== "string" || progress.locales !== undefined || node.call !== undefined : progress.result !== undefined)
          throw new TypeError("Invalid Date locale result.");
        if (phase === "result" && !temporalLocale && typeof progress.time !== "number" && progress.result !== "Invalid Date")
          throw new TypeError("Invalid Date locale text.");
        if (phase === "step" && (progress.locales !== undefined || node.call !== undefined)) throw new TypeError("Unexpected Date locale state.");
      }
      if (phase === "locales" || phase === "options") {
        const locales = record(reference(progress.locales, ["object"]).entries);
        if (array(reference(locales.locales, ["array"]).items).some(value => typeof value !== "string"))
          throw new TypeError("Invalid Date locale list.");
      }
      if (phase !== "options") {
        if (progress.options !== undefined) throw new TypeError("Unexpected Date locale options.");
      } else if (!numberConstructor && !pluralConstructor && !durationConstructor) {
        const options = record(reference(progress.options, ["object"]).entries), index = integer(options.index);
        const optionTypes = segmenterConstructor ? segmenterOptions : relativeConstructor ? relativeTimeFormatOptions : listConstructor ? listFormatOptions : displayNamesConstructor ? displayNamesOptions : (collatorConstructor || stringCompare) ? collatorOptions : dateTimeOptions;
        fields(options, ["phase", "index", "options", "input"], ["current", "property", "conversion", "option"]);
        if (!["step", "get", "convert"].includes(String(options.phase)) || index >= optionTypes.length)
          throw new TypeError("Invalid Date locale option position.");
        reference(options.input, objectKinds);
        const completed = record(reference(options.options, ["object"]).entries);
        const keys = optionTypes.slice(0, index).map(([key]) => key);
        if (Object.entries(completed).some(([key, value]) => !keys.includes(key) ||
            !(typeof value === "string" || typeof value === "boolean" || typeof value === "number")))
          throw new TypeError("Invalid Date locale completed options.");
        if (options.phase === "get") reference(options.property, ["object"]);
        else if (options.property !== undefined) throw new TypeError("Unexpected Date locale property.");
        const conversion = (value: unknown) => {
          const saved = record(reference(value, ["object"]).entries);
          fields(saved, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(saved.phase)) || integer(saved.index) > 1)
            throw new TypeError("Invalid Date locale conversion.");
          if (saved.property !== undefined) reference(saved.property, ["object"]);
          if (saved.visited !== undefined && saved.visited !== true) throw new TypeError("Invalid Date locale conversion entry.");
        };
        if (options.phase === "convert") {
          const type = optionTypes[index][1];
          if (!Object.hasOwn(options, "current") || absent(options.current) || type === "boolean") throw new TypeError("Missing Date locale option.");
          if (type === "number") {
            conversion(options.conversion);
            if (options.option !== undefined) throw new TypeError("Unexpected Date locale string.");
          } else {
            if (options.conversion !== undefined) throw new TypeError("Unexpected Date locale number.");
            const option = record(reference(options.option, ["object"]).entries), cursor = integer(option.cursor);
            fields(option, ["cursor"], ["text", "conversion", "primitive"]);
            validateIntlOptionPrimitive(option);
            if (option.text === undefined) {
              if (cursor !== 0) throw new TypeError("Invalid Date locale string cursor.");
              if (!Object.hasOwn(option, "primitive")) conversion(option.conversion);
            } else if (typeof option.text !== "string" || cursor > option.text.length || option.conversion !== undefined || node.call !== undefined)
              throw new TypeError("Invalid Date locale string progress.");
          }
        } else if (options.current !== undefined || options.conversion !== undefined || options.option !== undefined || options.phase === "step" && node.call !== undefined)
          throw new TypeError("Unexpected Date locale option state.");
      }
    }
    validateInstantComparison();
    function validateInstantComparison(): void {
      const difference=node.operation==="Temporal.Instant.until" || node.operation==="Temporal.Instant.since";
      if(node.operation!=="Temporal.Instant.compare" && node.operation!=="Temporal.Instant.equals" && !difference)return;
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid Instant comparison frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      const progress=resolve(node.state);
      if(!difference)fields(progress,["phase","input"],node.operation==="Temporal.Instant.compare"?["first"]:[]);
      const epoch=(value:unknown)=>{
        const saved=record(value);fields(saved,["kind","value"]);
        if(saved.kind!=="bigint")throw new TypeError("Invalid Instant comparison epoch.");
        validateBigIntData(saved.value);createSandboxTemporalInstant(BigInt(saved.value));
      };
      if(difference){if(!["input","options","install"].includes(String(progress.phase)))throw new TypeError("Invalid Instant difference phase.");}
      else if(progress.phase==="second"){if(node.operation==="Temporal.Instant.compare")epoch(progress.first);}
      else if(progress.phase!=="first" || node.operation!=="Temporal.Instant.compare" || progress.first!==undefined)
        throw new TypeError("Invalid Instant comparison phase.");
      const input=resolve(progress.input),phase=String(input.phase),index=integer(input.index);
      fields(input,["phase","index"],["current","epoch","conversion"]);
      if(!["value","cost","done"].includes(phase))throw new TypeError("Invalid Instant comparison input phase.");
      if(phase==="cost") {
        if(typeof input.current!=="string" || index>input.current.length)throw new TypeError("Invalid Instant comparison cursor.");
      } else if(input.current!==undefined || index!==0)throw new TypeError("Unexpected Instant comparison string.");
      if(phase==="done")epoch(input.epoch);
      else if(input.epoch!==undefined)throw new TypeError("Unexpected Instant comparison result.");
      if(input.conversion!==undefined) {
        if(phase!=="value")throw new TypeError("Unexpected Instant comparison conversion.");
        const conversion=resolve(input.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
        if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
            conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
            conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Instant comparison conversion.");
        if(conversion.property!==undefined)reference(conversion.property,["object"]);
      }
      if(difference && progress.phase!=="input" && phase!=="done")throw new TypeError("Incomplete Instant difference input.");
      if(node.call!==undefined && (!difference || progress.phase==="input") && (phase!=="value" || input.conversion===undefined))throw new TypeError("Unexpected Instant comparison child call.");
    }
    if(["Temporal.Instant.until", "Temporal.Instant.since", "Temporal.PlainTime.until", "Temporal.PlainTime.since", "Temporal.PlainDate.until", "Temporal.PlainDate.since", "Temporal.PlainYearMonth.until", "Temporal.PlainYearMonth.since", "Temporal.PlainDateTime.until", "Temporal.PlainDateTime.since", "Temporal.ZonedDateTime.until", "Temporal.ZonedDateTime.since"].includes(String(node.operation)))validateTemporalDifference();
    function validateTemporalDifference():void {
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries),progress=resolve(node.state);
      fields(progress,["phase","input","index","normalized"],["field","result","lookup"]);
      if(!["input","options","install"].includes(String(progress.phase)))throw new TypeError("Invalid Temporal difference phase.");
      const keys=["largestUnit","roundingIncrement","roundingMode","smallestUnit"],index=integer(progress.index),normalized=resolve(progress.normalized);
      if(index>keys.length)throw new TypeError("Invalid Temporal difference option position.");
      fields(normalized,[],keys.slice(0,index));
      for(const [key,value] of Object.entries(normalized)) {
        if(key==="roundingIncrement" ? typeof value!=="number" || !Number.isInteger(value) || value<1 || value>1000000000
          :key==="roundingMode" ? !["ceil","floor","expand","trunc","halfCeil","halfFloor","halfExpand","halfTrunc","halfEven"].includes(String(value))
          :!["year","month","week","day","hour","minute","second","millisecond","microsecond","nanosecond","auto"].includes(String(value)))throw new TypeError("Invalid Temporal difference option.");
      }
      if(progress.phase==="input" && (index!==0 || progress.field!==undefined))throw new TypeError("Premature Temporal difference options.");
      if(progress.phase==="install") {
        if(index!==keys.length || progress.field!==undefined || node.call!==undefined)throw new TypeError("Incomplete Temporal difference options.");
        reference(progress.result,["guest-temporal-duration"]);
        if(progress.lookup!==undefined) {
          const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
          if(lookup.value!==undefined)reference(lookup.value,objectKinds);
          if(lookup.depth!==undefined)integer(lookup.depth);
        }
      } else if(progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected Temporal difference result.");
      if(node.call!==undefined && progress.phase==="options" && progress.field===undefined)throw new TypeError("Missing Temporal difference field.");
      if(progress.field!==undefined) {
        if(progress.phase!=="options" || index>=keys.length)throw new TypeError("Unexpected Temporal difference field.");
        const field=resolve(progress.field),phase=String(field.phase);
        fields(field,["phase","cursor"],["current","property","conversion"]);
        if(!["get","convert","string","done"].includes(phase) || field.cursor!==0 || phase==="string" && index===1 ||
          node.call!==undefined && (phase==="string" || phase==="done"))throw new TypeError("Invalid Temporal difference field phase.");
        if(phase!=="get" && !Object.hasOwn(field,"current"))throw new TypeError("Missing Temporal difference value.");
        if(phase==="string" && field.current!==null && typeof field.current==="object" && !["undefined","bigint","number"].includes(String(record(field.current).kind)))throw new TypeError("Invalid Temporal difference primitive.");
        if(phase==="done" && !absent(field.current) && (index===1 ? typeof field.current!=="number" || !Number.isInteger(field.current) : typeof field.current!=="string"))throw new TypeError("Invalid completed Temporal difference value.");
        if(field.property!==undefined) {
          if(phase!=="get")throw new TypeError("Unexpected Temporal difference lookup.");
          reference(field.property,["object"]);
        }
        if(field.conversion!==undefined) {
          if(phase!=="convert")throw new TypeError("Unexpected Temporal difference conversion.");
          const conversion=resolve(field.conversion);
          fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
            conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
            conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Temporal difference conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
        if(node.call!==undefined && (phase==="get" ? field.property===undefined : field.conversion===undefined))throw new TypeError("Missing Temporal difference child operation.");
      }
    }
    validateEpochConstructor();
    function validateEpochConstructor(): void {
      if (node.operation !== "Temporal.Instant.create" && node.operation !== "Temporal.ZonedDateTime.create") return;
      const zoned = node.operation === "Temporal.ZonedDateTime.create";
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid epoch constructor frame.");
      const resolve = (value: unknown) => record(reference(value, ["object"]).entries);
      const progress = resolve(node.state), phase = String(progress.phase), index = integer(progress.index);
      fields(progress, ["phase", "index"], ["value", "conversion", "result", "prototype", "property", "lookup", ...(zoned ? ["timeZone"] : [])]);
      if (!["value", "cost", ...(zoned ? ["time-zone", "calendar"] : []), "prototype", "install"].includes(phase))
        throw new TypeError("Invalid epoch constructor phase.");
      if (phase === "value") {
        if (index !== 0 || progress.value !== undefined) throw new TypeError("Unexpected epoch constructor value.");
        if (progress.conversion !== undefined) {
          const conversion = resolve(progress.conversion);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
              conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
              conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid epoch primitive conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
      } else {
        if (progress.conversion !== undefined) throw new TypeError("Unexpected epoch primitive conversion.");
        if (phase === "cost") {
          if (!(typeof progress.value === "string" || typeof progress.value === "boolean") ||
              index > (typeof progress.value === "string" ? progress.value.length : 256)) throw new TypeError("Invalid epoch conversion cursor.");
        } else {
          const value = record(progress.value);
          fields(value, ["kind", "value"]);
          if (value.kind !== "bigint") throw new TypeError("Invalid epoch constructor value.");
          validateBigIntData(value.value);
          createSandboxTemporalInstant(BigInt(value.value));
        }
      }
      if (zoned && ["calendar", "prototype", "install"].includes(phase)) {
        if (typeof progress.timeZone !== "string") throw new TypeError("Missing epoch constructor time zone.");
        const zone = temporalZonedDateTimeFields(createSandboxTemporalZonedDateTime({epochNanoseconds: 0n, timeZone: progress.timeZone, calendar: "iso8601"})).timeZone;
        if (zone !== progress.timeZone) throw new TypeError("Noncanonical epoch constructor time zone.");
      } else if (progress.timeZone !== undefined) throw new TypeError("Unexpected epoch constructor time zone.");
      if (phase === "prototype" || phase === "install") {
        if (index !== 0) throw new TypeError("Unexpected completed epoch constructor cursor.");
        reference(progress.result, [zoned ? "guest-temporal-zoned-date-time" : "guest-temporal-instant"]);
        if (phase === "prototype") {
          if (progress.prototype !== undefined || progress.lookup !== undefined) throw new TypeError("Unexpected epoch constructor prototype.");
          if (progress.property !== undefined) reference(progress.property, ["object"]);
        } else {
          reference(progress.prototype, objectKinds);
          if (progress.property !== undefined) throw new TypeError("Unexpected epoch constructor lookup.");
          if (progress.lookup !== undefined) {
            const lookup = resolve(progress.lookup); fields(lookup, [], ["value", "depth"]);
            if (lookup.value !== undefined) reference(lookup.value, objectKinds);
            if (lookup.depth !== undefined) integer(lookup.depth);
          }
        }
      } else if (progress.result !== undefined || progress.prototype !== undefined || progress.property !== undefined || progress.lookup !== undefined)
        throw new TypeError("Unexpected epoch constructor result.");
      if (node.call !== undefined && !(phase === "value" && progress.conversion !== undefined || phase === "prototype" && progress.property !== undefined))
        throw new TypeError("Unexpected epoch constructor child call.");
    }
    validateInstantFactory();
    function validateInstantFactory(): void {
      if(!["Temporal.Instant.from","Temporal.Instant.fromEpochMilliseconds","Temporal.Instant.fromEpochNanoseconds"].includes(String(node.operation)))return;
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid Instant factory frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      const progress=resolve(node.state),phase=String(progress.phase),index=integer(progress.index);
      fields(progress,["phase","index"],["value","conversion","result","lookup"]);
      if(!["value","cost","install"].includes(phase))throw new TypeError("Invalid Instant factory phase.");
      if(phase==="value") {
        if(node.call!==undefined && progress.conversion===undefined)throw new TypeError("Unexpected Instant factory child call.");
        if(index!==0 || progress.value!==undefined)throw new TypeError("Unexpected Instant factory value.");
        if(progress.conversion!==undefined) {
          const conversion=resolve(progress.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
              conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
              conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Instant factory conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
      } else if(progress.conversion!==undefined || node.call!==undefined)throw new TypeError("Unexpected Instant factory conversion.");
      if(phase==="cost") {
        if(node.operation==="Temporal.Instant.from") {
          if(typeof progress.value!=="string" || index>progress.value.length)throw new TypeError("Invalid Instant string cursor.");
        } else if(node.operation==="Temporal.Instant.fromEpochNanoseconds") {
          if(!(typeof progress.value==="string" || typeof progress.value==="boolean") || index>(typeof progress.value==="string"?progress.value.length:256))
            throw new TypeError("Invalid Instant epoch cursor.");
        } else throw new TypeError("Unexpected Instant millisecond checkpoint.");
      }
      if(phase==="install") {
        reference(progress.result,["guest-temporal-instant"]);
        if(progress.value!==undefined || index!==0)throw new TypeError("Unexpected Instant factory input.");
        if(progress.lookup!==undefined) {
          const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
          if(lookup.value!==undefined)reference(lookup.value,objectKinds);
          if(lookup.depth!==undefined)integer(lookup.depth);
        }
      } else if(progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected Instant factory result.");
    }
    validateDateConstructor();
    function validateDateConstructor(): void {
      if(node.operation!=="Temporal.PlainDate.create" && node.operation!=="Temporal.PlainDateTime.create")return;
      const dateTime=node.operation==="Temporal.PlainDateTime.create";
      const names=dateTime?temporalPlainDateTimeNumericFields:temporalPlainDateNumericFields;
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid Temporal date constructor frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      const progress=resolve(node.state),phase=String(progress.phase),index=integer(progress.index),cursor=integer(progress.cursor);
      fields(progress,["phase","index","cursor","fields"],["calendar","conversion","result","prototype","property","lookup"]);
      if(!["fields","calendar","prototype","install"].includes(phase) || (phase==="fields"?index>=names.length:index!==names.length))
        throw new TypeError("Invalid Temporal date constructor position.");
      const values=resolve(progress.fields);fields(values,names.slice(0,index));
      if(Object.values(values).some(value=>typeof value!=="number" || !Number.isInteger(value) || Object.is(value,-0)))
        throw new TypeError("Invalid Temporal date constructor fields.");
      if(phase==="fields") {
        if(cursor!==0 || progress.calendar!==undefined || progress.result!==undefined || progress.prototype!==undefined || progress.property!==undefined || progress.lookup!==undefined)
          throw new TypeError("Unexpected Temporal date constructor result.");
        if(node.call!==undefined && progress.conversion===undefined)throw new TypeError("Missing Temporal date argument conversion.");
        if(progress.conversion!==undefined) {
          const conversion=resolve(progress.conversion);
          fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
              conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
              conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Temporal date constructor conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
      } else {
        if(typeof progress.calendar!=="string" || cursor>progress.calendar.length || phase!=="calendar" && cursor!==progress.calendar.length || progress.conversion!==undefined)
          throw new TypeError("Invalid Temporal date calendar position.");
        if(phase==="calendar") {
          if(progress.result!==undefined || progress.prototype!==undefined || progress.property!==undefined || progress.lookup!==undefined || node.call!==undefined)
            throw new TypeError("Unexpected Temporal date calendar operation.");
          return;
        }
        reference(progress.result,[dateTime?"guest-temporal-plain-date-time":"guest-temporal-plain-date"]);
        if(dateTime)createSandboxTemporalPlainDateTime({...values,calendar:progress.calendar} as TemporalPlainDateTimeFields);
        else createSandboxTemporalPlainDate({...values,calendar:progress.calendar} as TemporalPlainDateFields);
        if(phase==="prototype") {
          if(progress.prototype!==undefined || progress.lookup!==undefined || node.call!==undefined && progress.property===undefined)
            throw new TypeError("Invalid Temporal date prototype lookup.");
          if(progress.property!==undefined)reference(progress.property,["object"]);
        } else {
          reference(progress.prototype,objectKinds);
          if(progress.property!==undefined || node.call!==undefined)throw new TypeError("Unexpected Temporal date constructor lookup.");
          if(progress.lookup!==undefined) {
            const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
            if(lookup.value!==undefined)reference(lookup.value,objectKinds);
            if(lookup.depth!==undefined)integer(lookup.depth);
          }
        }
      }
    }
    validateDurationFrame();
    function validateDurationFrame(): void {
      if (!durationConstructor && !durationLocale && !durationMethod) return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Duration formatting frame.");
      const resolve = (value: unknown) => record(reference(value,["object"]).entries);
      const progress=resolve(node.state), phase=String(progress.phase);
      const conversion=(value: unknown) => {
        const saved=resolve(value);
        fields(saved,["phase","index","hook"],["fallback","property","visited"]);
        if (!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(saved.phase)) || integer(saved.index)>1 ||
            saved.fallback!==undefined && !absent(saved.fallback) && saved.fallback!=="string" && saved.fallback!=="value" ||
            saved.visited!==undefined && saved.visited!==true) throw new TypeError("Invalid Duration conversion.");
        if(saved.property!==undefined)reference(saved.property,["object"]);
      };
      if (!durationConstructor) {
        fields(progress,["phase","index"],durationLocale?["locales","options","settings","result"]:["input","record","result"]);
        if (!(durationLocale?["locales","options","format","result"]:["record","format","result"]).includes(phase) ||
            (phase==="format"?integer(progress.index)>100:progress.index!==0)) throw new TypeError("Invalid Duration formatting position.");
        if (phase==="format" || phase==="result") {
          if (node.call!==undefined || progress.locales!==undefined || progress.options!==undefined || progress.input!==undefined)
            throw new TypeError("Unexpected Duration formatting input.");
          if(durationLocale)validateDurationSettings(resolve(progress.settings),resolve);
          else {
            const values=resolve(progress.record);fields(values,[...temporalDurationFieldNames]);
            createSandboxTemporalDuration(values as TemporalDurationFields);
          }
        } else if(progress.settings!==undefined || progress.record!==undefined) throw new TypeError("Unexpected Duration formatting values.");
        if (phase==="result") {
          if(node.operation==="Intl.DurationFormat.formatToParts")reference(progress.result,["array","guest-array"]);
          else if(typeof progress.result!=="string")throw new TypeError("Invalid Duration formatting result.");
        } else if(progress.result!==undefined)throw new TypeError("Unexpected Duration formatting result.");
        if (durationLocale && phase==="locales" && progress.options!==undefined)throw new TypeError("Unexpected Duration options.");
      }
      if (phase==="record") {
        const input=resolve(progress.input);fields(input,["phase","index","fields"],["source","current","property","conversion"]);
        if(input.phase==="string") {
          if(typeof input.source!=="string" || integer(input.index)>input.source.length || node.call!==undefined ||
              input.current!==undefined || input.property!==undefined || input.conversion!==undefined)
            throw new TypeError("Invalid Duration string position.");
          fields(resolve(input.fields),[]);
          return;
        }
        if(input.source!==undefined)throw new TypeError("Unexpected Duration string input.");
        const keys=["days","hours","microseconds","milliseconds","minutes","months","nanoseconds","seconds","weeks","years"];
        const index=integer(input.index);
        if(!["step","get","convert"].includes(String(input.phase)) || index>=keys.length)throw new TypeError("Invalid Duration record position.");
        const values=resolve(input.fields);fields(values,[],keys.slice(0,index));
        if(Object.values(values).some(value=>typeof value!=="number" || !Number.isInteger(value)))throw new TypeError("Invalid Duration record field.");
        if(input.phase==="get")reference(input.property,["object"]);
        else if(input.property!==undefined)throw new TypeError("Unexpected Duration record lookup.");
        if(input.phase==="convert"?!Object.hasOwn(input,"current"):Object.hasOwn(input,"current") || input.conversion!==undefined)throw new TypeError("Invalid Duration record conversion.");
        if(input.phase==="step" && node.call!==undefined)throw new TypeError("Unexpected Duration record call.");
        if(input.property!==undefined){
          if(Object.hasOwn(input,"current") || input.conversion!==undefined)throw new TypeError("Invalid Duration record lookup.");
          reference(input.property,["object"]);
        }
        if(input.conversion!==undefined){
          if(!Object.hasOwn(input,"current") || absent(input.current))throw new TypeError("Missing Duration record value.");
          conversion(input.conversion);
        }
      }
      if (phase!=="options") return;
      const options=resolve(progress.options), index=integer(options.index);
      fields(options,["phase","index","input","converted","units","previous"],
        ["locale","style","unitStyle","defaultDisplay","fractionalDigits","current","property","option","conversion"]);
      if(!["step","get","convert"].includes(String(options.phase)) || index>=durationOptionKeys.length || options.fractionalDigits!==undefined)
        throw new TypeError("Invalid Duration option position.");
      reference(options.input,objectKinds);
      const converted=resolve(options.converted);fields(converted,[],["localeMatcher","numberingSystem"].slice(0,Math.min(index,2)));
      if(converted.localeMatcher!==undefined && !["lookup","best fit"].includes(String(converted.localeMatcher)) ||
          converted.numberingSystem!==undefined && typeof converted.numberingSystem!=="string")throw new TypeError("Invalid converted Duration locale.");
      if(index>=2){
        const locale=resolve(options.locale);fields(locale,["locale","numberingSystem","separator"]);
        if(typeof locale.locale!=="string" || typeof locale.numberingSystem!=="string")throw new TypeError("Invalid Duration locale.");
        const expected=resolveDurationLocale([locale.locale],{numberingSystem:locale.numberingSystem});
        if(expected.locale!==locale.locale || expected.numberingSystem!==locale.numberingSystem || expected.separator!==locale.separator)
          throw new TypeError("Invalid resolved Duration locale.");
      }else if(options.locale!==undefined)throw new TypeError("Unexpected resolved Duration locale.");
      if(index>=3?!["long","short","narrow","digital"].includes(String(options.style)):options.style!==undefined)
        throw new TypeError("Invalid Duration base style.");
      const completed=Math.max(0,Math.floor((index-3)/2)), units=resolve(options.units);
      fields(units,temporalDurationFieldNames.slice(0,completed));
      let previous="";
      for(const name of temporalDurationFieldNames.slice(0,completed)){
        const unit=resolve(units[name]);fields(unit,["style","display"]);
        const clock=["hours","minutes","seconds"].includes(name), subsecond=["milliseconds","microseconds","nanoseconds"].includes(name);
        if(!["long","short","narrow",...(clock?["numeric","2-digit"]:[]),...(subsecond?["fractional"]:[])].includes(String(unit.style)) ||
            !["always","auto"].includes(String(unit.display)) || unit.style==="fractional" && unit.display!=="auto" ||
            previous==="fractional" && unit.style!=="fractional" ||
            ["numeric","2-digit"].includes(previous) && !["numeric","2-digit","fractional"].includes(String(unit.style)) ||
            ["minutes","seconds"].includes(name) && ["numeric","2-digit"].includes(previous) && unit.style!=="2-digit")
          throw new TypeError("Invalid completed Duration unit.");
        if(clock || name==="milliseconds" || name==="microseconds")previous=String(unit.style);
      }
      if(options.previous!==previous)throw new TypeError("Invalid previous Duration unit.");
      if(index>=3 && index<23 && (index-3)%2===1){
        if(!["long","short","narrow","numeric","2-digit","fractional"].includes(String(options.unitStyle)) ||
            !["always","auto"].includes(String(options.defaultDisplay)))throw new TypeError("Invalid pending Duration unit.");
      }else if(options.unitStyle!==undefined || options.defaultDisplay!==undefined)throw new TypeError("Unexpected pending Duration unit.");
      if(options.phase==="get")reference(options.property,["object"]);
      else if(options.property!==undefined)throw new TypeError("Unexpected Duration property lookup.");
      if(options.phase==="convert"){
        if(!Object.hasOwn(options,"current"))throw new TypeError("Missing Duration option value.");
        if(options.conversion!==undefined){
          if(index!==23 || absent(options.current))throw new TypeError("Unexpected Duration numeric conversion.");
          conversion(options.conversion);
        }
        if(options.option!==undefined){
          if(index===23 || absent(options.current))throw new TypeError("Unexpected Duration string conversion.");
          const option=resolve(options.option), cursor=integer(option.cursor);
          fields(option,["cursor"],["text","conversion","primitive"]);validateIntlOptionPrimitive(option);
          if(option.text===undefined){
            if(cursor!==0)throw new TypeError("Invalid Duration option cursor.");
            if(!Object.hasOwn(option,"primitive"))conversion(option.conversion);
          }else if(typeof option.text!=="string" || cursor>option.text.length || option.conversion!==undefined || node.call!==undefined)
            throw new TypeError("Invalid Duration option string.");
        }
      }else if(options.current!==undefined || options.option!==undefined || options.conversion!==undefined || options.phase==="step" && node.call!==undefined)
        throw new TypeError("Unexpected Duration option conversion.");
    }
    if (node.operation === "Date.create") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Date construction frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase"], phase === "clock" ? ["text"] : ["index", "time", "value", "parts", "prototype", "result", "property", "lookup"]);
      if (!["clock", "time", "parse", "prototype", "install"].includes(phase)) throw new TypeError("Invalid Date construction phase.");
      if (phase === "clock" && Object.hasOwn(progress, "text") && typeof progress.text !== "string")
        throw new TypeError("Invalid Date call output.");
      if (phase !== "clock") {
        const index = integer(progress.index);
        if (phase === "parse" ? typeof progress.value !== "string" || index > progress.value.length : index !== 0 || progress.value !== undefined)
          throw new TypeError("Invalid Date construction parsing cursor.");
        if (phase === "prototype" || phase === "install") {
          if (typeof progress.time !== "number" && record(progress.time).kind !== "number") throw new TypeError("Invalid Date construction time.");
        } else if (progress.time !== undefined) throw new TypeError("Unexpected Date construction time.");
        if (progress.parts !== undefined) {
          if (phase !== "time" || node.conversion === undefined) throw new TypeError("Unexpected Date construction components.");
          const parts = array(reference(progress.parts, ["array"]).items);
          if (parts.length >= 7 || parts.some(value => typeof value !== "number" && record(value).kind !== "number"))
            throw new TypeError("Invalid Date construction components.");
        }
        if (phase === "install") {
          reference(progress.result, ["date", "guest-date"]);
          reference(progress.prototype, objectKinds);
        } else if (progress.result !== undefined || progress.prototype !== undefined) throw new TypeError("Unexpected Date construction result.");
        if (progress.property !== undefined) {
          if (phase !== "prototype") throw new TypeError("Unexpected Date construction property operation.");
          reference(progress.property, ["object"]);
        }
        if (progress.lookup !== undefined) {
          if (phase !== "install") throw new TypeError("Unexpected Date construction prototype walk.");
          const lookup = record(reference(progress.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
      }
      if (phase !== "time" && node.conversion !== undefined || !["time", "prototype"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected Date construction conversion or child call.");
    }
    if (String(node.operation).startsWith("Date.set")) {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Date setter frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "parts"], ["time"]);
      const parts = array(reference(progress.parts, ["array"]).items);
      const length = dateMethods.get(String(node.operation).slice("Date.".length))!.length;
      if (!["step", "convert"].includes(String(progress.phase)) || parts.length > length ||
          parts.some(value => typeof value !== "number" && record(value).kind !== "number"))
        throw new TypeError("Invalid Date setter components.");
      if (progress.phase === "step") {
        if (parts.length !== 0 || progress.time !== undefined || node.call !== undefined || node.conversion !== undefined)
          throw new TypeError("Unexpected Date setter conversion.");
      } else {
        if (parts.length >= length || node.conversion === undefined) throw new TypeError("Invalid active Date setter conversion.");
        const time = progress.time;
        if (typeof time === "number" ? !Number.isInteger(time) || Math.abs(time) > 8.64e15 || Object.is(time, -0)
          : record(time).kind !== "number" || record(time).value !== "NaN") throw new TypeError("Invalid Date setter original time.");
      }
    }
    validatePrototypeWalk();
    function validatePrototypeWalk(): void {
      if (node.operation !== "Object.isPrototypeOf") return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid prototype walk frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "receiver", "current", "depth"], ["property"]);
      if (progress.receiver === null || absent(progress.receiver)) throw new TypeError("Invalid prototype walk receiver.");
      reference(progress.current, objectKinds);
      integer(progress.depth);
      if (progress.phase === "prototype") reference(progress.property, ["object"]);
      else if (progress.phase !== "step" || progress.property !== undefined || node.call !== undefined)
        throw new TypeError("Invalid prototype walk progress.");
    }
    validateLegacyAccessor();
    function validateLegacyAccessor(): void {
      if (!["Object.__defineGetter__", "Object.__defineSetter__", "Object.__lookupGetter__", "Object.__lookupSetter__"].includes(String(node.operation))) return;
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "target", "current", "depth"], ["property"]);
      const target = reference(progress.target, objectKinds);
      reference(progress.current, objectKinds);
      integer(progress.depth);
      const define = node.operation === "Object.__defineGetter__" || node.operation === "Object.__defineSetter__";
      if (!(define ? ["key", "define"] : ["key", "step", "descriptor", "prototype"]).includes(String(progress.phase)) ||
          (progress.phase === "key") !== (node.phase !== "read")) throw new TypeError("Invalid legacy accessor phase.");
      if ((define || progress.phase === "key") && (reference(progress.current) !== target || progress.depth !== 0))
        throw new TypeError("Invalid legacy accessor receiver.");
      if (node.phase === "read" && typeof node.key !== "string") reference(node.key, ["symbol"]);
      if (progress.property !== undefined) {
        if (progress.phase === "key" || progress.phase === "step") throw new TypeError("Unexpected legacy accessor property operation.");
        reference(progress.property, ["object"]);
      }
    }
    if (node.operation === "Object.toLocaleString") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid object locale frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "receiver"], ["method", "property"]);
      if (progress.receiver === null || absent(progress.receiver)) throw new TypeError("Invalid object locale receiver.");
      if (progress.phase === "method") {
        if (progress.method !== undefined) throw new TypeError("Unexpected object locale method.");
        reference(progress.property, ["object"]);
      } else if (progress.phase === "call") {
        if (progress.property !== undefined || node.call === undefined) throw new TypeError("Invalid object locale call.");
        callable(progress.method);
      } else throw new TypeError("Invalid object locale phase.");
    }
    validatePartialDateConstructor();
    function validatePartialDateConstructor(): void {
      if(node.operation!=="Temporal.PlainYearMonth.create" && node.operation!=="Temporal.PlainMonthDay.create")return;
      const yearMonth=node.operation==="Temporal.PlainYearMonth.create";
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid partial date constructor frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      const progress=resolve(node.state),phase=String(progress.phase),index=integer(progress.index),cursor=integer(progress.cursor);
      fields(progress,["phase","index","cursor","fields"],["source","calendar","conversion","result","prototype","property","lookup"]);
      if(!["fields","calendar","calendar-result","reference","prototype","install"].includes(phase) || (phase==="fields"?index>=2:index!==2))
        throw new TypeError("Invalid partial date constructor position.");
      const values=array(reference(progress.fields,["array"]).items);
      if(values.length!==index || values.some(value=>typeof value!=="number" || !Number.isInteger(value) || Object.is(value,-0)))
        throw new TypeError("Invalid partial date constructor fields.");
      if(phase==="fields") {
        if(cursor!==0 || progress.source!==undefined || progress.calendar!==undefined)throw new TypeError("Unexpected partial date calendar.");
      } else {
        if(typeof progress.source!=="string" || cursor>progress.source.length || phase!=="calendar" && cursor!==progress.source.length)
          throw new TypeError("Invalid partial date calendar position.");
        if(phase==="calendar") {
          if(progress.calendar!==undefined)throw new TypeError("Unexpected partial date calendar result.");
        } else {
          if(typeof progress.calendar!=="string")throw new TypeError("Missing partial date calendar result.");
          const canonical=yearMonth?temporalPlainYearMonthFields(createSandboxTemporalPlainYearMonth({isoYear:2000,isoMonth:1,isoDay:1,calendar:progress.calendar})).calendar
            :temporalPlainMonthDayFields(createSandboxTemporalPlainMonthDay({isoYear:1972,isoMonth:1,isoDay:1,calendar:progress.calendar})).calendar;
          if(canonical!==progress.calendar)throw new TypeError("Invalid partial date calendar result.");
        }
      }
      if(progress.conversion!==undefined) {
        if(phase!=="fields" && phase!=="reference")throw new TypeError("Unexpected partial date conversion.");
        const conversion=resolve(progress.conversion);
        fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
        if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
            conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
            conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid partial date constructor conversion.");
        if(conversion.property!==undefined)reference(conversion.property,["object"]);
      }
      if(node.call!==undefined && (phase==="fields" || phase==="reference"?progress.conversion===undefined:phase==="prototype"?progress.property===undefined:true))
        throw new TypeError("Invalid partial date constructor child call.");
      if(phase==="prototype" || phase==="install") {
        reference(progress.result,[yearMonth?"guest-temporal-plain-year-month":"guest-temporal-plain-month-day"]);
        if(phase==="prototype") {
          if(progress.prototype!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected partial date prototype.");
          if(progress.property!==undefined)reference(progress.property,["object"]);
        } else {
          reference(progress.prototype,objectKinds);
          if(progress.property!==undefined)throw new TypeError("Unexpected partial date constructor lookup.");
          if(progress.lookup!==undefined) {
            const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
            if(lookup.value!==undefined)reference(lookup.value,objectKinds);
            if(lookup.depth!==undefined)integer(lookup.depth);
          }
        }
      } else if(progress.result!==undefined || progress.prototype!==undefined || progress.property!==undefined || progress.lookup!==undefined)
        throw new TypeError("Unexpected partial date constructor result.");
    }
    validatePlainTimeConstructor();
    function validatePlainTimeConstructor(): void {
      if(node.operation!=="Temporal.PlainTime.create")return;
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid PlainTime constructor frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      const progress=resolve(node.state),phase=String(progress.phase),index=integer(progress.index);
      fields(progress,["phase","index","fields"],["conversion","result","prototype","property","lookup"]);
      if(!["fields","prototype","install"].includes(phase) || (phase==="fields"?index>=temporalPlainTimeFieldNames.length:index!==temporalPlainTimeFieldNames.length))
        throw new TypeError("Invalid PlainTime constructor position.");
      const values=resolve(progress.fields);fields(values,temporalPlainTimeFieldNames.slice(0,index));
      if(Object.values(values).some(value=>typeof value!=="number" || !Number.isInteger(value) || Object.is(value,-0)))
        throw new TypeError("Invalid PlainTime constructor fields.");
      if(phase==="fields") {
        if(progress.result!==undefined || progress.prototype!==undefined || progress.property!==undefined || progress.lookup!==undefined)
          throw new TypeError("Unexpected PlainTime constructor result.");
        if(progress.conversion!==undefined) {
          const conversion=resolve(progress.conversion);
          fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
              conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
              conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid PlainTime constructor conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
      } else {
        reference(progress.result,["guest-temporal-plain-time"]);
        createSandboxTemporalPlainTime(values as TemporalPlainTimeFields);
        if(progress.conversion!==undefined)throw new TypeError("Unexpected PlainTime constructor conversion.");
        if(phase==="prototype") {
          if(progress.prototype!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected PlainTime constructor prototype.");
          if(progress.property!==undefined)reference(progress.property,["object"]);
        } else {
          reference(progress.prototype,objectKinds);
          if(progress.property!==undefined || node.call!==undefined)throw new TypeError("Unexpected PlainTime constructor lookup.");
          if(progress.lookup!==undefined) {
            const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
            if(lookup.value!==undefined)reference(lookup.value,objectKinds);
            if(lookup.depth!==undefined)integer(lookup.depth);
          }
        }
      }
    }
    validateDurationConstructor();
    function validateDurationConstructor(): void {
      if(node.operation!=="Temporal.Duration.create")return;
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid Duration constructor frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      const progress=resolve(node.state),phase=String(progress.phase),index=integer(progress.index);
      fields(progress,["phase","index","fields"],["conversion","result","prototype","property","lookup"]);
      if(!["fields","prototype","install"].includes(phase) || (phase==="fields"?index>=temporalDurationFieldNames.length:index!==temporalDurationFieldNames.length))
        throw new TypeError("Invalid Duration constructor position.");
      const values=resolve(progress.fields);fields(values,temporalDurationFieldNames.slice(0,index));
      if(Object.values(values).some(value=>typeof value!=="number" || !Number.isInteger(value) || Object.is(value,-0)))
        throw new TypeError("Invalid Duration constructor fields.");
      if(phase==="fields") {
        if(progress.result!==undefined || progress.prototype!==undefined || progress.property!==undefined || progress.lookup!==undefined)
          throw new TypeError("Unexpected Duration constructor result.");
        if(progress.conversion!==undefined) {
          const conversion=resolve(progress.conversion);
          fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
              conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
              conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Duration constructor conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
      } else {
        reference(progress.result,["guest-temporal-duration"]);
        createSandboxTemporalDuration(values as TemporalDurationFields);
        if(progress.conversion!==undefined)throw new TypeError("Unexpected Duration constructor conversion.");
        if(phase==="prototype") {
          if(progress.prototype!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected Duration constructor prototype.");
          if(progress.property!==undefined)reference(progress.property,["object"]);
        } else {
          reference(progress.prototype,objectKinds);
          if(progress.property!==undefined || node.call!==undefined)throw new TypeError("Unexpected Duration constructor lookup.");
          if(progress.lookup!==undefined) {
            const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
            if(lookup.value!==undefined)reference(lookup.value,objectKinds);
            if(lookup.depth!==undefined)integer(lookup.depth);
          }
        }
      }
    }
    if (node.operation === "Temporal.PlainDate.withCalendar" || node.operation === "Temporal.PlainDateTime.withCalendar" || node.operation === "Temporal.ZonedDateTime.withCalendar") validateTemporalCalendar();
    function validateTemporalCalendar(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid Temporal calendar frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "cursor"], ["result", "lookup", "identifier"]);
      if (progress.identifier !== undefined && (typeof progress.identifier !== "string" || progress.identifier.length === 0 || progress.cursor === 0))
        throw new TypeError("Invalid saved calendar identifier.");
      integer(progress.cursor);
      if (progress.phase === "install") {
        reference(progress.result, [node.operation === "Temporal.ZonedDateTime.withCalendar" ? "guest-temporal-zoned-date-time" : node.operation === "Temporal.PlainDateTime.withCalendar" ? "guest-temporal-plain-date-time" : "guest-temporal-plain-date"]);
        if (progress.lookup !== undefined) {
          const lookup = record(reference(progress.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
      } else if (progress.phase !== "input" || progress.result !== undefined || progress.lookup !== undefined)
        throw new TypeError("Invalid Temporal calendar position.");
    }
    if(node.operation==="Temporal.Instant.toZonedDateTimeISO" || node.operation==="Temporal.ZonedDateTime.withTimeZone" || node.operation==="Temporal.PlainDateTime.toZonedDateTime")validateZonedConversion();
    function validateZonedConversion():void {
      const dateTime = node.operation === "Temporal.PlainDateTime.toZonedDateTime";
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined || !dateTime && node.call!==undefined)throw new TypeError("Invalid zoned conversion frame.");
      const progress=record(reference(node.state,["object"]).entries),phase=String(progress.phase),index=integer(progress.index);
      fields(progress,["phase","index"],["source","timeZone","result","lookup","field"]);
      if(!(dateTime ? ["input","cost","zone","option","install"] : ["input","cost","zone","create","install"]).includes(phase))throw new TypeError("Invalid zoned conversion phase.");
      if (node.call !== undefined && (phase !== "option" || progress.field === undefined)) throw new TypeError("Missing zoned conversion option.");
      if (progress.field !== undefined) {
        if (!dateTime || phase !== "option") throw new TypeError("Unexpected zoned conversion option.");
        const field = record(reference(progress.field, ["object"]).entries);
        fields(field, ["phase", "cursor"], ["current", "property", "conversion"]);
        if (!["get", "convert", "string", "done"].includes(String(field.phase)) || field.cursor !== 0 ||
            node.call !== undefined && (field.phase === "string" || field.phase === "done")) throw new TypeError("Invalid zoned conversion option phase.");
        if (field.phase !== "get" && !Object.hasOwn(field, "current")) throw new TypeError("Missing disambiguation value.");
        if (field.phase === "string" && field.current !== null && typeof field.current === "object" && !["undefined", "bigint", "number"].includes(String(record(field.current).kind)))
          throw new TypeError("Invalid disambiguation primitive.");
        if (field.phase === "done" && !absent(field.current) && typeof field.current !== "string") throw new TypeError("Invalid completed disambiguation.");
        if (field.property !== undefined) {
          if (field.phase !== "get") throw new TypeError("Unexpected disambiguation lookup.");
          reference(field.property, ["object"]);
        }
        if (field.conversion !== undefined) {
          if (field.phase !== "convert") throw new TypeError("Unexpected disambiguation conversion.");
          const conversion = record(reference(field.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
              conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
              conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid disambiguation conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
        if (node.call !== undefined && (field.phase === "get" ? field.property === undefined : field.conversion === undefined)) throw new TypeError("Missing disambiguation child operation.");
      }
      if(phase==="cost" ? typeof progress.source!=="string" || index>progress.source.length : progress.source!==undefined || index!==0)
        throw new TypeError("Invalid time-zone cursor.");
      if(phase==="input" || phase==="cost") {
        if(progress.timeZone!==undefined)throw new TypeError("Premature time zone.");
      } else if(typeof progress.timeZone!=="string")throw new TypeError("Missing time zone.");
      if(phase==="install") {
        reference(progress.result,["guest-temporal-zoned-date-time"]);
        if(progress.lookup!==undefined) {
          const lookup=record(reference(progress.lookup,["object"]).entries);fields(lookup,[],["value","depth"]);
          if(lookup.value!==undefined)reference(lookup.value,objectKinds);
          if(lookup.depth!==undefined)integer(lookup.depth);
        }
      } else if(progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected zoned conversion result.");
    }
    const zonedProjection = ["Temporal.ZonedDateTime.startOfDay", "Temporal.ZonedDateTime.toInstant",
      "Temporal.ZonedDateTime.toPlainDate", "Temporal.ZonedDateTime.toPlainTime", "Temporal.ZonedDateTime.toPlainDateTime"].includes(String(node.operation));
    if (zonedProjection || node.operation === "Date.toTemporalInstant") validateTemporalProjection();
    function validateTemporalProjection(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid Temporal conversion frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["result"], ["lookup"]);
      reference(progress.result, [node.operation === "Temporal.ZonedDateTime.startOfDay" ? "guest-temporal-zoned-date-time"
        : node.operation === "Temporal.ZonedDateTime.toInstant" || node.operation === "Date.toTemporalInstant" ? "guest-temporal-instant"
        : node.operation === "Temporal.ZonedDateTime.toPlainDate" ? "guest-temporal-plain-date"
        : node.operation === "Temporal.ZonedDateTime.toPlainTime" ? "guest-temporal-plain-time" : "guest-temporal-plain-date-time"]);
      if (progress.lookup !== undefined) {
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
    }
    if (node.operation === "Temporal.ZonedDateTime.getTimeZoneTransition") validateZoneTransition();
    function validateZoneTransition(): void {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid time-zone transition frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], ["field", "result", "lookup"]);
      if (progress.phase === "install") {
        if (progress.field !== undefined || node.call !== undefined) throw new TypeError("Incomplete transition direction.");
        if (progress.result !== null) reference(progress.result, ["guest-temporal-zoned-date-time"]);
        if (progress.lookup !== undefined) {
          if (progress.result === null) throw new TypeError("Unexpected null transition prototype.");
          const lookup = record(reference(progress.lookup, ["object"]).entries); fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
      } else if (progress.phase !== "direction" || progress.result !== undefined || progress.lookup !== undefined) throw new TypeError("Invalid transition phase.");
      if (node.call !== undefined && progress.field === undefined) throw new TypeError("Missing transition direction.");
      if (progress.field === undefined) return;
      const field = record(reference(progress.field, ["object"]).entries), phase = String(field.phase);
      fields(field, ["phase", "cursor"], ["current", "property", "conversion"]);
      if (!["get", "convert", "string", "done"].includes(phase) || field.cursor !== 0 || node.call !== undefined && !["get", "convert"].includes(phase))
        throw new TypeError("Invalid transition direction field.");
      if (phase !== "get" && !Object.hasOwn(field, "current")) throw new TypeError("Missing transition direction value.");
      if (phase === "string" && field.current !== null && typeof field.current === "object" && !["undefined", "bigint", "number"].includes(String(record(field.current).kind)))
        throw new TypeError("Invalid transition direction primitive.");
      if (phase === "done" && !absent(field.current) && typeof field.current !== "string") throw new TypeError("Invalid completed transition direction.");
      if (field.property !== undefined) {
        if (phase !== "get") throw new TypeError("Unexpected transition direction lookup.");
        reference(field.property, ["object"]);
      }
      if (field.conversion !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected transition direction conversion.");
        const conversion = record(reference(field.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
          conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
          conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid transition direction conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (node.call !== undefined && (phase === "get" ? field.property === undefined : field.conversion === undefined)) throw new TypeError("Missing transition direction child operation.");
    }
    if(node.operation==="Temporal.Instant.round" || node.operation==="Temporal.PlainTime.round" || node.operation==="Temporal.PlainDateTime.round" || node.operation==="Temporal.ZonedDateTime.round")validateTemporalRounding();
    function validateTemporalRounding() {
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid Temporal rounding frame.");
      const progress=record(reference(node.state,["object"]).entries);
      fields(progress,["phase","index","normalized"],["field","result","lookup"]);
      const index=integer(progress.index),keys=["roundingIncrement","roundingMode","smallestUnit"];
      if(!["options","install"].includes(String(progress.phase)) || index>keys.length)throw new TypeError("Invalid Temporal rounding position.");
      const normalized=record(reference(progress.normalized,["object"]).entries);
      fields(normalized,node.operation==="Temporal.Instant.round" ? keys.slice(0,index) : index>2 ? ["smallestUnit"] : [],keys.slice(0,index));
      if(index>0 && normalized.roundingIncrement!==undefined && (typeof normalized.roundingIncrement!=="number" || !Number.isInteger(normalized.roundingIncrement) || normalized.roundingIncrement<1 || normalized.roundingIncrement>1000000000) ||
        index>1 && normalized.roundingMode!==undefined && !["ceil","floor","expand","trunc","halfCeil","halfFloor","halfExpand","halfTrunc","halfEven"].includes(String(normalized.roundingMode)) ||
        index>2 && !((node.operation==="Temporal.PlainDateTime.round" || node.operation==="Temporal.ZonedDateTime.round") && normalized.smallestUnit==="day") && !["hour","minute","second","millisecond","microsecond","nanosecond"].includes(String(normalized.smallestUnit)))throw new TypeError("Invalid Temporal rounding settings.");
      if(progress.phase==="install") {
        if(index!==keys.length || progress.field!==undefined || node.call!==undefined)throw new TypeError("Incomplete Temporal rounding options.");
        reference(progress.result,[node.operation==="Temporal.Instant.round" ? "guest-temporal-instant" :
          node.operation==="Temporal.ZonedDateTime.round" ? "guest-temporal-zoned-date-time" :
          node.operation==="Temporal.PlainDateTime.round" ? "guest-temporal-plain-date-time" : "guest-temporal-plain-time"]);
        if(progress.lookup!==undefined) {
          const lookup=record(reference(progress.lookup,["object"]).entries);fields(lookup,[],["value","depth"]);
          if(lookup.value!==undefined)reference(lookup.value,objectKinds);
          if(lookup.depth!==undefined)integer(lookup.depth);
        }
      } else if(progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected Temporal rounding result.");
      if(node.call!==undefined && progress.field===undefined)throw new TypeError("Missing Temporal rounding field.");
      if(progress.field!==undefined) {
        if(progress.phase!=="options" || index>=keys.length)throw new TypeError("Unexpected Temporal rounding field.");
        const field=record(reference(progress.field,["object"]).entries),phase=String(field.phase);
        fields(field,["phase","cursor"],["current","property","conversion"]);
        if(!["get","convert","string","done"].includes(phase) || field.cursor!==0 || phase==="string" && index===0 ||
          node.call!==undefined && (phase==="string" || phase==="done"))throw new TypeError("Invalid Temporal rounding field phase.");
        if(phase!=="get" && !Object.hasOwn(field,"current"))throw new TypeError("Missing Temporal rounding value.");
        if(phase==="string" && field.current!==null && typeof field.current==="object" && !["undefined","bigint","number"].includes(String(record(field.current).kind)))throw new TypeError("Invalid Temporal rounding primitive.");
        if(phase==="done" && !absent(field.current) && (index===0 ? typeof field.current!=="number" || !Number.isInteger(field.current) : typeof field.current!=="string"))throw new TypeError("Invalid completed Temporal rounding value.");
        if(field.property!==undefined) {
          if(phase!=="get")throw new TypeError("Unexpected Temporal rounding lookup.");
          reference(field.property,["object"]);
        }
        if(field.conversion!==undefined) {
          if(phase!=="convert")throw new TypeError("Unexpected Temporal rounding conversion.");
          const conversion=record(reference(field.conversion,["object"]).entries);
          fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
            conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
            conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Temporal rounding conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
        if(node.call!==undefined && (phase==="get" ? field.property===undefined : field.conversion===undefined))throw new TypeError("Missing Temporal rounding child operation.");
      }
    }
    if(node.operation==="Temporal.PlainMonthDay.toPlainDate")validateMonthDayDateConversion();
    function validateMonthDayDateConversion():void {
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid MonthDay date conversion frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries),progress=resolve(node.state);
      fields(progress,["phase","index","normalized","hasEra"],["field","result","lookup"]);
      if(typeof progress.hasEra!=="boolean")throw new TypeError("Invalid MonthDay era support.");
      const keys=[...(progress.hasEra?["era","eraYear"]:[]),"year"],index=integer(progress.index),normalized=resolve(progress.normalized);
      if(index>keys.length)throw new TypeError("Invalid MonthDay year position.");
      fields(normalized,[],keys.slice(0,index));
      for(const [key,value] of Object.entries(normalized)) {
        if(key==="era" ? typeof value!=="string" : typeof value!=="number" || !Number.isFinite(value) || !Number.isInteger(value))
          throw new TypeError("Invalid completed MonthDay year field.");
      }
      if(progress.phase==="install") {
        if(index!==keys.length || progress.field!==undefined || node.call!==undefined)throw new TypeError("Incomplete MonthDay year input.");
        reference(progress.result,["guest-temporal-plain-date"]);
        if(progress.lookup!==undefined) {
          const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
          if(lookup.value!==undefined)reference(lookup.value,objectKinds);
          if(lookup.depth!==undefined)integer(lookup.depth);
        }
      } else {
        if(progress.phase!=="input" || progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Invalid MonthDay date conversion phase.");
        if(node.call!==undefined && progress.field===undefined)throw new TypeError("Missing MonthDay year input.");
        if(progress.field!==undefined) {
          const field=resolve(progress.field),phase=String(field.phase),era=keys[index]==="era";
          fields(field,["phase","cursor"],["current","property","conversion"]);
          if(index>=keys.length || !["get","convert","string","done"].includes(phase) || field.cursor!==0 || phase==="string" && !era ||
            node.call!==undefined && (phase==="string" || phase==="done"))throw new TypeError("Invalid MonthDay year phase.");
          if(phase!=="get" && !Object.hasOwn(field,"current"))throw new TypeError("Missing MonthDay year value.");
          if(phase==="string" && field.current!==null && typeof field.current==="object" && !["undefined","bigint","number"].includes(String(record(field.current).kind)))throw new TypeError("Invalid MonthDay era primitive.");
          if(phase==="done" && !absent(field.current) && (era ? typeof field.current!=="string" : typeof field.current!=="number" || !Number.isFinite(field.current) || !Number.isInteger(field.current)))throw new TypeError("Invalid MonthDay year value.");
          if(field.property!==undefined) {
            if(phase!=="get")throw new TypeError("Unexpected MonthDay year lookup.");
            reference(field.property,["object"]);
          }
          if(field.conversion!==undefined) {
            if(phase!=="convert")throw new TypeError("Unexpected MonthDay year conversion.");
            const conversion=resolve(field.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
            if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
              conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
              conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid MonthDay year conversion.");
            if(conversion.property!==undefined)reference(conversion.property,["object"]);
          }
          if(node.call!==undefined && (phase==="get" ? field.property===undefined : field.conversion===undefined))throw new TypeError("Missing MonthDay year child operation.");
        }
      }
    }
    if(node.operation==="Temporal.PlainYearMonth.toPlainDate") {
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid YearMonth date conversion frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries),progress=resolve(node.state);
      fields(progress,["phase"],["field","result","lookup"]);
      if(progress.phase==="install") {
        if(progress.field!==undefined || node.call!==undefined)throw new TypeError("Unexpected YearMonth day input.");
        reference(progress.result,["guest-temporal-plain-date"]);
        if(progress.lookup!==undefined) {
          const lookup=resolve(progress.lookup);fields(lookup,[],["value","depth"]);
          if(lookup.value!==undefined)reference(lookup.value,objectKinds);
          if(lookup.depth!==undefined)integer(lookup.depth);
        }
      } else {
        if(progress.phase!=="input" || progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Invalid YearMonth date conversion phase.");
        if(node.call!==undefined && progress.field===undefined)throw new TypeError("Missing YearMonth day input.");
        if(progress.field!==undefined) {
          const field=resolve(progress.field),phase=String(field.phase);
          fields(field,["phase","cursor"],["current","property","conversion"]);
          if(!["get","convert","done"].includes(phase) || field.cursor!==0 || phase==="done" && node.call!==undefined)
            throw new TypeError("Invalid YearMonth day phase.");
          if(phase!=="get" && !Object.hasOwn(field,"current"))throw new TypeError("Missing YearMonth day value.");
          if(phase==="done" && !absent(field.current) && (typeof field.current!=="number" || !Number.isInteger(field.current) || field.current<=0))throw new TypeError("Invalid completed YearMonth day.");
          if(field.property!==undefined) {
            if(phase!=="get")throw new TypeError("Unexpected YearMonth day lookup.");
            reference(field.property,["object"]);
          }
          if(field.conversion!==undefined) {
            if(phase!=="convert")throw new TypeError("Unexpected YearMonth day conversion.");
            const conversion=resolve(field.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
            if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
              conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
              conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid YearMonth day conversion.");
            if(conversion.property!==undefined)reference(conversion.property,["object"]);
          }
          if(node.call!==undefined && (phase==="get" ? field.property===undefined : field.conversion===undefined))throw new TypeError("Missing YearMonth day child operation.");
        }
      }
    }
    if(["Temporal.Instant.toString", "Temporal.Instant.toJSON", "Temporal.PlainTime.toString", "Temporal.PlainTime.toJSON", "Temporal.PlainDateTime.toString", "Temporal.PlainDateTime.toJSON", "Temporal.ZonedDateTime.toString", "Temporal.ZonedDateTime.toJSON", "Temporal.PlainDate.toString", "Temporal.PlainDate.toJSON", "Temporal.PlainYearMonth.toString", "Temporal.PlainYearMonth.toJSON", "Temporal.PlainMonthDay.toString", "Temporal.PlainMonthDay.toJSON"].includes(String(node.operation)))validateTemporalFormat();
    function validateTemporalFormat():void {
      const instant=String(node.operation).startsWith("Temporal.Instant."),dateTime=String(node.operation).startsWith("Temporal.PlainDateTime."),zoned=String(node.operation).startsWith("Temporal.ZonedDateTime."),date=String(node.operation).startsWith("Temporal.PlainDate.") || String(node.operation).startsWith("Temporal.PlainYearMonth.") || String(node.operation).startsWith("Temporal.PlainMonthDay.");
      if(node.phase!=="key" || !absent(node.key) || node.conversion!==undefined)throw new TypeError("Invalid Temporal format frame.");
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries),progress=resolve(node.state);
      fields(progress,date?["phase"]:["phase","index","normalized"],["field","result"]);
      const keys=date?["calendarName"]:zoned?["calendarName","fractionalSecondDigits","offset","roundingMode","smallestUnit","timeZoneName"]:dateTime?["calendarName","fractionalSecondDigits","roundingMode","smallestUnit"]:instant?["fractionalSecondDigits","roundingMode","smallestUnit","timeZone"]:["fractionalSecondDigits","roundingMode","smallestUnit"],phase=String(progress.phase),index=date?(phase==="options"?0:1):integer(progress.index);
      if(!(date?["options","result"]:["options","format","result"]).includes(phase) || index>keys.length || phase!=="options" && index!==keys.length)throw new TypeError("Invalid Temporal format position.");
      if(!date) {
        const normalized=resolve(progress.normalized);fields(normalized,instant?["roundingMode"]:[],keys.slice(0,index));
        if(normalized.roundingMode!==undefined && !["ceil","floor","expand","trunc","halfCeil","halfFloor","halfExpand","halfTrunc","halfEven"].includes(String(normalized.roundingMode)) ||
          normalized.fractionalSecondDigits!==undefined && normalized.fractionalSecondDigits!=="auto" && (typeof normalized.fractionalSecondDigits!=="number" || !Number.isInteger(normalized.fractionalSecondDigits) || normalized.fractionalSecondDigits<0 || normalized.fractionalSecondDigits>9) ||
          normalized.smallestUnit!==undefined && !(instant || zoned?["year","month","week","day","hour","minute","second","millisecond","microsecond","nanosecond","auto"]:["minute","second","millisecond","microsecond","nanosecond"]).includes(String(normalized.smallestUnit)) ||
          normalized.timeZone!==undefined && typeof normalized.timeZone!=="string" ||
          normalized.calendarName!==undefined && !["auto","always","never","critical"].includes(String(normalized.calendarName)) ||
          normalized.offset!==undefined && !["auto","never"].includes(String(normalized.offset)) ||
          normalized.timeZoneName!==undefined && !["auto","never","critical"].includes(String(normalized.timeZoneName)))throw new TypeError("Invalid Temporal format settings.");
        if(instant && index<2 && normalized.roundingMode!=="trunc")throw new TypeError("Premature Temporal format rounding mode.");
      }
      if(phase==="result" ? typeof progress.result!=="string" : progress.result!==undefined)throw new TypeError("Invalid Temporal formatted result.");
      if(phase!=="options" && (progress.field!==undefined || node.call!==undefined))throw new TypeError("Unexpected Temporal format field.");
      if(node.call!==undefined && (progress.field===undefined || String(node.operation).endsWith(".toJSON")))throw new TypeError("Missing Temporal format field.");
      if(progress.field!==undefined) {
        if(index>=keys.length)throw new TypeError("Unexpected completed Temporal format field.");
        const field=resolve(progress.field),fieldPhase=String(field.phase);
        fields(field,["phase","cursor"],["current","property","conversion"]);
        if(!["get","convert","string","text","done"].includes(fieldPhase) || fieldPhase==="text" && (!instant || index!==3) || fieldPhase==="string" && instant && index===3 ||
          node.call!==undefined && !["get","convert"].includes(fieldPhase))throw new TypeError("Invalid Temporal format field phase.");
        const cursor=integer(field.cursor);
        if(fieldPhase==="text" ? typeof field.current!=="string" || cursor>field.current.length : cursor!==0)throw new TypeError("Invalid Temporal time-zone position.");
        if(fieldPhase!=="get" && !Object.hasOwn(field,"current"))throw new TypeError("Missing Temporal format value.");
        if(fieldPhase==="string" && field.current!==null && typeof field.current==="object" && !["undefined","bigint","number"].includes(String(record(field.current).kind)))throw new TypeError("Invalid Temporal format primitive.");
        if(fieldPhase==="done" && !absent(field.current) && typeof field.current!=="string")throw new TypeError("Invalid completed Temporal format value.");
        if(field.property!==undefined) {
          if(fieldPhase!=="get")throw new TypeError("Unexpected Temporal format lookup.");
          reference(field.property,["object"]);
        }
        if(field.conversion!==undefined) {
          if(fieldPhase!=="convert" || instant && index===3)throw new TypeError("Unexpected Temporal format conversion.");
          const conversion=resolve(field.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
          if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
            conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
            conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid Temporal format conversion.");
          if(conversion.property!==undefined)reference(conversion.property,["object"]);
        }
        if(node.call!==undefined && (fieldPhase==="get" ? field.property===undefined : field.conversion===undefined))throw new TypeError("Missing Temporal format child operation.");
      }
    }
    function validateDateArithmeticOptions(outer: Record<string, unknown>, inputPhase: string): void {
      const resolve=(value:unknown)=>record(reference(value,["object"]).entries);
      if(outer.phase!=="duration") {
        if(inputPhase!=="done")throw new TypeError("Incomplete date arithmetic duration.");
        const duration=resolve(outer.duration);fields(duration,[...temporalDurationFieldNames]);
        createSandboxTemporalDuration(duration);
      } else if(outer.duration!==undefined || outer.field!==undefined)throw new TypeError("Premature date arithmetic options.");
      if(outer.field===undefined) {
        if(outer.phase==="options" && node.call!==undefined)throw new TypeError("Missing date arithmetic option.");
        return;
      }
      if(outer.phase!=="options")throw new TypeError("Unexpected date arithmetic option.");
      const field=resolve(outer.field),phase=String(field.phase);
      fields(field,["phase","cursor"],["current","property","conversion"]);
      if(!["get","convert","string","done"].includes(phase) || field.cursor!==0 ||
        node.call!==undefined && (phase==="string" || phase==="done"))throw new TypeError("Invalid date arithmetic option phase.");
      if(phase!=="get" && !Object.hasOwn(field,"current"))throw new TypeError("Missing date arithmetic option value.");
      if(phase==="string" && field.current!==null && typeof field.current==="object" && !["undefined","bigint","number"].includes(String(record(field.current).kind)))throw new TypeError("Invalid date arithmetic option primitive.");
      if(phase==="done" && !absent(field.current) && typeof field.current!=="string")throw new TypeError("Invalid completed date arithmetic option.");
      if(field.property!==undefined) {
        if(phase!=="get")throw new TypeError("Unexpected date arithmetic lookup.");
        reference(field.property,["object"]);
      }
      if(field.conversion!==undefined) {
        if(phase!=="convert")throw new TypeError("Unexpected date arithmetic conversion.");
        const conversion=resolve(field.conversion);
        fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
        if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
          conversion.fallback!==undefined && !absent(conversion.fallback) && conversion.fallback!=="string" && conversion.fallback!=="value" ||
          conversion.visited!==undefined && conversion.visited!==true)throw new TypeError("Invalid date arithmetic conversion.");
        if(conversion.property!==undefined)reference(conversion.property,["object"]);
      }
      if(node.call!==undefined && (phase==="get" ? field.property===undefined : field.conversion===undefined))throw new TypeError("Missing date arithmetic child operation.");
    }
    if (["Temporal.Duration.from", "Temporal.Duration.with", "Temporal.Duration.add", "Temporal.Duration.subtract", "Temporal.Instant.add", "Temporal.Instant.subtract", "Temporal.PlainTime.add", "Temporal.PlainTime.subtract", "Temporal.PlainDate.add", "Temporal.PlainDate.subtract", "Temporal.PlainDateTime.add", "Temporal.PlainDateTime.subtract", "Temporal.ZonedDateTime.add", "Temporal.ZonedDateTime.subtract", "Temporal.PlainYearMonth.add", "Temporal.PlainYearMonth.subtract"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Duration input frame.");
      const arithmetic=node.operation!=="Temporal.Duration.from" && node.operation!=="Temporal.Duration.with";
      const yearMonthArithmetic=node.operation==="Temporal.PlainYearMonth.add" || node.operation==="Temporal.PlainYearMonth.subtract";
      const dateTimeArithmetic=node.operation==="Temporal.PlainDateTime.add" || node.operation==="Temporal.PlainDateTime.subtract";
      const zonedArithmetic=node.operation==="Temporal.ZonedDateTime.add" || node.operation==="Temporal.ZonedDateTime.subtract";
      const dateArithmetic=yearMonthArithmetic || zonedArithmetic || dateTimeArithmetic || node.operation==="Temporal.PlainDate.add" || node.operation==="Temporal.PlainDate.subtract";
      const outer=record(reference(node.state,["object"]).entries);
      const progress=arithmetic?record(reference(outer.input,["object"]).entries):outer, phase=String(progress.phase);
      if(arithmetic) {
        fields(outer,["phase","input"],["result","lookup",...(dateArithmetic?["duration","field"]:[])]);
        if(outer.phase==="install") {
          if(phase!=="done" || node.call!==undefined)throw new TypeError("Incomplete Temporal duration input.");
          reference(outer.result,[String(node.operation).startsWith("Temporal.Duration.") ? "guest-temporal-duration" : yearMonthArithmetic ? "guest-temporal-plain-year-month" : zonedArithmetic ? "guest-temporal-zoned-date-time" : dateTimeArithmetic ? "guest-temporal-plain-date-time" : dateArithmetic ? "guest-temporal-plain-date" : String(node.operation).startsWith("Temporal.PlainTime.") ? "guest-temporal-plain-time" : "guest-temporal-instant"]);
          if(outer.lookup!==undefined) {
            const lookup=record(reference(outer.lookup,["object"]).entries);fields(lookup,[],["value","depth"]);
            if(lookup.value!==undefined)reference(lookup.value,objectKinds);
            if(lookup.depth!==undefined)integer(lookup.depth);
          }
        } else if((outer.phase!=="duration" && !(dateArithmetic && outer.phase==="options")) || outer.result!==undefined || outer.lookup!==undefined)
          throw new TypeError("Invalid Temporal arithmetic state.");
        if(progress.result!==undefined || progress.lookup!==undefined)throw new TypeError("Unexpected Temporal duration result.");
        if(dateArithmetic)validateDateArithmeticOptions(outer,phase);
      }
      validateDurationInput(progress, node.operation === "Temporal.Duration.with", !arithmetic, !(dateArithmetic && outer.phase === "options"));
    } else if (!zonedProjection && node.operation !== "Temporal.Duration.compare" && node.operation !== "Temporal.Duration.round" && node.operation !== "Temporal.Duration.total" && String(node.operation).startsWith("Temporal.") && !String(node.operation).startsWith("Temporal.Now.") && !String(node.operation).startsWith("Temporal.Instant.from") && node.operation!=="Temporal.Instant.until" && node.operation!=="Temporal.Instant.since" && node.operation!=="Temporal.Instant.round" && node.operation!=="Temporal.PlainTime.round" && node.operation!=="Temporal.PlainDateTime.round" && node.operation!=="Temporal.ZonedDateTime.round" && node.operation!=="Temporal.ZonedDateTime.getTimeZoneTransition" && node.operation!=="Temporal.Instant.toString" && node.operation!=="Temporal.Instant.toJSON" && node.operation!=="Temporal.PlainTime.toString" && node.operation!=="Temporal.PlainTime.toJSON" && node.operation!=="Temporal.PlainDateTime.toString" && node.operation!=="Temporal.PlainDateTime.toJSON" && node.operation!=="Temporal.ZonedDateTime.toString" && node.operation!=="Temporal.ZonedDateTime.toJSON" && node.operation!=="Temporal.PlainDate.toString" && node.operation!=="Temporal.PlainDate.toJSON" && node.operation!=="Temporal.PlainYearMonth.toString" && node.operation!=="Temporal.PlainYearMonth.toJSON" && node.operation!=="Temporal.PlainMonthDay.toString" && node.operation!=="Temporal.PlainMonthDay.toJSON" && node.operation!=="Temporal.PlainYearMonth.toPlainDate" && node.operation!=="Temporal.PlainMonthDay.toPlainDate" && node.operation!=="Temporal.Instant.toZonedDateTimeISO" && node.operation!=="Temporal.ZonedDateTime.withTimeZone" && node.operation!=="Temporal.PlainDateTime.toZonedDateTime" && node.operation!=="Temporal.PlainDate.withCalendar" && node.operation!=="Temporal.PlainDateTime.withCalendar" && node.operation!=="Temporal.ZonedDateTime.withCalendar" && node.operation!=="Temporal.Instant.compare" && node.operation!=="Temporal.Instant.equals" && !dateLocale && !durationLocale && node.operation!=="Temporal.Duration.create" && node.operation!=="Temporal.PlainTime.create" && node.operation!=="Temporal.PlainDate.create" && node.operation!=="Temporal.PlainDateTime.create" && node.operation!=="Temporal.PlainYearMonth.create" && node.operation!=="Temporal.PlainMonthDay.create" && node.operation!=="Temporal.Instant.create" && node.operation!=="Temporal.ZonedDateTime.create") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Temporal input frame.");
      const outer = record(reference(node.state, ["object"]).entries);
      const timeReplacement = node.operation === "Temporal.PlainDateTime.withPlainTime" || node.operation === "Temporal.ZonedDateTime.withPlainTime";
      if (timeReplacement) validateTimeReplacement();
      function validateTimeReplacement(): void {
        fields(outer, ["phase", "input"], ["result", "lookup"]);
        if (outer.phase === "install") {
          if (node.call !== undefined) throw new TypeError("Unexpected time replacement child call.");
          reference(outer.result, [node.operation === "Temporal.ZonedDateTime.withPlainTime" ? "guest-temporal-zoned-date-time" : "guest-temporal-plain-date-time"]);
        } else if (outer.phase !== "input" || outer.result !== undefined || outer.lookup !== undefined) throw new TypeError("Invalid time replacement phase.");
        if (outer.lookup !== undefined) {
          const lookup = record(reference(outer.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
      }
      const dateTimeConversion = node.operation === "Temporal.PlainDate.toPlainDateTime";
      const zonedConversion = node.operation === "Temporal.PlainDate.toZonedDateTime";
      if (zonedConversion) {
        fields(outer, ["phase", "cursor", "readTime", "input"], ["zoneLike", "source", "timeZone", "timeLike", "property", "result", "lookup"]);
        const phase = String(outer.phase), cursor = integer(outer.cursor);
        if (!["zone-get", "zone-input", "cost", "zone", "time-get", "time", "install"].includes(phase) || typeof outer.readTime !== "boolean")
          throw new TypeError("Invalid PlainDate zoned conversion phase.");
        if (phase === "cost" ? typeof outer.source !== "string" || cursor > outer.source.length : outer.source !== undefined || cursor !== 0)
          throw new TypeError("Invalid PlainDate time-zone cursor.");
        if (["zone-get", "zone-input", "cost"].includes(phase)) {
          if (outer.timeZone !== undefined) throw new TypeError("Premature PlainDate time zone.");
        } else {
          if (typeof outer.timeZone !== "string") throw new TypeError("Missing PlainDate time zone.");
          createSandboxTemporalZonedDateTime({epochNanoseconds: 0n, timeZone: outer.timeZone, calendar: "iso8601"});
        }
        if (outer.zoneLike !== undefined && phase !== "zone-get" && phase !== "zone-input") throw new TypeError("Unexpected PlainDate zone input.");
        if (outer.timeLike !== undefined && phase !== "time" && phase !== "install") throw new TypeError("Unexpected PlainDate time input.");
        if (outer.property !== undefined) {
          if (phase !== "zone-get" && !(phase === "time-get" && outer.readTime)) throw new TypeError("Unexpected PlainDate conversion lookup.");
          reference(outer.property, ["object"]);
        }
        if (node.call !== undefined && !["zone-get", "time-get", "time"].includes(phase)) throw new TypeError("Unexpected PlainDate conversion child call.");
        if (phase === "install") reference(outer.result, ["guest-temporal-zoned-date-time"]);
        else if (outer.result !== undefined || outer.lookup !== undefined) throw new TypeError("Premature PlainDate zoned result.");
        if (outer.lookup !== undefined) {
          const lookup = record(reference(outer.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
      }
      const dateTimeComparison = node.operation === "Temporal.PlainDateTime.compare";
      const dateComparison = node.operation === "Temporal.PlainDate.compare";
      const yearMonthComparison = node.operation === "Temporal.PlainYearMonth.compare";
      const zonedComparison = node.operation === "Temporal.ZonedDateTime.compare";
      const comparison = yearMonthComparison || dateComparison || dateTimeComparison || zonedComparison || node.operation === "Temporal.PlainTime.compare";
      const timeDifference = node.operation === "Temporal.PlainTime.until" || node.operation === "Temporal.PlainTime.since";
      const difference = timeDifference || node.operation === "Temporal.ZonedDateTime.until" || node.operation === "Temporal.ZonedDateTime.since" || node.operation === "Temporal.PlainDateTime.until" || node.operation === "Temporal.PlainDateTime.since" || node.operation === "Temporal.PlainDate.until" || node.operation === "Temporal.PlainDate.since" || node.operation === "Temporal.PlainYearMonth.until" || node.operation === "Temporal.PlainYearMonth.since";
      const predicate = timeReplacement || zonedConversion || node.operation === "Temporal.PlainTime.compare" || timeDifference || node.operation === "Temporal.PlainTime.equals";
      if (comparison) {
        fields(outer, ["phase", "input"], ["first"]);
        if (outer.phase === "second") {
          const first = record(reference(outer.first, ["object"]).entries);
          if (zonedComparison) {
            fields(first, ["epochNanoseconds", "timeZone", "calendar"]);
            const epoch = record(first.epochNanoseconds);
            if (epoch.kind !== "bigint" || typeof first.timeZone !== "string" || typeof first.calendar !== "string")
              throw new TypeError("Invalid completed zoned comparison input.");
            validateBigIntData(epoch.value);
            createSandboxTemporalZonedDateTime({epochNanoseconds: BigInt(epoch.value as string), timeZone: first.timeZone, calendar: first.calendar});
          } else if (yearMonthComparison || dateComparison || dateTimeComparison) {
            fields(first, [...(dateTimeComparison ? temporalPlainDateTimeNumericFields : temporalPlainDateNumericFields), "calendar"]);
            if (dateTimeComparison) createSandboxTemporalPlainDateTime(first as TemporalPlainDateTimeFields);
            else if (yearMonthComparison) createSandboxTemporalPlainYearMonth(first as TemporalPlainYearMonthFields);
            else createSandboxTemporalPlainDate(first as TemporalPlainDateFields);
          } else {
            fields(first, [...temporalPlainTimeFieldNames]);
            createSandboxTemporalPlainTime(first as TemporalPlainTimeFields);
          }
        } else if (outer.phase !== "first" || outer.first !== undefined) throw new TypeError("Invalid Temporal comparison position.");
      }
      const progress = timeReplacement || comparison || difference || zonedConversion ? record(reference(outer.input, ["object"]).entries) : outer, phase = String(progress.phase);
      if (timeReplacement && outer.phase === "install" && phase !== "init" && phase !== "done") throw new TypeError("Incomplete time replacement input.");
      if (timeReplacement && node.call !== undefined && progress.field === undefined) throw new TypeError("Missing time replacement field.");
      if (zonedConversion && (outer.phase !== "time" && outer.phase !== "install" || absent(outer.timeLike)) && phase !== "init") throw new TypeError("Unexpected PlainDate time reader.");
      if (zonedConversion && outer.phase === "install" && !absent(outer.timeLike) && phase !== "done") throw new TypeError("Incomplete PlainDate time reader.");
      if (difference && outer.phase !== "input" && phase !== "done") throw new TypeError("Incomplete Temporal difference input.");
      if (predicate && (progress.result !== undefined || progress.lookup !== undefined)) throw new TypeError("Unexpected PlainTime comparison result.");
      fields(progress, ["phase", "index", "cursor", "normalized"], ["fields", "source", "hasEra", "calendar", "field", "settings", "result", "lookup"]);
      const zoned = !timeReplacement && String(node.operation).startsWith("Temporal.ZonedDateTime.");
      const dateTime = String(node.operation).startsWith("Temporal.PlainDateTime.");
      const yearMonth = String(node.operation).startsWith("Temporal.PlainYearMonth.");
      const time = timeReplacement || dateTimeConversion || zonedConversion || String(node.operation).startsWith("Temporal.PlainTime.");
      const partial = String(node.operation).endsWith(".with");
      const inputKeys = time ? ["hour", "microsecond", "millisecond", "minute", "nanosecond", "second"] : [...(yearMonth ? [] : ["day"]), ...(progress.hasEra === true ? ["era", "eraYear"] : []),
        ...(zoned || dateTime ? ["hour", "microsecond", "millisecond", "minute"] : []), "month", "monthCode",
        ...(zoned || dateTime ? ["nanosecond", ...(zoned ? ["offset"] : []), "second"] : []),
        ...(zoned && !partial ? ["timeZone"] : []), "year"];
      if (!["init", "partial", "input", "calendar", "fields", "options", "compute", "done"].includes(phase) ||
          time && (phase === "calendar" || progress.hasEra !== undefined || progress.calendar !== undefined) ||
          phase === "partial" && !partial || progress.hasEra !== undefined && typeof progress.hasEra !== "boolean" ||
          integer(progress.index) > (phase === "partial" ? 2 : phase === "fields" ? inputKeys.length : zoned && ["options", "compute", "done"].includes(phase) ? 3 : 0))
        throw new TypeError("Invalid Temporal input position.");
      integer(progress.cursor);
      if (node.call !== undefined && (!difference || outer.phase === "input") && (!zonedConversion || outer.phase === "time") && !["partial", "calendar", "fields", "options"].includes(phase))
        throw new TypeError("Unexpected Temporal input child call.");
      if (progress.source !== undefined && typeof progress.source !== "string") throw new TypeError("Invalid Temporal input string.");
      const normalized = record(reference(progress.normalized, ["object"]).entries);
      fields(normalized, [], [...inputKeys, ...(!partial && !time ? ["calendar"] : [])]);
      for (const [key, value] of Object.entries(normalized)) {
        if (["calendar", "era", "monthCode", "offset", "timeZone"].includes(key) ? typeof value !== "string"
          : typeof value !== "number" || !Number.isInteger(value) || (key === "day" || key === "month") && value <= 0)
          throw new TypeError("Invalid normalized Temporal field.");
      }
      const optionKeys = zoned ? ["disambiguation", "offset", "overflow"] : ["overflow"];
      if (progress.settings !== undefined || phase === "compute" || phase === "done") {
        if (!["options", "compute", "done"].includes(phase)) throw new TypeError("Unexpected Temporal options.");
        const settings = record(reference(progress.settings, ["object"]).entries);
        fields(settings, phase === "compute" || phase === "done" ? optionKeys : [], optionKeys);
        for (const [key, value] of Object.entries(settings)) {
          const allowed = key === "overflow" ? ["constrain", "reject"] : key === "offset" ? ["prefer", "use", "ignore", "reject"] : ["compatible", "earlier", "later", "reject"];
          if (!allowed.includes(String(value))) throw new TypeError("Invalid saved Temporal option.");
        }
      }
      if (progress.calendar !== undefined) {
        if (phase !== "calendar") throw new TypeError("Unexpected Temporal calendar read.");
        const calendar = record(reference(progress.calendar, ["object"]).entries);
        fields(calendar, ["phase", "cursor"], ["current", "property", "identifier"]);
        if (calendar.identifier !== undefined && (typeof calendar.identifier !== "string" || calendar.identifier.length === 0 ||
            calendar.phase !== "identifier" || typeof calendar.current !== "string" || calendar.cursor !== calendar.current.length))
          throw new TypeError("Invalid saved calendar identifier.");
        if (!["get", "identifier"].includes(String(calendar.phase))) throw new TypeError("Invalid Temporal calendar phase.");
        integer(calendar.cursor);
        if (calendar.phase === "identifier") {
          if (node.call !== undefined || (typeof calendar.current === "string" ? Number(calendar.cursor) > calendar.current.length : calendar.cursor !== 0))
            throw new TypeError("Invalid Temporal calendar position.");
          if (!absent(calendar.current) && typeof calendar.current !== "string") reference(calendar.current,
            ["guest-temporal-plain-date", "guest-temporal-plain-date-time", "guest-temporal-plain-month-day", "guest-temporal-plain-year-month", "guest-temporal-zoned-date-time"]);
        }
        if (calendar.property !== undefined) {
          if (calendar.phase !== "get") throw new TypeError("Unexpected Temporal calendar lookup.");
          reference(calendar.property, ["object"]);
        }
      }
      if (progress.field !== undefined) {
        if (!["partial", "fields", "options"].includes(phase)) throw new TypeError("Unexpected Temporal field read.");
        const field = record(reference(progress.field, ["object"]).entries);
        fields(field, ["phase", "cursor"], ["current", "property", "conversion"]);
        if (!["get", "convert", "string", "text", "zone", "done"].includes(String(field.phase)) || phase === "partial" && field.phase !== "get")
          throw new TypeError("Invalid Temporal field phase.");
        integer(field.cursor);
        const key = (phase === "options" ? optionKeys : phase === "partial" ? ["calendar", "timeZone"] : inputKeys)[Number(progress.index)];
        if (key === undefined || node.call !== undefined && (field.phase === "string" || field.phase === "text" || field.phase === "zone" || field.phase === "done"))
          throw new TypeError("Invalid active Temporal field.");
        if (field.phase === "string" && (phase !== "options" && key !== "era" || field.cursor !== 0 || !Object.hasOwn(field, "current") ||
            field.current !== null && typeof field.current === "object" && !["undefined", "bigint", "number"].includes(String(record(field.current).kind))))
          throw new TypeError("Invalid Temporal string primitive.");
        if (field.phase === "text" && (phase !== "fields" || !["monthCode", "offset", "timeZone"].includes(key)))
          throw new TypeError("Unexpected Temporal field text phase.");
        if (field.phase === "zone" && (phase !== "fields" || key !== "timeZone" || field.cursor !== 0 || typeof field.current !== "string" || field.current.length === 0))
          throw new TypeError("Invalid saved time zone admission.");
        if (field.phase === "done" && !absent(field.current)) {
          if (phase === "options" || ["era", "monthCode", "offset", "timeZone"].includes(key) ? typeof field.current !== "string"
            : typeof field.current !== "number" || !Number.isInteger(field.current) || (key === "day" || key === "month") && field.current <= 0)
            throw new TypeError("Invalid completed Temporal field.");
        }
        if (field.phase === "text" && (typeof field.current !== "string" || Number(field.cursor) > field.current.length))
          throw new TypeError("Invalid Temporal field string position.");
        if (field.property !== undefined) {
          if (field.phase !== "get") throw new TypeError("Unexpected Temporal field lookup.");
          reference(field.property, ["object"]);
        }
        if (timeReplacement && node.call !== undefined && (field.phase === "get" ? field.property === undefined : field.conversion === undefined))
          throw new TypeError("Missing time replacement child operation.");
        if (field.conversion !== undefined) {
          if (field.phase !== "convert") throw new TypeError("Unexpected Temporal field conversion.");
          const conversion = record(reference(field.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
              conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
              conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid Temporal field conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
      }
      if (progress.fields !== undefined) {
        if (!["options", "compute", "done"].includes(phase)) throw new TypeError("Unexpected Temporal slots.");
        const slots = record(reference(progress.fields, ["object"]).entries);
        const numeric = zoned ? [] : [...(time ? [] : ["isoYear", "isoMonth", "isoDay"]), ...(dateTime || time ? ["hour", "minute", "second", "millisecond", "microsecond", "nanosecond"] : [])];
        // PlainDate may carry the time fields of a PlainDateTime input until construction.
        fields(slots, [...(time ? [] : ["calendar"]), ...numeric, ...(zoned ? ["epochNanoseconds", "timeZone"] : [])],
          String(node.operation).startsWith("Temporal.PlainDate.") ? ["hour", "minute", "second", "millisecond", "microsecond", "nanosecond"] : []);
        if (!time && typeof slots.calendar !== "string" || Object.keys(slots).filter(key => !["calendar", "timeZone", "epochNanoseconds"].includes(key))
          .some(key => typeof slots[key] !== "number" || !Number.isInteger(slots[key])))
          throw new TypeError("Invalid Temporal input slots.");
        if (predicate || dateTimeConversion) createSandboxTemporalPlainTime(slots as TemporalPlainTimeFields);
        if (zoned && (typeof slots.timeZone !== "string" || record(slots.epochNanoseconds).kind !== "bigint")) throw new TypeError("Invalid zoned Temporal input slots.");
      }
      if ((predicate || dateTimeConversion) && phase === "done" && progress.fields === undefined) throw new TypeError("Missing PlainTime comparison fields.");
      if (phase === "done" && !predicate) {
        const kind = dateTimeConversion ? "guest-temporal-plain-date-time" : time ? "guest-temporal-plain-time" : zoned ? "guest-temporal-zoned-date-time" : dateTime ? "guest-temporal-plain-date-time"
          : String(node.operation).startsWith("Temporal.PlainMonthDay.") ? "guest-temporal-plain-month-day"
          : String(node.operation).startsWith("Temporal.PlainYearMonth.") ? "guest-temporal-plain-year-month" : "guest-temporal-plain-date";
        reference(progress.result, [kind]);
      } else if (progress.result !== undefined) throw new TypeError("Unexpected Temporal result.");
      if (progress.lookup !== undefined) {
        if (phase !== "done") throw new TypeError("Unexpected Temporal prototype lookup.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
    }
    if (node.operation === "Date.toJSON") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Date JSON frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "receiver"], ["method", "property"]);
      if (!["convert", "method", "call"].includes(String(progress.phase))) throw new TypeError("Invalid Date JSON phase.");
      reference(progress.receiver, objectKinds);
      if (progress.phase === "call") {
        if (absent(progress.method) || node.call === undefined) throw new TypeError("Invalid Date JSON call.");
        callable(progress.method);
      } else if (progress.method !== undefined) throw new TypeError("Unexpected Date JSON method.");
      if (progress.phase === "method" && progress.property === undefined) throw new TypeError("Invalid Date JSON lookup.");
      if (progress.phase === "convert" && node.conversion === undefined) throw new TypeError("Invalid Date JSON conversion.");
      if (progress.property !== undefined) {
        if (progress.phase !== "method") throw new TypeError("Unexpected Date JSON lookup.");
        reference(progress.property, ["object"]);
      }
      if (progress.phase !== "convert" && node.conversion !== undefined) throw new TypeError("Unexpected Date JSON conversion.");
    }
    if (node.operation === "Date.parse") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Date.parse frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index"], ["value"]);
      const index = integer(progress.index);
      if (progress.phase === "convert") {
        if (index !== 0 || progress.value !== undefined || node.conversion === undefined)
          throw new TypeError("Invalid Date.parse conversion.");
      } else if (progress.phase !== "parse" && progress.phase !== "admit" || typeof progress.value !== "string" ||
          (progress.phase === "admit" ? index !== 0 : index > progress.value.length) || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid Date.parse position.");
    }
    if (node.operation === "Object.create" || node.operation === "Object.defineProperties") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid property definitions frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["target", "phase", "keys", "properties", "index"], ["current", "property", "descriptor"]);
      reference(progress.target, objectKinds);
      if (!["keys", "step", "enumerable", "value", "convert", "define"].includes(phase)) throw new TypeError("Invalid property definitions phase.");
      const keys = array(reference(progress.keys, ["array"]).items);
      for (const key of keys) if (typeof key !== "string") reference(key, ["symbol"]);
      const properties = array(reference(progress.properties, ["array"]).items), index = integer(progress.index);
      if (properties.length > keys.length || (phase === "define" ? index > properties.length
        : phase === "step" ? index > keys.length : phase === "keys" ? index !== 0 || keys.length !== 0 || properties.length !== 0 : index >= keys.length))
        throw new TypeError("Invalid property definitions position.");
      for (const entry of properties) {
        const pair = array(reference(entry, ["array"]).items);
        if (pair.length !== 2) throw new TypeError("Invalid saved property definition.");
        if (typeof pair[0] !== "string") reference(pair[0], ["symbol"]);
        const descriptor = record(reference(pair[1], ["object"]).entries);
        fields(descriptor, [], ["enumerable", "configurable", "value", "writable", "get", "set"]);
        for (const flag of ["enumerable", "configurable", "writable"])
          if (descriptor[flag] !== undefined && typeof descriptor[flag] !== "boolean") throw new TypeError("Invalid saved property attribute.");
        for (const accessor of ["get", "set"]) if (descriptor[accessor] !== undefined && !absent(descriptor[accessor])) callable(descriptor[accessor]);
        if ((Object.hasOwn(descriptor, "get") || Object.hasOwn(descriptor, "set")) && (Object.hasOwn(descriptor, "value") || Object.hasOwn(descriptor, "writable")))
          throw new TypeError("Invalid mixed saved property descriptor.");
      }
      if ((phase === "convert") !== Object.hasOwn(progress, "current")) throw new TypeError("Invalid current property descriptor.");
      if (progress.descriptor !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected property descriptor conversion.");
        reference(progress.descriptor, ["object"]);
      }
      if (progress.property !== undefined) {
        if (!["keys", "enumerable", "value", "define"].includes(phase)) throw new TypeError("Unexpected property definition operation.");
        reference(progress.property, ["object"]);
      }
      if (phase === "step" && node.call !== undefined) throw new TypeError("Unexpected property definitions child call.");
    }
    if (node.operation === "Date.UTC") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion === undefined)
        throw new TypeError("Invalid Date.UTC frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["parts"]);
      const parts = array(reference(progress.parts, ["array"]).items);
      if (parts.length >= 7 || parts.some(value => typeof value !== "number" && record(value).kind !== "number"))
        throw new TypeError("Invalid Date.UTC components.");
    }
    if (node.operation === "Intl.ListFormat.format" || node.operation === "Intl.ListFormat.formatToParts") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid ListFormat frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase), index = integer(progress.index);
      fields(progress, ["phase", "strings", "index"], ["current", "iterator", "acquisition", "property", "closeMethod", "result"]);
      if (!["acquire", "step", "next", "done", "value", "cost", "close-method", "close", "finish"].includes(phase))
        throw new TypeError("Invalid ListFormat iteration phase.");
      if (phase === "finish") {
        if (progress.property !== undefined) throw new TypeError("Unexpected ListFormat output property read.");
        if (node.operation === "Intl.ListFormat.formatToParts") reference(progress.result, ["array", "guest-array"]);
        else if (typeof progress.result !== "string") throw new TypeError("Invalid ListFormat output.");
      } else if (progress.result !== undefined) throw new TypeError("Unexpected ListFormat output.");
      if (array(reference(progress.strings, ["array"]).items).some(value => typeof value !== "string"))
        throw new TypeError("Invalid ListFormat strings.");
      if (["done", "value", "cost"].includes(phase) !== Object.hasOwn(progress, "current"))
        throw new TypeError("Invalid ListFormat current value.");
      if (phase === "cost") {
        if (typeof progress.current !== "string" || index >= progress.current.length) throw new TypeError("Invalid ListFormat character position.");
      } else if (index !== 0) throw new TypeError("Unexpected ListFormat character position.");
      if (phase === "done" || phase === "value") reference(progress.current, objectKinds);
      if (phase === "close") callable(progress.closeMethod);
      else if (progress.closeMethod !== undefined) throw new TypeError("Unexpected ListFormat close method.");
      if (["step", "cost", "finish"].includes(phase) && node.call !== undefined || node.conversion !== undefined)
        throw new TypeError("Unexpected ListFormat child call.");
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.acquisition !== undefined) {
        if (phase !== "acquire") throw new TypeError("Unexpected ListFormat iterator acquisition.");
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid ListFormat iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        if (acquisition.lookup !== undefined) reference(acquisition.lookup, ["object"]);
      }
      if (progress.iterator !== undefined) {
        if (phase === "acquire" || phase === "finish") throw new TypeError("Unexpected ListFormat iterator.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (!["step", "next"].includes(phase)) callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid ListFormat async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid ListFormat iterator snapshot.");
      } else if (phase !== "acquire" && phase !== "finish") throw new TypeError("Missing ListFormat iterator.");
    }
    if (["Set.union", "Set.intersection", "Set.difference", "Set.symmetricDifference", "Set.isSubsetOf", "Set.isSupersetOf", "Set.isDisjointFrom"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid Set operation frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "result"], ["size", "value", "has", "keys", "visitReceiver", "pending", "found", "answer", "growth", "iterator", "acquisition", "entry", "closeMethod", "property", "conversion"]);
      if (!["size", "number", "has", "keys", "choose", "acquire-first", "acquire", "copy-init", "copy-next", "copy-add", "copy-check", "cursor-init", "cursor-next", "has-call", "has-apply", "cursor-add", "cursor-check", "step", "next", "done", "value", "apply", "iterator-add", "iterator-check", "close-method", "close", "finish"].includes(phase))
        throw new TypeError("Invalid Set operation phase.");
      reference(progress.result, ["set"]);
      if (!["size", "number"].includes(phase)) {
        if (!(typeof progress.size === "number" && Number.isInteger(progress.size) && progress.size >= 0) &&
            !(progress.size !== null && typeof progress.size === "object" && record(progress.size).kind === "number" && ["Infinity", "-0"].includes(String(record(progress.size).value))))
          throw new TypeError("Invalid set-like size.");
      } else if (progress.size !== undefined) throw new TypeError("Unexpected set-like size.");
      if (!["size", "number", "has"].includes(phase)) callable(progress.has);
      if (!["size", "number", "has", "keys"].includes(phase)) callable(progress.keys);
      if (progress.visitReceiver !== undefined && typeof progress.visitReceiver !== "boolean" || progress.answer !== undefined && typeof progress.answer !== "boolean")
        throw new TypeError("Invalid Set operation branch.");
      if (["done", "value"].includes(phase) !== Object.hasOwn(progress, "entry")) throw new TypeError("Invalid Set iterator result.");
      if (progress.entry !== undefined) reference(progress.entry, objectKinds);
      if (["number", "copy-add", "has-call", "has-apply", "cursor-add", "apply", "iterator-add", "close-method", "close"].includes(phase) && !Object.hasOwn(progress, "value"))
        throw new TypeError("Missing Set operation value.");
      if (phase === "has-apply" ? typeof progress.found !== "boolean" : progress.found !== undefined) throw new TypeError("Invalid Set membership result.");
      if (["copy-check", "cursor-check", "iterator-check"].includes(phase)) integer(progress.growth);
      else if (progress.growth !== undefined) throw new TypeError("Unexpected Set growth.");
      if (progress.pending !== undefined) {
        const pending = reference(progress.pending, ["set"]);
        if (pending.prototype !== undefined || pending.propertyState !== undefined || pending.privateElements !== undefined ||
            !["copy-init", "copy-next", "copy-add", "copy-check", "cursor-init", "cursor-next", "has-call", "has-apply", "cursor-add", "cursor-check", "finish"].includes(phase))
          throw new TypeError("Invalid Set operation cursor.");
      } else if (["copy-next", "copy-add", "copy-check", "cursor-next", "has-call", "has-apply", "cursor-add", "cursor-check"].includes(phase)) throw new TypeError("Missing Set operation cursor.");
      if (phase === "close") callable(progress.closeMethod);
      else if (progress.closeMethod !== undefined) throw new TypeError("Unexpected Set iterator close method.");
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.conversion !== undefined) {
        if (phase !== "number") throw new TypeError("Unexpected Set size conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.visited !== undefined && conversion.visited !== true ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && !["string", "value"].includes(String(conversion.fallback))) throw new TypeError("Invalid Set size conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (progress.acquisition !== undefined) {
        if (phase !== "acquire" && phase !== "acquire-first") throw new TypeError("Unexpected Set iterator acquisition.");
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "iteratorObject", "lookup"]);
        if (acquisition.phase !== undefined && acquisition.phase !== "next") throw new TypeError("Invalid Set iterator acquisition.");
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        if (acquisition.lookup !== undefined) reference(acquisition.lookup, ["object"]);
      }
      if (progress.iterator !== undefined) {
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (["done", "value", "apply", "iterator-add", "iterator-check", "close-method", "close"].includes(phase)) callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid Set async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid Set iterator snapshot.");
      } else if (["step", "next", "done", "value", "apply", "iterator-add", "iterator-check", "close-method", "close"].includes(phase)) throw new TypeError("Missing Set iterator.");
      if (["choose", "copy-init", "copy-next", "copy-add", "copy-check", "cursor-init", "cursor-next", "has-apply", "cursor-add", "cursor-check", "step", "apply", "iterator-add", "iterator-check", "finish"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected Set child call.");
    }
    if (node.operation === "Map.forEach" || node.operation === "Set.forEach") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "pending"], ["key", "value"]);
      const map = node.operation === "Map.forEach";
      const pending = reference(progress.pending, ["set"]);
      if (pending.prototype !== undefined || pending.propertyState !== undefined || pending.privateElements !== undefined)
        throw new TypeError("Invalid internal callback cursor.");
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined ||
          !["init", "next", "call"].includes(String(progress.phase)) ||
          (progress.phase === "call") !== Object.hasOwn(progress, "value") ||
          (map && progress.phase === "call") !== Object.hasOwn(progress, "key") ||
          (progress.phase === "call") !== (node.call !== undefined))
        throw new TypeError("Invalid collection callback progress.");
    }
    if (node.operation === "Map.getOrInsertComputed" || node.operation === "WeakMap.getOrInsertComputed") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "value"]);
      if (node.phase !== "key" || !absent(node.key) || !["call", "store"].includes(String(progress.phase)) ||
          node.conversion !== undefined || (progress.phase === "store") !== (node.call === undefined))
        throw new TypeError("Invalid computed map insertion progress.");
    }
    if (node.operation === "TypedArray.set") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array set frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index"], ["offset", "targetLength", "length", "source", "current", "copy", "property", "conversion", "cost"]);
      const phases = ["offset", "source", "length", "length-number", "bounds", "allocate", "clone", "typed-copy", "step", "get", "convert", "bigint", "write"];
      const position = phases.indexOf(phase), index = integer(progress.index);
      if (position < 0 || position < 6 && index !== 0) throw new TypeError("Invalid typed array set cursor.");
      if ((position > 0) !== Object.hasOwn(progress, "offset") ||
          (position > 1) !== Object.hasOwn(progress, "targetLength") ||
          (position > 1) !== Object.hasOwn(progress, "source") ||
          (position > 3) !== Object.hasOwn(progress, "length") ||
          ["length-number", "convert", "bigint", "write"].includes(phase) !== Object.hasOwn(progress, "current") ||
          (phase === "bigint") !== Object.hasOwn(progress, "cost")) throw new TypeError("Invalid typed array set values.");
      if (position > 0 && !(typeof progress.offset === "number" && Number.isInteger(progress.offset) && progress.offset >= 0) &&
          !(position <= 4 && progress.offset !== null && typeof progress.offset === "object" && record(progress.offset).kind === "number" && record(progress.offset).value === "Infinity"))
        throw new TypeError("Invalid typed array set offset.");
      if (position > 1 && integer(progress.targetLength) > maxArrayLength) throw new TypeError("Invalid typed array set target length.");
      const length = position > 3 ? integer(progress.length) : 0;
      if (position > 3 && (index > length || position > 4 && (Number(progress.offset) + length > Number(progress.targetLength) ||
          ["get", "convert", "bigint", "write"].includes(phase) && index === length))) throw new TypeError("Invalid typed array set range.");
      if (position > 1) {
        const source = reference(progress.source);
        const typed = ["float32array", "typedarray"].includes(String(source.kind));
        if (typed && ["length", "length-number", "step", "get", "convert", "bigint", "write"].includes(phase) ||
            !typed && ["allocate", "clone", "typed-copy"].includes(phase)) throw new TypeError("Invalid typed array set source.");
        if (progress.copy !== undefined) {
          if (!["clone", "typed-copy"].includes(phase)) throw new TypeError("Unexpected typed array set copy.");
          const copy = reference(progress.copy, ["float32array", "typedarray"]);
          if (copy.length !== length || copy.lengthTracking !== undefined || copy.kind !== source.kind || copy.arrayType !== source.arrayType)
            throw new TypeError("Invalid typed array set copy.");
        } else if (phase === "clone") throw new TypeError("Missing typed array set copy.");
      } else if (progress.copy !== undefined) throw new TypeError("Unexpected typed array set copy.");
      if (progress.property !== undefined) {
        if (!["length", "get"].includes(phase)) throw new TypeError("Unexpected typed array set property read.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (!["offset", "length-number", "convert"].includes(phase)) throw new TypeError("Unexpected typed array set conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid typed array set conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array set conversion entry.");
      }
      if (phase === "bigint") {
        const cost = record(reference(progress.cost, ["object"]).entries);
        fields(cost, ["index"]);
        if (integer(cost.index) > (typeof progress.current === "string" ? progress.current.length : 256)) throw new TypeError("Invalid typed array set BigInt conversion cost.");
        if (progress.current !== null && typeof progress.current === "object" && record(progress.current).kind === "ref") reference(progress.current, ["symbol"]);
      }
      if (phase === "write" && typeof progress.current !== "number" &&
          !(progress.current !== null && typeof progress.current === "object" && ["number", "bigint"].includes(String(record(progress.current).kind)))) throw new TypeError("Invalid typed array set element.");
      if (!["offset", "length", "length-number", "get", "convert"].includes(phase) && node.call !== undefined) throw new TypeError("Unexpected typed array set call.");
    }
    if (node.operation === "TypedArray.with" || node.operation === "TypedArray.fill") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array replacement frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "length", "index"], ["replacementIndex", "end", "value", "input", "cost", "conversion", "result"]);
      const length = integer(progress.length), index = integer(progress.index), copy = node.operation === "TypedArray.with";
      const phases = copy ? ["replacement-index", "value", "bigint", "check", "allocate", "copy"] : ["value", "bigint", "start", "end", "check", "fill"];
      if (length > maxArrayLength || !phases.includes(phase) || index > length ||
          (copy ? phase !== "copy" : ["value", "bigint", "start"].includes(phase)) && index !== 0)
        throw new TypeError("Invalid typed array replacement cursor.");
      if ((copy && phase !== "replacement-index") !== Object.hasOwn(progress, "replacementIndex") ||
          (!copy && ["check", "fill"].includes(phase)) !== Object.hasOwn(progress, "end") ||
          ["start", "end", "check", "allocate", "fill", "copy"].includes(phase) !== Object.hasOwn(progress, "value") ||
          (phase === "bigint") !== Object.hasOwn(progress, "input") ||
          (phase === "bigint") !== Object.hasOwn(progress, "cost") ||
          (phase === "copy") !== Object.hasOwn(progress, "result")) throw new TypeError("Invalid typed array replacement values.");
      if (progress.replacementIndex !== undefined) {
        const position = progress.replacementIndex;
        if (!(typeof position === "number" && Number.isInteger(position)) &&
            !(position !== null && typeof position === "object" && record(position).kind === "number" && ["Infinity", "-Infinity"].includes(String(record(position).value))))
          throw new TypeError("Invalid typed array replacement index.");
        if (["allocate", "copy"].includes(phase) && (typeof position !== "number" || !Number.isSafeInteger(position) || position < 0))
          throw new TypeError("Invalid checked typed array replacement index.");
      }
      if (progress.end !== undefined && integer(progress.end) > length) throw new TypeError("Invalid typed array fill bound.");
      if (progress.value !== undefined && typeof progress.value !== "number" &&
          !(progress.value !== null && typeof progress.value === "object" && ["number", "bigint"].includes(String(record(progress.value).kind))))
        throw new TypeError("Invalid typed array replacement value.");
      if (phase === "copy") {
        const result = reference(progress.result, ["float32array", "typedarray"]);
        if (result.length !== length || result.lengthTracking !== undefined) throw new TypeError("Invalid typed array replacement copy.");
      }
      if (phase === "bigint") {
        const cost = record(reference(progress.cost, ["object"]).entries);
        fields(cost, ["index"]);
        if (integer(cost.index) > (typeof progress.input === "string" ? progress.input.length : 256)) throw new TypeError("Invalid typed array BigInt conversion cost.");
        if (progress.input !== null && typeof progress.input === "object" && record(progress.input).kind === "ref") reference(progress.input, ["symbol"]);
      }
      if (progress.conversion !== undefined) {
        if (!["replacement-index", "value", "start", "end"].includes(phase)) throw new TypeError("Unexpected typed array replacement conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid typed array replacement conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array replacement conversion entry.");
      }
      if (!["replacement-index", "value", "start", "end"].includes(phase) && node.call !== undefined) throw new TypeError("Unexpected typed array replacement call.");
    }
    if (node.operation === "TypedArray.copyWithin") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array copyWithin frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "length"], ["target", "start", "end", "from", "to", "remaining", "direction", "conversion"]);
      const length = integer(progress.length), phases = ["target", "start", "end", "check", "copy"];
      const position = phases.indexOf(phase);
      if (length > maxArrayLength || position < 0) throw new TypeError("Invalid typed array copyWithin phase.");
      for (const [index, field] of ["target", "start", "end"].entries()) {
        if ((position > index) !== Object.hasOwn(progress, field) ||
            progress[field] !== undefined && integer(progress[field]) > length) throw new TypeError("Invalid typed array copyWithin bounds.");
      }
      for (const field of ["from", "to", "remaining", "direction"]) {
        if ((phase === "copy") !== Object.hasOwn(progress, field)) throw new TypeError("Invalid typed array copyWithin cursor.");
      }
      if (phase === "copy") {
        const remaining = integer(progress.remaining), direction = progress.direction;
        const count = Math.min(Number(progress.end) - Number(progress.start), length - Number(progress.target));
        if (count <= 0 || remaining > count * 8 || direction !== -1 && direction !== 1) throw new TypeError("Invalid typed array copyWithin extent.");
        for (const field of ["from", "to"]) {
          const cursor = progress[field];
          if (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < (remaining === 0 ? -1 : 0) ||
              direction === -1 && cursor < remaining - 1 || direction === 1 && !Number.isSafeInteger(cursor + remaining))
            throw new TypeError("Invalid typed array copyWithin byte position.");
        }
      }
      if (progress.conversion !== undefined) {
        if (position > 2) throw new TypeError("Unexpected typed array copyWithin conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid typed array copyWithin conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array copyWithin conversion entry.");
      }
      if (position > 2 && node.call !== undefined) throw new TypeError("Unexpected typed array copyWithin call.");
    }
    validateTypedArrayJoin();
    function validateTypedArrayJoin(): void {
      if (node.operation !== "TypedArray.join") return;
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined)
        throw new TypeError("Invalid typed array join frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index", "length", "text", "separator"], ["conversion"]);
      const length = integer(progress.length), index = integer(progress.index);
      if (length > maxArrayLength || index > length || !["separator", "separator-admit", "step", "append"].includes(phase) ||
          phase === "append" && index === length || typeof progress.text !== "string" || typeof progress.separator !== "string" ||
          index === 0 && phase !== "append" && progress.text !== "" ||
          (phase === "separator" || phase === "separator-admit") && index !== 0)
        throw new TypeError("Invalid typed array join cursor.");
      if (phase !== "separator" && node.call !== undefined) throw new TypeError("Unexpected typed array join call.");
      if (progress.conversion !== undefined) {
        if (phase !== "separator") throw new TypeError("Unexpected typed array join conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value")
          throw new TypeError("Invalid typed array join conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array join conversion entry.");
      }
    }
    if (node.operation === "TypedArray.toLocaleString") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array locale frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index", "length", "text"], ["element", "method", "value", "part", "property", "conversion"]);
      const length = integer(progress.length), index = integer(progress.index);
      if (length > maxArrayLength || index > length || !["next", "get", "call", "convert", "string", "append"].includes(phase) ||
          phase !== "next" && index === length || typeof progress.text !== "string" || index === 0 && progress.text !== "")
        throw new TypeError("Invalid typed array locale cursor.");
      if ((phase !== "next") !== Object.hasOwn(progress, "element") ||
          (phase === "call") !== Object.hasOwn(progress, "method") ||
          (["convert", "string"].includes(phase)) !== Object.hasOwn(progress, "value") ||
          (phase === "append") !== Object.hasOwn(progress, "part")) throw new TypeError("Invalid typed array locale values.");
      if (Object.hasOwn(progress, "element") && typeof progress.element !== "number" &&
          !(phase === "append" && absent(progress.element)) &&
          !(progress.element !== null && typeof progress.element === "object" && ["number", "bigint"].includes(String(record(progress.element).kind))))
        throw new TypeError("Invalid typed array locale element.");
      if (phase === "call") {callable(progress.method); if (node.call === undefined) throw new TypeError("Missing typed array locale call.");}
      if (phase === "append" && typeof progress.part !== "string" || ["next", "string", "append"].includes(phase) && node.call !== undefined)
        throw new TypeError("Invalid typed array locale result.");
      if (phase === "string" && progress.value !== null && typeof progress.value === "object" &&
          record(progress.value).kind === "ref") reference(progress.value, ["symbol"]);
      if (progress.property !== undefined) {
        if (phase !== "get") throw new TypeError("Unexpected typed array locale lookup.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected typed array locale conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value") throw new TypeError("Invalid typed array locale conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array locale conversion entry.");
      }
    }
    if (node.operation === "TypedArray.reverse" || node.operation === "TypedArray.toReversed") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined || node.call !== undefined)
        throw new TypeError("Invalid typed array reversal frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index", "length"], ["result"]);
      const length = integer(progress.length), index = integer(progress.index);
      const copy = node.operation === "TypedArray.toReversed";
      if (length > maxArrayLength || !(copy ? ["allocate", "copy"] : ["reverse"]).includes(phase) ||
          index > (copy ? length : Math.floor(length / 2)) || phase === "allocate" && index !== 0)
        throw new TypeError("Invalid typed array reversal cursor.");
      if (phase === "copy") {
        const result = reference(progress.result, ["float32array", "typedarray"]);
        if (result.length !== length || result.lengthTracking !== undefined) throw new TypeError("Invalid reversed copy.");
      } else if (progress.result !== undefined) throw new TypeError("Unexpected reversed copy.");
    }
    if (node.operation === "TypedArray.sort" || node.operation === "TypedArray.toSorted") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array sort frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "length", "index", "width", "start", "middle", "end", "left", "right", "output"],
        ["items", "scratch", "comparison", "takeLeft", "conversion"]);
      const length = integer(progress.length), index = integer(progress.index), width = integer(progress.width), start = integer(progress.start);
      const middle = integer(progress.middle), end = integer(progress.end), left = integer(progress.left), right = integer(progress.right), output = integer(progress.output);
      if (length > maxArrayLength || index > length || width < 1 || !Number.isInteger(Math.log2(width)) || width > Math.max(1, length * 2) ||
          !["allocate", "copy", "scratch", "merge", "step", "compare", "convert", "write", "writeback"].includes(phase))
        throw new TypeError("Invalid typed array sort cursor.");
      if (phase !== "allocate") {
        const items = reference(progress.items, ["float32array", "typedarray"]);
        if (items.length !== length || items.lengthTracking !== undefined) throw new TypeError("Invalid typed array sort values.");
        if (!["copy", "scratch"].includes(phase)) {
          const scratch = reference(progress.scratch, ["float32array", "typedarray"]);
          if (scratch === items || scratch.length !== length || scratch.lengthTracking !== undefined ||
              scratch.kind !== items.kind || scratch.arrayType !== items.arrayType) throw new TypeError("Invalid typed array sort scratch storage.");
        } else if (progress.scratch !== undefined) throw new TypeError("Unexpected typed array sort scratch storage.");
      } else if (progress.items !== undefined || progress.scratch !== undefined) throw new TypeError("Unexpected typed array sort values.");
      if (["allocate", "copy", "scratch"].includes(phase) &&
          (width !== 1 || start !== 0 || middle !== 0 || end !== 0 || left !== 0 || right !== 0 || output !== 0))
        throw new TypeError("Invalid typed array sort setup.");
      if (["step", "compare", "convert", "write"].includes(phase) &&
          (width >= length || start >= length || start % (width * 2) !== 0 ||
            middle !== Math.min(start + width, length) || end !== Math.min(start + width * 2, length) ||
            left < start || left > middle || right < middle || right > end || output !== left + right - middle || output > end ||
            ["compare", "convert"].includes(phase) && (left === middle || right === end)))
        throw new TypeError("Invalid typed array sort merge progress.");
      if (phase === "write" && (output >= end || typeof progress.takeLeft !== "boolean" ||
          (progress.takeLeft ? left >= middle : right >= end)) ||
          phase === "writeback" && node.operation === "TypedArray.toSorted" ||
          phase === "merge" && (start % (width * 2) !== 0 || start >= length + width * 2) ||
          phase === "scratch" && index !== length)
        throw new TypeError("Invalid typed array sort phase transition.");
      if ((phase === "convert") !== Object.hasOwn(progress, "comparison") ||
          (phase === "write") !== Object.hasOwn(progress, "takeLeft") ||
          progress.takeLeft !== undefined && typeof progress.takeLeft !== "boolean" ||
          phase === "compare" && node.call === undefined || !["compare", "convert"].includes(phase) && node.call !== undefined)
        throw new TypeError("Invalid typed array sort comparison.");
      if (progress.conversion !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected typed array sort conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array sort conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
    }
    if (["TypedArray.at", "TypedArray.includes", "TypedArray.indexOf", "TypedArray.lastIndexOf"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array search frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "length", "index"], ["conversion"]);
      const length = integer(progress.length);
      const backwards = node.operation === "TypedArray.lastIndexOf";
      if (length > maxArrayLength || !["convert", "scan"].includes(phase) ||
          typeof progress.index !== "number" || !Number.isSafeInteger(progress.index) ||
          phase === "convert" && progress.index !== 0 ||
          phase === "scan" && (node.operation === "TypedArray.at" || length === 0 ||
            (backwards ? progress.index < -1 || progress.index >= length : progress.index < 0 || progress.index > length) ||
            node.call !== undefined || progress.conversion !== undefined)) throw new TypeError("Invalid typed array search progress.");
      if (progress.conversion !== undefined) {
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array search conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
    }
    if (["TypedArray.reduce", "TypedArray.reduceRight", "TypedArray.forEach", "TypedArray.every", "TypedArray.some", "TypedArray.find", "TypedArray.findIndex", "TypedArray.findLast", "TypedArray.findLastIndex"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array callback frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index", "length"], ["accumulator", "element", "result"]);
      const length = integer(progress.length);
      const backwards = ["TypedArray.reduceRight", "TypedArray.findLast", "TypedArray.findLastIndex"].includes(String(node.operation));
      if (length > maxArrayLength || !["init", "next", "call", "result"].includes(phase) || typeof progress.index !== "number" || !Number.isSafeInteger(progress.index) || progress.index < -1 || progress.index > length)
        throw new TypeError("Invalid typed array callback cursor.");
      const reducing = node.operation === "TypedArray.reduce" || node.operation === "TypedArray.reduceRight";
      if ((reducing && phase !== "init") !== Object.hasOwn(progress, "accumulator") ||
          ["call", "result"].includes(phase) !== Object.hasOwn(progress, "element") ||
          (phase === "result") !== Object.hasOwn(progress, "result")) throw new TypeError("Invalid typed array callback values.");
      if (phase === "init" && progress.index !== 0 || ["call", "result"].includes(phase) && (progress.index < 0 || progress.index === length) ||
          phase === "next" && (backwards ? progress.index >= length : progress.index < 0) ||
          (phase === "call") !== (node.call !== undefined)) throw new TypeError("Invalid typed array callback phase.");
      if (Object.hasOwn(progress, "element") && typeof progress.element !== "number" && !absent(progress.element) &&
          !(progress.element !== null && typeof progress.element === "object" &&
            ["number", "bigint"].includes(String(record(progress.element).kind)))) throw new TypeError("Invalid typed array callback element.");
    }
    if (node.operation === "JSON.stringify") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid JSON stringify frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index", "gap", "propertySize", "walkers"], ["propertyList", "seen", "length", "value", "result", "conversion", "property", "quote", "text"]);
      const index = integer(progress.index);
      integer(progress.propertySize);
      if (!["init", "list-length", "list-number", "list-next", "list-get", "list-convert", "list-add", "indent", "walk", "finish"].includes(phase) ||
          typeof progress.gap !== "string" || progress.gap.length > 10) throw new TypeError("Invalid JSON stringify setup.");
      if (phase === "list-add" && typeof progress.value !== "string") throw new TypeError("Invalid converted JSON property name.");
      if (progress.text !== undefined && (typeof progress.text !== "string" || progress.conversion !== undefined ||
          !["list-convert", "indent", "walk"].includes(phase))) throw new TypeError("Invalid JSON string conversion.");
      if (progress.length !== undefined && index > integer(progress.length)) throw new TypeError("Invalid JSON replacer cursor.");
      if (progress.propertyList !== undefined) {
        const keys = array(reference(progress.propertyList, ["array"]).items);
        if (keys.some(key => typeof key !== "string") || new Set(keys).size !== keys.length ||
            (keys as string[]).reduce((size, key) => size + key.length + 2, 0) !== progress.propertySize) throw new TypeError("Invalid JSON property list.");
      } else if (progress.propertySize !== 0) throw new TypeError("Invalid JSON property list size.");
      if (phase.startsWith("list-") || progress.seen !== undefined) {
        if (!phase.startsWith("list-") && phase !== "indent") throw new TypeError("Unexpected JSON property-list membership.");
        const keys = array(reference(progress.propertyList, ["array"]).items);
        const seen = reference(progress.seen, ["set"]), values = new Set(array(seen.values));
        if (seen.prototype !== undefined || seen.propertyState !== undefined || seen.privateElements !== undefined ||
            values.size !== keys.length || keys.some(key => !values.has(key))) throw new TypeError("Invalid JSON property-list membership.");
      }
      if (progress.result !== undefined && !absent(progress.result) && typeof progress.result !== "string") throw new TypeError("Invalid JSON serialized result.");
      const walkers = array(reference(progress.walkers, ["array"]).items);
      if ((phase === "walk") !== (walkers.length > 0)) throw new TypeError("Invalid JSON stringify stack.");
      for (let index = 0; index < walkers.length; index++) {
        const walker = record(reference(walkers[index], ["object"]).entries), step = String(walker.phase);
        fields(walker, ["phase", "holder", "key", "indent", "index"], ["value", "hook", "array", "length", "keys", "enumerable", "entries"]);
        if (!["get", "tojson-get", "tojson-call", "replacer", "unbox", "value", "quote", "length", "length-number", "keys", "descriptors", "children", "child", "entry", "join"].includes(step) ||
            index < walkers.length - 1 && step !== "child" || typeof walker.key !== "string" || typeof walker.indent !== "string")
          throw new TypeError("Invalid JSON stringify traversal.");
        reference(walker.holder, objectKinds);
        const cursor = integer(walker.index);
        if (step !== "get" && !Object.hasOwn(walker, "value")) throw new TypeError("Missing JSON stringify value.");
        if (step === "tojson-call") callable(walker.hook);
        if (walker.array !== undefined && typeof walker.array !== "boolean") throw new TypeError("Invalid JSON stringify container.");
        if (walker.length !== undefined && cursor > integer(walker.length)) throw new TypeError("Invalid JSON stringify array index.");
        if (walker.keys !== undefined) {
          const keys = array(reference(walker.keys, ["array"]).items);
          if (cursor > keys.length) throw new TypeError("Invalid JSON stringify property index.");
          for (const key of keys) if (typeof key !== "string") {
            if (step !== "descriptors") throw new TypeError("Invalid JSON stringify property key.");
            reference(key, ["symbol"]);
          }
        }
        for (const field of ["entries", "enumerable"]) if (walker[field] !== undefined && array(reference(walker[field], ["array"]).items).some(value => typeof value !== "string"))
          throw new TypeError("Invalid JSON stringify text list.");
        if (step === "descriptors") {reference(walker.keys, ["array"]); reference(walker.enumerable, ["array"]);}
        if (["children", "child", "entry", "join"].includes(step)) {
          reference(walker.entries, ["array"]);
          if (walker.array === true) integer(walker.length);
          else if (walker.array === false) reference(walker.keys, ["array"]);
          else throw new TypeError("Missing JSON stringify container type.");
        }
      }
      if (progress.quote !== undefined) {
        const quote = record(reference(progress.quote, ["object"]).entries);
        fields(quote, ["text", "index", "length"]);
        const walker = record(reference(walkers.at(-1), ["object"]).entries);
        const text = walker.phase === "quote" ? walker.value : walker.phase === "entry"
          ? array(reference(walker.keys, ["array"]).items)[integer(walker.index)] : undefined;
        if (typeof quote.text !== "string" || quote.text !== text || integer(quote.index) > quote.text.length || integer(quote.length) < 2)
          throw new TypeError("Invalid JSON quoting progress.");
      }
      if (progress.conversion !== undefined) reference(progress.conversion, ["object"]);
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (["init", "list-next", "finish"].includes(phase) && node.call !== undefined) throw new TypeError("Unexpected JSON stringify call.");
    }
    if (node.operation === "JSON.rawJSON") {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid raw JSON frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index"], ["text", "conversion"]);
      const index = integer(progress.index);
      if (progress.phase === "text") {
        if (index !== 0 || progress.text !== undefined) throw new TypeError("Unexpected raw JSON text.");
        if (progress.conversion !== undefined) {
          const conversion = record(reference(progress.conversion, ["object"]).entries);
          fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
          if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
              conversion.visited !== undefined && conversion.visited !== true ||
              conversion.fallback !== undefined && !absent(conversion.fallback) && !["string", "value"].includes(String(conversion.fallback)))
            throw new TypeError("Invalid raw JSON conversion.");
          if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        }
      } else if (progress.phase === "admit" || progress.phase === "scan") {
        if (typeof progress.text !== "string" || (progress.phase === "admit" ? index !== 0 : index > progress.text.length) || progress.conversion !== undefined || node.call !== undefined)
          throw new TypeError("Invalid raw JSON admission.");
      } else throw new TypeError("Invalid raw JSON phase.");
    }
    if (node.operation === "JSON.parse") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid JSON parse frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "position", "readers", "walkers"], ["text", "root", "result", "admission", "conversion", "property"]);
      if (!["text", "admit", "read", "revive", "finish"].includes(phase)) throw new TypeError("Invalid JSON parse phase.");
      const position = integer(progress.position);
      if (phase === "text") {
        if (progress.text !== undefined || position !== 0) throw new TypeError("Unexpected JSON input text.");
      } else {
        if (typeof progress.text !== "string" || position > progress.text.length) throw new TypeError("Invalid JSON input position.");
        if (phase !== "admit") {
          try {JSON.parse(progress.text);} catch {throw new TypeError("Invalid admitted JSON text.");}
        }
      }
      const readers = array(reference(progress.readers, ["array"]).items);
      const walkers = array(reference(progress.walkers, ["array"]).items);
      if ((phase === "read") !== (readers.length > 0) || (phase === "revive") !== (walkers.length > 0))
        throw new TypeError("Invalid JSON traversal stack.");
      const records: unknown[] = [];
      if (phase === "revive" || phase === "finish") records.push(progress.root);
      else if (progress.root !== undefined) throw new TypeError("Unexpected JSON parse root.");
      for (let index = 0; index < readers.length; index++) {
        const reader = record(reference(readers[index], ["object"]).entries), readerPhase = String(reader.phase);
        fields(reader, ["phase", "index"], ["record", "key"]);
        integer(reader.index);
        if (!["start", "key", "child", "after"].includes(readerPhase) ||
            (index < readers.length - 1) !== (readerPhase === "child")) throw new TypeError("Invalid JSON reader phase.");
        if (readerPhase === "start") {
          if (reader.record !== undefined || reader.index !== 0) throw new TypeError("Unexpected JSON reader value.");
        } else records.push(reader.record);
        if (readerPhase === "child" ? typeof reader.key !== "string" : reader.key !== undefined) throw new TypeError("Invalid JSON reader key.");
      }
      for (let index = 0; index < walkers.length; index++) {
        const walker = record(reference(walkers[index], ["object"]).entries), walkerPhase = String(walker.phase);
        fields(walker, ["phase", "holder", "key", "index"], ["record", "value", "context", "keys", "enumerable"]);
        if (!["start", "get", "classify", "length", "length-number", "keys", "descriptors", "children", "define", "check", "call", "invoke"].includes(walkerPhase) ||
            index < walkers.length - 1 && walkerPhase !== "define" || typeof walker.key !== "string") throw new TypeError("Invalid JSON reviver phase.");
        if (walkerPhase === "check" && (Object.hasOwn(progress, "result") || progress.property !== undefined || node.call !== undefined))
          throw new TypeError("Unexpected pending JSON reviver property change.");
        reference(walker.holder, objectKinds);
        const cursor = integer(walker.index);
        if (walkerPhase === "start") {
          if (walker.context !== undefined) throw new TypeError("Unexpected JSON reviver context.");
        } else reference(walker.context, ["object", "guest-object"]);
        if (!["start", "get"].includes(walkerPhase) !== Object.hasOwn(walker, "value")) throw new TypeError("Invalid JSON reviver value.");
        if (walker.record !== undefined && !absent(walker.record)) records.push(walker.record);
        if (walker.keys !== undefined) {
          const keys = array(reference(walker.keys, ["array"]).items);
          if (cursor > keys.length || !["descriptors", "children", "define", "check", "call", "invoke"].includes(walkerPhase)) throw new TypeError("Invalid JSON reviver keys.");
          for (const key of keys) if (typeof key !== "string") {
            if (walkerPhase !== "descriptors") throw new TypeError("Invalid JSON reviver property key.");
            reference(key, ["symbol"]);
          }
          if ((walkerPhase === "define" || walkerPhase === "check") && cursor === keys.length) throw new TypeError("Missing JSON reviver child key.");
        } else if (cursor !== 0 || ["descriptors", "children", "define", "check"].includes(walkerPhase)) throw new TypeError("Missing JSON reviver keys.");
        if (walkerPhase === "descriptors") {
          if (array(reference(walker.enumerable, ["array"]).items).some(key => typeof key !== "string")) throw new TypeError("Invalid JSON enumerable keys.");
        } else if (walker.enumerable !== undefined) throw new TypeError("Unexpected JSON enumerable keys.");
      }
      const seen = new Set<unknown>();
      while (records.length > 0) {
        const parsed = reference(records.pop(), ["object"]);
        if (seen.has(parsed)) continue;
        seen.add(parsed);
        const entry = record(parsed.entries);
        fields(entry, ["value"], ["source", "children"]);
        if (entry.source !== undefined && (typeof entry.source !== "string" || entry.children !== undefined)) throw new TypeError("Invalid JSON source record.");
        if (entry.children !== undefined) for (const child of Object.values(record(reference(entry.children, ["object"]).entries))) records.push(child);
      }
      if (progress.admission !== undefined) {
        if (phase !== "admit") throw new TypeError("Unexpected JSON admission progress.");
        const admission = record(reference(progress.admission, ["object"]).entries);
        fields(admission, ["charged", "index", "quoted", "escaped", "frames"]);
        const length = (progress.text as string).length;
        if (integer(admission.charged) > length || integer(admission.index) > length ||
            typeof admission.quoted !== "boolean" || typeof admission.escaped !== "boolean") throw new TypeError("Invalid JSON admission cursor.");
        for (const frame of array(reference(admission.frames, ["array"]).items)) {
          const nesting = record(reference(frame, ["object"]).entries);
          fields(nesting, ["array", "entries", "expectingValue"]);
          integer(nesting.entries);
          if (typeof nesting.array !== "boolean" || typeof nesting.expectingValue !== "boolean") throw new TypeError("Invalid JSON admission nesting.");
        }
      }
      if (progress.conversion !== undefined) {
        if (phase !== "text" && !(phase === "revive" && record(reference(walkers.at(-1), ["object"]).entries).phase === "length-number"))
          throw new TypeError("Unexpected JSON conversion.");
        reference(progress.conversion, ["object"]);
      }
      if (progress.property !== undefined) {
        if (phase !== "text" && phase !== "revive") throw new TypeError("Unexpected JSON property operation.");
        reference(progress.property, ["object"]);
      }
      if (["admit", "read", "finish"].includes(phase) && node.call !== undefined) throw new TypeError("Unexpected JSON child call.");
    }
    if (node.operation === "Object.groupBy" || node.operation === "Map.groupBy") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid groupBy frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "index"], ["groups", "result", "entry", "key", "value", "iterator", "acquisition", "property", "conversion", "growth", "failure", "closeMethod"]);
      integer(progress.index);
      if (!["init", "acquire", "step", "next", "done", "value", "call", "convert", "key-admit", "append", "check", "finish", "close-method", "close"].includes(phase))
        throw new TypeError("Invalid groupBy phase.");
      if (phase === "init") {
        if (progress.groups !== undefined || progress.result !== undefined) throw new TypeError("Unexpected groupBy result.");
      } else {
        reference(progress.groups, ["map"]);
        if (node.operation === "Object.groupBy") reference(progress.result, ["object", "guest-object"]);
        else if (progress.result !== undefined || ["convert", "key-admit"].includes(phase)) throw new TypeError("Unexpected Map.groupBy property conversion.");
      }
      if (["done", "value"].includes(phase) !== Object.hasOwn(progress, "entry")) throw new TypeError("Invalid groupBy iterator result.");
      if (["done", "value"].includes(phase)) reference(progress.entry, objectKinds);
      if (["convert", "key-admit", "append"].includes(phase) !== Object.hasOwn(progress, "key") ||
          ["call", "convert", "key-admit", "append"].includes(phase) !== Object.hasOwn(progress, "value")) throw new TypeError("Invalid groupBy callback values.");
      if (node.operation === "Object.groupBy" && phase === "append" && typeof progress.key !== "string") reference(progress.key, ["symbol"]);
      if (phase === "check") integer(progress.growth);
      else if (progress.growth !== undefined) throw new TypeError("Unexpected groupBy growth.");
      if (phase === "close-method" || phase === "close") {
        if (!Object.hasOwn(progress, "failure")) throw new TypeError("Missing groupBy abrupt completion.");
      } else if (progress.failure !== undefined) throw new TypeError("Unexpected groupBy abrupt completion.");
      if (phase === "close") callable(progress.closeMethod);
      else if (progress.closeMethod !== undefined) throw new TypeError("Unexpected groupBy close method.");
      if (["init", "step", "key-admit", "append", "check", "finish"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected groupBy child call.");
      if (phase === "key-admit") {
        if (progress.property !== undefined) throw new TypeError("Unexpected property key admission lookup.");
        if (progress.key !== null && typeof progress.key === "object" && !absent(progress.key) && !["number", "bigint"].includes(String(record(progress.key).kind)))
          reference(progress.key, ["symbol"]);
      }
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.conversion !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected groupBy key conversion.");
        reference(progress.conversion, ["object"]);
      }
      if (progress.acquisition !== undefined) {
        if (phase !== "acquire") throw new TypeError("Unexpected groupBy iterator acquisition.");
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid groupBy iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        if (acquisition.lookup !== undefined) reference(acquisition.lookup, ["object"]);
      }
      if (progress.iterator !== undefined) {
        if (["init", "acquire", "finish"].includes(phase)) throw new TypeError("Unexpected groupBy iterator.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (!["step", "next"].includes(phase)) callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid groupBy async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid groupBy iterator snapshot.");
      } else if (!["init", "acquire", "finish"].includes(phase)) throw new TypeError("Missing groupBy iterator.");
    }
    if (node.operation === "Object.fromEntries") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Object.fromEntries frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase"], ["object", "entry", "key", "value", "iterator", "acquisition", "property", "conversion", "growth", "failure", "closeMethod"]);
      if (!["init", "acquire", "step", "next", "done", "value", "key", "entry-value", "convert", "key-admit", "define", "check", "finish", "close-method", "close"].includes(phase))
        throw new TypeError("Invalid Object.fromEntries phase.");
      if (phase === "init") {
        if (progress.object !== undefined) throw new TypeError("Unexpected Object.fromEntries result.");
      } else reference(progress.object, ["object", "guest-object"]);
      if (["done", "value", "key", "entry-value", "convert", "key-admit", "define"].includes(phase) !== Object.hasOwn(progress, "entry"))
        throw new TypeError("Invalid Object.fromEntries entry.");
      if (["done", "value", "entry-value", "convert", "key-admit", "define"].includes(phase)) reference(progress.entry, objectKinds);
      if (["entry-value", "convert", "key-admit", "define"].includes(phase) !== Object.hasOwn(progress, "key") ||
          ["convert", "key-admit", "define"].includes(phase) !== Object.hasOwn(progress, "value")) throw new TypeError("Invalid Object.fromEntries entry values.");
      if (phase === "define" && typeof progress.key !== "string") reference(progress.key, ["symbol"]);
      if (phase === "check") integer(progress.growth);
      else if (progress.growth !== undefined) throw new TypeError("Unexpected Object.fromEntries growth.");
      if (phase === "close-method" || phase === "close") {
        if (!Object.hasOwn(progress, "failure")) throw new TypeError("Missing Object.fromEntries abrupt completion.");
      } else if (progress.failure !== undefined) throw new TypeError("Unexpected Object.fromEntries abrupt completion.");
      if (phase === "close") callable(progress.closeMethod);
      else if (progress.closeMethod !== undefined) throw new TypeError("Unexpected Object.fromEntries close method.");
      if (["init", "step", "key-admit", "define", "check", "finish"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected Object.fromEntries child call.");
      if (phase === "key-admit") {
        if (progress.property !== undefined) throw new TypeError("Unexpected property key admission lookup.");
        if (progress.key !== null && typeof progress.key === "object" && !absent(progress.key) && !["number", "bigint"].includes(String(record(progress.key).kind)))
          reference(progress.key, ["symbol"]);
      }
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.conversion !== undefined) {
        if (phase !== "convert") throw new TypeError("Unexpected Object.fromEntries key conversion.");
        reference(progress.conversion, ["object"]);
      }
      if (progress.acquisition !== undefined) {
        if (phase !== "acquire") throw new TypeError("Unexpected Object.fromEntries iterator acquisition.");
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid Object.fromEntries iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        if (acquisition.lookup !== undefined) reference(acquisition.lookup, ["object"]);
      }
      if (progress.iterator !== undefined) {
        if (["init", "acquire", "finish"].includes(phase)) throw new TypeError("Unexpected Object.fromEntries iterator.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (!["step", "next"].includes(phase)) callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid Object.fromEntries async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid Object.fromEntries iterator snapshot.");
      } else if (!["init", "acquire", "finish"].includes(phase)) throw new TypeError("Missing Object.fromEntries iterator.");
    }
    if (node.operation === "Array.create") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Array construction frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase"], ["prototype", "result", "property", "lookup"]);
      if (!["prototype", "allocate", "install"].includes(phase)) throw new TypeError("Invalid Array construction phase.");
      if (phase !== "prototype") reference(progress.prototype, objectKinds);
      else if (progress.prototype !== undefined) throw new TypeError("Unexpected Array construction prototype.");
      if (phase === "install") reference(progress.result, ["array", "guest-array"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected Array construction result.");
      if (phase !== "prototype" && node.call !== undefined) throw new TypeError("Unexpected Array construction child call.");
      if (progress.property !== undefined) {
        if (phase !== "prototype") throw new TypeError("Unexpected Array construction property operation.");
        reference(progress.property, ["object"]);
      }
      if (progress.lookup !== undefined) {
        if (phase !== "install") throw new TypeError("Unexpected Array construction prototype walk.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined && lookup.value !== null) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
    }
    if (node.operation === "Array.from") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Array.from frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index"], ["length", "observable", "iterable", "method", "result", "current", "nextResult", "lookup", "acquisition", "iterator", "property", "conversion", "growth", "failure", "closeMethod"]);
      const phase = String(progress.phase), index = integer(progress.index);
      if (!["lookup", "method", "acquire", "length", "length-number", "construct", "constructed", "step", "next", "done", "value", "element", "map", "charge", "define", "check", "length-set", "finish", "close-method", "close"].includes(phase))
        throw new TypeError("Invalid Array.from phase.");
      if (progress.observable !== undefined && typeof progress.observable !== "boolean" || progress.iterable !== undefined && typeof progress.iterable !== "boolean")
        throw new TypeError("Invalid Array.from input mode.");
      if (["lookup", "method", "length", "length-number", "construct", "constructed", "acquire"].includes(phase) && index !== 0)
        throw new TypeError("Invalid Array.from initial position.");
      if (progress.length !== undefined) {
        if (progress.iterable !== false || index > integer(progress.length)) throw new TypeError("Invalid Array.from length.");
      } else if (progress.iterable === false && !["length", "length-number"].includes(phase)) throw new TypeError("Missing Array.from length.");
      if (progress.result !== undefined) reference(progress.result, objectKinds);
      else if (!["lookup", "method", "length", "length-number", "construct"].includes(phase) && !(phase === "acquire" && progress.observable === false))
        throw new TypeError("Missing Array.from result.");
      if (["length-number", "map", "charge", "define"].includes(phase) !== Object.hasOwn(progress, "current"))
        throw new TypeError("Invalid Array.from current value.");
      if (phase === "done" || phase === "value") reference(progress.nextResult, objectKinds);
      else if (progress.nextResult !== undefined) throw new TypeError("Unexpected Array.from iterator result.");
      if (phase === "define" || phase === "check") integer(progress.growth);
      else if (progress.growth !== undefined) throw new TypeError("Unexpected Array.from growth.");
      if (phase === "close-method" || phase === "close") {
        if (!Object.hasOwn(progress, "failure")) throw new TypeError("Missing Array.from abrupt completion.");
      } else if (progress.failure !== undefined) throw new TypeError("Unexpected Array.from abrupt completion.");
      if (phase === "close") callable(progress.closeMethod);
      else if (progress.closeMethod !== undefined) throw new TypeError("Unexpected Array.from close method.");
      if (["lookup", "constructed", "step", "charge", "check", "finish"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected Array.from child call.");
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.conversion !== undefined) {
        if (phase !== "length-number") throw new TypeError("Unexpected Array.from conversion.");
        reference(progress.conversion, ["object"]);
      }
      if (progress.lookup !== undefined) {
        if (phase !== "lookup") throw new TypeError("Unexpected Array.from iterator lookup.");
        const lookup = record(reference(progress.lookup, ["object"]).entries);
        fields(lookup, [], ["value", "depth"]);
        if (lookup.value !== undefined) reference(lookup.value, objectKinds);
        if (lookup.depth !== undefined) integer(lookup.depth);
      }
      if (progress.acquisition !== undefined) {
        if (phase !== "acquire") throw new TypeError("Unexpected Array.from iterator acquisition.");
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid Array.from iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
        if (acquisition.lookup !== undefined) reference(acquisition.lookup, ["object"]);
      }
      if (progress.iterator !== undefined) {
        if (progress.iterable !== true || !["construct", "constructed", "step", "next", "done", "value", "map", "charge", "define", "check", "close-method", "close"].includes(phase))
          throw new TypeError("Unexpected Array.from iterator.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          if (!["construct", "constructed", "step", "next"].includes(phase)) callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid Array.from async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid Array.from iterator snapshot.");
      } else if (progress.iterable === true && ["step", "next", "done", "value", "map", "charge", "define", "check", "close-method", "close"].includes(phase))
        throw new TypeError("Missing Array.from iterator.");
    }
    if (node.operation === "Array.of") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid Array.of frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index"], ["result", "property"]);
      const phase = String(progress.phase), index = integer(progress.index);
      if (!["construct", "step", "define", "check", "length", "finish"].includes(phase) || index > maxArrayLength)
        throw new TypeError("Invalid Array.of position.");
      if (phase === "construct") {
        if (index !== 0 || progress.result !== undefined) throw new TypeError("Unexpected Array.of result.");
      } else reference(progress.result, objectKinds);
      if (["step", "check", "finish"].includes(phase) && node.call !== undefined) throw new TypeError("Unexpected Array.of child call.");
      if (progress.property !== undefined) {
        if (phase !== "define" && phase !== "length") throw new TypeError("Unexpected Array.of property operation.");
        reference(progress.property, ["object"]);
      }
    }
    if (["TypedArray.map", "TypedArray.filter", "TypedArray.slice", "TypedArray.subarray"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || node.conversion !== undefined) throw new TypeError("Invalid typed array species frame.");
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase);
      fields(progress, ["phase", "size", "start", "length", "index", "offset", "tracking", "kept"],
        ["candidate", "result", "element", "mapped", "number", "count", "bytes", "property", "conversion", "cost"]);
      const size = integer(progress.size), start = integer(progress.start), length = integer(progress.length), index = integer(progress.index);
      integer(progress.offset);
      const kept = array(reference(progress.kept, ["array"]).items);
      const selecting = ["select", "select-call", "selected", "selected-data"].includes(phase);
      const mapping = ["map", "map-call", "map-convert", "map-bigint", "map-store"].includes(phase);
      const copying = phase === "filter-copy" || phase === "slice" || phase === "slice-copy";
      if (!["start", "end", "constructor", "species", "construct", "allocate"].includes(phase) && !selecting && !mapping && !copying ||
          start > size || length > size || kept.length > size || typeof progress.tracking !== "boolean" ||
          selecting && node.operation !== "TypedArray.filter" || mapping && node.operation !== "TypedArray.map" ||
          phase === "filter-copy" && node.operation !== "TypedArray.filter" ||
          ["slice", "slice-copy"].includes(phase) && node.operation !== "TypedArray.slice" ||
          node.operation !== "TypedArray.filter" && kept.length !== 0)
        throw new TypeError("Invalid typed array species phase.");
      if (phase === "slice-copy") {
        if (typeof progress.bytes !== "boolean" || index > integer(progress.count)) throw new TypeError("Invalid typed array slice cursor.");
      } else if (progress.count !== undefined || progress.bytes !== undefined || index > (selecting ? size : length))
        throw new TypeError("Invalid typed array species cursor.");
      if (mapping || copying) reference(progress.result, ["float32array", "typedarray"]);
      else if (progress.result !== undefined) {
        if (phase !== "allocate") throw new TypeError("Unexpected typed array species result.");
        reference(progress.result, ["float32array", "typedarray"]);
      }
      if (["select-call", "selected", "selected-data", "map-call", "map-convert", "map-bigint", "map-store"].includes(phase) !== Object.hasOwn(progress, "element") ||
          ["selected", "selected-data", "map-convert", "map-bigint", "map-store"].includes(phase) !== Object.hasOwn(progress, "mapped") ||
          (phase === "map-store") !== Object.hasOwn(progress, "number")) throw new TypeError("Invalid typed array species callback values.");
      if (phase === "map-bigint") {
        const result = reference(progress.result, ["typedarray"]), cost = record(reference(progress.cost, ["object"]).entries);
        fields(cost, ["index"]);
        if (result.arrayType !== "BigInt64Array" && result.arrayType !== "BigUint64Array" ||
            !(typeof progress.mapped === "string" || typeof progress.mapped === "boolean") ||
            integer(cost.index) >= (typeof progress.mapped === "string" ? progress.mapped.length : 256))
          throw new TypeError("Invalid typed array map BigInt cost.");
      } else if (progress.cost !== undefined) throw new TypeError("Unexpected typed array map cost.");
      if (progress.property !== undefined) {
        if (phase !== "constructor" && phase !== "species") throw new TypeError("Unexpected typed array species lookup.");
        reference(progress.property, ["object"]);
      }
      if (progress.conversion !== undefined) {
        if (!["start", "end", "map-convert"].includes(phase)) throw new TypeError("Unexpected typed array species conversion.");
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value" ||
            conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array species conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
      }
      if (!["start", "end", "select-call", "constructor", "species", "construct", "map-call", "map-convert"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected typed array species child call.");
    }
    if (node.operation === "TypedArray.from") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid typed array from frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "values", "index"], ["length", "iterable", "current", "nextResult", "result", "acquisition", "iterator", "property", "conversion", "cost"]);
      const phase = String(progress.phase), index = integer(progress.index);
      if (!["acquire", "step", "next", "done", "value", "append", "check", "length", "length-number", "construct", "element-step", "element", "map", "convert", "bigint"].includes(phase))
        throw new TypeError("Invalid typed array from phase.");
      const values = array(reference(progress.values, ["array"]).items);
      if (progress.iterable !== undefined && progress.iterable !== true || progress.iterable === undefined && values.length !== 0)
        throw new TypeError("Invalid typed array from input list.");
      const elements = ["element-step", "element", "map", "convert", "bigint"].includes(phase);
      if (elements || phase === "construct") {
        const length = integer(progress.length);
        if (index > length || elements && phase !== "element-step" && index >= length || phase === "construct" && index !== 0 ||
            progress.iterable === true && values.length !== length)
          throw new TypeError("Invalid typed array from position.");
      } else if (index !== 0 || progress.length !== undefined) throw new TypeError("Unexpected typed array from length.");
      if (elements) reference(progress.result, ["float32array", "typedarray"]);
      else if (progress.result !== undefined) throw new TypeError("Unexpected typed array from result.");
      if (["step", "append", "check", "element-step", "bigint"].includes(phase) && node.call !== undefined)
        throw new TypeError("Unexpected typed array from call.");
      if (["append", "check", "length-number", "map", "convert", "bigint"].includes(phase) !== Object.hasOwn(progress, "current"))
        throw new TypeError("Invalid typed array from current value.");
      if (["done", "value", "append", "check"].includes(phase)) reference(progress.nextResult, objectKinds);
      else if (progress.nextResult !== undefined) throw new TypeError("Unexpected typed array from iteration result.");
      if (progress.property !== undefined) {
        if (!["acquire", "next", "done", "value", "length", "element", "length-number", "convert", "construct", "map"].includes(phase))
          throw new TypeError("Unexpected typed array from property.");
        reference(progress.property, ["object"]);
      }
      if (phase === "length-number" || phase === "convert") {
        const conversion = record(reference(progress.conversion, ["object"]).entries);
        fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
        if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
            conversion.fallback !== undefined && !absent(conversion.fallback) && conversion.fallback !== "string" && conversion.fallback !== "value")
          throw new TypeError("Invalid typed array from conversion.");
        if (conversion.property !== undefined) reference(conversion.property, ["object"]);
        if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid typed array from conversion entry.");
      } else if (progress.conversion !== undefined) throw new TypeError("Unexpected typed array from conversion.");
      if (phase === "bigint") {
        const result = reference(progress.result, ["typedarray"]), cost = record(reference(progress.cost, ["object"]).entries);
        fields(cost, ["index"]);
        if (result.arrayType !== "BigInt64Array" && result.arrayType !== "BigUint64Array" ||
            !(typeof progress.current === "string" || typeof progress.current === "boolean") ||
            integer(cost.index) >= (typeof progress.current === "string" ? progress.current.length : 256))
          throw new TypeError("Invalid typed array from BigInt cost.");
      } else if (progress.cost !== undefined) throw new TypeError("Unexpected typed array from BigInt cost.");
      if (phase === "acquire") {
        const acquisition = record(reference(progress.acquisition, ["object"]).entries);
        fields(acquisition, [], ["phase", "factory", "iteratorObject", "lookup"]);
        if (acquisition.lookup !== undefined) {
          const lookup = record(reference(acquisition.lookup, ["object"]).entries);
          fields(lookup, [], ["value", "depth"]);
          if (lookup.value !== undefined) reference(lookup.value, objectKinds);
          if (lookup.depth !== undefined) integer(lookup.depth);
        }
        if (acquisition.phase !== undefined && acquisition.phase !== "method" && acquisition.phase !== "next") throw new TypeError("Invalid typed array from iterator acquisition.");
        if (acquisition.factory !== undefined) callable(acquisition.factory);
        if (acquisition.phase === "next") reference(acquisition.iteratorObject, objectKinds);
      } else if (progress.acquisition !== undefined) throw new TypeError("Unexpected typed array from iterator acquisition.");
      if (["step", "next", "done", "value", "append", "check"].includes(phase)) {
        if (progress.iterable !== true) throw new TypeError("Missing typed array from iterable input.");
        const iterator = record(reference(progress.iterator, ["object"]).entries);
        if (iterator.kind === "guest") {
          fields(iterator, ["kind", "value", "next", "async"]);
          reference(iterator.value, objectKinds);
          // GetIterator captures next before IteratorStep checks callability.
          if (phase !== "step" && phase !== "next") callable(iterator.next);
          if (iterator.async !== false) throw new TypeError("Invalid typed array from async iterator.");
        } else if (iterator.kind === "builtin") {
          builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "float32array", "typedarray", "guest-generator", "collection-iterator", "regexp-iterator"]);
        } else throw new TypeError("Invalid typed array from iterator snapshot.");
      } else if (progress.iterator !== undefined) throw new TypeError("Unexpected typed array from iterator.");
    }
    if (node.operation === "TypedArray.of") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid typed array of frame.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "index"], ["result", "current", "cost"]);
      const phase = String(progress.phase), index = integer(progress.index);
      if (!["construct", "step", "value", "bigint"].includes(phase) || index > maxArrayLength)
        throw new TypeError("Invalid typed array of position.");
      if (phase === "construct") {
        if (index !== 0 || progress.result !== undefined) throw new TypeError("Unexpected typed array of result.");
      } else reference(progress.result, ["float32array", "typedarray"]);
      if (phase === "step" && node.call !== undefined) throw new TypeError("Unexpected typed array of step call.");
      if (phase === "bigint") {
        const result = reference(progress.result, ["typedarray"]);
        if (result.arrayType !== "BigInt64Array" && result.arrayType !== "BigUint64Array") throw new TypeError("Invalid typed array of BigInt result.");
        const cost = record(reference(progress.cost, ["object"]).entries);
        fields(cost, ["index"]);
        if (node.call !== undefined || node.conversion !== undefined || !(typeof progress.current === "string" || typeof progress.current === "boolean") ||
            integer(cost.index) >= (typeof progress.current === "string" ? progress.current.length : 256))
          throw new TypeError("Invalid typed array of BigInt cost.");
      } else if (progress.cost !== undefined) throw new TypeError("Unexpected typed array of BigInt cost.");
      if (phase !== "bigint" && Object.hasOwn(progress, "current")) throw new TypeError("Unexpected typed array of value.");
      if ((node.conversion !== undefined) !== (phase === "value")) throw new TypeError("Invalid typed array of conversion.");
    }
    if (["Number.toString", "Number.toFixed", "Number.toExponential", "Number.toPrecision"].includes(String(node.operation))) {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], ["result"]);
      if (!["argument", "finish"].includes(String(progress.phase)) || node.phase !== "key" || !absent(node.key) ||
          (progress.phase === "argument" ? node.conversion === undefined || progress.result !== undefined
            : node.conversion !== undefined || node.call !== undefined || typeof progress.result !== "string"))
        throw new TypeError("Invalid Number formatting conversion.");
    }
    if (node.operation === "BigInt.toString") {
      const progress = record(reference(node.state, ["object"]).entries), index = integer(progress.index);
      fields(progress, ["phase", "index"], ["radix"]);
      if (node.phase !== "key" || !absent(node.key) || !["radix", "format"].includes(String(progress.phase)))
        throw new TypeError("Invalid BigInt formatting phase.");
      if (progress.phase === "radix") {
        if (index !== 0 || progress.radix !== undefined || node.conversion === undefined) throw new TypeError("Invalid BigInt radix conversion.");
      } else if (node.call !== undefined || node.conversion !== undefined ||
          !(typeof progress.radix === "number" || record(progress.radix).kind === "number"))
        throw new TypeError("Invalid BigInt formatting progress.");
    }
    if (node.operation === "BigInt.asIntN" || node.operation === "BigInt.asUintN") {
      const progress = record(reference(node.state, ["object"]).entries), phase = String(progress.phase), index = integer(progress.index);
      fields(progress, ["phase", "index", ...(phase === "bits" ? [] : ["width"]), ...(["cost", "truncate"].includes(phase) ? ["value"] : [])]);
      if (node.phase !== "key" || !absent(node.key) || !["bits", "value", "cost", "truncate"].includes(phase))
        throw new TypeError("Invalid BigInt width phase.");
      if (phase !== "bits" && integer(progress.width) > Number.MAX_SAFE_INTEGER) throw new TypeError("Invalid BigInt width.");
      if (phase === "bits" || phase === "value") {
        if (index !== 0 || node.conversion === undefined) throw new TypeError("Invalid BigInt width conversion.");
      } else {
        if (node.call !== undefined || node.conversion !== undefined) throw new TypeError("Unexpected BigInt width conversion.");
        if (phase === "cost") {
          if (!(typeof progress.value === "string" || typeof progress.value === "boolean") || index >= (typeof progress.value === "string" ? progress.value.length : 256))
            throw new TypeError("Invalid BigInt width input cost.");
        } else {
          const value = record(progress.value);
          fields(value, ["kind", "value"]);
          validateBigIntData(value.value);
          if (value.kind !== "bigint" || index >= BigInt(value.value).toString(16).length)
            throw new TypeError("Invalid BigInt truncation cost.");
        }
      }
    }
    if (node.operation === "BigInt.create") {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", ...(progress.phase === "cost" ? ["value", "index"] : [])]);
      if (node.phase !== "key" || !absent(node.key) || !["value", "cost"].includes(String(progress.phase)))
        throw new TypeError("Invalid BigInt conversion phase.");
      if (progress.phase === "cost") {
        if (node.call !== undefined || node.conversion !== undefined ||
            !(typeof progress.value === "string" || typeof progress.value === "boolean" || typeof progress.value === "number" || record(progress.value).kind === "number") ||
            integer(progress.index) >= (typeof progress.value === "string" ? progress.value.length : 256))
          throw new TypeError("Invalid BigInt conversion cost.");
      } else if (node.conversion === undefined) throw new TypeError("Missing BigInt primitive conversion.");
    }
    if (["String.create", "Number.create", "Boolean.create"].includes(String(node.operation))) {
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase"], progress.phase === "prototype" || progress.phase === "admit" ? ["value"] : []);
      if (progress.phase !== "value" && progress.phase !== "prototype" && !(node.operation === "String.create" && progress.phase === "admit"))
        throw new TypeError("Invalid primitive constructor phase.");
      if ((progress.phase === "prototype" || progress.phase === "admit") && (node.conversion !== undefined ||
          (progress.phase === "admit" && node.call !== undefined) ||
          (node.operation === "Number.create" ? typeof progress.value !== "number" && record(progress.value).kind !== "number"
            : typeof progress.value !== (node.operation === "String.create" ? "string" : "boolean"))))
        throw new TypeError("Invalid primitive constructor value.");
    }
    validateDateFormatting();
    function validateDateFormatting(): void {
      if (!["Date.toISOString", "Date.toUTCString", "Date.toDateString", "Date.toTimeString", "Date.toString"].includes(String(node.operation))) return;
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["text"]);
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined ||
          typeof progress.text !== "string") throw new TypeError("Invalid Date formatting output.");
    }
    validateFunctionFormatting();
    function validateFunctionFormatting(): void {
      if (node.operation !== "Function.toString") return;
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["text"]);
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined ||
          typeof progress.text !== "string") throw new TypeError("Invalid Function formatting output.");
    }
    validateSymbolInput();
    function validateSymbolInput(): void {
      if (node.operation !== "Symbol.create" && node.operation !== "Symbol.for") return;
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, [], ["text"]);
      if (node.phase !== "key" || !absent(node.key) || (Object.hasOwn(progress, "text")
        ? typeof progress.text !== "string" || node.call !== undefined || node.conversion !== undefined
        : node.conversion === undefined)) throw new TypeError("Invalid Symbol input conversion.");
    }
    validateSymbolFormatting();
    function validateSymbolFormatting(): void {
      if (node.operation !== "Symbol.toString") return;
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["text"]);
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined ||
          typeof progress.text !== "string" || !progress.text.startsWith("Symbol(") || !progress.text.endsWith(")"))
        throw new TypeError("Invalid Symbol formatting output.");
    }
    validateBooleanFormatting();
    function validateBooleanFormatting(): void {
      if (node.operation !== "Boolean.toString") return;
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["text"]);
      if (node.phase !== "key" || !absent(node.key) || node.call !== undefined || node.conversion !== undefined ||
          (progress.text !== "true" && progress.text !== "false")) throw new TypeError("Invalid Boolean formatting output.");
    }
    if (node.operation === "Object.assign") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid object assignment continuation.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["target", "phase", "sourceIndex", "index", "keys", "value"], ["property"]);
      reference(progress.target, objectKinds);
      integer(progress.sourceIndex);
      if (!["source", "descriptor", "value", "set"].includes(String(progress.phase))) throw new TypeError("Invalid object assignment phase.");
      const keys = array(reference(progress.keys, ["array"]).items);
      for (const key of keys) if (typeof key !== "string") reference(key, ["symbol"]);
      const index = integer(progress.index);
      if (progress.phase === "source" ? index !== 0 || keys.length !== 0 : index >= keys.length)
        throw new TypeError("Invalid object assignment position.");
      if (progress.phase !== "set" && !absent(progress.value)) throw new TypeError("Invalid object assignment value.");
      if (progress.property !== undefined) reference(progress.property, ["object"]);
    }
    if (node.operation === "Class.construct" || node.operation === "Function.construct") {
      if (absent(node.state)) throw new TypeError(`Missing ${node.operation === "Class.construct" ? "class" : "function"} construction prefix state.`);
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["receiver", "phase", "selected"]);
      if ((progress.phase !== "prototype" && (progress.phase !== "install" || node.call !== undefined)) ||
          (progress.phase === "prototype" && !absent(progress.selected)) || progress.receiver === null)
        throw new TypeError(`Invalid ${node.operation === "Class.construct" ? "class" : "function"} construction prefix state.`);
      reference(progress.receiver, ["object", "guest-object"]);
      if (progress.phase === "install" && progress.selected !== null) reference(progress.selected, objectKinds);
    }
    if(node.conversion!==undefined) {
      const conversion=record(node.conversion);fields(conversion,["phase","index","hook"],["fallback","property","visited"]);
      if (conversion.property !== undefined) reference(conversion.property, ["object", "guest-object"]);
      if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid primitive conversion entry.");
      if(!["exotic-get","exotic-call","ordinary-get","ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index)>1 ||
        (conversion.fallback!==undefined && conversion.fallback!=="string" && conversion.fallback!=="value"))throw new TypeError("Invalid reflection key conversion.");
    }
    if (node.call === undefined && (node.operation === "Proxy.construct" || node.operation === "Proxy.apply")) {
      if (!absent(node.state) || record(reference(node.property, ["object"]).entries).proxy !== undefined &&
          record(reference(record(reference(node.property, ["object"]).entries).proxy, ["object"]).entries).ready === true)
        throw new TypeError("Invalid Proxy trap lookup checkpoint.");
    } else if (node.call === undefined && ["Function.apply", "Reflect.apply", "Reflect.construct"].includes(String(node.operation))) {
      const progress = record(reference(node.state, ["object"]).entries);
      const items = progress.phase === "items" || progress.phase === "item";
      fields(progress, ["phase", "property", "values", "index", ...(items ? ["length"] : [])],
        progress.phase === "length-number" ? ["raw", "conversion"] : []);
      if (!["length", "length-number", "items", "item"].includes(String(progress.phase))) throw new TypeError("Invalid argument preparation phase.");
      reference(progress.property, ["object"]);
      if (progress.conversion !== undefined) reference(progress.conversion, ["object"]);
      const index = integer(progress.index);
      if (array(reference(progress.values, ["array"]).items).length !== index ||
          (items ? index >= integer(progress.length) : index !== 0)) throw new TypeError("Invalid argument preparation position.");
    } else if (node.call === undefined && node.operation === "Import") {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid import preparation frame.");
      if (!absent(node.state)) {
        const progress = record(reference(node.state, ["object"]).entries);
        fields(progress, ["phase", "keys", "entries", "index"], ["property"]);
        if (!["keys", "descriptor", "value"].includes(String(progress.phase))) throw new TypeError("Invalid import attribute enumeration.");
        const keys = array(reference(progress.keys, ["array"]).items);
        for (const key of keys) if (typeof key !== "string") reference(key, ["symbol"]);
        const entries = array(reference(progress.entries, ["array"]).items);
        const index = integer(progress.index);
        if (index > keys.length || entries.length > index) throw new TypeError("Invalid import attribute position.");
        for (const entry of entries) if (array(reference(entry, ["array"]).items).length !== 2) throw new TypeError("Invalid import attribute entry.");
        if (progress.property !== undefined) reference(progress.property, ["object"]);
      }
    } else if (node.operation === "Host.output") {
      if (node.call !== undefined || node.conversion !== undefined || node.phase !== "key" || typeof node.key !== "string")
        throw new TypeError("Invalid host output continuation.");
      validateHostOutput(node.state, reference);
    } else if (node.operation === "Host.await") {
      if (node.call !== undefined || node.conversion !== undefined || node.phase !== "key" || !absent(node.key))
        throw new TypeError("Invalid joined host continuation.");
      reference(node.state, ["pending-promise", "guest-promise"]);
    } else if (node.operation === "Eval.parse") {
      if (node.call !== undefined || node.conversion !== undefined || node.phase !== "key" || !absent(node.key))
        throw new TypeError("Invalid eval compilation continuation.");
      const saved = reference(node.state, ["object", "dynamic-compilation"]);
      const progress = saved.kind === "object" ? record(saved.entries) : saved;
      if (saved.kind === "object") fields(progress, ["index"]);
      if (progress.parsing !== undefined || progress.syntax !== undefined && record(progress.syntax).kind !== "eval")
        throw new TypeError("Invalid pending eval compilation.");
      integer(progress.index);
    } else if (node.call === undefined && ["Reflect.ownKeys", "Object.getOwnPropertyNames", "Object.getOwnPropertySymbols"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state)) throw new TypeError("Invalid own-key continuation.");
      reference(node.property, ["object"]);
    } else if (node.call === undefined && ["Object.isExtensible", "Reflect.isExtensible", "Object.getPrototypeOf", "Reflect.getPrototypeOf", "Object.__proto__.get"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state)) throw new TypeError("Invalid property query continuation.");
      reference(node.property, ["object"]);
    } else if (node.call === undefined && ["Object.preventExtensions", "Reflect.preventExtensions", "Object.setPrototypeOf", "Reflect.setPrototypeOf", "Object.__proto__.set"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state)) throw new TypeError("Invalid reflection mutation continuation.");
      reference(node.property, ["object"]);
    } else if (node.call === undefined && ["Object.seal", "Object.freeze", "Object.isSealed", "Object.isFrozen"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key)) throw new TypeError("Invalid object integrity continuation.");
      const progress = record(reference(node.state, ["object"]).entries);
      fields(progress, ["phase", "keys", "index"], ["property", "writable"]);
      const mutation = node.operation === "Object.seal" || node.operation === "Object.freeze";
      if (!(mutation ? ["prevent", "keys", "descriptor", "define"] : ["extensible", "keys", "descriptor"]).includes(String(progress.phase)))
        throw new TypeError("Invalid object integrity phase.");
      const keys = array(reference(progress.keys, ["array"]).items);
      for (const key of keys) if (typeof key !== "string") reference(key, ["symbol"]);
      if (integer(progress.index) > keys.length ||
          (progress.phase === "prevent" || progress.phase === "extensible" || progress.phase === "keys") && keys.length !== 0)
        throw new TypeError("Invalid object integrity position.");
      if (progress.property !== undefined) reference(progress.property, ["object"]);
      if (progress.writable !== undefined && (progress.writable !== false || node.operation !== "Object.freeze" || progress.phase !== "define"))
        throw new TypeError("Invalid object integrity descriptor.");
    } else if (node.call === undefined && (node.operation === "ArrayBuffer.resize" || node.operation === "SharedArrayBuffer.grow")) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state) || node.conversion === undefined)
        throw new TypeError("Invalid buffer resize frame.");
    } else if (node.operation === "Date.now" || node.call === undefined && ["DisposableStack.create", "AsyncDisposableStack.create", "WeakRef.create", "FinalizationRegistry.create"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state) || node.call !== undefined || node.conversion !== undefined)
        throw new TypeError(node.operation === "Date.now" ? "Invalid Date.now clock frame." : "Invalid prototype construction frame.");
    } else if (node.call === undefined && node.operation === "String.iterator") {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state) || node.conversion === undefined)
        throw new TypeError("Invalid string iterator conversion.");
    } else if (node.call === undefined && ["StringIterator.next", "MapIterator.next", "SetIterator.next"].includes(String(node.operation))) {
      if (node.phase !== "key" || !absent(node.key) || !absent(node.state)) throw new TypeError("Invalid iterator step continuation.");
    } else if (node.call === undefined && node.operation === "Promise.catch") {
      if (!absent(node.state) || node.phase === "key" && !absent(node.key)) throw new TypeError("Invalid promise catch lookup continuation.");
      if (node.phase === "read") callable(node.key);
    } else if (node.phase === "key-admit") {
      if (node.conversion !== undefined || node.call !== undefined || !absent(node.state) &&
          !["Object.__defineGetter__", "Object.__defineSetter__", "Object.__lookupGetter__", "Object.__lookupSetter__"].includes(String(node.operation)))
        throw new TypeError("Invalid property key admission progress.");
      if (node.key !== null && typeof node.key === "object" && !absent(node.key) && !["number", "bigint"].includes(String(record(node.key).kind)))
        reference(node.key, ["symbol"]);
    } else if (node.call === undefined && ["Object.__defineGetter__", "Object.__defineSetter__", "Object.__lookupGetter__", "Object.__lookupSetter__"].includes(String(node.operation))) {
      if (node.phase === "key" && (node.conversion === undefined || !absent(node.key))) throw new TypeError("Invalid legacy accessor key conversion.");
    } else if (node.call === undefined && (node.operation === "Reflect.defineProperty" || node.operation === "Object.defineProperty") && absent(node.state)) {
      if (node.phase !== "key" || !absent(node.key) || node.operation === "Object.defineProperty" && node.conversion === undefined)
        throw new TypeError("Invalid field definition continuation.");
    } else if (node.call === undefined && (node.operation === "Reflect.get" || node.operation === "Reflect.set" || node.operation === "Reflect.has" || node.operation === "Reflect.deleteProperty" || node.operation === "Class.key" || node.operation === "Object.hasOwn" || node.operation === "Object.hasOwnProperty" || node.operation === "Object.propertyIsEnumerable" || node.operation === "Object.getOwnPropertyDescriptor" || node.operation === "Reflect.getOwnPropertyDescriptor")) {
      if (node.phase !== "read" && (node.phase !== "key" || node.conversion === undefined || !absent(node.key))) throw new TypeError("Invalid member operation continuation.");
      if (node.phase === "read" && typeof node.key !== "string") reference(node.key, ["symbol"]);
    } else if (node.call === undefined && (node.operation === "Promise.resolve" || budgetCheckpointOperations.has(String(node.operation)) && (!aggregateFactory || record(reference(node.state, ["object"]).entries).phase !== "capability"))) {
      if (absent(node.state)) throw new TypeError("Missing native operation continuation.");
    } else {
    const call=record(node.call);
    fields(call,["callee","thisValue","args"],["enter", "frame","consumer","sourceReference", "tail","getter","property","proxyTarget","construct","newTarget","constructThis","construction"]);
    if (call.enter !== undefined) validateCallEntry(call);
    sourceReference(call.sourceReference);
    if (call.property !== undefined) {
      if (call.getter !== true) throw new TypeError("Invalid saved property read.");
      reference(call.property, ["object", "guest-object"]);
    }
    callable(call.callee);reference(call.args,["array"]);
    if (call.enter !== true && (call.frame===undefined)===(call.consumer===undefined)) throw new TypeError("Invalid reflection child frame.");
    if(call.frame!==undefined) reference(call.frame,["guest-generator","native-string-frame","promise-then-frame","iterator-helper-frame", "reflection-frame"]);
    if(call.consumer!==undefined) reference(call.consumer,["iterator-consumer"]);
    for(const key of ["tail","getter","construct"]) if(call[key]!==undefined && call[key]!==true) throw new TypeError("Invalid reflection call flag.");
    if(call.newTarget!==undefined) callable(call.newTarget);
    if(call.construction!==undefined) reference(call.construction,["construction-environment"]);
    if(call.proxyTarget!==undefined) reference(call.proxyTarget,objectKinds);
    }
  } else if (node.kind === "promise-then-frame") {
    fields(node,["kind","phase","receiver","constructor","executor"],["call","property"]);
    if (node.property !== undefined) {
      if (node.phase === "capability") throw new TypeError("Unexpected Promise.then property lookup.");
      reference(node.property, ["object", "guest-object"]);
    }
    if (!["constructor","species","capability"].includes(String(node.phase))) throw new TypeError("Invalid Promise.then phase.");
    reference(node.receiver,["pending-promise","promise-reaction","guest-promise"]);
    if (!absent(node.executor)) reference(node.executor,["capability-executor"]);
    if (node.call === undefined) {
      if (node.phase === "capability" || !absent(node.executor)) throw new TypeError("Invalid Promise.then preparation.");
      if (node.phase === "species") reference(node.constructor, objectKinds);
      else if (!absent(node.constructor)) throw new TypeError("Unexpected Promise.then constructor.");
    } else {
    const call=record(node.call);
    fields(call,["callee","thisValue","args"],["enter", "frame","consumer","sourceReference", "tail","getter","property","proxyTarget","construct","newTarget","constructThis","construction"]);
    if (call.enter !== undefined) validateCallEntry(call);
    sourceReference(call.sourceReference);
    if (call.property !== undefined) {
      if (call.getter !== true) throw new TypeError("Invalid saved property read.");
      reference(call.property, ["object", "guest-object"]);
    }
    callable(call.callee);reference(call.args,["array"]);
    if (call.enter !== true && (call.frame===undefined)===(call.consumer===undefined)) throw new TypeError("Invalid Promise.then child frame.");
    if(call.frame!==undefined) reference(call.frame,["guest-generator","native-string-frame","promise-then-frame","iterator-helper-frame", "reflection-frame"]);
    if(call.consumer!==undefined) reference(call.consumer,["iterator-consumer"]);
    for(const key of ["tail","getter","construct"]) if(call[key]!==undefined && call[key]!==true) throw new TypeError("Invalid Promise.then call flag.");
    if(call.newTarget!==undefined) callable(call.newTarget);
    if(call.construction!==undefined) reference(call.construction,["construction-environment"]);
    if(call.proxyTarget!==undefined) reference(call.proxyTarget,objectKinds);
    }
  } else if (node.kind === "native-string-frame") {
    fields(node, ["kind", "method", "phase", "receiver", "value", "text", "separator", "index", "length"], ["call", "conversion", "property"]);
    const phases: Record<string, string[]> = {
      "object-to-string": ["array", "probe", "tag", "finish"], "array-to-string": ["method", "invoke"],
      "array-join": ["length", "length-number", "separator", "separator-admit", "step", "read", "value", "value-admit", "append"],
      "date-to-primitive": ["conversion"], "regexp-flags": ["flags"], "regexp-to-string": ["source", "source-string", "source-admit", "flags", "flags-string", "flags-admit", "finish"]
    };
    if (!Object.hasOwn(nativeStringPaths, String(node.method)) || !phases[String(node.method)]?.includes(String(node.phase)) ||
        typeof node.text !== "string" || typeof node.separator !== "string") throw new TypeError("Invalid native conversion frame.");
    integer(node.index); integer(node.length);
    if (node.method === "array-join" && node.phase === "value-admit" && typeof node.value !== "string")
      throw new TypeError("Invalid saved Array join text.");
    if (node.method === "regexp-to-string" && (node.phase === "source-admit" || node.phase === "flags-admit") && typeof node.value !== "string")
      throw new TypeError("Invalid saved RegExp text.");
    if (!(node.method === "object-to-string" && node.phase === "finish" && (node.receiver === null || absent(node.receiver))))
      reference(node.receiver, objectKinds);
    if (node.method === "object-to-string") {
      if (node.phase === "array") reference(node.value, ["guest-proxy"]);
      if (node.phase === "probe") {
        const lookup = record(reference(node.property, ["object"]).entries);
        fields(lookup, ["value", "depth"]);
        reference(lookup.value, objectKinds); integer(lookup.depth);
      }
      if (node.phase !== "tag" && node.call !== undefined) throw new TypeError("Unexpected object string conversion call.");
    }
    if (node.conversion !== undefined) {
      const conversion = record(node.conversion);
      fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
      if (conversion.property !== undefined) reference(conversion.property, ["object", "guest-object"]);
      if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid primitive conversion entry.");
      if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
          (conversion.fallback !== undefined && conversion.fallback !== "string" && conversion.fallback !== "value"))
        throw new TypeError("Invalid native primitive conversion progress.");
    }
    if (node.property !== undefined) {
      if (!(node.method === "array-join" && ["length", "read"].includes(String(node.phase))) &&
          !(node.method === "regexp-to-string" && ["source", "flags"].includes(String(node.phase))) &&
          !(node.method === "object-to-string" && ["probe", "tag"].includes(String(node.phase))))
        throw new TypeError("Invalid native conversion property lookup.");
      reference(node.property, ["object", "guest-object"]);
    }
    if (node.call !== undefined || node.method !== "array-join" && node.method !== "date-to-primitive" && node.method !== "regexp-to-string" && node.method !== "object-to-string") {
    const call = record(node.call);
    fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget"]);
    if (call.enter !== undefined) validateCallEntry(call);
    sourceReference(call.sourceReference);
    if (call.property !== undefined) {
      if (call.getter !== true) throw new TypeError("Invalid saved property read.");
      reference(call.property, ["object", "guest-object"]);
    }
    callable(call.callee); reference(call.args, ["array", "guest-array"]);
    if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
    if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
    if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid native conversion child frame.");
    if (call.tail !== undefined && call.tail !== true || call.getter !== undefined && call.getter !== true)
      throw new TypeError("Invalid native conversion call flags.");
    if (call.proxyTarget !== undefined) {
      if (call.getter !== true) throw new TypeError("Invalid native conversion Proxy getter.");
      reference(call.proxyTarget, objectKinds);
    }
    }
  } else if (node.kind === "iterator-consumer") {
    fields(node, ["kind", "method", "phase", "receiver", "callback", "next", "result", "value", "accumulator", "values", "closeMethod", "completion", "initialized", "throwing", "index"], ["call", "conversion", "visited", "property"]);
    if (node.visited !== undefined && node.visited !== true) throw new TypeError("Invalid iterator consumer visit.");
    if (node.property !== undefined) {
      if (!["next-method", "done", "value", "close-method"].includes(String(node.phase))) throw new TypeError("Invalid iterator consumer lookup phase.");
      reference(node.property, ["object"]);
    }
    if (!["toArray", "reduce", "forEach", "some", "every", "find", "includes", "join"].includes(String(node.method)) ||
        !["validate", "separator", "join-value", "next-method", "next", "done", "value", "callback", "close-method", "close"].includes(String(node.phase)) ||
        typeof node.initialized !== "boolean" || typeof node.throwing !== "boolean") throw new TypeError("Invalid iterator consumer progress.");
    integer(node.index);
    reference(node.receiver, objectKinds);
    reference(node.values, ["array", "guest-array"]);
    if (["done", "value", "callback"].includes(String(node.phase))) reference(node.result, objectKinds);
    if (node.conversion !== undefined) {
      if (node.method !== "join" || (node.phase !== "separator" && node.phase !== "join-value")) throw new TypeError("Invalid iterator conversion phase.");
      const conversion = record(node.conversion);
      fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
      if (conversion.property !== undefined) reference(conversion.property, ["object", "guest-object"]);
      if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid primitive conversion entry.");
      if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
          (conversion.fallback !== undefined && conversion.fallback !== "string" && conversion.fallback !== "value"))
        throw new TypeError("Invalid primitive conversion progress.");
    }
    if (node.call !== undefined) {
      const call = record(node.call);
      fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget"]);
      if (call.enter !== undefined) validateCallEntry(call);
      sourceReference(call.sourceReference);
      if (call.property !== undefined) {
        if (call.getter !== true) throw new TypeError("Invalid saved property read.");
        reference(call.property, ["object", "guest-object"]);
      }
      callable(call.callee);
      reference(call.args, ["array", "guest-array"]);
      if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
      if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
      if (call.frame !== undefined && call.consumer !== undefined) throw new TypeError("Conflicting iterator consumer frames.");
      if (call.tail !== undefined && call.tail !== true || call.getter !== undefined && call.getter !== true)
        throw new TypeError("Invalid iterator consumer call flags.");
      if ((["next-method", "done", "value", "close-method"].includes(String(node.phase)) ||
          node.conversion !== undefined && ["exotic-get", "ordinary-get"].includes(String(record(node.conversion).phase))) !== (call.getter === true))
        throw new TypeError("Invalid iterator consumer call phase.");
      if (call.proxyTarget !== undefined) {
        if (call.getter !== true) throw new TypeError("Invalid iterator consumer Proxy getter.");
        reference(call.proxyTarget, objectKinds);
      }
    }
  } else if (node.kind === "guest-function") {
    fields(node, ["kind", "astNodeId", "scope", "state"], ["name", "environment", "dynamicSource", "realm", "sourceReference"]);
    sourceReference(node.sourceReference);
    if (Object.hasOwn(node, "realm") && (!Number.isSafeInteger(node.realm) || (node.realm as number) < 1))
      throw new TypeError("Invalid function realm identity.");
    if (integer(node.astNodeId) < (node.dynamicSource === undefined ? 1 : 0)) throw new TypeError("Invalid guest AST identity.");
    if (node.dynamicSource !== undefined) reference(node.dynamicSource, ["guest-source", "guest-script", "builtin-source"]);
    reference(node.scope, ["scope-frame"]);
    if (Object.hasOwn(node, "name") && typeof node.name !== "string") throw new TypeError("Invalid guest function name.");
    if (Object.hasOwn(node, "environment")) {
      const environment = record(node.environment);
      fields(environment, [], ["homeObject", "newTarget", "construction", "classInitializer"]);
      if (environment.classInitializer !== undefined && (environment.classInitializer !== true || !Object.hasOwn(environment, "homeObject")))
        throw new TypeError("Invalid class initializer environment.");
      if (Object.hasOwn(environment, "homeObject")) reference(environment.homeObject);
      if (Object.hasOwn(environment, "newTarget")) callable(environment.newTarget);
      if (Object.hasOwn(environment, "construction")) reference(environment.construction, ["construction-environment"]);
    }
    state(node.state);
  } else if (node.kind === "guest-generator") {
    if (node.joinedAwait !== undefined) {
      reference(node.joinedAwait, ["pending-promise", "guest-promise"]);
      if (node.state !== "suspended" || node.checkpoint === true) throw new TypeError("Invalid joined host suspension.");
    }
    fields(node, ["kind", "state", "astNodeId", "async", "scope", "closureScope", "sent"], ["suspendedScope", "yieldNodeId", "environment", "blockScopes", "finallyCompletions", "statementCompletions", "expressionStates", "objectState", "asyncFunction", "syncFrame", "executionRoot", "checkpoint", "keptTargets", "joinedAwait", "driver", "awaitPhase", "dynamicSource", "resultPrototype", "realm", "sourceReference", "returnResolution", "completedNode"]);
    if (node.keptTargets !== undefined) {
      if (node.state !== "suspended") throw new TypeError("Job targets require a suspended frame.");
      for (const target of array(reference(node.keptTargets, ["array"]).items))
        if (weakTarget(target) === undefined) throw new TypeError("Invalid kept job target.");
    }
    sourceReference(node.sourceReference);
    if (node.completedNode !== undefined) {
      if (node.state !== "suspended" || node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true ||
          node.returnResolution !== undefined || node.joinedAwait !== undefined)
        throw new TypeError("Invalid completed node owner.");
      const completed = record(node.completedNode);
      fields(completed, ["result"], ["reference"]);
      const result = record(completed.result);
      fields(result, ["kind", "hasValue", "value"], ["nodeId", "label", "span", "stackFrames", "optionalChainShortCircuited", "tailCall"]);
      if (!["normal", "return", "throw", "break", "continue"].includes(String(result.kind)) || typeof result.hasValue !== "boolean" ||
          result.optionalChainShortCircuited !== undefined && (result.optionalChainShortCircuited !== true || result.kind !== "normal") ||
          result.label !== undefined && typeof result.label !== "string" ||
          result.nodeId !== undefined && (!Number.isSafeInteger(result.nodeId) || (result.nodeId as number) < 1 || !["break", "continue"].includes(String(result.kind))) ||
          result.stackFrames !== undefined && array(result.stackFrames).some(value => typeof value !== "string"))
        throw new TypeError("Invalid completed node result.");
      if (result.tailCall !== undefined) {
        if (result.kind !== "normal" && result.kind !== "return") throw new TypeError("Invalid completed tail call.");
        const call = record(result.tailCall);
        fields(call, ["callee", "thisValue", "args"], ["nodeId", "sourceReference", "constructThis", "construction"]);
        callable(call.callee); array(call.args); sourceReference(call.sourceReference);
        if (call.nodeId !== undefined && integer(call.nodeId) < 1) throw new TypeError("Invalid completed tail call identity.");
        if (call.construction !== undefined) reference(call.construction, ["construction-environment"]);
      }
      if (completed.reference !== undefined) {
        const ref = record(completed.reference);
        if (ref.kind === "binding") {fields(ref, ["kind", "name", "scope"]); reference(ref.scope, ["scope-frame"]);}
        else if (ref.kind === "object") {
          fields(ref, ["kind", "name", "object", "withEnvironment"], ["globalEnvironment"]);
          reference(ref.object, objectKinds);
          if (typeof ref.withEnvironment !== "boolean") throw new TypeError("Invalid completed binding receiver.");
          if (ref.globalEnvironment !== undefined) reference(ref.globalEnvironment, ["scope-frame"]);
        } else if (ref.kind === "unresolvable") fields(ref, ["kind", "name"]);
        else throw new TypeError("Invalid completed binding reference.");
        if (typeof ref.name !== "string") throw new TypeError("Invalid completed binding name.");
      }
    }
    if (node.returnResolution !== undefined) {
      const resolution = record(node.returnResolution);
      if (Object.hasOwn(resolution, "value")) {
        fields(resolution, ["value"], ["lookup"]);
        if (resolution.lookup !== undefined) {
          const lookup = record(reference(resolution.lookup, ["object"]).entries);
          fields(lookup, ["value", "depth"]);
          if (integer(lookup.depth) < 1) throw new TypeError("Invalid async return lookup depth.");
          reference(lookup.value, objectKinds);
        }
        if (node.asyncFunction !== true || node.executionRoot !== undefined || node.state !== "suspended" || (node.checkpoint !== true && node.syncFrame === undefined))
          throw new TypeError("Invalid async return inspection.");
      } else {
        fields(resolution, ["resolve", "frame"]);
        const resolver = reference(resolution.resolve, ["promise-resolver"]);
        const frame = reference(resolution.frame, ["reflection-frame"]);
        const progress = record(reference(frame.state, ["object"]).entries);
        if (node.asyncFunction !== true || node.executionRoot !== undefined || node.state !== "suspended" ||
            (node.checkpoint !== true && node.syncFrame === undefined) ||
            resolver.action === "rejected" || frame.operation !== "Promise.fulfill" || reference(resolver.promise) !== reference(progress.promise))
          throw new TypeError("Invalid async return resolution.");
      }
    }
    if (Object.hasOwn(node, "realm") && (!Number.isSafeInteger(node.realm) || (node.realm as number) < 1))
      throw new TypeError("Invalid generator realm identity.");
    if (node.resultPrototype !== undefined && node.resultPrototype !== null) reference(node.resultPrototype);
    if (node.dynamicSource !== undefined) reference(node.dynamicSource, ["guest-source", "guest-script", "builtin-source"]);
    if (node.statementCompletions !== undefined) {
      if (node.state !== "suspended") throw new TypeError("Invalid statement completion owner.");
      for (const [id, entry] of Object.entries(record(node.statementCompletions))) {
        if (!Number.isSafeInteger(Number(id)) || Number(id) < 0 || String(Number(id)) !== id) throw new TypeError("Invalid statement completion identity.");
        const completion = record(entry);
        fields(completion, ["hasValue", "value"]);
        if (typeof completion.hasValue !== "boolean") throw new TypeError("Invalid statement completion value.");
      }
    }
    if (node.syncFrame !== undefined) {
      const frame = record(node.syncFrame);
      fields(frame, ["stack"], ["parameters", "callee"]);
      if (frame.callee !== undefined) {
        reference(frame.callee, ["guest-function"]);
        if (frame.parameters === undefined) throw new TypeError("Missing generator activation parameters.");
      }
      if (frame.parameters !== undefined) {
        const parameters = record(frame.parameters);
        fields(parameters, ["args", "index"], ["rest", "initialize"]);
        if (parameters.initialize !== undefined && (parameters.initialize !== true || parameters.index !== 0 || parameters.rest !== undefined)) throw new TypeError("Invalid instance field initialization.");
        reference(parameters.args, ["array", "guest-array"]);
        if (parameters.rest !== undefined) reference(parameters.rest, ["array", "guest-array"]);
        if (integer(parameters.index) < 0 || node.executionRoot !== undefined)
          throw new TypeError("Invalid function parameter continuation.");
      }
      if (array(frame.stack).some(entry => typeof entry !== "string") || node.async !== false ||
          node.state !== "suspended" || array(node.sent).length !== 0 || node.driver !== undefined || node.awaitPhase !== undefined ||
          node.objectState !== undefined || node.resultPrototype !== undefined)
        throw new TypeError("Invalid synchronous function frame.");
    }
    if (node.checkpoint !== undefined && (node.checkpoint !== true || (node.async === true && node.asyncFunction !== true && node.driver === undefined) || node.state !== "suspended" || node.syncFrame !== undefined))
      throw new TypeError("Invalid execution checkpoint.");
    if (node.executionRoot !== undefined) {
      const root = record(node.executionRoot);
      fields(root, [], ["strict", "script", "moduleInstantiated", "entryPointArgs", "checkpoint"]);
      if (root.checkpoint !== undefined && (root.checkpoint !== true || node.state !== "suspended"))
        throw new TypeError("Invalid execution checkpoint.");
      if (root.entryPointArgs !== undefined && (integer(root.entryPointArgs) < 0 || node.astNodeId !== 0))
        throw new TypeError("Invalid entry point frame.");
      if (node.syncFrame !== undefined) {
        if (node.asyncFunction !== undefined) throw new TypeError("Invalid eval execution frame.");
        reference(node.dynamicSource, ["guest-script"]);
        if (node.astNodeId !== 0 || root.script !== true || typeof root.strict !== "boolean" ||
            root.moduleInstantiated !== undefined || root.entryPointArgs !== undefined)
          throw new TypeError("Invalid eval execution frame.");
      }
      if ((node.syncFrame === undefined && node.asyncFunction !== true) || (root.strict !== undefined && typeof root.strict !== "boolean") ||
          (root.script !== undefined && root.script !== true) || (root.moduleInstantiated !== undefined && typeof root.moduleInstantiated !== "boolean"))
        throw new TypeError("Invalid execution root frame.");
    }
    if (node.asyncFunction !== undefined && (node.asyncFunction !== true || node.async !== false)) throw new TypeError("Invalid async function suspension frame.");
    if (node.driver !== undefined && (node.async !== true || reference(reference(node.driver, ["async-generator-driver"]).generator) !== node)) throw new TypeError("Invalid async generator frame owner.");
    if (node.awaitPhase !== undefined && (node.driver === undefined || node.state !== "suspended" || !["await", "yield", "return", "resume-return"].includes(String(node.awaitPhase)))) throw new TypeError("Invalid async generator await phase.");
    if (Object.hasOwn(node, "objectState")) state(node.objectState);
    if (!["start", "running", "suspended", "done"].includes(String(node.state)) || typeof node.async !== "boolean" || integer(node.astNodeId) < (node.dynamicSource === undefined && node.executionRoot === undefined ? 1 : 0))
      throw new TypeError("Invalid generator state.");
    reference(node.scope, ["scope-frame"]);
    reference(node.closureScope, ["scope-frame"]);
    if (Object.hasOwn(node, "suspendedScope")) reference(node.suspendedScope, ["scope-frame"]);
    if (Object.hasOwn(node, "blockScopes")) {
      for (const [id, scope] of Object.entries(record(node.blockScopes))) {
        if (integer(Number(id)) < (node.executionRoot === undefined ? 1 : 0) || String(Number(id)) !== id) throw new TypeError("Invalid generator block identity.");
        reference(scope, ["scope-frame"]);
      }
    }
    if (Object.hasOwn(node, "expressionStates")) {
      for (const [id, raw] of Object.entries(record(node.expressionStates))) {
        if (integer(Number(id)) < 1 || String(Number(id)) !== id) throw new TypeError("Invalid expression identity.");
        const expression = record(raw);
        if (expression.kind === "array-pattern" || expression.kind === "object-pattern") {
          if (Object.hasOwn(expression, "superReceiver") && (!Object.hasOwn(expression, "referenceObject") ||
              (expression.phase !== "binding" && expression.phase !== "value") || expression.privateName !== undefined ||
              expression.referenceScope !== undefined || expression.referenceUnresolvable !== undefined))
            throw new TypeError("Invalid super pattern reference.");
          if (expression.referenceScope !== undefined || expression.referenceUnresolvable !== undefined) {
            if (!Object.hasOwn(expression, "referenceObject") || !absent(expression.referenceObject) ||
                typeof expression.referenceKey !== "string" || expression.privateName !== undefined ||
                (expression.referenceScope !== undefined && expression.referenceUnresolvable !== undefined))
              throw new TypeError("Invalid pattern binding reference.");
            if (expression.referenceScope !== undefined) reference(expression.referenceScope, ["scope-frame"]);
            if (expression.referenceUnresolvable !== undefined && expression.referenceUnresolvable !== true)
              throw new TypeError("Invalid unresolvable pattern reference.");
          }
        }
        if (expression.kind === "update" && expression.frame === undefined || ["unary", "binary", "identifier-assignment", "member-assignment"].includes(String(expression.kind)) || expression.kind === "template" && expression.phase === "string" || (expression.kind === "object-pattern" || expression.kind === "object") && expression.conversion !== undefined) {
          if (expression.kind !== "template" && expression.kind !== "object-pattern" && expression.kind !== "object" && expression.index !== undefined && expression.phase !== "compute") throw new TypeError("Unexpected BigInt operation progress.");
          if (expression.phase === "compute") {
            if (!["unary", "update", "binary", "identifier-assignment", "member-assignment"].includes(String(expression.kind)) ||
                expression.frame !== undefined || expression.call !== undefined || expression.conversion !== undefined ||
                record(expression.kind === "update" ? expression.current : expression.value).kind !== "bigint" ||
                !["unary", "update"].includes(String(expression.kind)) && record(expression.right).kind !== "bigint" ||
                node.checkpoint !== true && node.syncFrame === undefined && record(node.executionRoot ?? {}).checkpoint !== true)
              throw new TypeError("Invalid BigInt operation progress.");
            integer(expression.index);
          } else if (expression.kind !== "update" && expression.kind !== "unary" && expression.kind !== "template" && expression.phase === undefined) {
            if (expression.call !== undefined || expression.conversion !== undefined || (expression.kind !== "binary" && expression.right !== undefined))
              throw new TypeError("Unexpected operand conversion state.");
          } else {
            if (expression.kind !== "update" && expression.kind !== "unary" && expression.kind !== "template" && expression.kind !== "object-pattern" && expression.kind !== "object") {
              if (!Object.hasOwn(expression, "right")) throw new TypeError("Missing right operand.");
              if (!["left", "right"].includes(String(expression.phase)) || expression.frame !== undefined ||
                  Object.hasOwn(expression, "value") !== (expression.phase === "right")) throw new TypeError("Invalid binary conversion phase.");
            }
            reference(expression.kind === "object-pattern" || expression.kind === "object" ? expression.key : expression.kind === "update" ? expression.current : expression.kind === "unary" || expression.kind === "template" ? expression.value : expression.phase === "left" ? (expression.kind === "binary" ? expression.left : expression.current) : expression.right, objectKinds);
            if (expression.phase === "right" && expression.value !== null && typeof expression.value === "object" && !absent(expression.value) &&
                !["number", "bigint"].includes(String(record(expression.value).kind))) reference(expression.value, ["symbol"]);
            const conversion = record(expression.conversion);
            fields(conversion, ["phase", "index", "hook"], ["fallback", "property", "visited"]);
            if (conversion.property !== undefined) reference(conversion.property, ["object", "guest-object"]);
            if (conversion.visited !== undefined && conversion.visited !== true) throw new TypeError("Invalid primitive conversion entry.");
            if (!["exotic-get", "exotic-call", "ordinary-get", "ordinary-call"].includes(String(conversion.phase)) || integer(conversion.index) > 1 ||
                conversion.fallback !== undefined && conversion.fallback !== "string" && conversion.fallback !== "value")
              throw new TypeError("Invalid binary primitive conversion.");
            if (expression.call === undefined) {
              if (node.checkpoint !== true && node.syncFrame === undefined && record(node.executionRoot ?? {}).checkpoint !== true)
                throw new TypeError("Primitive conversion requires a checkpoint or child frame.");
            } else {
              const call = record(expression.call);
              fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget", "construct", "newTarget", "constructThis", "construction"]);
              if (call.enter !== undefined) validateCallEntry(call);
              sourceReference(call.sourceReference);
              callable(call.callee); reference(call.args, ["array", "guest-array"]);
              if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid binary conversion child frame.");
              if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
              if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
              for (const key of ["tail", "getter", "construct"]) if (call[key] !== undefined && call[key] !== true) throw new TypeError("Invalid binary conversion call flag.");
              if (call.property !== undefined) {
                if (call.getter !== true) throw new TypeError("Invalid saved property read.");
                reference(call.property, ["object", "guest-object"]);
              }
              if (call.newTarget !== undefined) callable(call.newTarget);
              if (call.construction !== undefined) reference(call.construction, ["construction-environment"]);
              if (call.proxyTarget !== undefined) reference(call.proxyTarget, objectKinds);
            }
          }
        }
        if (expression.kind === "binding") {
          fields(expression, ["kind", "phase", "lookupPhase", "scope", "frame"],
            ["globalEnvironment", "unscopables", "referenceKind", "referenceScope", "object", "withEnvironment"]);
          if (!["resolve", "has", "get", "delete"].includes(String(expression.phase)) ||
              !["scope", "has", "unscopables", "blocked"].includes(String(expression.lookupPhase)))
            throw new TypeError("Invalid binding lookup phase.");
          reference(expression.scope, ["scope-frame"]);
          if (expression.globalEnvironment !== undefined) reference(expression.globalEnvironment, ["scope-frame"]);
          const resolving = expression.phase === "resolve";
          if (resolving ? expression.referenceKind !== undefined : !["binding", "object", "unresolvable"].includes(String(expression.referenceKind)))
            throw new TypeError("Invalid binding reference kind.");
          if ((expression.referenceKind === "binding") !== (expression.referenceScope !== undefined) ||
              (expression.referenceKind === "object") !== (expression.object !== undefined) ||
              (expression.referenceKind === "object") !== (typeof expression.withEnvironment === "boolean"))
            throw new TypeError("Invalid binding reference target.");
          if (expression.referenceScope !== undefined) reference(expression.referenceScope, ["scope-frame"]);
          if (expression.object !== undefined) reference(expression.object, objectKinds);
          const operation = expression.phase === "delete" ? "Reflect.deleteProperty" :
            expression.phase === "has" || resolving && expression.lookupPhase === "has" ? "Reflect.has" : "Reflect.get";
          if (reference(expression.frame, ["reflection-frame"]).operation !== operation)
            throw new TypeError("Invalid binding operation frame.");
        } else if (expression.kind === "regex-literal") {
          fields(expression, ["kind", "index", "parser"]);
          integer(expression.index);
          reference(expression.parser, ["object"]);
        } else if (expression.kind === "bigint-literal") {
          fields(expression, ["kind", "index"]);
          integer(expression.index);
          if (node.yieldNodeId !== Number(id) || node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
            throw new TypeError("Invalid BigInt literal checkpoint.");
        } else if (expression.kind === "update") {
          fields(expression, ["kind", "current", "referenceKind"], ["value", "phase", "index", "conversion", "call", "frame", "referenceScope", "object", "property", "superReceiver", "privateName"]);
          if (expression.phase !== undefined && (expression.phase !== "compute" || expression.frame !== undefined) ||
              expression.index !== undefined && expression.phase !== "compute") throw new TypeError("Invalid update computation phase.");
          if (!["binding", "object", "member"].includes(String(expression.referenceKind)) ||
              Object.hasOwn(expression, "referenceScope") !== (expression.referenceKind === "binding") ||
              Object.hasOwn(expression, "object") !== (expression.referenceKind !== "binding") ||
              Object.hasOwn(expression, "property") !== (expression.referenceKind !== "binding" && expression.privateName === undefined))
            throw new TypeError("Invalid update reference.");
          if (expression.referenceScope !== undefined) reference(expression.referenceScope, ["scope-frame"]);
          if (expression.object !== undefined && expression.object !== null && typeof expression.object === "object" && !absent(expression.object) &&
              !["number", "bigint"].includes(String(record(expression.object).kind))) reference(expression.object);
          if (expression.property !== undefined && typeof expression.property !== "string") reference(expression.property, ["symbol"]);
          if (expression.referenceKind !== "member" && (expression.privateName !== undefined || Object.hasOwn(expression, "superReceiver")) ||
              expression.privateName !== undefined && (typeof expression.privateName !== "string" || Object.hasOwn(expression, "superReceiver")))
            throw new TypeError("Invalid private or super update reference.");
          if ((expression.frame !== undefined) !== Object.hasOwn(expression, "value")) throw new TypeError("Invalid update write progress.");
          if (expression.frame !== undefined) {
            if (!["Reflect.set", ...(expression.referenceKind === "object" ? ["Reflect.has"] : [])].includes(String(reference(expression.frame, ["reflection-frame"]).operation)) || expression.call !== undefined || expression.conversion !== undefined)
              throw new TypeError("Invalid update write frame.");
            for (const value of [expression.current, expression.value]) if (typeof value !== "number" &&
                (value === null || typeof value !== "object" || !["number", "bigint"].includes(String(record(value).kind))))
              throw new TypeError("Invalid numeric update value.");
          }
        } else if (expression.kind === "await") {
          fields(expression, ["kind", "value", "frame"], ["phase"]);
          if (expression.phase !== undefined && !["yield", "return", "resume-return"].includes(String(expression.phase)))
            throw new TypeError("Invalid await preparation phase.");
          if (reference(expression.frame, ["reflection-frame"]).operation !== "Promise.resolve")
            throw new TypeError("Invalid await preparation frame.");
        } else if (expression.kind === "unary") {
          fields(expression, ["kind", "value"], ["conversion", "call", "phase", "index"]);
          if (expression.phase !== undefined && expression.phase !== "compute") throw new TypeError("Invalid unary computation phase.");
        } else if (expression.kind === "binary") {
          fields(expression, ["kind", "left"], ["right", "frame", "phase", "value", "index", "conversion", "call"]);
          if ((expression.frame !== undefined || expression.phase !== undefined) !== Object.hasOwn(expression, "right")) throw new TypeError("Invalid binary operation progress.");
          if (expression.frame !== undefined && !["Reflect.has", "instanceof"].includes(String(reference(expression.frame, ["reflection-frame"]).operation)))
            throw new TypeError("Invalid binary operation frame.");
          if (expression.phase === undefined && (expression.value !== undefined || expression.conversion !== undefined || expression.call !== undefined))
            throw new TypeError("Unexpected binary conversion progress.");
        } else if (expression.kind === "field") {
          fields(expression, ["kind", "value", "frame"]);
          if (reference(expression.frame, ["reflection-frame"]).operation !== "Reflect.defineProperty") throw new TypeError("Invalid field definition frame.");
        } else if (expression.kind === "class") {
          fields(expression, ["kind", "phase", "scope", "parent", "prototypeParent", "keys", "index"], ["frame", "classValue", "initializerScope", "privateScope"]);
          if (!["heritage", "prototype", "keys", "key", "static"].includes(String(expression.phase))) throw new TypeError("Invalid class phase.");
          if ((expression.phase === "prototype" || expression.phase === "key") !== (expression.frame !== undefined)) throw new TypeError("Invalid class operation frame.");
          if (expression.frame !== undefined && reference(expression.frame, ["reflection-frame"]).operation !== (expression.phase === "prototype" ? "Class.heritage" : "Class.key")) throw new TypeError("Invalid class operation.");
          if (expression.phase === "prototype" && (absent(expression.parent) || expression.parent === null || !absent(expression.prototypeParent) || expression.index !== 0 || array(expression.keys).length !== 0)) throw new TypeError("Invalid pending class heritage.");
          if (expression.phase === "static") {
            reference(expression.classValue, ["guest-class"]);
            reference(expression.initializerScope, ["scope-frame"]);
          } else if (expression.classValue !== undefined || expression.initializerScope !== undefined) throw new TypeError("Unexpected class initializer.");
          reference(expression.scope, ["scope-frame"]);
          if (expression.privateScope !== undefined) {
            if (expression.phase === "heritage" || expression.phase === "prototype") throw new TypeError("Unexpected class private environment.");
            reference(expression.privateScope, ["scope-frame"]);
          }
          integer(expression.index);
          for (const key of array(expression.keys)) if (typeof key !== "string") reference(key, ["symbol"]);
          if (expression.phase === "heritage" && (expression.index !== 0 || array(expression.keys).length !== 0 ||
              !absent(expression.parent) || !absent(expression.prototypeParent))) throw new TypeError("Invalid class heritage state.");
          if (!absent(expression.parent) && expression.parent !== null) callable(expression.parent);
          if (expression.parent === null && expression.prototypeParent !== null) throw new TypeError("Invalid null class heritage.");
          if (!absent(expression.prototypeParent) && expression.prototypeParent !== null) reference(expression.prototypeParent, objectKinds);
        } else if (expression.kind === "dynamic-import") {
          fields(expression,["kind","source"],["phase","options","specifier","attributes","frame","capability","entries"]);
          if (expression.phase !== undefined) {
            if (!["specifier","with","attributes","load"].includes(String(expression.phase)) ||
                !Object.hasOwn(expression,"options") || reference(expression.frame,["reflection-frame"]).operation !== "Import")
              throw new TypeError("Invalid dynamic import state.");
            if (expression.phase === "load") {
              for (const entry of array(expression.entries)) {
                const pair = array(entry);
                if (pair.length !== 2 || pair.some(value => typeof value !== "string")) throw new TypeError("Invalid import attribute entry.");
              }
            } else if (expression.entries !== undefined) throw new TypeError("Unexpected completed import attributes.");
            const capability = record(expression.capability);
            fields(capability,["promise","resolve","reject"]);
            reference(capability.promise,["pending-promise"]);
            reference(capability.resolve,["promise-resolver"]);
            reference(capability.reject,["promise-resolver"]);
            if (expression.phase !== "specifier" && typeof expression.specifier !== "string")
              throw new TypeError("Missing dynamic import specifier.");
          } else if (Object.keys(expression).length !== 2) throw new TypeError("Invalid dynamic import options state.");
        } else if (expression.kind === "declaration") {
          fields(expression, ["kind", "index"], ["phase", "value", "call", "property"]);
          integer(expression.index);
          if (expression.phase !== undefined) {
            if (!["sync", "async"].includes(String(expression.phase)) || node.yieldNodeId !== Number(id))
              throw new TypeError("Invalid resource acquisition phase.");
            reference(expression.value, objectKinds);
            if (expression.property !== undefined) reference(expression.property, ["object"]);
            if (expression.call === undefined) {
              if (expression.property === undefined || node.checkpoint !== true && node.syncFrame === undefined && record(node.executionRoot ?? {}).checkpoint !== true)
                throw new TypeError("Missing resource acquisition progress.");
            } else {
              const call = record(expression.call);
              fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget", "construct", "newTarget", "constructThis", "construction"]);
              if (call.enter !== undefined) validateCallEntry(call);
              sourceReference(call.sourceReference);
              callable(call.callee); reference(call.args, ["array", "guest-array"]);
              if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid resource acquisition child frame.");
              if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
              if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
              for (const key of ["tail", "getter", "construct"]) if (call[key] !== undefined && call[key] !== true) throw new TypeError("Invalid resource acquisition call flag.");
              if (call.getter !== true && call.tail !== true) throw new TypeError("Invalid resource acquisition getter.");
              if (call.property !== undefined) reference(call.property, ["object", "guest-object"]);
              if (call.newTarget !== undefined) callable(call.newTarget);
              if (call.construction !== undefined) reference(call.construction, ["construction-environment"]);
              if (call.proxyTarget !== undefined) reference(call.proxyTarget, objectKinds);
            }
          } else if (expression.property !== undefined || expression.call !== undefined || Object.hasOwn(expression, "value")) throw new TypeError("Unexpected resource acquisition state.");
        } else if (expression.kind === "pattern-source") {
          fields(expression, ["kind", "value"]);
        } else if (expression.kind === "object-pattern") {
          fields(expression, ["kind", "phase", "index", "excludedKeys", "key", "current"], ["referenceObject", "referenceKey", "privateName", "referenceScope", "referenceUnresolvable", "superReceiver", "property", "call", "conversion"]);
          if (expression.privateName !== undefined && (typeof expression.privateName !== "string" || !Object.hasOwn(expression, "referenceObject"))) throw new TypeError("Invalid private pattern reference.");
          integer(expression.index);
          if (!["key", "key-convert", "key-admit", "reference", "value", "binding"].includes(String(expression.phase)) ||
              Object.hasOwn(expression, "referenceObject") !== Object.hasOwn(expression, "referenceKey")) throw new TypeError("Invalid object pattern state.");
          for (const key of array(expression.excludedKeys)) if (typeof key !== "string") reference(key, ["symbol"]);
          if (expression.phase === "key-convert" || expression.phase === "key-admit") {
            if (node.yieldNodeId !== Number(id) || expression.property !== undefined || Object.hasOwn(expression, "referenceObject"))
              throw new TypeError("Invalid pattern key conversion position.");
            if (expression.conversion === undefined) {
              if (expression.call !== undefined) throw new TypeError("Missing pattern key conversion.");
              if (expression.key !== null && typeof expression.key === "object" && !absent(expression.key) &&
                  !["number", "bigint"].includes(String(record(expression.key).kind))) reference(expression.key, ["symbol"]);
              if (node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
                throw new TypeError("Missing pattern key checkpoint.");
            } else if (expression.phase !== "key-convert") throw new TypeError("Unexpected completed pattern key conversion.");
          } else {
            if (expression.conversion !== undefined || expression.call !== undefined && expression.phase !== "value") throw new TypeError("Unexpected pattern key conversion.");
            if (!absent(expression.key) && typeof expression.key !== "string") reference(expression.key, ["symbol"]);
          }
          if (Object.hasOwn(expression, "referenceObject") && expression.phase !== "binding" && expression.phase !== "value") throw new TypeError("Invalid prepared object pattern reference.");
          if (expression.property !== undefined) {
            if (expression.phase !== "value" || node.yieldNodeId !== Number(id)) throw new TypeError("Invalid object pattern read state.");
            reference(expression.property, ["object"]);
          }
          if (expression.call !== undefined && expression.phase === "value") {
            if (expression.property === undefined) throw new TypeError("Invalid object pattern call position.");
            const call = record(expression.call);
            fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget"]);
            if (call.enter !== undefined) validateCallEntry(call);
            sourceReference(call.sourceReference);
            callable(call.callee); reference(call.args, ["array"]);
            if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid object pattern call frame.");
            if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
            if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
            for (const flag of ["tail", "getter"]) if (call[flag] !== undefined && call[flag] !== true) throw new TypeError("Invalid object pattern call flag.");
            if (call.property !== undefined) reference(call.property, ["object"]);
            if (call.proxyTarget !== undefined) reference(call.proxyTarget, objectKinds);
          } else if (expression.property !== undefined && node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
            throw new TypeError("Missing object pattern checkpoint.");
        } else if (expression.kind === "iterator-acquire") {
          fields(expression, ["kind", "value", "async", "factory"], ["call", "fromSync", "phase", "iteratorObject", "lookup", "property"]);
          if (expression.property !== undefined) {
            const lookup = record(reference(expression.property, ["object"]).entries);
            if (expression.phase === undefined || expression.lookup !== undefined || !["init", "accessor", "invariant"].includes(String(lookup.phase)) ||
                lookup.phase === "accessor" && expression.call === undefined)
              throw new TypeError("Invalid iterator acquisition property lookup.");
          }
          if (expression.lookup !== undefined) {
            const lookup = record(expression.lookup);
            fields(lookup, ["value", "depth"]);
            if (integer(lookup.depth) < 1 || expression.call !== undefined) throw new TypeError("Invalid iterator lookup progress.");
            reference(lookup.value, objectKinds);
          }
          if (typeof expression.async !== "boolean" || (expression.fromSync !== undefined && (expression.fromSync !== true || expression.async !== true)) || node.yieldNodeId !== Number(id))
            throw new TypeError("Invalid iterator acquisition protocol.");
          if (expression.phase !== undefined && expression.phase !== "method" && expression.phase !== "next") throw new TypeError("Invalid iterator acquisition property.");
          if (expression.phase === "method") {
            if (!absent(expression.factory)) throw new TypeError("Invalid pending iterator method.");
          } else if (expression.phase === "next" || expression.call !== undefined || !absent(expression.factory)) callable(expression.factory);
          if (expression.phase === "next") reference(expression.iteratorObject, objectKinds);
          else if (expression.iteratorObject !== undefined) throw new TypeError("Unexpected acquired iterator.");
          if (expression.call === undefined) {
            if (node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
              throw new TypeError("Missing iterator acquisition checkpoint.");
          } else {
            const call = record(expression.call);
            fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "property"]);
            if (call.enter !== undefined) validateCallEntry(call);
            if (call.property !== undefined && reference(call.property) !== reference(expression.property))
              throw new TypeError("Invalid iterator acquisition property call.");
            sourceReference(call.sourceReference);
            if (call.tail !== undefined && call.tail !== true) throw new TypeError("Invalid tail invocation.");
            callable(call.callee);
            if (array(reference(call.args, ["array"]).items).length !== 0 && call.tail !== true &&
                (call.property === undefined || record(reference(call.property, ["object"]).entries).phase === "accessor"))
              throw new TypeError("Invalid iterator factory arguments.");
            if (call.consumer !== undefined) {
              reference(call.consumer, ["iterator-consumer"]);
              if (call.frame !== undefined) throw new TypeError("Conflicting iterator operation frames.");
            } else {
              const frame = reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
              if (!["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(frame.kind)) && ((frame.syncFrame === undefined && (frame.joinedAwait === undefined && (frame.checkpoint !== true || frame.asyncFunction === true))) || frame.state !== "suspended"))
                throw new TypeError("Invalid iterator factory frame.");
            }
          }
        } else if (expression.kind === "for-of-array" || expression.kind === "for-of-iterator" || expression.kind === "array-pattern" || expression.kind === "yield-delegate" || expression.kind === "spread") {
          if (expression.call !== undefined && record(expression.call).proxyTarget !== undefined) {
            const call = record(expression.call);
            const read = record(expression.iterator).read === undefined ? undefined : record(record(expression.iterator).read);
            if (call.getter !== true || (expression.iteration === undefined && read === undefined))
              throw new TypeError("Invalid iterator Proxy result read.");
            const target = reference(call.proxyTarget, objectKinds);
            if (call.tail !== true) {
              const args = array(reference(call.args, ["array"]).items);
              if (args.length !== 3 || reference(args[0]) !== target || args[1] !== (read?.property ?? expression.read) ||
                  reference(args[2]) !== reference(read?.iteration ?? expression.iteration))
                throw new TypeError("Invalid iterator Proxy get arguments.");
              reference(call.thisValue, objectKinds);
            }
          }
          if (expression.kind === "spread") {
            fields(expression, ["kind", "value", "values", "iterator"], ["call", "iteration", "read", "phase", "current"]);
            reference(expression.values, ["array"]);
            if (expression.phase === "admit") {
              if (!Object.hasOwn(expression, "current") || expression.call !== undefined || expression.iteration !== undefined || expression.read !== undefined ||
                  node.yieldNodeId !== Number(id) || (node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true))
                throw new TypeError("Invalid spread admission continuation.");
            } else {
              if (expression.phase !== undefined || Object.hasOwn(expression, "current")) throw new TypeError("Invalid spread admission phase.");
              const call = record(expression.call);
              fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "proxyTarget"]);
              if (call.enter !== undefined) validateCallEntry(call);
              sourceReference(call.sourceReference);
                if (call.tail !== undefined && call.tail !== true) throw new TypeError("Invalid tail invocation.");
              if (expression.iteration !== undefined) {
                reference(expression.iteration, objectKinds);
                if (!["done", "value"].includes(String(expression.read)) || call.getter !== true) throw new TypeError("Invalid spread result read.");
              } else if (expression.read !== undefined || call.getter !== undefined) throw new TypeError("Missing spread result.");
              callable(call.callee);
              if (array(reference(call.args, ["array"]).items).length !== 0 && call.tail !== true && call.proxyTarget === undefined) throw new TypeError("Invalid spread iterator arguments.");
              if (call.consumer !== undefined) {
                reference(call.consumer, ["iterator-consumer"]);
                if (call.frame !== undefined) throw new TypeError("Conflicting iterator operation frames.");
              } else {
                const frame = reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
                if (!["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(frame.kind)) && ((frame.syncFrame === undefined && frame.joinedAwait === undefined && (frame.checkpoint !== true || frame.asyncFunction === true)) || frame.state !== "suspended"))
                  throw new TypeError("Invalid spread iterator frame.");
              }
            }
          } else if (expression.kind === "yield-delegate") {
            const adapter = record(expression.iterator);
            const operationCheckpoint = expression.property !== undefined || adapter.kind === "async-from-sync" && (adapter.operation !== undefined || (adapter.read !== undefined && record(adapter.read).lookup !== undefined));
            fields(expression, ["kind", "async", "value", "current", "iterator"], ["phase", "awaitState", "completion", "call", "iteration", "read", "done", "frame", "awaited", "property"]);
            if (expression.property !== undefined) {
              const lookup = record(reference(expression.property, ["object"]).entries);
              if (adapter.kind !== "guest" || !["await", "close", "read"].includes(String(expression.phase)) || expression.frame !== undefined || expression.awaitState !== undefined ||
                  !["init", "accessor", "invariant"].includes(String(lookup.phase)) ||
                  lookup.phase === "accessor" && (expression.call === undefined || record(expression.call).getter !== true))
                throw new TypeError("Invalid delegated operation lookup.");
            }
            if (expression.frame !== undefined) {
              if (expression.async !== true || expression.call !== undefined || !["await", "close", "return", "resume-return"].includes(String(expression.phase)) ||
                  !Object.hasOwn(expression, "awaited") || reference(expression.frame, ["reflection-frame"]).operation !== "Promise.resolve")
                throw new TypeError("Invalid delegated await preparation.");
            } else if (Object.hasOwn(expression, "awaited")) throw new TypeError("Unexpected delegated await operand.");
            if (typeof expression.async !== "boolean") throw new TypeError("Invalid delegated yield protocol.");
            if (expression.phase === "read") {
              reference(expression.iteration, objectKinds);
              if (!["done", "value"].includes(String(expression.read)) || expression.property === undefined && record(expression.call).getter !== true ||
                  (expression.read === "value" ? typeof expression.done !== "boolean" : expression.done !== undefined))
                throw new TypeError("Invalid delegated result read.");
            } else if (expression.iteration !== undefined || expression.read !== undefined || expression.done !== undefined) throw new TypeError("Unexpected delegated result.");
            if (expression.phase !== undefined) {
              if (!["await", "close", "return", "resume-return", "read"].includes(String(expression.phase)) || (expression.call === undefined && expression.frame === undefined && !operationCheckpoint && (expression.async !== true || node.awaitPhase !== (expression.phase === "resume-return" ? "resume-return" : "await"))) || node.yieldNodeId !== Number(id))
                throw new TypeError("Invalid delegated iterator wait position.");
              const completion = record(expression.completion);
              fields(completion, ["type", "value"]);
              if (!["normal", "return", "throw"].includes(String(completion.type)) || (expression.phase === "close" && completion.type !== "throw") || ((expression.phase === "return" || expression.phase === "resume-return") && completion.type !== "return"))
                throw new TypeError("Invalid delegated iterator completion.");
              if (expression.call !== undefined) {
                if (expression.phase === "return" || expression.phase === "resume-return" || expression.awaitState !== undefined) throw new TypeError("Invalid delegated call phase.");
                const call = record(expression.call);
                fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "proxyTarget", "property"]);
                if (call.enter !== undefined) validateCallEntry(call);
                sourceReference(call.sourceReference);
                if (call.getter !== undefined && (call.getter !== true || (completion.type === "normal" && expression.phase !== "read" && record(expression.iterator).read === undefined && record(expression.iterator).cleanup === undefined))) throw new TypeError("Invalid iterator getter invocation.");
              if (call.tail !== undefined && call.tail !== true) throw new TypeError("Invalid tail invocation.");
                callable(call.callee);
                const args = array(reference(call.args, ["array"]).items);
                if (call.tail !== true && call.proxyTarget === undefined &&
                    (call.property === undefined || record(reference(call.property, ["object"]).entries).phase === "accessor") && (expression.phase === "close" || call.getter || record(expression.iterator).cleanup !== undefined || (adapter.operation !== undefined && record(adapter.operation).close === true) ? args.length !== 0 : args.length !== 1))
                  throw new TypeError("Invalid delegated call arguments.");
                if (call.tail !== true && call.getter !== true && expression.phase !== "close" && record(expression.iterator).cleanup === undefined && !(adapter.operation !== undefined && record(adapter.operation).close === true) && !Object.is(args[0], completion.value)) {
                  const actual = record(args[0]);
                  const expected = record(completion.value);
                  const entries = Object.entries(expected);
                  if (entries.length !== Object.keys(actual).length || entries.some(([key, value]) => !Object.is(actual[key], value)))
                    throw new TypeError("Invalid delegated call argument value.");
                }
                if (call.consumer !== undefined) {
                  reference(call.consumer, ["iterator-consumer"]);
                  if (call.frame !== undefined) throw new TypeError("Conflicting iterator operation frames.");
                } else {
                  const frame = reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
                  if (!["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(frame.kind)) && ((frame.syncFrame === undefined && frame.joinedAwait === undefined && (frame.checkpoint !== true || frame.asyncFunction === true)) || frame.state !== "suspended"))
                    throw new TypeError("Invalid delegated call frame.");
                }
              } else if (expression.phase === "return" || expression.phase === "resume-return") {
                if (expression.awaitState !== undefined) throw new TypeError("Unexpected delegated return iterator state.");
              } else if (!operationCheckpoint) {
              const awaiting = record(expression.awaitState);
              if (awaiting.kind === "result") fields(awaiting, ["kind"]);
              else if (awaiting.kind === "value") {
                fields(awaiting, ["kind", "done", "closeOnReject"], ["result"]);
                if (Object.hasOwn(awaiting, "result") && awaiting.result !== true) throw new TypeError("Invalid iterator result continuation.");
                if (typeof awaiting.done !== "boolean" || typeof awaiting.closeOnReject !== "boolean" ||
                    awaiting.closeOnReject !== (expression.phase === "await" && completion.type !== "return" && !awaiting.done))
                  throw new TypeError("Invalid delegated async-from-sync continuation.");
              } else throw new TypeError("Invalid delegated iterator await kind.");
              }
            } else if (expression.awaitState !== undefined || expression.completion !== undefined || expression.call !== undefined)
              throw new TypeError("Unexpected delegated iterator continuation fields.");
          } else if (expression.kind === "array-pattern") {
            fields(expression, ["kind", "phase", "index", "done", "current", "iterator"], ["referenceObject", "referenceKey", "privateName", "referenceScope", "referenceUnresolvable", "superReceiver", "values", "call", "closeCompletion", "closeProperty", "readProperty", "iteration", "read"]);
            if ((expression.phase === "value" && expression.call === undefined && expression.readProperty === undefined) ||
                (expression.phase !== "value" && expression.values !== undefined))
              throw new TypeError("Invalid pattern value continuation.");
            if (expression.readProperty !== undefined && expression.call === undefined &&
                (node.yieldNodeId !== Number(id) || node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true))
              throw new TypeError("Missing pattern result checkpoint.");
            if (expression.iteration !== undefined) {
              reference(expression.iteration, objectKinds);
              if (expression.phase !== "value" || expression.done !== false || !["done", "value"].includes(String(expression.read)) || (expression.call === undefined ? expression.readProperty === undefined : record(expression.call).getter !== true))
                throw new TypeError("Invalid iterator result read.");
            } else if (expression.read !== undefined || expression.readProperty !== undefined) throw new TypeError("Missing iterator result.");
            if (expression.values !== undefined) reference(expression.values, ["array", "guest-array"]);
            if (expression.call !== undefined) {
              if (expression.phase !== "value" && expression.phase !== "close") throw new TypeError("Invalid pattern iterator call phase.");
              const call = record(expression.call);
              fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget"]);
              if (call.enter !== undefined) validateCallEntry(call);
              sourceReference(call.sourceReference);
              if (call.getter !== undefined && (call.getter !== true || (expression.phase !== "close" && expression.iteration === undefined))) throw new TypeError("Invalid iterator getter invocation.");
              if (call.tail !== undefined && call.tail !== true) throw new TypeError("Invalid tail invocation.");
              callable(call.callee);
              if (array(reference(call.args, ["array"]).items).length !== 0 && call.tail !== true && call.proxyTarget === undefined &&
                  (call.property === undefined || record(reference(call.property, ["object"]).entries).phase === "accessor"))
                throw new TypeError("Invalid pattern iterator arguments.");
              if (call.property !== undefined && (call.getter !== true || (expression.closeProperty ?? expression.readProperty) === undefined ||
                  reference(call.property, ["object"]) !== reference(expression.closeProperty ?? expression.readProperty, ["object"])))
                throw new TypeError("Invalid pattern property lookup owner.");
              if (call.consumer !== undefined) {
                reference(call.consumer, ["iterator-consumer"]);
                if (call.frame !== undefined) throw new TypeError("Conflicting iterator operation frames.");
              } else {
                const frame = reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
                if (!["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(frame.kind)) && ((frame.syncFrame === undefined && frame.joinedAwait === undefined && (frame.checkpoint !== true || frame.asyncFunction === true)) || frame.state !== "suspended"))
                  throw new TypeError("Invalid pattern iterator frame.");
              }
            }
            if (expression.phase === "close") {
              if (expression.done !== true || expression.call === undefined && expression.closeProperty === undefined || expression.values !== undefined || Object.hasOwn(expression, "referenceObject"))
                throw new TypeError("Invalid pattern close state.");
              const completion = record(expression.closeCompletion);
              fields(completion, ["kind", "hasValue", "value"], ["span", "stackFrames", "label"]);
              if (!["normal", "return", "throw", "break", "continue"].includes(String(completion.kind)) || typeof completion.hasValue !== "boolean")
                throw new TypeError("Invalid pattern close completion.");
              if (completion.label !== undefined && typeof completion.label !== "string") throw new TypeError("Invalid pattern close label.");
              if (completion.stackFrames !== undefined && array(completion.stackFrames).some(frame => typeof frame !== "string")) throw new TypeError("Invalid pattern close stack.");
            } else if (expression.closeCompletion !== undefined || expression.closeProperty !== undefined) throw new TypeError("Unexpected pattern close completion.");
            if ((expression.closeProperty ?? expression.readProperty) !== undefined) {
              if (expression.closeProperty !== undefined && expression.readProperty !== undefined) throw new TypeError("Conflicting pattern property reads.");
              const lookup = record(reference(expression.closeProperty ?? expression.readProperty, ["object"]).entries);
              if (!["init", "accessor", "invariant"].includes(String(lookup.phase))) throw new TypeError("Invalid pattern property lookup phase.");
              if (lookup.phase === "accessor") {
                callable(lookup.result);
                if (expression.call === undefined || record(expression.call).getter !== true) throw new TypeError("Missing pattern property getter.");
              }
            }
            if (expression.privateName !== undefined && (typeof expression.privateName !== "string" || !Object.hasOwn(expression, "referenceObject"))) throw new TypeError("Invalid private pattern reference.");
            if (!["reference", "value", "binding", "close"].includes(String(expression.phase)) || typeof expression.done !== "boolean" ||
                Object.hasOwn(expression, "referenceObject") !== Object.hasOwn(expression, "referenceKey")) throw new TypeError("Invalid array pattern state.");
          } else {
            fields(expression, ["kind", "phase", "current", "index", "scope",
            ...(expression.kind === "for-of-array" ? ["values"] : ["value", "iterator", "async"])], ["awaitState", "closeCompletion", "call", "iteration", "read", "frame", "awaited", "closeProperty", "readProperty"]);
            if (expression.frame !== undefined) {
              if (expression.kind !== "for-of-iterator" || expression.async !== true || expression.call !== undefined ||
                  !["next", "close"].includes(String(expression.phase)) || !Object.hasOwn(expression, "awaited") ||
                  reference(expression.frame, ["reflection-frame"]).operation !== "Promise.resolve")
                throw new TypeError("Invalid iterator await preparation.");
            } else if (Object.hasOwn(expression, "awaited")) throw new TypeError("Unexpected iterator await operand.");
            if (!["left", "body", "next", "close", "read"].includes(String(expression.phase))) throw new TypeError("Invalid for-of phase.");
            if (expression.phase === "read") {
              reference(expression.iteration, objectKinds);
              if (expression.kind !== "for-of-iterator" || !["done", "value"].includes(String(expression.read)) || (expression.readProperty === undefined && record(expression.call).getter !== true))
                throw new TypeError("Invalid for-of result read.");
            } else if (expression.iteration !== undefined || expression.read !== undefined) throw new TypeError("Unexpected for-of result.");
            if (expression.call !== undefined) {
              if (expression.kind !== "for-of-iterator" || (expression.phase !== "next" && expression.phase !== "close" && expression.phase !== "read") || expression.awaitState !== undefined)
                throw new TypeError("Invalid iterator call suspension.");
              const call = record(expression.call);
              fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "proxyTarget", "property"]);
              if (call.enter !== undefined) validateCallEntry(call);
              if (call.property !== undefined && (call.getter !== true || (expression.closeProperty ?? expression.readProperty ?? (record(expression.iterator).read as {lookup?: unknown} | undefined)?.lookup) === undefined ||
                  reference(call.property, ["object"]) !== reference(expression.closeProperty ?? expression.readProperty ?? (record(expression.iterator).read as {lookup?: unknown} | undefined)?.lookup, ["object"])))
                throw new TypeError("Invalid iterator property lookup owner.");
              sourceReference(call.sourceReference);
              if (call.getter !== undefined && (call.getter !== true || (expression.phase !== "close" && expression.phase !== "read" && record(expression.iterator).read === undefined && record(expression.iterator).cleanup === undefined))) throw new TypeError("Invalid iterator getter invocation.");
              if (call.tail !== undefined && call.tail !== true) throw new TypeError("Invalid tail invocation.");
              callable(call.callee);
              if (array(reference(call.args, ["array"]).items).length !== 0 && call.tail !== true && call.proxyTarget === undefined &&
                  (call.property === undefined || record(reference(call.property, ["object"]).entries).phase === "accessor"))
                throw new TypeError("Invalid iterator call arguments.");
              if (call.consumer !== undefined) {
                reference(call.consumer, ["iterator-consumer"]);
                if (call.frame !== undefined) throw new TypeError("Conflicting iterator operation frames.");
              } else {
                const frame = reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
                if (!["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(frame.kind)) && ((frame.syncFrame === undefined && frame.joinedAwait === undefined && (frame.checkpoint !== true || frame.asyncFunction === true)) || frame.state !== "suspended"))
                  throw new TypeError("Invalid iterator call frame.");
              }
            } else if ((expression.phase === "next" || expression.phase === "close" && expression.closeProperty === undefined) &&
                (record(expression.iterator).read as {lookup?: unknown} | undefined)?.lookup === undefined) {
              if (expression.kind !== "for-of-iterator" || expression.async !== true) throw new TypeError("Invalid async iterator suspension.");
              const awaiting = record(expression.awaitState);
              if (awaiting.kind === "result") fields(awaiting, ["kind"]);
              else if (awaiting.kind === "value") {
                fields(awaiting, ["kind", "done", "closeOnReject"], ["result"]);
                if (Object.hasOwn(awaiting, "result") && awaiting.result !== true) throw new TypeError("Invalid iterator result continuation.");
                if (typeof awaiting.done !== "boolean" || typeof awaiting.closeOnReject !== "boolean" || awaiting.closeOnReject !== (expression.phase === "next" && !awaiting.done))
                  throw new TypeError("Invalid async-from-sync continuation.");
              } else throw new TypeError("Invalid iterator await kind.");
            } else if (Object.hasOwn(expression, "awaitState")) throw new TypeError("Unexpected iterator await state.");
            if (expression.phase === "close") {
              const completion = record(expression.closeCompletion);
              fields(completion, ["kind", "hasValue", "value"], ["span", "stackFrames", "label"]);
              if (!["normal", "return", "throw", "break", "continue"].includes(String(completion.kind)) || typeof completion.hasValue !== "boolean")
                throw new TypeError("Invalid iterator close completion.");
              if (completion.label !== undefined && typeof completion.label !== "string") throw new TypeError("Invalid iterator close label.");
              if (completion.stackFrames !== undefined && array(completion.stackFrames).some(frame => typeof frame !== "string")) throw new TypeError("Invalid iterator close stack.");
            } else if (Object.hasOwn(expression, "closeCompletion")) throw new TypeError("Unexpected iterator close completion.");
            if (expression.closeProperty !== undefined) {
              if (expression.kind !== "for-of-iterator" || expression.phase !== "close" || expression.awaitState !== undefined || expression.frame !== undefined)
                throw new TypeError("Invalid iterator close lookup.");
              const lookup = record(reference(expression.closeProperty, ["object"]).entries);
              if (!["init", "accessor", "invariant"].includes(String(lookup.phase))) throw new TypeError("Invalid iterator property lookup phase.");
              if (lookup.phase === "accessor") {
                callable(lookup.result);
                if (expression.call === undefined || record(expression.call).getter !== true) throw new TypeError("Missing iterator property getter.");
              }
            }
            if (expression.readProperty !== undefined) {
              if (expression.kind !== "for-of-iterator" || expression.phase !== "read" || expression.closeProperty !== undefined)
                throw new TypeError("Invalid iterator result lookup.");
              const lookup = record(reference(expression.readProperty, ["object"]).entries);
              if (!["init", "accessor", "invariant"].includes(String(lookup.phase))) throw new TypeError("Invalid iterator result lookup phase.");
              if (lookup.phase === "accessor" && (expression.call === undefined || record(expression.call).getter !== true))
                throw new TypeError("Missing iterator result getter.");
            }
            reference(expression.scope, ["scope-frame"]);
          }
          if (expression.kind !== "yield-delegate" && expression.kind !== "spread") integer(expression.index);
          if (expression.kind === "for-of-array") reference(expression.values, ["array", "guest-array"]);
          else {
            let iterator = record(expression.iterator);
            let depth = 0;
            let protocol = false;
            while (iterator.kind === "async-from-sync") {
              if (++depth > 1) throw new TypeError("Invalid nested async iterator adapter.");
              fields(iterator, ["kind", "inner"], ["read", "cleanup", "prepare", "operation"]);
              if (iterator.operation !== undefined) {
                const operation = record(iterator.operation);
                fields(operation, ["method"], ["close", "lookup"]);
                if (expression.kind !== "yield-delegate" || expression.phase !== "await" ||
                    !["return", "throw"].includes(String(operation.method)) || operation.method !== record(expression.completion).type ||
                    (operation.close !== undefined && (operation.close !== true || operation.method !== "throw")) ||
                    iterator.read !== undefined || iterator.prepare !== undefined || iterator.cleanup !== undefined)
                  throw new TypeError("Invalid async-from-sync operation.");
                if (operation.lookup !== undefined) {
                  const lookup = record(reference(operation.lookup, ["object"]).entries);
                  if (!["init", "accessor", "invariant"].includes(String(lookup.phase)) ||
                      (lookup.phase === "accessor" && (expression.call === undefined || record(expression.call).getter !== true)))
                    throw new TypeError("Invalid iterator operation lookup.");
                } else if (expression.call === undefined) throw new TypeError("Missing iterator operation call.");
              }
              if (iterator.prepare !== undefined) {
                const preparation = record(iterator.prepare);
                fields(preparation, ["value", "done"], ["result"]);
                if (preparation.result !== undefined && (preparation.result !== true || preparation.done !== true))
                  throw new TypeError("Invalid async-from-sync return preparation.");
                const awaiting = record(expression.awaitState);
                if (iterator.read !== undefined || iterator.cleanup !== undefined || expression.frame === undefined ||
                    (expression.kind !== "for-of-iterator" && expression.kind !== "yield-delegate") ||
                    (expression.kind === "yield-delegate" && expression.phase === "close") ||
                    typeof preparation.done !== "boolean" || awaiting.kind !== "value" || awaiting.done !== preparation.done || awaiting.result !== true)
                  throw new TypeError("Invalid async-from-sync value preparation.");
                if (!Object.is(preparation.value, expression.awaited)) {
                  const actual = record(preparation.value), expected = record(expression.awaited);
                  if (Object.keys(actual).length !== Object.keys(expected).length ||
                      Object.entries(expected).some(([key, value]) => !Object.is(actual[key], value)))
                    throw new TypeError("Invalid async-from-sync preparation operand.");
                }
              }
              if (iterator.cleanup !== undefined) {
                const cleanup = record(iterator.cleanup);
                fields(cleanup, ["reason", "callee"], ["getter"]);
                callable(cleanup.callee);
                if ((expression.kind !== "for-of-iterator" && expression.kind !== "yield-delegate") || expression.iteration !== undefined || iterator.read !== undefined ||
                    (expression.kind === "for-of-iterator" ? expression.phase !== "next" : expression.phase !== "await" || record(expression.completion).type === "return") ||
                    (cleanup.getter !== undefined && cleanup.getter !== true) || cleanup.getter !== record(expression.call).getter)
                  throw new TypeError("Invalid async-from-sync error cleanup.");
              }
              if (iterator.read !== undefined) {
                const read = record(iterator.read);
                fields(read, ["iteration", "property"], ["getter", "lookup", "done", "proxyTarget"]);
                if (read.proxyTarget !== undefined && reference(read.proxyTarget, objectKinds) !== reference(record(expression.call).proxyTarget, objectKinds))
                  throw new TypeError("Invalid async-from-sync Proxy target.");
                reference(read.iteration, objectKinds);
                if (read.lookup !== undefined) {
                  if (expression.kind !== "for-of-iterator" && expression.kind !== "yield-delegate") throw new TypeError("Invalid iterator read lookup owner.");
                  const lookup = record(reference(read.lookup, ["object"]).entries);
                  if (!["init", "accessor", "invariant"].includes(String(lookup.phase))) throw new TypeError("Invalid iterator read lookup phase.");
                  if (lookup.phase === "accessor" && (expression.call === undefined || record(expression.call).getter !== true))
                    throw new TypeError("Missing iterator result getter.");
                }
                if (read.getter !== undefined) callable(read.getter);
                else if (read.lookup === undefined) throw new TypeError("Missing iterator read state.");
                if ((expression.kind !== "for-of-iterator" && expression.kind !== "yield-delegate") || expression.iteration !== undefined ||
                    !["next", "await", "close"].includes(String(expression.phase)) || (read.lookup === undefined && record(expression.call).getter !== true) ||
                    !["done", "value"].includes(String(read.property)) || (read.property === "value" ? typeof read.done !== "boolean" : read.done !== undefined))
                  throw new TypeError("Invalid async-from-sync result read.");
              }
              iterator = record(iterator.inner);
              protocol = true;
            }
            if (((expression.kind === "for-of-iterator" && expression.awaitState !== undefined && (expression.phase === "next" || expression.phase === "close")) ||
                 (expression.kind === "yield-delegate" && expression.awaitState !== undefined && expression.call === undefined && expression.phase !== undefined && expression.phase !== "return" && expression.phase !== "resume-return")) &&
                record(expression.awaitState).kind !== (depth === 1 ? "value" : "result"))
              throw new TypeError("Iterator await state does not match its adapter.");
            if (iterator.kind === "guest") {
              fields(iterator, ["kind", "value", "next", "async"]);
              if (typeof iterator.async !== "boolean") throw new TypeError("Invalid iterator protocol.");
              if (depth > 0 && iterator.async) throw new TypeError("Invalid async-from-sync source.");
              protocol ||= iterator.async;
              reference(iterator.value);
              callable(iterator.next);
            } else if (iterator.kind === "builtin") {
              const target = builtinIterator(iterator, ["array", "guest-array", "arguments", "guest-arguments", "mapped-arguments", "map", "set", "guest-generator", "collection-iterator", "regexp-iterator"]);
              if (typeof iterator.value === "string" && (iterator.index as number) > iterator.value.length)
                throw new TypeError("Invalid string iterator cursor.");
              if (target !== undefined) {
                if (["guest-generator", "collection-iterator", "regexp-iterator"].includes(String(target.kind)) && iterator.index !== 0)
                  throw new TypeError("Invalid stateful iterator cursor.");
                if ((target.kind === "map" && (iterator.index as number) > array(target.entries).length) ||
                    (target.kind === "set" && (iterator.index as number) > array(target.values).length))
                  throw new TypeError("Invalid collection iterator cursor.");
                if (target.kind === "guest-generator" && target.async === true) {
                  if (depth > 0) throw new TypeError("Invalid async-from-sync generator.");
                  protocol = true;
                }
              }
            } else throw new TypeError("Invalid iterator continuation.");
            if ((expression.kind === "array-pattern" || expression.kind === "spread" ? false : expression.async) !== protocol) throw new TypeError("Invalid iterator protocol.");
          }
        } else if (expression.kind === "for-in") {
          fields(expression, ["kind", "object", "keys", "index", "scope"], ["phase", "traversal", "call"]);
          if (Object.hasOwn(expression, "phase") && !["keys", "check", "left", "body"].includes(String(expression.phase))) throw new TypeError("Invalid for-in phase.");
          const collecting = expression.phase === "keys";
          const traversing = collecting || expression.phase === "check";
          if (array(expression.keys).some(key => typeof key !== "string") ||
              (collecting ? integer(expression.index) !== 0 : integer(expression.index) >= array(expression.keys).length)) throw new TypeError("Invalid for-in continuation.");
          reference(expression.scope, ["scope-frame"]);
          if (expression.traversal !== undefined) {
            if (!traversing || node.yieldNodeId !== Number(id)) throw new TypeError("Invalid for-in traversal position.");
            const traversal = record(reference(expression.traversal, ["object"]).entries);
            fields(traversal, ["current", "depth", "phase"], ["seen", "property"]);
            if (traversal.current !== null) reference(traversal.current, objectKinds);
            integer(traversal.depth);
            if (![collecting ? "keys" : "descriptor", "prototype"].includes(String(traversal.phase))) throw new TypeError("Invalid for-in traversal phase.");
            if (collecting) {
              const seen = record(reference(traversal.seen, ["object"]).entries);
              if (Object.values(seen).some(value => value !== true)) throw new TypeError("Invalid visited for-in keys.");
            } else if (traversal.seen !== undefined) throw new TypeError("Unexpected for-in key collection.");
            if (traversal.property !== undefined) reference(traversal.property, ["object"]);
          } else if (traversing) throw new TypeError("Missing for-in traversal.");
          if (expression.call !== undefined) {
            if (!traversing) throw new TypeError("Invalid for-in operation position.");
            const call = record(expression.call);
            fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget"]);
            if (call.enter !== undefined) validateCallEntry(call);
            sourceReference(call.sourceReference);
            callable(call.callee); reference(call.args, ["array"]);
            if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid for-in call frame.");
            if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
            if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
            for (const flag of ["tail", "getter"]) if (call[flag] !== undefined && call[flag] !== true) throw new TypeError("Invalid for-in call flag.");
            if (call.property !== undefined) reference(call.property, ["object"]);
            if (call.proxyTarget !== undefined) reference(call.proxyTarget, objectKinds);
          } else if (traversing && node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
            throw new TypeError("Missing for-in checkpoint.");
        } else if (expression.kind === "switch") {
          fields(expression, ["kind", "phase", "index", "statementIndex", "value", "scope"]);
          if (!["test", "body"].includes(String(expression.phase))) throw new TypeError("Invalid switch phase.");
          integer(expression.index);
          integer(expression.statementIndex);
          if (expression.phase === "test" && expression.statementIndex !== 0) throw new TypeError("Invalid switch test position.");
          reference(expression.scope, ["scope-frame"]);
        } else if (expression.kind === "for") {
          fields(expression, ["kind", "phase", "loopScope", "activeScope"]);
          if (!["init", "test", "body", "update", "dispose"].includes(String(expression.phase))) throw new TypeError("Invalid for-loop phase.");
          reference(expression.loopScope, ["scope-frame"]);
          reference(expression.activeScope, ["scope-frame"]);
        } else if (expression.kind === "identifier-assignment") {
          fields(expression, ["kind", "current"], ["frame", "referenceKind", "referenceScope", "referenceObject", "phase", "right", "value", "index", "conversion", "call"]);
          if ((expression.frame !== undefined || expression.phase === "right" || expression.phase === "compute") !== Object.hasOwn(expression, "value")) throw new TypeError("Invalid identifier assignment write progress.");
          if (expression.frame !== undefined && !["Reflect.set", ...(expression.referenceKind === "object" ? ["Reflect.has"] : [])].includes(String(reference(expression.frame, ["reflection-frame"]).operation))) throw new TypeError("Invalid identifier write frame.");
          if (expression.referenceKind !== undefined && !["binding", "object", "unresolvable"].includes(String(expression.referenceKind)))
            throw new TypeError("Invalid assignment reference kind.");
          if (Object.hasOwn(expression, "referenceScope") !== (expression.referenceKind === "binding") ||
              Object.hasOwn(expression, "referenceObject") !== (expression.referenceKind === "object"))
            throw new TypeError("Invalid assignment reference target.");
          if (expression.referenceKind === "binding") reference(expression.referenceScope, ["scope-frame"]);
          if (expression.referenceKind === "object") {
            const target = reference(expression.referenceObject);
            if (["scope-frame", "guest-source", "guest-script", "builtin-source", "construction-environment", "thenable-state", "symbol"].includes(String(target.kind)))
              throw new TypeError("Invalid assignment object reference.");
          }
        } else if (expression.kind === "member-assignment") {
          fields(expression, ["kind", "object", "property", "current"], ["key", "superReceiver", "privateName", "frame", "value", "index", "phase", "right", "conversion", "call"]);
          if ((expression.frame !== undefined || expression.phase === "right" || expression.phase === "compute") !== Object.hasOwn(expression, "value")) throw new TypeError("Invalid assignment write progress.");
          if (expression.frame !== undefined && reference(expression.frame, ["reflection-frame"]).operation !== "Reflect.set")
            throw new TypeError("Invalid assignment write frame.");
          if (expression.privateName !== undefined && (typeof expression.privateName !== "string" || Object.hasOwn(expression, "key") || Object.hasOwn(expression, "superReceiver"))) throw new TypeError("Invalid private assignment reference.");
          if (Object.hasOwn(expression, "key") && typeof expression.key !== "string") reference(expression.key, ["symbol"]);
        } else if (expression.kind === "member") {
          fields(expression, ["kind", "object"], ["superReceiver", "frame", "property"]);
          if ((expression.frame !== undefined) !== Object.hasOwn(expression,"property")) throw new TypeError("Invalid member operation progress.");
          if (expression.frame !== undefined && !["Reflect.get", "Reflect.deleteProperty", "Reflect.set"].includes(String(reference(expression.frame,["reflection-frame"]).operation)))
            throw new TypeError("Invalid member operation frame.");
        } else if (expression.kind === "template") {
          fields(expression, ["kind", "prefix", "index"], ["phase", "value", "conversion", "call"]);
          if (expression.phase !== undefined && expression.phase !== "string" && expression.phase !== "append" ||
              (expression.phase !== undefined) !== Object.hasOwn(expression, "value") ||
              expression.phase === undefined && (expression.conversion !== undefined || expression.call !== undefined))
            throw new TypeError("Invalid template conversion state.");
          if (expression.phase === "append") {
            if (expression.conversion !== undefined || expression.call !== undefined) throw new TypeError("Completed template conversion has a child frame.");
            if (expression.value !== null && typeof expression.value === "object" && !absent(expression.value) &&
                !["number", "bigint"].includes(String(record(expression.value).kind))) reference(expression.value, ["symbol"]);
          }
          integer(expression.index);
          if (typeof expression.prefix !== "string") throw new TypeError("Invalid template prefix.");
        } else if (expression.kind === "object-spread" || expression.kind === "object-rest") {
          fields(expression, ["kind", "value", "keys", "index", "phase", ...(expression.kind === "object-rest" ? ["target"] : [])], ["property", "call"]);
          if (expression.kind === "object-rest") reference(expression.target, ["object", "guest-object"]);
          if (!["keys", "admit", "step", "descriptor", "get"].includes(String(expression.phase)) ||
              expression.value === null || absent(expression.value)) throw new TypeError("Invalid object spread source or phase.");
          const keys = array(expression.keys);
          const unique = new Set<string>();
          for (const key of keys) {
            if (typeof key !== "string") reference(key, ["symbol"]);
            unique.add(typeof key === "string" ? `string:${key}` : `symbol:${record(key).id}`);
          }
          const index = integer(expression.index);
          if (unique.size !== keys.length ||
              expression.phase === "keys" && (keys.length !== 0 || index !== 0) ||
              expression.phase === "admit" && index !== 0 ||
              ["step", "descriptor", "get"].includes(String(expression.phase)) && index >= keys.length)
            throw new TypeError("Invalid object spread key position.");
          const reading = ["keys", "descriptor", "get"].includes(String(expression.phase));
          if (expression.property !== undefined) {
            if (!reading) throw new TypeError("Unexpected object spread property operation.");
            reference(expression.property, ["object"]);
          }
          if (expression.call !== undefined) {
            if (!reading || expression.property === undefined) throw new TypeError("Invalid object spread call position.");
            const call = record(expression.call);
            fields(call, ["callee", "thisValue", "args"], ["enter", "frame", "consumer", "sourceReference", "tail", "getter", "property", "proxyTarget"]);
            if (call.enter !== undefined) validateCallEntry(call);
            sourceReference(call.sourceReference);
            callable(call.callee); reference(call.args, ["array"]);
            if (call.enter !== true && (call.frame === undefined) === (call.consumer === undefined)) throw new TypeError("Invalid object spread call frame.");
            if (call.frame !== undefined) reference(call.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
            if (call.consumer !== undefined) reference(call.consumer, ["iterator-consumer"]);
            for (const flag of ["tail", "getter"]) if (call[flag] !== undefined && call[flag] !== true) throw new TypeError("Invalid object spread call flag.");
            if (call.property !== undefined) reference(call.property, ["object"]);
            if (call.proxyTarget !== undefined) reference(call.proxyTarget, objectKinds);
          } else if (node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
            throw new TypeError("Missing object spread checkpoint.");
        } else if (expression.kind === "object") {
          fields(expression, ["kind", "value", "index"], ["key", "current", "lookup", "phase", "conversion", "call"]);
          if (expression.phase !== undefined) {
            if (!["key-convert", "key-admit"].includes(String(expression.phase)) || node.yieldNodeId !== Number(id) ||
                !Object.hasOwn(expression, "key") || Object.hasOwn(expression, "current") || expression.lookup !== undefined)
              throw new TypeError("Invalid object key conversion position.");
            if (expression.conversion === undefined) {
              if (expression.call !== undefined) throw new TypeError("Missing object key conversion.");
              if (expression.key !== null && typeof expression.key === "object" && !absent(expression.key) &&
                  !["number", "bigint"].includes(String(record(expression.key).kind))) reference(expression.key, ["symbol"]);
              if (node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true)
                throw new TypeError("Missing object key checkpoint.");
            } else if (expression.phase !== "key-convert") throw new TypeError("Unexpected completed object key conversion.");
          } else if (expression.conversion !== undefined || expression.call !== undefined) throw new TypeError("Unexpected object key conversion.");
          if (expression.lookup !== undefined) {
            const lookup = record(expression.lookup);
            fields(lookup, [], ["value", "depth"]);
            if (!Object.hasOwn(expression, "current") || expression.key !== "__proto__" ||
                Object.hasOwn(lookup, "value") !== Object.hasOwn(lookup, "depth")) throw new TypeError("Invalid object prototype progress.");
            if (lookup.depth !== undefined) {
              if (integer(lookup.depth) < 1) throw new TypeError("Invalid object prototype depth.");
              if (lookup.value !== null) reference(lookup.value, objectKinds);
            }
            if (expression.current !== null) reference(expression.current, objectKinds);
          } else if (Object.hasOwn(expression, "current")) reference(expression.current, ["guest-function"]);
          integer(expression.index);
          reference(expression.value, ["object", "guest-object"]);
        } else if (expression.kind === "array") {
          fields(expression, ["kind", "values", "index"], ["phase", "current"]);
          if (expression.phase !== undefined && expression.phase !== "admit") throw new TypeError("Invalid array admission phase.");
          if ((expression.phase === "admit") !== Object.hasOwn(expression, "current")) throw new TypeError("Invalid array admission value.");
          integer(expression.index);
          reference(expression.values, ["array", "guest-array"]);
        } else if (expression.kind === "call" || expression.kind === "new" || expression.kind === "tagged") {
          fields(expression, ["kind", "callee", "thisValue", "args", "index"], ["enter", "frame", "consumer", "sourceReference", "tail", "constructThis", "construction", "fieldYield", "phase", "current"]);
          if (expression.enter !== undefined) {
            validateCallEntry(expression);
            if (expression.phase !== undefined || expression.fieldYield !== undefined) throw new TypeError("Conflicting call admission continuation.");
          }
          if (expression.fieldYield !== undefined && (integer(expression.fieldYield) < 0 || expression.kind !== "call" || expression.frame !== undefined || expression.consumer !== undefined || expression.tail !== undefined)) throw new TypeError("Invalid field initialization continuation.");
          sourceReference(expression.sourceReference);
          if (expression.consumer !== undefined) {
            reference(expression.consumer, ["iterator-consumer"]);
            if (expression.frame !== undefined) throw new TypeError("Conflicting invocation frames.");
          }
          if (expression.tail !== undefined && (expression.tail !== true || (expression.frame === undefined && expression.consumer === undefined)))
            throw new TypeError("Invalid tail invocation.");
          if (expression.constructThis !== undefined || expression.construction !== undefined) {
            if (expression.tail !== true || (expression.constructThis !== undefined && expression.construction !== undefined))
              throw new TypeError("Invalid tail construction continuation.");
            if (expression.constructThis !== undefined) reference(expression.constructThis, ["guest-object", "object"]);
            if (expression.construction !== undefined) reference(expression.construction, ["construction-environment"]);
          }
          if (expression.frame !== undefined) {
            const frame = reference(expression.frame, ["guest-generator", "native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"]);
            if (!["native-string-frame", "promise-then-frame", "iterator-helper-frame", "reflection-frame"].includes(String(frame.kind)) && ((frame.syncFrame === undefined && frame.joinedAwait === undefined && (frame.checkpoint !== true || frame.asyncFunction === true)) || frame.state !== "suspended"))
              throw new TypeError("Invalid synchronous call continuation.");
          }
          integer(expression.index);
          reference(expression.args, ["array", "guest-array"]);
        } else if (expression.kind === "array-call") {
          fields(expression, ["kind", "target", "method", "args", "index"], ["frame", "phase", "current"]);
          if (expression.frame !== undefined && reference(expression.frame, ["reflection-frame"]).operation !== `Array.${String(expression.method)}`)
            throw new TypeError("Invalid array callback frame.");
          if (typeof expression.method !== "string") throw new TypeError("Invalid array method.");
          integer(expression.index);
          reference(expression.args, ["array", "guest-array"]);
          reference(expression.target, ["array", "guest-array"]);
        } else throw new TypeError("Invalid expression continuation.");
        if (["call", "new", "tagged", "array-call"].includes(String(expression.kind))) {
          if (expression.phase !== undefined && expression.phase !== "admit" ||
              (expression.phase === "admit") !== Object.hasOwn(expression, "current") ||
              expression.phase === "admit" && (expression.frame !== undefined || expression.consumer !== undefined || expression.tail !== undefined || expression.fieldYield !== undefined ||
                node.yieldNodeId !== Number(id) || node.syncFrame === undefined && node.checkpoint !== true && record(node.executionRoot ?? {}).checkpoint !== true))
            throw new TypeError("Invalid argument admission continuation.");
        }
      }
    }
    if (Object.hasOwn(node, "finallyCompletions")) {
      for (const [id, raw] of Object.entries(record(node.finallyCompletions))) {
        if (integer(Number(id)) < 1 || String(Number(id)) !== id) throw new TypeError("Invalid finally identity.");
        const completion = record(raw);
        fields(completion, ["kind", "hasValue", "value"], ["nodeId", "label", "span", "stackFrames"]);
        if (!["normal", "return", "throw", "break", "continue"].includes(String(completion.kind)) || typeof completion.hasValue !== "boolean")
          throw new TypeError("Invalid finally completion.");
        if (Object.hasOwn(completion, "nodeId") && integer(completion.nodeId) < 1) throw new TypeError("Invalid completion node identity.");
        if (Object.hasOwn(completion, "label") && typeof completion.label !== "string") throw new TypeError("Invalid completion label.");
        if (Object.hasOwn(completion, "stackFrames") && array(completion.stackFrames).some(value => typeof value !== "string")) throw new TypeError("Invalid completion stack.");
      }
    }
    if (Object.hasOwn(node, "yieldNodeId") && integer(node.yieldNodeId) < (node.executionRoot === undefined ? 1 : 0)) throw new TypeError("Invalid generator yield identity.");
    if (node.state === "suspended" && (!Object.hasOwn(node, "yieldNodeId") || !Object.hasOwn(node, "suspendedScope"))) throw new TypeError("Missing suspended generator state.");
    for (const rawCompletion of array(node.sent)) {
      const completion = record(rawCompletion);
      fields(completion, ["type", "value"]);
      if (!["normal", "return", "throw"].includes(String(completion.type))) throw new TypeError("Invalid generator completion type.");
    }
    if (Object.hasOwn(node, "environment")) {
      const environment = record(node.environment);
      fields(environment, [], ["homeObject", "newTarget", "construction", "classInitializer"]);
      if (environment.classInitializer !== undefined && (environment.classInitializer !== true || !Object.hasOwn(environment, "homeObject")))
        throw new TypeError("Invalid class initializer environment.");
      if (Object.hasOwn(environment, "homeObject")) reference(environment.homeObject);
      if (Object.hasOwn(environment, "newTarget")) callable(environment.newTarget);
      if (Object.hasOwn(environment, "construction")) reference(environment.construction, ["construction-environment"]);
    }
  } else {
    fields(node, ["kind", "parent", "importMeta", "functionBoundary", "chargeData", "bindings", "cells"], ["restoredBindings", "privateNames", "resourceState", "objectEnvironment", "withObject", "moduleEnvironment", "moduleInput", "moduleId", "globalEnvironment", "globalVarNames", "simpleCatchParameter"]);
    if (node.moduleId !== undefined && typeof node.moduleId !== "string") throw new TypeError("Invalid module identity.");
    if (node.simpleCatchParameter !== undefined) {
      const bindings = array(node.bindings);
      const cells = array(node.cells);
      const binding = bindings.length === 1 ? array(bindings[0]) : [];
      const cell = cells.length === 1 ? record(cells[0]) : {};
      if (typeof node.simpleCatchParameter !== "string" || node.simpleCatchParameter.length === 0 ||
          absent(node.parent) || node.functionBoundary !== false || node.globalEnvironment === true ||
          node.withObject !== undefined || node.objectEnvironment !== undefined ||
          binding[0] !== node.simpleCatchParameter || binding[1] !== 0 || cell.kind !== "let")
        throw new TypeError("Invalid simple catch parameter scope.");
    }
    if (node.globalEnvironment !== undefined && typeof node.globalEnvironment !== "boolean")
      throw new TypeError("Invalid global environment flag.");
    if (node.moduleInput !== undefined && (node.moduleEnvironment === undefined || reference(node.moduleInput, ["host-input"]).section !== "module"))
      throw new TypeError("Invalid pending module input.");
    if (node.moduleEnvironment !== undefined) {
      const environment = record(node.moduleEnvironment);
      fields(environment,["available","namespaces"]);
      const available = array(environment.available);
      if (available.some(name=>typeof name !== "string") || new Set(available).size !== available.length)
        throw new TypeError("Invalid module environment names.");
      const namespaces = reference(environment.namespaces,["object"]);
      fields(namespaces,["kind","entries"],["sandboxNullPrototype","nullPrototype"]);
      for (const namespace of Object.values(record(namespaces.entries))) reference(namespace,["module-namespace"]);
    }
    if (node.objectEnvironment !== undefined) {
      if (!absent(node.parent)) throw new TypeError("Only root scopes own global object environments.");
      const globalObject = reference(node.objectEnvironment, ["intrinsic"]);
      if (globalObject.id !== '["globalThis"]') throw new TypeError("Invalid global object environment.");
    }
    if (node.withObject !== undefined) {
      if (absent(node.parent) || node.functionBoundary !== false || node.globalEnvironment === true ||
        node.objectEnvironment !== undefined) throw new TypeError("Invalid with scope frame.");
      const object = reference(node.withObject);
      if (["scope-frame", "guest-source", "guest-script", "builtin-source", "construction-environment", "thenable-state", "symbol"].includes(String(object.kind)))
        throw new TypeError("Invalid with object reference.");
    }
    if (node.resourceState !== undefined) reference(node.resourceState, ["object"]);
    if (node.privateNames !== undefined) {
      const names = new Set<string>();
      for (const raw of array(node.privateNames)) {
        const entry = array(raw);
        if (entry.length !== 2 || typeof entry[0] !== "string" || names.has(entry[0])) throw new TypeError("Invalid private-name scope.");
        names.add(entry[0]);
        privateIdentity(entry[1], entry[0]);
      }
    }
    if (!absent(node.parent)) reference(node.parent, ["scope-frame"]);
    if (typeof node.functionBoundary !== "boolean" || typeof node.chargeData !== "boolean") throw new TypeError("Invalid guest frame flags.");
    const cells = array(node.cells);
    for (const rawCell of cells) {
      const cell = record(rawCell);
      if (typeof cell.initialized !== "boolean" || !["var", "let", "const"].includes(String(cell.kind))) throw new TypeError("Invalid guest binding cell.");
      fields(cell, cell.initialized ? ["kind", "initialized", "value"] : ["kind", "initialized"], ["silentImmutable", "deletable", "importTarget"]);
      if (cell.importTarget !== undefined) {
        const target = record(cell.importTarget);
        fields(target, ["scope", "name"]);
        if (cell.kind !== "const" || cell.initialized !== true || !absent(cell.value) ||
            cell.silentImmutable !== undefined || cell.deletable !== undefined || typeof target.name !== "string")
          throw new TypeError("Invalid imported binding cell.");
        const scope = reference(target.scope, ["scope-frame"]);
        const binding = array(scope.bindings).map(entry => array(entry)).find(entry => entry[0] === target.name);
        if (binding === undefined)
          throw new TypeError("Missing imported binding target.");
        if (record(array(scope.cells)[integer(binding[1])]).importTarget !== undefined)
          throw new TypeError("Imported bindings must target a local binding.");
      }
      if (cell.deletable !== undefined &&
          (cell.deletable !== true || cell.kind !== "var" || cell.initialized !== true))
        throw new TypeError("Invalid deletable binding cell.");
      if (cell.silentImmutable !== undefined) {
        if (cell.silentImmutable !== true || cell.kind !== "const" || cell.initialized !== true ||
            node.functionBoundary !== false || cells.length !== 1 ||
            array(node.bindings).length !== 1 ||
            reference(reference(cell.value, ["guest-function"]).scope, ["scope-frame"]) !== node)
          throw new TypeError("Invalid named function binding cell.");
      }
    }
    const names = new Set<string>();
    const used = new Set<number>();
    for (const rawBinding of array(node.bindings)) {
      const binding = array(rawBinding);
      if (binding.length !== 2 || typeof binding[0] !== "string" || names.has(binding[0])) throw new TypeError("Invalid guest binding name.");
      const id = integer(binding[1]);
      if (id >= cells.length) throw new TypeError("Unknown guest binding cell.");
      names.add(binding[0]); used.add(id);
    }
    if (used.size !== cells.length) throw new TypeError("Unreferenced guest binding cell.");
    if (Object.hasOwn(node, "globalVarNames")) {
      const declarations = array(node.globalVarNames);
      if (node.globalEnvironment !== true || node.functionBoundary !== false || absent(node.parent) ||
        node.objectEnvironment !== undefined || node.withObject !== undefined || declarations.length > maxArrayLength)
        throw new TypeError("Invalid global declaration history.");
      const declared = new Set<string>();
      for (const name of declarations) {
        if (typeof name !== "string" || name.length === 0 || declared.has(name) || names.has(name))
          throw new TypeError("Invalid global declaration name.");
        declared.add(name);
      }
    }
    if (Object.hasOwn(node, "restoredBindings")) {
      if (!absent(node.parent)) throw new TypeError("Only root scopes own pending restored bindings.");
      const restoredNames = new Set<string>();
      for (const rawBinding of array(node.restoredBindings)) {
        const binding = array(rawBinding);
        if (binding.length !== 2 || typeof binding[0] !== "string" || restoredNames.has(binding[0])) throw new TypeError("Invalid restored binding.");
        restoredNames.add(binding[0]);
      }
    }
  }
  if (node.call !== undefined) {
    const call = record(node.call);
    if (call.frame !== undefined) {
      const frame = reference(call.frame);
      if (frame.kind === "reflection-frame" && frame.operation === "Date.create") {
        const progress = record(reference(frame.state, ["object"]).entries);
        if ((progress.phase === "clock") === (call.construct === true)) throw new TypeError("Invalid Date construction call mode.");
      }
    }
  }
  return true;
}

export function validateGuestHeapGraphs(
  heap: Record<string, unknown>,
  functionConstructibility: ReadonlyMap<string, boolean> = new Map()
): void {
  const entries = Object.entries(heap);
  const hostIds = new Set<string>();
  for (const [, raw] of entries) {
    const node = record(raw);
    if (node.kind !== "host-object" && node.kind !== "host-constructor" && !((node.kind === "arraybuffer" || node.kind === "sharedarraybuffer") && node.identity !== undefined)) continue;
    if (hostIds.has(node.identity as string)) throw new TypeError("Duplicate live host object identity.");
    hostIds.add(node.identity as string);
  }
  for (const [kind, edge, message] of [
    ["scope-frame", "parent", "Cyclic guest scope parent graph."],
    ["host-input", "previous", "Cyclic host input preparation."],
    ["promise-reaction", "source", "Cyclic promise reaction source graph."]
  ] as const) {
    const finished = new Set<string>();
    for (const [id, raw] of entries) {
      if (record(raw).kind !== kind || finished.has(id)) continue;
      const path = new Set<string>();
      let current: string | undefined = id;
      while (current !== undefined && !finished.has(current)) {
        if (path.has(current)) throw new TypeError(message);
        const node = record(heap[current]);
        if (node.kind !== kind) break;
        path.add(current);
        const parent: unknown = node[edge];
        current = parent === undefined || parent === null || absent(parent) ? undefined : String(record(parent).id);
      }
      for (const visited of path) finished.add(visited);
    }
  }
  const aggregateFactories = new Set<string>();
  for (const [, raw] of entries) {
    const node = record(raw);
    if (node.kind !== "reflection-frame" || node.aggregate === undefined) continue;
    const owner = String(record(node.aggregate).id);
    if (aggregateFactories.has(owner)) throw new TypeError("Shared aggregate factory state.");
    aggregateFactories.add(owner);
  }
  for (const [id, raw] of entries) {
    const node = record(raw);
    if (node.kind === "promise-aggregate" && node.iteration === "active" && !aggregateFactories.has(id))
      throw new TypeError("Missing active aggregate factory.");
  }
  const synchronousFrames = new Set<string>();
  const callParents = new Map<string, string>();
  const cleanupOwners = new Map<string, string>();
  for (const [id, raw] of entries) {
    const node = record(raw);
    if (node.kind !== "disposable-stack" || node.cleanup === undefined) continue;
    const frame = String(record(node.cleanup).id);
    if (cleanupOwners.has(frame)) throw new TypeError("Shared synchronous cleanup frame.");
    cleanupOwners.set(frame, id);
  }
  const validateInvocation = (child: string, invocation: Record<string, unknown>) => {
    const frame = record(heap[child]);
    if (frame.kind !== "reflection-frame") return;
    if (frame.operation === "Eval.parse") {
      const compilation = record(heap[String(record(frame.state).id)]);
      if (compilation.kind === "dynamic-compilation" && compilation.syntax !== undefined) {
        const args = record(heap[String(record(invocation.args).id)]);
        const first = args.kind === "array" ? array(args.items)[0]
          : record(array(record(record(args.state).properties).properties).map(array).find(([key]) => key === "0")?.[1]).value;
        if (record(compilation.syntax).body !== first) throw new TypeError("Pending eval source differs from its call argument.");
      }
      return;
    }
    if (frame.operation !== "DisposableStack.dispose") return;
    const owner = cleanupOwners.get(child);
    if (owner === undefined || String(record(invocation.thisValue).id) !== owner)
      throw new TypeError("Invalid synchronous cleanup receiver.");
    cleanupOwners.delete(child);
  };
  for (const [id, raw] of entries) {
    const node = record(raw);
    if ((node.kind === "promise-reaction" || node.kind === "thenable-state") && node.call !== undefined && record(node.call).enter !== true) {
      const call = record(node.call);
      const child = String(record(call.frame ?? call.consumer).id);
      if (callParents.has(child)) throw new TypeError("Shared synchronous call frame.");
      callParents.set(child, id);
      validateInvocation(child, call);
    }
    if ((node.kind === "iterator-consumer" || node.kind === "native-string-frame" || node.kind === "promise-then-frame" || node.kind === "iterator-helper-frame" || node.kind === "reflection-frame") && node.call !== undefined) {
      const call = record(node.call);
      const childRef = call.frame ?? call.consumer;
      if (childRef !== undefined) {
        const child = String(record(childRef).id);
        if (callParents.has(child)) throw new TypeError("Shared iterator consumer frame.");
        callParents.set(child, id);
        validateInvocation(child, call);
      }
    }
    if (node.kind === "iterator-consumer" || node.kind === "native-string-frame" || node.kind === "promise-then-frame" || node.kind === "iterator-helper-frame" || node.kind === "reflection-frame") synchronousFrames.add(id);
    if (node.kind !== "guest-generator") continue;
    if (node.suspendedScope !== undefined) {
      const scope = record(heap[String(record(node.suspendedScope).id)]);
      const resourceState = scope.resourceState === undefined ? undefined : record(record(heap[String(record(scope.resourceState).id)]).entries);
      if (resourceState?.awaitFrame !== undefined) {
        const child = String(record(resourceState.awaitFrame).id);
        if (record(heap[child]).operation !== "Promise.resolve" || callParents.has(child)) throw new TypeError("Invalid resource await frame.");
        callParents.set(child, id);
      }
      const cleanup = resourceState?.cleanup === undefined ? undefined : record(heap[String(record(resourceState.cleanup).id)]);
      if (cleanup?.frame !== undefined) {
        const child = String(record(cleanup.frame).id);
        if (record(heap[child]).operation === "Scope.dispose") {
          if (callParents.has(child)) throw new TypeError("Shared scope cleanup frame.");
          callParents.set(child, id);
        }
      }
    }
    if (node.returnResolution !== undefined && !Object.hasOwn(record(node.returnResolution), "value")) {
      const child = String(record(record(node.returnResolution).frame).id);
      if (callParents.has(child)) throw new TypeError("Shared async return resolution.");
      callParents.set(child, id);
    }
    if (node.syncFrame !== undefined || (node.checkpoint === true && node.asyncFunction !== true && node.async !== true)) synchronousFrames.add(id);
    for (const expression of Object.values((node.expressionStates ?? {}) as Record<string, Record<string, unknown>>)) {
      const frame = (expression.kind === "for-in" || expression.kind === "declaration" || expression.kind === "update" && expression.frame === undefined || expression.kind === "unary" || expression.kind === "template" || ["binary", "identifier-assignment", "member-assignment"].includes(String(expression.kind)) && expression.phase !== undefined || expression.kind === "iterator-acquire" || expression.kind === "for-of-iterator" && expression.frame === undefined || expression.kind === "yield-delegate" && expression.frame === undefined || expression.kind === "spread" || expression.kind === "object-spread" || expression.kind === "object-rest" || expression.kind === "array-pattern" || expression.kind === "object-pattern" || expression.kind === "object") ? ((expression.call as {frame?: unknown; consumer?: unknown} | undefined)?.frame ?? (expression.call as {consumer?: unknown} | undefined)?.consumer) : expression.frame ?? expression.consumer;
      if (frame === undefined) continue;
      const child = String(record(frame).id);
      if (callParents.has(child)) throw new TypeError("Shared synchronous call frame.");
      callParents.set(child, id);
      validateInvocation(child, expression.frame === frame || expression.consumer === frame ? expression : record(expression.call));
    }
  }
  for (const [id, raw] of entries) {
    const node = record(raw);
    if (node.kind !== "async-generator-driver" || node.frame === undefined) continue;
    const child = String(record(node.frame).id);
    if (!callParents.has(child)) callParents.set(child, id);
  }
  if (cleanupOwners.size !== 0) throw new TypeError("Missing synchronous cleanup invocation.");
  const checkedFrames = new Set<string>();
  for (const id of callParents.keys()) synchronousFrames.add(id);
  for (const id of synchronousFrames) {
    const path = new Set<string>();
    let current = id;
    while (synchronousFrames.has(current) && !checkedFrames.has(current)) {
      if (path.has(current)) throw new TypeError("Cyclic synchronous call frame.");
      path.add(current);
      const parent = callParents.get(current);
      if (parent === undefined) throw new TypeError("Missing synchronous call frame owner.");
      current = parent;
    }
    for (const visited of path) checkedFrames.add(visited);
  }
  // Resolve both target kinds together, caching each suffix exactly once.
  const classParents = new Set<string>();
  for (const [, raw] of entries) {
    const node = record(raw);
    if (node.kind !== "guest-generator") continue;
    for (const expression of Object.values((node.expressionStates ?? {}) as Record<string, Record<string, unknown>>)) {
      if (expression.kind === "class" && expression.parent !== null && !absent(expression.parent))
        classParents.add(String(record(expression.parent).id));
    }
  }
  const finished = new Map<string, { callable: boolean; constructible?: boolean }>();
  for (const [id, raw] of entries) {
    const root = record(raw);
    if ((root.kind !== "guest-proxy" && root.kind !== "bound-function" && !classParents.has(id)) || finished.has(id)) continue;
    const path = new Map<string, Record<string, unknown>>();
    let current = id;
    let flags = finished.get(current);
    while (flags === undefined) {
      if (path.has(current)) throw new TypeError(record(heap[current]).kind === "guest-proxy"
        ? "Cyclic Proxy target chain." : "Cyclic bound function target.");
      const node = record(heap[current]);
      if ((node.kind !== "guest-proxy" && node.kind !== "bound-function") || node.target === null) {
        flags = node.kind === "guest-function" && functionConstructibility.has(current)
          ? { callable: true, constructible: functionConstructibility.get(current)! }
          : targetFlags(node);
        if (flags === undefined) throw new TypeError("Invalid function target.");
        break;
      }
      path.set(current, node);
      current = String(record(node.target).id);
      flags = finished.get(current);
    }
    for (const [visited, node] of [...path].reverse()) {
      if (node.kind === "guest-proxy") {
        validateProxyFlags(node, flags);
        // A proxy supplies the source-dependent flag for preceding bound targets.
        flags = targetFlags(node)!;
      }
      finished.set(visited, flags);
    }
    finished.set(id, flags);
  }
  for (const id of classParents)
    if (finished.get(id)?.constructible === false) throw new TypeError("Invalid non-constructible class heritage.");
}

export function validateRegexParser(parserValue: unknown, source: string, flagsText: string,
  reference: (value: unknown, kinds?: string[]) => Record<string, unknown>, compiling = true): void {
  const parser = record(reference(parserValue, ["object"]).entries);
  fields(parser, ["position", "captureCount", "hasNamedCaptures", "namedGroups", "flags", "frames", "progress"], ["totalCaptureCount", "value"]);
  if (integer(parser.position) > source.length || typeof parser.hasNamedCaptures !== "boolean") throw new TypeError("Invalid RegExp parser position.");
  const captureCount = integer(parser.captureCount);
  if (parser.totalCaptureCount !== undefined) integer(parser.totalCaptureCount);
  const accounting = record(reference(parser.progress, ["object"]).entries);
  fields(accounting, ["allocations", "depth", "work"]);
  for (const value of Object.values(accounting)) integer(value);
  const flags = record(reference(parser.flags, ["object"]).entries);
  fields(flags, ["hasIndices", "global", "sticky", "unicode", "unicodeSets", "ignoreCase", "multiline", "dotAll"]);
  if (Object.values(flags).some(value => typeof value !== "boolean")) throw new TypeError("Invalid RegExp parser flags.");
  const groups = record(reference(parser.namedGroups, ["object"]).entries);
  for (const indices of Object.values(groups)) {
    for (const index of array(reference(indices, ["array"]).items)) {
      if (integer(index) === 0 || integer(index) > captureCount) throw new TypeError("Invalid RegExp capture index.");
    }
  }
  const frames = array(reference(parser.frames, ["array"]).items);
  if (!compiling) {
    if (parser.position !== 0 || captureCount !== 0 || parser.hasNamedCaptures !== false ||
        parser.totalCaptureCount !== undefined || parser.value !== undefined || Object.keys(groups).length !== 0 ||
        Object.values(flags).some(value => value !== false) || Object.values(accounting).some(value => value !== 0) || frames.length !== 1)
      throw new TypeError("Unexpected RegExp parsing before literal preflight completes.");
    const initial = record(reference(frames[0], ["object"]).entries);
    fields(initial, ["kind", "step", "flagIndex"]);
    if (initial.kind !== "pattern" || initial.step !== 0 || initial.flagIndex !== 0)
      throw new TypeError("Invalid initial RegExp parser frame.");
  }
  // Allocation limits can suspend between work charges with an empty work queue.
  if (frames.length === 0) throw new TypeError("Missing RegExp compiler continuation.");
  const values: unknown[] = parser.value === undefined ? [] : [parser.value];
  const frameFields: Record<string, [number, string[], string[]]> = {
    pattern: [4, ["flagIndex"], ["body"]], alternation: [1, ["alternatives"], []], sequence: [2, ["elements"], []],
    quantified: [4, ["start"], ["body", "quantifier"]], atom: [1, [], []],
    group: [4, ["start", "capturing", "lookbehind"], ["negated", "name", "modifiers", "index"]],
    modifiers: [1, ["start", "enabled", "modifiers"], []],
    class: [5, ["start", "negated", "items"], ["left", "rangePosition"]], classItem: [1, ["start"], ["escapeStart"]],
    set: [5, ["start", "negated", "items", "index", "stringIndex", "itemStrings", "strings"], ["item", "operation"]],
    setItem: [5, ["start", "values", "value"], []], setCharacter: [1, ["start"], []],
    escape: [12, ["start", "inClass", "escaped", "end", "index", "begin", "value"], []],
    hex: [1, ["length", "name", "start"], ["identity"]], captures: [0, ["index", "count", "escaped", "characterClass"], []],
    name: [5, ["start", "value", "character", "begin", "index"], []],
    validate: [3, ["node", "children", "index", "names", "seen", "childNames", "nameIndex"], []],
    quantifier: [2, ["start"], ["min", "max"]], decimal: [1, ["start"], []]
  };
  for (let index = 0; index < frames.length; index++) {
    const frame = record(reference(frames[index], ["object"]).entries), kind = String(frame.kind);
    if (!Object.hasOwn(frameFields, kind)) throw new TypeError("Invalid RegExp grammar frame.");
    const [lastStep, required, optional] = frameFields[kind];
    fields(frame, ["kind", "step", ...required], optional);
    if (integer(frame.step) > lastStep || (index === 0) !== (kind === "pattern")) throw new TypeError("Invalid RegExp grammar position.");
    for (const key of ["start", "end", "begin", "rangePosition", "escapeStart"]) {
      if (frame[key] !== undefined && integer(frame[key]) > source.length) throw new TypeError("Invalid RegExp input position.");
    }
    for (const key of ["flagIndex", "count", "length", "stringIndex", "nameIndex"]) if (frame[key] !== undefined) integer(frame[key]);
    if (kind === "pattern" && integer(frame.flagIndex) > flagsText.length) throw new TypeError("Invalid RegExp flag position.");
    if (kind !== "escape" && frame.index !== undefined && !absent(frame.index)) integer(frame.index);
    for (const key of ["capturing", "lookbehind", "negated", "enabled", "inClass", "characterClass", "strings", "itemStrings"]) {
      if (frame[key] !== undefined && typeof frame[key] !== "boolean") throw new TypeError("Invalid RegExp grammar flag.");
    }
    if (frame.escaped !== undefined && typeof frame.escaped !== (kind === "escape" ? "string" : "boolean")) throw new TypeError("Invalid RegExp escape progress.");
    for (const key of ["name", "character", "identity"]) if (frame[key] !== undefined && typeof frame[key] !== "string") throw new TypeError("Invalid RegExp grammar text.");
    if (frame.operation !== undefined && frame.operation !== "intersection" && frame.operation !== "subtraction") throw new TypeError("Invalid RegExp set operation.");
    if (frame.seen !== undefined) {
      const seen = record(reference(frame.seen, ["object"]).entries);
      if (Object.values(seen).some(value => value !== true)) throw new TypeError("Invalid RegExp capture names.");
    }
    for (const key of ["alternatives", "elements", "items", "values", "children", "names", "childNames"]) {
      if (frame[key] !== undefined) values.push(...array(reference(frame[key], ["array"]).items));
    }
    for (const key of ["body", "left", "item", "node", "value", "modifiers", "quantifier", "min", "max"]) if (frame[key] !== undefined) values.push(frame[key]);
  }
  const visited = new Set<unknown>();
  while (values.length > 0) {
    const value = values.pop();
    if (value === undefined || absent(value) || typeof value === "string" || typeof value === "number") continue;
    const ref = record(value);
    if (ref.kind === "number" && ["Infinity", "-Infinity", "NaN", "-0"].includes(String(ref.value))) continue;
    if (ref.kind === "bigint") {
      fields(ref, ["kind", "value"]); validateBigIntData(ref.value);
      if (ref.value.startsWith("-")) throw new TypeError("Invalid RegExp bound.");
      continue;
    }
    const data = reference(value, ["object", "array"]);
    if (visited.has(data)) continue;
    visited.add(data);
    if (data.kind === "array") { values.push(...array(data.items)); continue; }
    const item = record(data.entries), type = item.type;
    if (type === undefined) {
      if (item.items !== undefined) {
        fields(item, ["negated", "items"], ["operation", "strings"]);
        if (typeof item.negated !== "boolean") throw new TypeError("Invalid RegExp character set.");
        values.push(item.items);
      } else if (item.min !== undefined) {
        fields(item, ["min"], ["max"]); values.push(item.min); if (item.max !== undefined) values.push(item.max);
      } else {
        fields(item, [], ["ignoreCase", "multiline", "dotAll"]);
        if (Object.values(item).some(value => typeof value !== "boolean")) throw new TypeError("Invalid RegExp modifiers.");
      }
      continue;
    }
    const nodeFields: Record<string, [string[], string[]]> = {
      empty: [[], []], dot: [[], []], literal: [["value"], []], character: [["value"], []],
      namedBackreference: [["name"], []], backreference: [["index"], []], anchor: [["kind"], []],
      wordBoundary: [["negated"], []], kind: [["kind", "negated"], []], range: [["from", "to"], []],
      property: [["value", "negated"], ["strings"]], strings: [["values"], []], set: [["value"], []],
      characterClass: [["negated", "items"], ["operation", "strings"]], sequence: [["elements"], []],
      alternation: [["alternatives"], []], group: [["capturing", "body"], ["index", "name", "modifiers"]],
      lookahead: [["negated", "body"], []], lookbehind: [["negated", "body"], []],
      quantifier: [["body", "min", "greedy"], ["max"]]
    };
    if (!Object.hasOwn(nodeFields, String(type))) throw new TypeError("Invalid compiled RegExp node.");
    fields(item, ["type", ...nodeFields[String(type)][0]], nodeFields[String(type)][1]);
    for (const key of ["negated", "capturing", "greedy", "strings"]) if (item[key] !== undefined && typeof item[key] !== "boolean") throw new TypeError("Invalid compiled RegExp flag.");
    for (const key of ["name", "from", "to"]) if (item[key] !== undefined && typeof item[key] !== "string") throw new TypeError("Invalid compiled RegExp text.");
    if (item.index !== undefined && !absent(item.index)) integer(item.index);
    for (const key of ["value", "values", "items", "elements", "alternatives", "body", "modifiers", "min", "max"]) if (item[key] !== undefined) values.push(item[key]);
  }
}
