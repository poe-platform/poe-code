import { utf8ByteLength } from "./bytes.js";
import { unaryMath, binaryMath } from "./math.js";
import { Budget, invalidateCachedValueMetrics, copyObject, hasCustomKeyOrder, isObject, JqHalt, JqError, JqLimitError, object, objectKeyIterator, objectKeys, put, remove as removeKey, truth, type Json } from "./limits.js";
import { Decimal, isNumber, numberValue, type Numeric } from "./numbers.js";
import { JqParseError, measureValue, parseJson, stringify } from "./input.js";
import { functions, type Ast, type BindingPattern } from "./parser.js";
import { formatValue } from "./formats.js";
import { scanRegex, substituteRegex, matchRegex } from "./regex.js";
import { splitString } from "./split.js";
import { indices } from "./indices.js";
import { fromDateIso8601, toDateIso8601, gmtime, localtime, mktime, strftime, strptime } from "./dates.js";
import { capture } from "./capture.js";
import { recurse } from "./recurse.js";
import { delpaths } from "./delpaths.js";
import { splitRegex } from "./splits.js";
import { binary, compare, compareMaybeSync, contains, describe, entries, equal, indexValue, sliceValue, sortedKeys, stableSort, type } from "./values.js";

type Path = (string | number | { start: Numeric | null; end: Numeric | null })[];
function sliceBounds(length: number, start: Numeric | null, end: Numeric | null): { start: number; end: number } {
  let first = start === null ? 0 : Math.floor(numberValue(start));
  let last = end === null ? length : Math.ceil(numberValue(end));
  first = Math.max(0, Math.min(length, first < 0 ? length + first : first));
  last = Math.max(first, Math.min(length, last < 0 ? length + last : last));
  return { start: first, end: last };
}
interface Frame { readonly name: string; readonly value: Json; readonly parent: Frame | undefined; readonly depth: number }
const deleted = Symbol("deleted");
const NOT_SINGLE = Symbol("NOT_SINGLE");
const EMPTY_RESULTS: Json[] = [];
// jq 1.8.2 whitespace: includes NEXT LINE (U+0085), excludes BOM (U+FEFF).
const jqWhitespace = "\u0009\u000a\u000b\u000c\u000d\u0020\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000";
class UserError extends JqError {
  constructor(readonly value: Json, message: string) { super(message); }
}
function exactFiniteNumber(value: Json): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (value instanceof Decimal) {
    const d = value as Numeric & { digits: string; exponent: number; double: number };
    if (d.digits.length <= 15 && d.exponent === 0 && Number.isFinite(d.double)) return d.double;
  }
  return undefined;
}

function extractIteratePipeline(ast: Ast): { base: Ast; tail: Ast } | undefined {
  if (ast.kind === "iterate") {
    return { base: ast.base, tail: { kind: "identity" } };
  }
  if (ast.kind === "binary" && ast.operator === "|") {
    if (ast.left.kind === "iterate") {
      return { base: ast.left.base, tail: ast.right };
    }
    const inner = extractIteratePipeline(ast.left);
    if (inner) {
      return {
        base: inner.base,
        tail: { kind: "binary", operator: "|", left: inner.tail, right: ast.right },
      };
    }
  }
  return undefined;
}

export class Interpreter {
  private definitions = new Map<Extract<Ast, { kind: "invoke" }>["definition"], Interpreter>();
  private callDepth = 0;
  private _filters: Map<Ast, { ast: Ast; scope: Interpreter }> | undefined;
  private _labels: Map<symbol, number> | undefined;
  private get filters(): Map<Ast, { ast: Ast; scope: Interpreter }> {
    return this._filters ??= new Map();
  }
  private get labels(): Map<symbol, number> {
    return this._labels ??= new Map();
  }
  private labelSequence = { next: 0 };
  private readonly singleResult: [Json] = [null];
  private scratchObj: Record<string, Json> = object();
  private readonly scratchKeys: string[] = [];
  private scratchInUse = false;
  constructor(readonly budget: Budget, readonly variables: ReadonlyMap<string, Json>, private readonly frame?: Frame, private readonly environment: Readonly<Record<string, string>> = {}, private readonly inputSource?: AsyncIterator<Json>) {}
  resetForRun(budget: Budget, variables: ReadonlyMap<string, Json>): void {
    (this as unknown as { budget: Budget }).budget = budget;
    (this as unknown as { variables: ReadonlyMap<string, Json> }).variables = variables;
    this.definitions.clear();
    this.callDepth = 0;
    this._filters?.clear();
    this._labels?.clear();
    this.labelSequence.next = 0;
    this.scratchInUse = false;
  }
  releaseScratch(): void {
    this.scratchInUse = false;
  }
  getScratchKeys(value: Json): readonly string[] | undefined {
    return value === this.scratchObj ? this.scratchKeys : undefined;
  }
  tryRunSync(ast: Ast, input: Json): Json[] | undefined {
    const savedSteps = this.budget.currentSteps;
    let res: Json[] | undefined;
    try {
      res = this.tryRunSyncInternal(ast, input, true);
    } catch (error) {
      // Speculative work may hit a limit before discovering an unsupported
      // expression. Let the full evaluator enforce limits in execution order.
      if (!(error instanceof JqLimitError) || this.budget.signal.aborted) throw error;
    }
    if (res === undefined) {
      this.budget.restoreSteps(savedSteps);
      this.releaseScratch();
    }
    return res;
  }
  tryRunSyncNoScratch(ast: Ast, input: Json): Json[] | undefined {
    if (!this.budget.unlimitedValueCheck) return undefined;
    const savedSteps = this.budget.currentSteps;
    let res: Json[] | undefined;
    try {
      res = this.tryRunSyncInternal(ast, input, false);
    } catch (error) {
      // Speculative work may hit a limit before discovering an unsupported
      // expression. Let the full evaluator enforce limits in execution order.
      if (!(error instanceof JqLimitError) || this.budget.signal.aborted) throw error;
    }
    if (res === undefined) {
      this.budget.restoreSteps(savedSteps);
      return undefined;
    }
    return res === this.singleResult ? [res[0]!] : res;
  }
  private tryRunSyncInternal(ast: Ast, input: Json, allowScratch: boolean): Json[] | undefined {
    if (this.budget.needsYield()) return undefined;
    if (!allowScratch && ast.kind === "iterate") {
      this.budget.step();
      const base = this.tryEvalSingle(ast.base, input, 0, false);
      if (base === NOT_SINGLE || !Array.isArray(base)) return undefined;
      this.budget.step(base.length);
      if (this.budget.needsYield()) return undefined;
      return base;
    }
    if (ast.kind === "binary" && ast.operator === "|") {
      this.budget.step();
      if (ast.left.kind === "call" && ast.left.name === "select" && ast.left.args.length === 1) {
        this.budget.step();
        const cond = this.tryEvalSingle(ast.left.args[0]!, input, 0, allowScratch);
        if (cond === NOT_SINGLE) return undefined;
        if (!truth(cond)) return EMPTY_RESULTS;
        return this.tryRunSyncInternal(ast.right, input, allowScratch);
      }
      const leftResults = this.tryRunSyncInternal(ast.left, input, false);
      if (!leftResults) return undefined;
      if (leftResults.length === 0) return EMPTY_RESULTS;
      if (leftResults.length === 1) return this.tryRunSyncInternal(ast.right, leftResults[0]!, allowScratch);
      if (allowScratch) return undefined;
      const out: Json[] = [];
      for (const item of leftResults) {
        if (this.budget.needsYield()) return undefined;
        const rightResults = this.tryRunSyncInternal(ast.right, item, false);
        if (!rightResults) return undefined;
        out.push(...rightResults);
      }
      return out;
    }
    if (ast.kind === "call" && ast.name === "select" && ast.args.length === 1) {
      this.budget.step();
      const cond = this.tryEvalSingle(ast.args[0]!, input, 0, allowScratch);
      if (cond === NOT_SINGLE) return undefined;
      if (!truth(cond)) return EMPTY_RESULTS;
      this.singleResult[0] = input;
      return this.singleResult;
    }
    const single = this.tryEvalSingle(ast, input, 0, allowScratch);
    if (single !== NOT_SINGLE) {
      this.singleResult[0] = single;
      return this.singleResult;
    }
    return undefined;
  }
  private tryEvalSingle(ast: Ast, input: Json, depth = 0, allowScratch = true): Json | typeof NOT_SINGLE {
    if (this.budget.needsYield()) return NOT_SINGLE;
    switch (ast.kind) {
      case "identity":
        this.budget.step();
        return input;
      case "literal":
        this.budget.step();
        return ast.value;
      case "index": {
        this.budget.step();
        const idx = this.tryEvalSingle(ast.index, input, depth + 1, allowScratch);
        if (idx === NOT_SINGLE) return NOT_SINGLE;
        const base = this.tryEvalSingle(ast.base, input, depth + 1, allowScratch);
        if (base === NOT_SINGLE) return NOT_SINGLE;
        if (typeof idx === "string") {
          if (!(base === null || isObject(base))) return NOT_SINGLE;
          return base === null ? null : Object.hasOwn(base, idx) ? base[idx]! : null;
        }
        const numIdx = exactFiniteNumber(idx);
        if (numIdx !== undefined && Number.isInteger(numIdx) && (base === null || Array.isArray(base))) {
          if (base === null) return null;
          const resolved = numIdx < 0 ? base.length + numIdx : numIdx;
          return resolved >= 0 && resolved < base.length ? base[resolved]! : null;
        }
        return NOT_SINGLE;
      }
      case "binary": {
        this.budget.step();
        const op = ast.operator;
        if (op === "|") {
          const leftVal = this.tryEvalSingle(ast.left, input, depth + 1, false);
          if (leftVal === NOT_SINGLE) return NOT_SINGLE;
          return this.tryEvalSingle(ast.right, leftVal, depth + 1, allowScratch);
        }
        if (op === "and" || op === "or") {
          const left = this.tryEvalSingle(ast.left, input, depth + 1, allowScratch);
          if (left === NOT_SINGLE) return NOT_SINGLE;
          if (op === "and" && !truth(left)) return false;
          if (op === "or" && truth(left)) return true;
          const right = this.tryEvalSingle(ast.right, input, depth + 1, allowScratch);
          if (right === NOT_SINGLE) return NOT_SINGLE;
          return truth(right);
        }
        if (op === "==" || op === "!=") {
          const rightVal = this.tryEvalSingle(ast.right, input, depth + 1, allowScratch);
          if (rightVal === NOT_SINGLE) return NOT_SINGLE;
          const leftVal = this.tryEvalSingle(ast.left, input, depth + 1, allowScratch);
          if (leftVal === NOT_SINGLE) return NOT_SINGLE;
          if (
            typeof rightVal === "boolean" ||
            typeof rightVal === "string" ||
            rightVal === null ||
            typeof leftVal === "boolean" ||
            typeof leftVal === "string" ||
            leftVal === null
          ) {
            this.budget.step();
            return op === "==" ? leftVal === rightVal : leftVal !== rightVal;
          }
          const right = exactFiniteNumber(rightVal);
          if (right === undefined) return NOT_SINGLE;
          const left = exactFiniteNumber(leftVal);
          if (left === undefined) return NOT_SINGLE;
          this.budget.step();
          return op === "==" ? left === right : left !== right;
        }
        if (op === "+" || op === "-" || op === "*" || op === "==" || op === "!=" || op === "<" || op === "<=" || op === ">" || op === ">=") {
          const rightVal = this.tryEvalSingle(ast.right, input, depth + 1, allowScratch);
          if (rightVal === NOT_SINGLE) return NOT_SINGLE;
          if (op === "+" && typeof rightVal === "string") {
            const leftVal = this.tryEvalSingle(ast.left, input, depth + 1, allowScratch);
            if (typeof leftVal !== "string") return NOT_SINGLE;
            this.budget.step();
            const res = leftVal + rightVal;
            this.budget.value(res);
            return res;
          }
          const right = exactFiniteNumber(rightVal);
          if (right === undefined) return NOT_SINGLE;
          const leftVal = this.tryEvalSingle(ast.left, input, depth + 1, allowScratch);
          if (leftVal === NOT_SINGLE) return NOT_SINGLE;
          const left = exactFiniteNumber(leftVal);
          if (left === undefined) return NOT_SINGLE;
          let res: Json;
          if (op === "+") res = left + right;
          else if (op === "-") res = left - right;
          else if (op === "*") res = left * right;
          else if (op === "==") res = left === right;
          else if (op === "!=") res = left !== right;
          else if (op === "<") res = left < right;
          else if (op === "<=") res = left <= right;
          else if (op === ">") res = left > right;
          else res = left >= right;
          this.budget.step();
          return res;
        }
        return NOT_SINGLE;
      }
      case "object": {
        this.budget.step();
        const canScratch = allowScratch && depth === 0 && !this.scratchInUse;
        let result = canScratch ? this.scratchObj : object();
        const sKeys = this.scratchKeys;
        let shapeMatch = canScratch && sKeys.length === ast.fields.length;
        if (canScratch && !shapeMatch && sKeys.length > 0) {
          result = this.scratchObj = object();
          sKeys.length = 0;
        }
        for (let i = 0; i < ast.fields.length; i++) {
          const f = ast.fields[i]!;
          const key = this.tryEvalSingle(f.key, input, depth + 1, allowScratch);
          if (typeof key !== "string") return NOT_SINGLE;
          let val: Json | typeof NOT_SINGLE;
          if (f.value) {
            val = this.tryEvalSingle(f.value, input, depth + 1, allowScratch);
          } else if (input === null || isObject(input)) {
            val = input === null ? null : Object.hasOwn(input, key) ? input[key]! : null;
          } else {
            return NOT_SINGLE;
          }
          if (val === NOT_SINGLE) return NOT_SINGLE;
          if (shapeMatch && sKeys[i] !== key) {
            shapeMatch = false;
            const fresh = object();
            for (let k = 0; k < i; k++) put(fresh, sKeys[k]!, result[sKeys[k]!]!);
            result = fresh;
            if (canScratch) { this.scratchObj = result; sKeys.length = i; }
          }
          // The serializer consumes this ordered unique list, including special keys.
          if (!shapeMatch && canScratch && !Object.hasOwn(result, key)) sKeys.push(key);
          const kFirst = key.charCodeAt(0);
          if (kFirst >= 48 && kFirst <= 57 || key === "__proto__" || hasCustomKeyOrder(result)) {
            put(result, key, val);
          } else {
            result[key] = val;
          }
        }
        if (canScratch) { this.scratchInUse = true; invalidateCachedValueMetrics(result); }
        this.budget.checkValue(result);
        return result;
      }
      case "call": {
        if (ast.args.length === 0 && !this.filters.has(ast)) {
          const name = ast.name;
          if (name === "ascii_downcase" || name === "ascii_upcase") {
            if (typeof input !== "string") return NOT_SINGLE;
            this.budget.step(input.length + 1);
            if (this.budget.needsYield()) return NOT_SINGLE;
            let result = "";
            const lower = name === "ascii_downcase";
            for (let index = 0; index < input.length; index++) {
              const code = input.charCodeAt(index);
              result += String.fromCharCode(code >= (lower ? 65 : 97) && code <= (lower ? 90 : 122) ? code + (lower ? 32 : -32) : code);
            }
            this.budget.value(result);
            return result;
          }
          if (name === "not") {
            this.budget.step();
            return !truth(input);
          }
          if (name === "type") {
            this.budget.step();
            return type(input);
          }
          if (name === "length") {
            if (Array.isArray(input)) {
              this.budget.step();
              return input.length;
            }
            if (input === null) {
              this.budget.step();
              return 0;
            }
            if (typeof input === "string") {
              this.budget.step(input.length + 1);
              let len = input.length;
              for (let i = 0; i < input.length; i++) {
                const c = input.charCodeAt(i);
                if (c >= 0xd800 && c <= 0xdbff) len--;
              }
              return len;
            }
            if (isObject(input)) {
              const keys = Object.keys(input);
              this.budget.step(keys.length + 1);
              return keys.length;
            }
            return NOT_SINGLE;
          }
          if (name === "add" && Array.isArray(input)) {
            if (input.length === 0) {
              this.budget.step();
              return null;
            }
            const first = input[0]!;
            if (typeof first !== "number" || !Number.isSafeInteger(first) || Object.is(first, -0)) return NOT_SINGLE;
            let sum = first;
            for (let i = 1; i < input.length; i++) {
              const n = input[i]!;
              if (typeof n !== "number" || !Number.isSafeInteger(n) || Object.is(n, -0)) return NOT_SINGLE;
              sum += n;
              if (!Number.isSafeInteger(sum)) return NOT_SINGLE;
            }
            this.budget.step(input.length + 1);
            if (this.budget.needsYield()) return NOT_SINGLE;
            return sum;
          }
        }
        if (ast.args.length === 1 && !this.filters.has(ast) && Array.isArray(input)) {
          const name = ast.name;
          if (name === "map") {
            this.budget.step(input.length + 1);
            if (this.budget.needsYield()) return NOT_SINGLE;
            const out: Json[] = [];
            let bytes = 2;
            for (let i = 0; i < input.length; i++) {
              const mappedList = this.tryRunSyncInternal(ast.args[0]!, input[i]!, false);
              if (!mappedList) return NOT_SINGLE;
              for (let j = 0; j < mappedList.length; j++) {
                const m = mappedList[j]!;
                bytes += this.budget.value(m) + 1;
                if (bytes - 1 > this.budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
                this.budget.collection(out.length + 1);
                out.push(m);
              }
            }
            this.budget.value(out);
            return out;
          }
          if (name === "group_by" || name === "sort_by") {
            this.budget.step(input.length + 1);
            if (this.budget.needsYield()) return NOT_SINGLE;
            if (input.length === 0) return [];
            const keyed: { key: number; value: Json; idx: number }[] = [];
            let keyBytes = 0;
            for (let i = 0; i < input.length; i++) {
              const val = input[i]!;
              const k = this.tryEvalSingle(ast.args[0]!, val, depth + 1, false);
              if (k === NOT_SINGLE) return NOT_SINGLE;
              if (typeof k === "string") {
                // The full evaluator compares Unicode code points and accounts
                // for comparison work through its cooperative budget.
                return NOT_SINGLE;
              } else {
                const nk = exactFiniteNumber(k);
                if (nk === undefined) return NOT_SINGLE;
                keyBytes += this.budget.value([k]);
                if (keyBytes > this.budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
                keyed.push({ key: nk, value: val, idx: i });
              }
            }
            keyed.sort((a, b) => {
              this.budget.step();
              return a.key < b.key ? -1 : a.key > b.key ? 1 : a.idx - b.idx;
            });
            if (name === "sort_by") {
              const res = keyed.map(x => x.value);
              this.budget.value(res);
              return res;
            }
            const groups: Json[][] = [];
            let prevKey: number | undefined;
            for (let i = 0; i < keyed.length; i++) {
              const item = keyed[i]!;
              if (prevKey === undefined || item.key !== prevKey) groups.push([]);
              groups[groups.length - 1]!.push(item.value);
              prevKey = item.key;
            }
            this.budget.value(groups);
            return groups;
          }
        }
        return NOT_SINGLE;
      }
      default:
        return NOT_SINGLE;
    }
  }
  private binding(name: string, value: Json): Interpreter {
    const depth = (this.frame?.depth ?? 0) + 1;
    if (depth > this.budget.limits.maxAstDepth) throw new JqLimitError("maxAstDepth");
    const scope = Object.create(Interpreter.prototype) as Interpreter;
    Object.assign(scope, this, { frame: { name, value, parent: this.frame, depth } });
    return scope;
  }
  private async *matchPattern(pattern: BindingPattern, value: Json, keyScope: Interpreter): AsyncGenerator<Interpreter> {
    { const _p = this.budget.tickSync(); if (_p) await _p; }
    if (pattern.kind === "variable") {
      const scope = this.binding(pattern.name, value);
      if (pattern.pattern) yield* scope.matchPattern(pattern.pattern, value, keyScope);
      else yield scope;
      return;
    }
    const fields = pattern.fields;
    const matchFields = async function* (scope: Interpreter, index: number): AsyncGenerator<Interpreter> {
      if (index === fields.length) { yield scope; return; }
      const field = fields[index]!;
      for await (const key of keyScope.run(field.key, value)) {
        for await (const matched of scope.matchPattern(field.pattern, indexValue(value, key), keyScope)) {
          yield* matchFields(matched, index + 1);
        }
      }
    };
    yield* matchFields(this, 0);
  }
  async collect(ast: Ast, input: Json): Promise<Json[]> {
    const _w = this.budget.ensureFreshWindow();
    if (_w) await _w;
    if (this.budget.unlimitedValueCheck) {
      const iterPipe = extractIteratePipeline(ast);
      if (iterPipe) {
        const savedSteps = this.budget.currentSteps;
        const baseVal = this.tryEvalSingle(iterPipe.base, input, 0, false);
        if (baseVal !== NOT_SINGLE && Array.isArray(baseVal)) {
          this.budget.step();
          const result: Json[] = [];
          for (let i = 0; i < baseVal.length; i++) {
            const _p = this.budget.tickSync();
            if (_p) await _p;
            const itemRes = this.tryRunSyncNoScratch(iterPipe.tail, baseVal[i]!);
            if (itemRes !== undefined) {
              for (let j = 0; j < itemRes.length; j++) {
                result.push(itemRes[j]!);
              }
            } else {
              for await (const value of this.run(iterPipe.tail, baseVal[i]!)) {
                result.push(value);
              }
            }
          }
          this.budget.collection(result.length);
          this.budget.value(result);
          return result;
        }
        this.budget.restoreSteps(savedSteps);
      }
    }
    const syncResult = this.tryRunSyncNoScratch(ast, input);
    if (syncResult !== undefined) {
      this.budget.collection(syncResult.length);
      this.budget.value(syncResult);
      return syncResult;
    }
    const result: Json[] = [];
    let bytes = 2;
    for await (const value of this.run(ast, input)) {
      this.budget.collection(result.length + 1);
      bytes += this.budget.value(value) + (result.length ? 1 : 0);
      if (bytes > this.budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      result.push(value);
    }
    this.budget.value(result);
    return result;
  }
  async *run(ast: Ast, input: Json): AsyncGenerator<Json> {
    const p = this.budget.tickSync();
    if (p) await p;
    switch (ast.kind) {
      case "parameter": {
        const filter = this.filters.get(ast)!;
        yield* filter.scope.run(filter.ast, input); return;
      }
      case "define": yield* this.definitionScope(ast).run(ast.body, input); return;
      case "invoke": await Promise.resolve(); yield* this.invocation(ast).run(ast.definition.body, input); return;
      case "label": {
        const target = this.labelSequence.next++;
        const labels = new Map(this.labels);
        labels.set(ast.target, target);
        const scope = Object.create(Interpreter.prototype) as Interpreter;
        Object.assign(scope, this, { _labels: labels });
        try { yield* scope.run(ast.body, input); }
        catch (error) {
          // jq exposes this value to catch handlers, which may rethrow it with error(.).
          if (this.budget.signal.aborted || !(error instanceof UserError) || !equal(error.value, { __jq: target }, this.budget)) throw error;
        }
        return;
      }
      case "break": throw new UserError({ __jq: this.labels.get(ast.target)! }, "break");
      case "format": yield await formatValue(ast.name, input, this.budget); return;
      case "identity": yield input; return;
      case "literal": yield ast.value; return;
      case "variable": {
        for (let frame = this.frame; frame; frame = frame.parent) {
          { const _p = this.budget.tickSync(); if (_p) await _p; }
          if (frame.name === ast.name) { yield frame.value; return; }
        }
        if (ast.name === "ENV" && !this.variables.has(ast.name)) { yield* this.call("env", [], input); return; }
        yield this.variables.get(ast.name)!; return;
      }
      case "bind": {
        const depth = (this.frame?.depth ?? 0) + 1;
        if (depth > this.budget.limits.maxAstDepth) throw new JqLimitError("maxAstDepth");
        for await (const value of this.run(ast.source, input)) {
          // Extend the lexical frame while retaining the invocation's execution context.
          const scope = Object.create(Interpreter.prototype) as Interpreter;
          Object.assign(scope, this, { frame: { name: ast.name, value, parent: this.frame, depth } });
          yield* scope.run(ast.body, input);
        }
        return;
      }
      case "destructure": {
        for await (const value of this.run(ast.source, input)) {
          for (let index = 0; index < ast.patterns.length; index++) {
            try {
              const scope = ast.names.reduce<Interpreter>((parent, name) => parent.binding(name, null), this);
              for await (const matched of scope.matchPattern(ast.patterns[index]!, value, this)) {
                yield* matched.run(ast.body, input);
              }
              break;
            } catch (error) {
              if (!(error instanceof JqError) || error instanceof JqLimitError || this.budget.signal.aborted || index === ast.patterns.length - 1) throw error;
            }
          }
        }
        return;
      }
      case "descend": yield* this.descend(input); return;
      case "try":
        try { yield* this.run(ast.body, input); }
        catch (error) {
          if (!(error instanceof JqError) || error instanceof JqLimitError || this.budget.signal.aborted) throw error;
          if (ast.handler) yield* this.run(ast.handler, error instanceof UserError ? error.value : error instanceof JqParseError ? error.diagnostic() : error.message);
        }
        return;
      case "reduce":
      case "foreach": {
        let sourceInput = input;
        for await (const initial of this.run(ast.init, input)) {
          let accumulator = initial;
          for await (const value of this.run(ast.source, sourceInput)) {
            await this.budget.tick();
            for await (const scope of this.matchPattern(ast.pattern, value, this)) {
              const previous = accumulator;
              accumulator = null;
              for await (const updated of scope.run(ast.update, previous)) {
                await this.budget.tick();
                accumulator = updated;
                if (ast.kind === "foreach") {
                  if (ast.extract) yield* scope.run(ast.extract, updated);
                  else yield updated;
                }
              }
            }
          }
          if (ast.kind === "reduce") { sourceInput = null; yield accumulator; }
        }
        return;
      }
      case "unary":
        for await (const value of this.run(ast.operand, input)) {
          if (!isNumber(value)) throw new JqError(`${describe(value, this.budget)} cannot be negated`);
          if (value instanceof Decimal) {
            const pending = this.budget.tickSync(Math.ceil(value.text.length / 32));
            if (pending) await pending;
            const text = value.text === "null" ? "null" : value.negative ? value.text.slice(1) : `-${value.text}`;
            this.budget.text(text);
            yield new Decimal(value.digits, value.exponent, !value.negative, text, -value.double);
          } else yield -value;
        }
        return;
      case "optional":
        try { yield* this.run(ast.operand, input); }
        catch (error) { if (!(error instanceof JqError) || error instanceof JqLimitError || this.budget.signal.aborted) throw error; }
        return;
      case "index":
        for await (const index of this.run(ast.index, input)) for await (const base of this.run(ast.base, input)) {
          if (isObject(index) && (base === null || Array.isArray(base) || typeof base === "string") || Array.isArray(base) && Array.isArray(index)) {
            yield await indices(base, index, this.budget);
          } else {
            yield indexValue(base, index);
          }
        }
        return;
      case "slice":
        for await (const start of ast.start ? this.run(ast.start, input) : [null])
          for await (const end of ast.end ? this.run(ast.end, input) : [null])
            for await (const base of this.run(ast.base, input)) {
              { const _p = this.budget.tickSync(); if (_p) await _p; }
              yield await sliceValue(base, isNumber(start) && Number.isNaN(numberValue(start)) ? null : start, isNumber(end) && Number.isNaN(numberValue(end)) ? null : end, this.budget);
            }
        return;
      case "iterate": {
        if (this.budget.unlimitedValueCheck) {
          const savedSteps = this.budget.currentSteps;
          const baseVal = this.tryEvalSingle(ast.base, input, 0, false);
          if (baseVal !== NOT_SINGLE && Array.isArray(baseVal)) {
            this.budget.step();
            for (let i = 0; i < baseVal.length; i++) {
              const _p = this.budget.tickSync();
              if (_p) await _p;
              yield baseVal[i]!;
            }
            return;
          }
          this.budget.restoreSteps(savedSteps);
        }
        for await (const base of this.run(ast.base, input)) for await (const [, value] of entries(base, this.budget)) { { const _p = this.budget.tickSync(); if (_p) await _p; } yield value; }
        return;
      }
      case "array": yield ast.body ? await this.collect(ast.body, input) : []; return;
      case "object": {
        if (!ast.fields.length) { yield object(); return; }
        const stack = [this.field(ast.fields[0]!, object(), input)];
        try {
          while (stack.length) {
            const next = await stack[stack.length - 1]!.next();
            if (next.done) { stack.pop(); continue; }
            if (stack.length === ast.fields.length) yield next.value;
            else stack.push(this.field(ast.fields[stack.length]!, next.value, input));
          }
        } finally { for (const iterator of stack.reverse()) await iterator.return(undefined); }
        return;
      }
      case "if":
        for await (const condition of this.run(ast.condition, input)) yield* this.run(truth(condition) ? ast.yes : ast.no, input);
        return;
      case "binary": {
        const operator = ast.operator;
        if (operator === "|") {
          if (this.budget.unlimitedValueCheck) {
            const iterPipe = extractIteratePipeline(ast);
            if (iterPipe) {
              const savedSteps = this.budget.currentSteps;
              const baseVal = this.tryEvalSingle(iterPipe.base, input, 0, false);
              if (baseVal !== NOT_SINGLE && Array.isArray(baseVal)) {
                this.budget.step();
                for (let i = 0; i < baseVal.length; i++) {
                  const _p = this.budget.tickSync();
                  if (_p) await _p;
                  const itemRes = this.tryRunSyncNoScratch(iterPipe.tail, baseVal[i]!);
                  if (itemRes !== undefined) {
                    for (let j = 0; j < itemRes.length; j++) {
                      yield itemRes[j]!;
                    }
                  } else {
                    yield* this.run(iterPipe.tail, baseVal[i]!);
                  }
                }
                return;
              }
              this.budget.restoreSteps(savedSteps);
            }
          }
          for await (const value of this.run(ast.left, input)) {
            if (this.budget.unlimitedValueCheck) {
              const itemRes = this.tryRunSyncNoScratch(ast.right, value);
              if (itemRes !== undefined) {
                for (let j = 0; j < itemRes.length; j++) yield itemRes[j]!;
                continue;
              }
            }
            yield* this.run(ast.right, value);
          }
          return;
        }
        if (operator === ",") {
          const pending = [ast.right, ast.left];
          while (pending.length) {
            const next = pending.pop()!;
            if (next.kind === "binary" && next.operator === ",") {
              // Charge each comma in traversal order without nesting generators.
              const p = this.budget.tickSync();
              if (p) await p;
              pending.push(next.right, next.left);
            } else {
              yield* this.run(next, input);
            }
          }
          return;
        }
        if (operator === "//") {
          let found = false;
          for await (const value of this.run(ast.left, input)) if (truth(value)) { found = true; yield value; }
          if (!found) yield* this.run(ast.right, input);
          return;
        }
        if (["=", "|=", "+=", "-=", "*=", "/=", "%=", "//="].includes(operator)) { yield* this.assign(ast.left, ast.right, operator, input); return; }
        if (operator === "and" || operator === "or") {
          for await (const left of this.run(ast.left, input)) {
            if (operator === "and" && !truth(left)) { yield false; continue; }
            if (operator === "or" && truth(left)) { yield true; continue; }
            for await (const right of this.run(ast.right, input)) yield truth(right);
          }
          return;
        }
        for await (const right of this.run(ast.right, input)) {
          for await (const left of this.run(ast.left, input)) {
            const result = await binary(operator, left, right, this.budget);
            this.budget.value(result); yield result;
          }
        }
        return;
      }
      case "call": yield* this.call(ast.name, ast.args, input); return;
    }
  }
  async *descend(input: Json, depth = 0): AsyncGenerator<Json> {
    { const _p = this.budget.tickSync(); if (_p) await _p; }
    if (depth > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
    yield input;
    if (Array.isArray(input)) {
      if (depth + 1 > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
      this.budget.collection(input.length);
      for (const value of input) yield* this.descend(value, depth + 1);
    } else if (isObject(input)) {
      if (depth + 1 > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
      const keys = objectKeys(input);
      this.budget.collection(keys.length);
      for (const key of keys) yield* this.descend(input[key]!, depth + 1);
    }
  }
  async *field(field: { key: Ast; value: Ast | undefined }, previous: Record<string, Json>, input: Json): AsyncGenerator<Record<string, Json>> {
    for await (const key of this.run(field.key, input)) {
      if (typeof key !== "string") throw new JqError("object keys must be strings");
      for await (const value of field.value ? this.run(field.value, input) : [indexValue(input, key)]) {
        const item = copyObject(previous); put(item, key, value);
        this.budget.value(item); yield item;
      }
    }
  }
  definitionScope(ast: Extract<Ast, { kind: "define" }>): Interpreter {
    const scope = Object.create(Interpreter.prototype) as Interpreter;
    const definitions = new Map(this.definitions);
    Object.assign(scope, this, { definitions });
    for (const definition of ast.definitions) definitions.set(definition, scope);
    return scope;
  }
  invocation(ast: Extract<Ast, { kind: "invoke" }>): Interpreter {
    const scope = Object.create(Interpreter.prototype) as Interpreter;
    const lexical = this.definitions.get(ast.definition) ?? this;
    const filters = new Map(lexical.filters);
    const callDepth = this.callDepth + 1;
    if (callDepth > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
    for (let index = 0; index < ast.definition.parameters.length; index++) {
      this.budget.step();
      filters.set(ast.definition.parameters[index]!, { ast: ast.args[index]!, scope: this });
    }
    Object.assign(scope, lexical, { _filters: filters, callDepth });
    return scope;
  }
  async read(input: Json, path: Path): Promise<Json> {
    for (const key of path) {
      { const _p = this.budget.tickSync(); if (_p) await _p; }
      input = typeof key === "object" ? await sliceValue(input, key.start, key.end, this.budget) : indexValue(input, key);
    }
    return input;
  }
  async assignmentPath(candidate: Json, input: Json): Promise<Path> {
    const budget = this.budget;
    if (!Array.isArray(candidate)) throw new JqError("Path must be specified as an array");
    const path: Path = [];
    let base = input;
    for (const component of candidate) {
      { const _p = budget.tickSync(); if (_p) await _p; }
      budget.collection(path.length + 1);
      if (isObject(component) && (base === null || Array.isArray(base))) {
        const start = Object.hasOwn(component, "start") ? component.start! : undefined;
        const end = Object.hasOwn(component, "end") ? component.end! : undefined;
        if ((start !== null && (!isNumber(start) || !Number.isFinite(numberValue(start))))
          || (end !== null && (!isNumber(end) || !Number.isFinite(numberValue(end))))) {
          throw new JqError("Array/string slice indices must be integers");
        }
        const length = base === null ? 0 : base.length;
        let first = start === null ? 0 : Math.floor(numberValue(start as Numeric));
        let last = end === null ? length : Math.ceil(numberValue(end as Numeric));
        first = Math.max(0, Math.min(length, first < 0 ? length + first : first));
        last = Math.max(first, Math.min(length, last < 0 ? length + last : last));
        path.push({ start: first, end: last });
        base = await sliceValue(base, first, last, budget);
        continue;
      }
      if (Array.isArray(base) && Array.isArray(component)) {
        throw new JqError("Cannot update field at array index of array");
      }
      // Read each old value before normalizing relative array indexes.
      const previous = indexValue(base, component);
      let key: string | number;
      if (typeof component === "string") key = component;
      else {
        if (!isNumber(component)) throw new JqError(`Cannot index ${type(base)} with ${type(component)}`);
        key = Math.trunc(numberValue(component));
        if (key < 0) key += Array.isArray(base) ? base.length : 0;
        if (key < 0) throw new JqError("Out of bounds negative array index");
      }
      path.push(key);
      base = previous;
    }
    return path;
  }
  async *paths(ast: Ast, input: Json): AsyncGenerator<Path> {
    for await (const { path, value } of this.pathValues(ast, input)) {
      if (path === null) throw new JqError(`Invalid path expression with result ${await stringify(value, this.budget)}`);
      yield path;
    }
  }
  async *pathValues(ast: Ast, input: Json, prefix: Path | null = [], depth = 0): AsyncGenerator<{ path: Path | null; value: Json }> {
    { const _p = this.budget.tickSync(); if (_p) await _p; }
    if (depth > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
    if (ast.kind === "parameter") {
      const filter = this.filters.get(ast)!;
      yield* filter.scope.pathValues(filter.ast, input, prefix, depth); return;
    }
    if (ast.kind === "define") { yield* this.definitionScope(ast).pathValues(ast.body, input, prefix, depth); return; }
    if (ast.kind === "invoke") { yield* this.invocation(ast).pathValues(ast.definition.body, input, prefix, depth); return; }
    if (ast.kind === "bind") {
      for await (const value of this.run(ast.source, input)) yield* this.binding(ast.name, value).pathValues(ast.body, input, prefix, depth);
      return;
    }
    if (ast.kind === "if") {
      for await (const condition of this.run(ast.condition, input)) yield* this.pathValues(truth(condition) ? ast.yes : ast.no, input, prefix, depth);
      return;
    }
    if (ast.kind === "try") {
      try { yield* this.pathValues(ast.body, input, prefix, depth); }
      catch (error) {
        if (!(error instanceof JqError) || error instanceof JqLimitError || this.budget.signal.aborted) throw error;
        if (ast.handler) {
          const value = error instanceof UserError ? error.value : error instanceof JqParseError ? error.diagnostic() : error.message;
          // A catch handler receives the error value, which is not a path in the input.
          yield* this.pathValues(ast.handler, value, null, depth);
        }
      }
      return;
    }
    if (ast.kind === "identity") { yield { path: prefix, value: input }; return; }
    if (ast.kind === "call" && (ast.name === "first" || ast.name === "last") && ast.args.length === 0) {
      const index = ast.name === "first" ? 0 : -1;
      if (prefix === null) throw new JqError(`Invalid path expression near attempt to access element ${index} of ${await stringify(input, this.budget)}`);
      yield { path: [...prefix, index], value: indexValue(input, index) }; return;
    }
    if (ast.kind === "call" && ast.name === "getpath") {
      for await (const candidate of this.run(ast.args[0]!, input)) {
        if (prefix === null) throw new JqError(`Invalid path expression near attempt to access element ${await stringify(candidate, this.budget)} of ${await stringify(input, this.budget)}`);
        const path = await this.assignmentPath(candidate, input);
        yield { path: [...prefix, ...path], value: await this.read(input, path) };
      }
      return;
    }
    if (ast.kind === "binary" && ast.operator === ",") {
      yield* this.pathValues(ast.left, input, prefix, depth);
      yield* this.pathValues(ast.right, input, prefix, depth); return;
    }
    if (ast.kind === "optional") {
      try { yield* this.pathValues(ast.operand, input, prefix, depth); }
      catch (error) { if (!(error instanceof JqError) || error instanceof JqLimitError || this.budget.signal.aborted) throw error; }
      return;
    }
    if (ast.kind === "binary" && ast.operator === "|") {
      for await (const { path, value } of this.pathValues(ast.left, input, prefix, depth))
        yield* this.pathValues(ast.right, value, path, depth);
      return;
    }
    if (ast.kind === "call" && ["select", "values", "strings", "numbers", "booleans", "arrays", "objects", "nulls", "scalars", "iterables", "empty"].includes(ast.name)) {
      for await (const value of this.run(ast, input)) yield { path: prefix, value };
      return;
    }
    if (ast.kind === "descend") {
      yield { path: prefix, value: input };
      if (Array.isArray(input) || isObject(input)) {
        if (prefix === null) throw new JqError(`Invalid path expression near attempt to iterate through ${await stringify(input, this.budget)}`);
        for await (const [key, value] of entries(input, this.budget)) {
          this.budget.collection(prefix.length + 1);
          if (prefix.length + 1 > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
          yield* this.pathValues(ast, value, [...prefix, key], depth + 1);
        }
      }
      return;
    }
    if (ast.kind === "slice") {
      for await (const start of ast.start ? this.run(ast.start, input) : [null])
        for await (const end of ast.end ? this.run(ast.end, input) : [null])
          for await (const { path, value: base } of this.pathValues(ast.base, input, prefix, depth)) {
            const key = {
              start: isNumber(start) && !Number.isNaN(numberValue(start)) ? start : null,
              end: isNumber(end) && !Number.isNaN(numberValue(end)) ? end : null
            };
            if (path === null) throw new JqError(`Invalid path expression near attempt to access element ${await stringify(key, this.budget)} of ${await stringify(base, this.budget)}`);
            const value = await sliceValue(base, isNumber(start) && Number.isNaN(numberValue(start)) ? null : start, isNumber(end) && Number.isNaN(numberValue(end)) ? null : end, this.budget);
            if (typeof base === "string") throw new JqError("Cannot update string slices");
            if (base !== null && !Array.isArray(base)) throw new JqError("slice assignment requires an array");
            yield { path: [...path, key], value };
          }
      return;
    }
    if (ast.kind === "index") {
      for await (const key of this.run(ast.index, input)) for await (const { path, value: base } of this.pathValues(ast.base, input, prefix, depth)) {
        if (path === null) throw new JqError(`Invalid path expression near attempt to access element ${await stringify(key, this.budget)} of ${await stringify(base, this.budget)}`);
        if (typeof key !== "string" && !isNumber(key)) throw new JqError("assignment index must be a string or finite number");
        const value = indexValue(base, key);
        const integer = isNumber(key) ? Math.trunc(numberValue(key)) : key;
        yield { path: [...path, integer], value };
      }
      return;
    }
    if (ast.kind === "iterate") {
      for await (const { path, value: base } of this.pathValues(ast.base, input, prefix, depth)) {
        if (path === null) throw new JqError(`Invalid path expression near attempt to iterate through ${await stringify(base, this.budget)}`);
        for await (const [key, value] of entries(base, this.budget)) {
          { const _p = this.budget.tickSync(); if (_p) await _p; }
          yield { path: [...path, key], value };
        }
      }
      return;
    }
    for await (const value of this.run(ast, input)) yield { path: null, value };
  }
  async set(input: Json, path: Path, value: Json | typeof deleted, depth = 0, owned?: WeakSet<object>): Promise<Json> {
    this.budget.step();
    if (depth > this.budget.limits.maxDepth) throw new JqLimitError("maxDepth");
    if (depth === path.length) return value === deleted ? null : value;
    let key = path[depth]!;
    if (typeof key === "number" && key < 0 && Array.isArray(input)) key += input.length;
    if (typeof key === "number" && Number.isNaN(key) && (input === null || Array.isArray(input))) {
      throw new JqError("Cannot set array element at NaN index");
    }
    if (typeof key === "number" && !Number.isFinite(key)) throw new JqError("assignment index must be a string or finite number");
    if (value === deleted && (input === null
      || (typeof key === "string" && isObject(input) && !Object.hasOwn(input, key))
      || (typeof key === "number" && Array.isArray(input) && (key < 0 || key >= input.length)))) return input;
    if (typeof key === "object") {
      if (typeof input === "string") throw new JqError("Cannot update string slices");
      if (input !== null && !Array.isArray(input)) throw new JqError("slice assignment requires an array");
      const array = input === null ? [] : input;
      const { start, end } = sliceBounds(array.length, key.start, key.end);
      const replacement = await this.set(array.slice(start, end), path, value, depth + 1, owned);
      if (!(value === deleted && depth === path.length - 1) && !Array.isArray(replacement)) throw new JqError("slice assignment requires an array value");
      const items = value === deleted && depth === path.length - 1 ? [] : replacement as Json[];
      this.budget.collection(array.length - (end - start) + items.length);
      const result = [...array.slice(0, start), ...items, ...array.slice(end)];
      owned?.add(result);
      return result;
    }
    const previous = indexValue(input, key);
    const remove = value === deleted && depth === path.length - 1;
    if (typeof key === "string") {
      if (input !== null && !isObject(input)) throw new JqError("object assignment requires object or null");
      const result = input !== null && owned?.has(input) ? input : copyObject(input);
      owned?.add(result);
      if (remove) removeKey(result, key);
      else put(result, key, await this.set(previous, path, value, depth + 1, owned));
      this.budget.collection(objectKeys(result).length); return result;
    }
    if (key < 0) throw new JqError("Out of bounds negative array index");
    if (input !== null && !Array.isArray(input)) throw new JqError("array assignment requires array or null");
    const length = input === null ? 0 : input.length;
    const size = remove ? Math.max(0, length - 1) : Math.max(length, key + 1);
    this.budget.collection(size);
    // Keep array sizes representable while honoring caller-configured resource limits.
    if (!Number.isSafeInteger(size)) throw new JqLimitError("maxCollectionSize");
    const padding = remove ? 0 : Math.max(0, key - length);
    const minimumBytes = size ? 2 * size + 1 + 3 * padding : 2;
    if (minimumBytes > this.budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
    const result: Json[] = input !== null && owned?.has(input) ? input : [];
    if (input !== null && result !== input) for (const item of input) { { const _p = this.budget.tickSync(); if (_p) await _p; } result.push(item); }
    owned?.add(result);
    invalidateCachedValueMetrics(result);
    if (remove) { if (key < result.length) result.splice(key, 1); }
    else {
      while (result.length <= key) { { const _p = this.budget.tickSync(); if (_p) await _p; } result.push(null); }
      result[key] = await this.set(previous, path, value, depth + 1, owned);
    }
    return result;
  }
  async *assign(left: Ast, right: Ast, operator: string, input: Json): AsyncGenerator<Json> {
    if (operator !== "|=") {
      for await (const value of this.run(right, input)) {
        let result = input;
        for await (const path of this.paths(left, input)) {
          const previous = await this.read(result, path);
          const assigned = operator === "=" ? value : operator === "//=" ? truth(previous) ? previous : value : await binary(operator.slice(0, -1), previous, value, this.budget);
          result = await this.set(result, path, assigned); this.budget.value(result);
        }
        yield result;
      }
      return;
    }
    const paths: Path[] = [];
    for await (const path of this.paths(left, input)) { this.budget.collection(paths.length + 1); paths.push(path); }
    let result = input;
    const deletions: Path[] = [];
    for (const path of paths) {
      const previous = await this.read(result, path);
      let value: Json | typeof deleted = deleted;
      for await (const output of this.run(right, previous)) { value = output; break; }
      if (value === deleted) deletions.push(path);
      else { result = await this.set(result, path, value); this.budget.value(result); }
    }
    // Expand terminal slices into original indexes before sorting deletions.
    // Keep paths through a slice intact: jq applies those to the sliced value.
    const expanded: Path[] = [];
    deletion: for (const selected of deletions) {
      const path: Path = [];
      let base = input;
      for (let key of selected) {
        const pending = this.budget.tickSync(); if (pending) await pending;
        if (typeof key === "number" && key < 0 && Array.isArray(base)) {
          key += base.length;
          if (key < 0) continue deletion;
        }
        path.push(key);
        base = typeof key === "object" ? await sliceValue(base, key.start, key.end, this.budget) : indexValue(base, key);
      }
      // NaN selects no element and must not compare equal to a finite deletion.
      if (path.some(key => typeof key === "number" && Number.isNaN(key))) continue;
      const last = path[path.length - 1];
      if (typeof last === "object" && path.slice(0, -1).every(key => typeof key !== "object")) {
        const base = await this.read(input, path.slice(0, -1));
        const { start, end } = sliceBounds(Array.isArray(base) ? base.length : 0, last.start, last.end);
        for (let index = start; index < end; index++) {
          const pending = this.budget.tickSync(); if (pending) await pending;
          this.budget.collection(expanded.length + 1);
          expanded.push([...path.slice(0, -1), index]);
        }
      } else { this.budget.collection(expanded.length + 1); expanded.push(path); }
    }
    await stableSort(expanded, this.budget, async (first, second) => -await compare(first, second, this.budget));
    let lastDeletion: Path | undefined;
    for (let index = 0; index < expanded.length; index++) {
      const path = expanded[index]!;
      // Consecutive sibling indexes can be compacted together. Keep slices and
      // ancestor/descendant paths in their sorted order, as they can change the
      // array seen by the next deletion.
      const parent = path.slice(0, -1);
      const key = path.at(-1);
      if (typeof key === "number" && Number.isFinite(key)
        && parent.every(key => typeof key !== "object")) {
        const array = await this.read(result, parent);
        if (Array.isArray(array)) {
          const siblings: Json[][] = [[key]];
          let next = index + 1;
          for (; next < expanded.length; next++) {
            const candidate = expanded[next]!;
            const candidateKey = candidate.at(-1);
            if (candidate.length !== path.length || typeof candidateKey !== "number"
              || !Number.isFinite(candidateKey)
              || await compare(parent, candidate.slice(0, -1), this.budget) !== 0) break;
            this.budget.collection(siblings.length + 1);
            siblings.push([candidateKey]);
          }
          if (siblings.length > 1) {
            result = await this.set(result, parent, await delpaths(array, siblings, this.budget));
            index = next - 1;
            lastDeletion = expanded[index];
            continue;
          }
        }
      }
      if (!lastDeletion || await compare(lastDeletion, path, this.budget) !== 0) result = await this.set(result, path, deleted);
      lastDeletion = path;
    }
    this.budget.value(result); yield result;
  }
  async *call(name: string, args: Ast[], input: Json): AsyncGenerator<Json> {
    const budget = this.budget;
    if (name === "tostream") {
      async function* visit(value: Json, path: (string | number)[]): AsyncGenerator<Json> {
        const pending = budget.tickSync(); if (pending) await pending;
        budget.collection(path.length);
        if (path.length > budget.limits.maxDepth) throw new JqLimitError("maxDepth");
        let lastPath: (string | number)[] | undefined;
        if (Array.isArray(value) || isObject(value)) {
          for await (const [key, child] of entries(value, budget)) {
            lastPath = [...path, key];
            yield* visit(child, lastPath);
          }
        }
        const event: Json = lastPath ? [lastPath] : [path, value];
        budget.value(event);
        yield event;
      }
      yield* visit(input, []);
      return;
    }
    if (name === "truncate_stream") {
      // jq evaluates the event filter on null, retaining the input as the depth.
      for await (const event of this.run(args[0]!, null)) {
        const pending = budget.tickSync(); if (pending) await pending;
        const path = indexValue(event, 0);
        for await (const length of this.call("length", [], path)) {
          if (await compare(length, input, budget) <= 0) continue;
          const result = await this.set(event, [0], await sliceValue(path, input, null, budget));
          budget.value(result);
          yield result;
        }
      }
      return;
    }
    if (name === "fromstream") {
      let result: Json = null;
      // Only containers created for this document may be mutated. Event values
      // remain borrowed, and ownership ends as soon as the document is emitted.
      let owned = new WeakSet<object>();
      for await (const event of this.run(args[0]!, input)) {
        const pending = budget.tickSync(); if (pending) await pending;
        if (!Array.isArray(event)) continue;
        const path = event[0] ?? null;
        if (event.length === 2) {
          result = await this.set(result, await this.assignmentPath(path, result), event[1]!, 0, owned);
          budget.value(result);
        }
        // A root leaf or the final top-level container ending completes a value.
        if (Array.isArray(path) && ((event.length === 2 && path.length === 0)
          || (event.length === 1 && path.length === 1))) {
          yield result;
          result = null;
          owned = new WeakSet<object>();
        }
      }
      return;
    }
    if (name === "input_line_number") {
      yield budget.inputLocation.line;
      return;
    }
    if (name === "input_filename") {
      yield budget.inputLocation.name;
      return;
    }
    if (name === "input" || name === "inputs") {
      while (this.inputSource) {
        const pending = budget.tickSync(); if (pending) await pending;
        let next: IteratorResult<Json>;
        budget.readingFilterInput = true;
        try { next = await this.inputSource.next(); }
        finally { budget.readingFilterInput = false; }
        if (next.done) break;
        budget.value(next.value);
        yield next.value;
        if (name === "input") return;
      }
      if (name === "input") throw new JqError("break");
      return;
    }
    if (name === "modulemeta") {
      if (typeof input !== "string") throw new JqError("modulemeta input must be a string");
      if (!budget.readModuleMetadata) throw new JqError(`module not found: ${input}`);
      yield await budget.readModuleMetadata(input);
      return;
    }
    if (name === "builtins") {
      const result: Json[] = [];
      for (const [name, arities] of Object.entries(functions)) {
        if (name.startsWith("_")) continue;
        for (const arity of arities) {
          budget.step();
          budget.collection(result.length + 1);
          result.push(`${name}/${arity}`);
        }
      }
      budget.value(result);
      yield result;
      return;
    }
    if (name === "env") {
      const result = object();
      let bytes = 2, count = 0;
      for (const key in this.environment) {
        if (!Object.hasOwn(this.environment, key)) continue;
        const pending = budget.tickSync(); if (pending) await pending;
        budget.collection(++count);
        const value = this.environment[key]!;
        bytes += budget.value(key) + budget.value(value) + (count > 1 ? 2 : 1);
        if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        put(result, key, value);
      }
      budget.value(result); yield result; return;
    }
    if (name === "path") {
      for await (const path of this.paths(args[0]!, input)) {
        budget.collection(path.length); budget.value(path); yield path;
      }
      return;
    }
    if (name === "walk") {
      const evaluate = (value: Json) => this.run(args[0]!, value);
      async function* visit(value: Json): AsyncGenerator<Json> {
        { const _p = budget.tickSync(); if (_p) await _p; }
        let result = value;
        if (Array.isArray(value)) {
          const mapped: Json[] = [];
          for (const child of value) for await (const item of visit(child)) {
            budget.collection(mapped.length + 1);
            mapped.push(item);
          }
          result = mapped;
        } else if (isObject(value)) {
          const mapped = object();
          for (const key of objectKeyIterator(value)) for await (const item of visit(value[key]!)) {
            put(mapped, key, item);
            break;
          }
          result = mapped;
        }
        budget.value(result);
        yield* evaluate(result);
      }
      yield* visit(input);
      return;
    }
    if (name === "test" || name === "match") {
      for await (const pattern of this.run(args[0]!, input)) {
        const source = !args[1] && Array.isArray(pattern) ? pattern[0] ?? null : pattern;
        for await (const flags of args[1] ? this.run(args[1], input) : [Array.isArray(pattern) ? pattern[1] ?? null : null]) {
          yield* matchRegex(input, source, flags, budget, name === "test");
        }
      }
      return;
    }
    if (name === "isempty") {
      for await (const value of this.run(args[0]!, input)) { void value; yield false; return; }
      yield true; return;
    }
    if (name === "nth") {
      for await (const value of this.run(args[0]!, input)) {
        if (!args[1]) { yield indexValue(input, value); continue; }
        if (!isNumber(value) || numberValue(value) < 0) throw new JqError("nth doesn't support negative indices");
        const target = Math.ceil(numberValue(value));
        let index = 0;
        for await (const item of this.run(args[1], input)) {
          if (index++ === target) { yield item; break; }
        }
      }
      return;
    }
    if (name === "has" || name === "in") {
      for await (const argument of this.run(args[0]!, input)) {
        const container = name === "has" ? input : argument;
        const key = name === "has" ? argument : input;
        if (container === null) yield false;
        else if (isObject(container) && typeof key === "string") yield Object.hasOwn(container, key);
        else if (Array.isArray(container) && isNumber(key)) {
          const index = Math.trunc(numberValue(key));
          yield index >= 0 && index < container.length;
        } else throw new JqError(`Cannot check whether ${type(container)} has a ${type(key)} key`);
      }
      return;
    }
    if (name === "IN") {
      for await (const candidate of args.length === 2 ? this.run(args[0]!, input) : [input]) {
        for await (const value of this.run(args.at(-1)!, input)) {
          if (equal(candidate, value, budget)) { yield true; return; }
        }
      }
      yield false; return;
    }
    if (name === "INDEX") {
      const result = object();
      const source: Ast = args.length === 2 ? args[0]! : { kind: "iterate", base: { kind: "identity" } };
      for await (const value of this.run(source, input)) {
        for await (const key of this.run(args.at(-1)!, value)) {
          const text = typeof key === "string" ? key : await stringify(key, budget);
          put(result, text, value);
          budget.collection(objectKeys(result).length);
          budget.value(result);
        }
      }
      yield result; return;
    }
    if (name === "JOIN") {
      for await (const index of this.run(args[0]!, input)) {
        // Use ordinary arrays and indexing so empty/multiple key results and
        // collection budgets follow the jq definitions without special cases.
        const row: Ast = { kind: "array", body: {
          kind: "binary", operator: ",", left: { kind: "identity" },
          right: { kind: "index", base: { kind: "literal", value: index }, index: args[args.length === 2 ? 1 : 2]! },
        } };
        const rows: Ast = { kind: "binary", operator: "|",
          left: args.length === 2 ? { kind: "iterate", base: { kind: "identity" } } : args[1]!,
          right: args[3] ? { kind: "binary", operator: "|", left: row, right: args[3] } : row,
        };
        yield* this.run(args.length === 2 ? { kind: "array", body: rows } : rows, input);
      }
      return;
    }
    if (name === "pick") {
      let result: Json = null;
      for await (const path of this.paths(args[0]!, input)) {
        result = await this.set(result, path, await this.read(input, path));
        budget.value(result);
      }
      yield result; return;
    }
    if (name === "now") { yield Date.now() / 1000; return; }
    if (name === "gmtime") { yield gmtime(input); return; }
    if (name === "localtime") { yield localtime(input, Object.hasOwn(this.environment, "TZ") ? this.environment.TZ : "UTC"); return; }
    if (name === "mktime") { yield mktime(input); return; }
    if (name === "strftime" || name === "strflocaltime" || name === "strptime") {
      for await (const format of this.run(args[0]!, input)) yield name === "strptime" ? strptime(input, format, budget) : strftime(input, format, budget, name === "strflocaltime", Object.hasOwn(this.environment, "TZ") ? this.environment.TZ : "UTC");
      return;
    }
    if (name === "fromdateiso8601" || name === "fromdate") { yield fromDateIso8601(input); return; }
    if (name === "todateiso8601" || name === "todate") { yield toDateIso8601(input); return; }
    if (name === "repeat") {
      while (true) {
        { const _p = budget.tickSync(); if (_p) await _p; }
        yield* this.run(args[0]!, input);
      }
    }
    if (name === "while" || name === "until") {
      // Keep filter continuations explicitly: branching updates use depth-first
      // order, and consumers can stop before evaluating later branches.
      const step = async function* (this: Interpreter, value: Json): AsyncGenerator<{ value: Json; emit: boolean }> {
        for await (const condition of this.run(args[0]!, value)) {
          const satisfied = truth(condition);
          if (name === "until" && satisfied) yield { value, emit: true };
          else if (name === "until" || satisfied) {
            if (name === "while") yield { value, emit: true };
            for await (const next of this.run(args[1]!, value)) yield { value: next, emit: false };
          }
        }
      }.bind(this);
      const stack = [step(input)];
      try {
        while (stack.length) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          const next = await stack.at(-1)!.next();
          if (next.done) { stack.pop(); continue; }
          if (next.value.emit) yield next.value.value;
          else {
            budget.collection(stack.length + 1);
            stack.push(step(next.value.value));
          }
        }
      } finally {
        while (stack.length) await stack.pop()!.return(undefined);
      }
      return;
    }
    if (name === "scan") {
      for await (const source of this.run(args[0]!, input)) for await (const flags of args[1] ? this.run(args[1], input) : [null]) yield* scanRegex(input, source, budget, flags);
      return;
    }
    if (name === "recurse") { yield* recurse(this, args, input); return; }
    if (name === "capture") {
      for await (const pattern of this.run(args[0]!, input)) {
        if (args[1]) {
          for await (const flags of this.run(args[1], input)) yield* capture(input, pattern, flags, budget);
        } else if (typeof pattern === "string") yield* capture(input, pattern, null, budget);
        else if (Array.isArray(pattern) && pattern.length) yield* capture(input, pattern[0]!, pattern[1] ?? null, budget);
        else throw new JqError(`${type(pattern)} not a string or array`);
      }
      return;
    }
    if (name === "delpaths") {
      for await (const paths of this.run(args[0]!, input)) {
        const result = await delpaths(input, paths, budget);
        budget.value(result);
        yield result;
      }
      return;
    }
    if (name === "setpath") {
      for await (const value of this.run(args[1]!, input)) {
        for await (const candidate of this.run(args[0]!, input)) {
          const path = await this.assignmentPath(candidate, input);
          const result = await this.set(input, path, value);
          budget.value(result);
          yield result;
        }
      }
      return;
    }
    if (name === "getpath") {
      for await (const path of this.run(args[0]!, input)) {
        if (!Array.isArray(path)) throw new JqError("Path must be specified as an array");
        if (path.length > 10000) throw new JqError("Path too deep");
        let value = input;
        for (const key of path) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          if (isObject(key) && (value === null || Array.isArray(value) || typeof value === "string")) {
            if (value === null) continue;
            const start = Object.hasOwn(key, "start") ? key.start! : undefined;
            const end = Object.hasOwn(key, "end") ? key.end! : undefined;
            if ((start !== null && (!isNumber(start) || !Number.isFinite(numberValue(start))))
              || (end !== null && (!isNumber(end) || !Number.isFinite(numberValue(end))))) {
              throw new JqError("Array/string slice indices must be integers");
            }
            value = await sliceValue(value, start, end, budget);
          } else value = indexValue(value, key);
        }
        yield value;
      }
      return;
    }
    if (name === "flatten") {
      for await (const depth of args.length ? this.run(args[0]!, input) : [Infinity]) {
        if (!isNumber(depth) || Number.isNaN(numberValue(depth))) throw new JqError("flatten depth must be nonnegative");
        if (numberValue(depth) < 0) throw new JqError("flatten depth must not be negative");
        const result: Json[] = [];
        const stack = [{ iterator: entries(input, budget), depth: numberValue(depth) }];
        while (stack.length) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          const frame = stack.at(-1)!;
          const next = await frame.iterator.next();
          if (next.done) { stack.pop(); continue; }
          const value = next.value[1];
          if (Array.isArray(value) && frame.depth !== 0) stack.push({ iterator: entries(value, budget), depth: frame.depth - 1 });
          else { budget.collection(result.length + 1); result.push(value); }
        }
        budget.value(result); yield result;
      }
      return;
    }
    if (name === "paths" || name === "leaf_paths") {
      if (!Array.isArray(input) && !isObject(input)) return;
      const stack = [{ iterator: entries(input, budget), path: [] as Json[] }];
      while (stack.length) {
        { const _p = budget.tickSync(); if (_p) await _p; }
        const frame = stack.at(-1)!;
        const next = await frame.iterator.next();
        if (next.done) { stack.pop(); continue; }
        const [key, value] = next.value;
        const depth = frame.path.length + 1;
        if (depth > budget.limits.maxDepth) throw new JqLimitError("maxDepth");
        budget.collection(depth);
        const path = [...frame.path, key];
        budget.value(path);
        if (args.length) {
          for await (const selected of this.run(args[0]!, value)) if (truth(selected)) yield path;
        } else if (name !== "leaf_paths" || (!Array.isArray(value) && !isObject(value) && truth(value))) yield path;
        if (Array.isArray(value) || isObject(value)) stack.push({ iterator: entries(value, budget), path });
      }
      return;
    }
    if (name === "del") { yield* this.assign(args[0]!, { kind: "call", name: "empty", args: [] }, "|=", input); return; }
    if (name === "debug" || name === "stderr") {
      for await (const value of args.length ? this.run(args[0]!, input) : [input]) {
        const remaining = budget.limits.maxOutputBytes - budget.outputBytes;
        const text = name === "debug"
          ? `${await stringify(["DEBUG:", value], budget, { indent: "", ascii: false, color: false }, Math.max(0, remaining - 1), "maxOutputBytes")}\n`
          : typeof value === "string" ? value
            : await stringify(value, budget, { indent: "", ascii: false, color: false }, remaining, "maxOutputBytes");
        const bytes = utf8ByteLength(text);
        if (bytes > remaining) throw new JqLimitError("maxOutputBytes");
        budget.outputBytes += bytes;
        await budget.writeDiagnostic?.(text);
      }
      yield input;
      return;
    }
    if (name === "halt") throw new JqHalt(0, "");
    if (name === "halt_error") {
      for await (const code of args.length ? this.run(args[0]!, input) : [5]) {
        if (!isNumber(code)) throw new JqError(`${describe(input, budget)} halt_error/1: number required`);
        const stderr = input === null ? "" : typeof input === "string" ? input
          : `${await stringify(input, budget, { indent: "", ascii: false, color: false }, budget.limits.maxOutputBytes, "maxOutputBytes")}\n`;
        if (budget.outputBytes + utf8ByteLength(stderr) > budget.limits.maxOutputBytes) throw new JqLimitError("maxOutputBytes");
        // jq clamps negative statuses and the process exposes the low byte.
        const status = Math.max(0, Math.trunc(numberValue(code))) % 256;
        throw new JqHalt(status, stderr);
      }
      return;
    }
    if (name === "error") {
      for await (const value of args.length ? this.run(args[0]!, input) : [input]) {
        throw new UserError(value, typeof value === "string" ? value : await stringify(value, budget));
      }
      return;
    }
    if (name === "indices" || name === "index" || name === "rindex" || name === "_strindices") {
      for await (const value of this.run(args[0]!, input)) {
        if (name === "_strindices") {
          if (typeof input !== "string") throw new JqError(`${describe(input, budget)} cannot be searched, as it is not a string`);
          if (typeof value !== "string") throw new JqError(`${describe(value, budget)} is not a string`);
        }
        const found = await indices(input, value, budget);
        if (name === "indices" || name === "_strindices") yield found;
        else yield indexValue(found, name === "index" ? 0 : -1);
      }
      return;
    }
    if (name === "isnormal" || name === "normals") {
      const value = isNumber(input) ? numberValue(input) : NaN;
      const normal = Number.isFinite(value) && Math.abs(value) >= 2 ** -1022;
      if (name === "isnormal") yield normal;
      else if (normal) yield input;
      return;
    }
    if (Object.hasOwn(unaryMath, name)) {
      if (!isNumber(input)) throw new JqError(`${describe(input, budget)} cannot be ${name}ed`);
      budget.step();
      yield unaryMath[name]!(numberValue(input));
      return;
    }
    if (Object.hasOwn(binaryMath, name)) {
      // jq evaluates native function arguments from right to left.
      for await (const right of this.run(args[1]!, input)) {
        for await (const left of this.run(args[0]!, input)) {
          if (!isNumber(left) || !isNumber(right)) throw new JqError(`${name} requires numeric arguments`);
          budget.step();
          yield binaryMath[name]!(numberValue(left), numberValue(right));
        }
      }
      return;
    }
    if (name === "abs") {
      budget.step();
      if (isNumber(input) && (input instanceof Decimal ? input.negative && input.digits !== "0" : input < 0)) {
        if (input instanceof Decimal) {
          const pending = budget.tickSync(Math.ceil(input.text.length / 32));
          if (pending) await pending;
          const text = input.text.slice(1);
          budget.text(text);
          yield new Decimal(input.digits, input.exponent, false, text, -input.double);
        } else yield -input;
      } else yield input;
      return;
    }
    if (name === "floor" || name === "ceil" || name === "round" || name === "fabs" || name === "sqrt") {
      if (!isNumber(input)) throw new JqError(`${describe(input, budget)} cannot be ${name}ed`);
      budget.step();
      const n = numberValue(input);
      yield name === "floor" ? Math.floor(n) : name === "ceil" ? Math.ceil(n) : name === "round" ? Math.sign(n) * Math.round(Math.abs(n)) : name === "sqrt" ? Math.sqrt(n) : Math.abs(n);
      return;
    }
    if (name === "implode") {
      if (!Array.isArray(input)) throw new JqError("implode input must be an array");
      let out = "";
      for (let i = 0; i < input.length; i++) {
        { const _p = budget.tickSync(); if (_p) await _p; }
        const el = input[i];
        const cp = isNumber(el) ? numberValue(el) : NaN;
        if (Number.isNaN(cp)) {
          throw new JqError(`${describe(el!, budget)} can't be imploded, unicode codepoint needs to be numeric`);
        }
        const point = Math.trunc(cp);
        out += String.fromCodePoint(!Number.isFinite(point) || point < 0 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff) ? 0xfffd : point);
      }
      budget.value(out);
      yield out;
      return;
    }
    if (name === "trim" || name === "ltrim" || name === "rtrim") {
      if (typeof input !== "string") throw new JqError("trim input must be a string");
      let start = 0, end = input.length;
      if (name !== "rtrim") {
        while (start < end && jqWhitespace.includes(input[start]!)) {
          const pending = budget.tickSync(); if (pending) await pending;
          start++;
        }
      }
      if (name !== "ltrim") {
        while (end > start && jqWhitespace.includes(input[end - 1]!)) {
          const pending = budget.tickSync(); if (pending) await pending;
          end--;
        }
      }
      yield input.slice(start, end);
      return;
    }
    if (["startswith", "endswith", "ltrimstr", "rtrimstr", "trimstr"].includes(name)) {
      for await (const value of this.run(args[0]!, input)) {
        if (typeof input !== "string" || typeof value !== "string") {
          const predicate = name === "endswith" || name === "rtrimstr" ? "endswith" : "startswith";
          throw new JqError(`${predicate}() requires string inputs`);
        }
        { const _p = budget.tickSync(input.length + value.length); if (_p) await _p; }
        if (name === "trimstr") {
          const left = input.startsWith(value) ? input.slice(value.length) : input;
          { const pending = budget.tickSync(left.length + value.length); if (pending) await pending; }
          yield value.length && left.endsWith(value) ? left.slice(0, -value.length) : left;
          continue;
        }
        const matches = name === "startswith" || name === "ltrimstr" ? input.startsWith(value) : input.endsWith(value);
        yield name === "startswith" || name === "endswith" ? matches : !matches || !value.length ? input : name === "ltrimstr" ? input.slice(value.length) : input.slice(0, -value.length);
      }
      return;
    }
    if (name === "explode" || name === "utf8bytelength") {
      if (typeof input !== "string") throw new JqError(name === "explode" ? "explode input must be a string" : `${describe(input, budget)} only strings have UTF-8 byte length`);
      const points: number[] = [];
      let bytes = 0;
      for (let offset = 0; offset < input.length;) {
        { const _p = budget.tickSync(); if (_p) await _p; }
        const point = input.codePointAt(offset)!;
        offset += point > 0xffff ? 2 : 1;
        if (name === "explode") {
          budget.collection(points.length + 1);
          bytes += String(point).length + (points.length ? 1 : 2);
          if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          points.push(point);
        } else bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
      }
      yield name === "explode" ? points : bytes;
      return;
    }
    if (name === "ascii_downcase" || name === "ascii_upcase") {
      if (typeof input !== "string") throw new JqError(`${name} requires a string`);
      { const _p = budget.tickSync(input.length); if (_p) await _p; }
      let result = "";
      const lower = name === "ascii_downcase";
      for (let index = 0; index < input.length; index++) {
        const code = input.charCodeAt(index);
        result += String.fromCharCode(code >= (lower ? 65 : 97) && code <= (lower ? 90 : 122) ? code + (lower ? 32 : -32) : code);
      }
      budget.value(result); yield result; return;
    }
    if (name === "empty") return;
    if (name === "select") { for await (const value of this.run(args[0]!, input)) if (truth(value)) yield input; return; }
    if (name === "values") { if (input !== null) yield input; return; }
    const filters: Readonly<Record<string, string>> = { strings: "string", numbers: "number", booleans: "boolean", arrays: "array", objects: "object", nulls: "null" };
    if (Object.hasOwn(filters, name)) { if (type(input) === filters[name]) yield input; return; }
    if (name === "scalars" || name === "iterables") {
      if ((isObject(input) || Array.isArray(input)) === (name === "iterables")) yield input; return;
    }
    if (name === "type") { yield type(input); return; }
    // Parsed numbers retain decimal digits until arithmetic converts them to doubles.
    if (name === "have_decnum") { yield true; return; }
    if (name === "nan" || name === "infinite") { yield name === "nan" ? NaN : Infinity; return; }
    if (name === "isnan" || name === "isinfinite" || name === "isfinite" || name === "finites") {
      const value = isNumber(input) ? numberValue(input) : undefined;
      const infinite = value === Infinity || value === -Infinity;
      if (name === "finites") { if (value !== undefined && !infinite) yield input; return; }
      yield name === "isnan" ? value !== undefined && Number.isNaN(value) : name === "isinfinite" ? infinite : value !== undefined && !infinite;
      return;
    }
    if (name === "not") { yield !truth(input); return; }
    if (name === "bsearch") {
      for await (const target of this.run(args[0]!, input)) {
        if (!Array.isArray(input)) throw new JqError(`${describe(input, budget)} cannot be searched from`);
        for await (const length of this.run({ kind: "call", name: "length", args: [] }, input)) {
          let low = 0;
          let high = numberValue(length as Numeric);
          let found: number | undefined;
          while (low !== high) {
            { const _p = budget.tickSync(); if (_p) await _p; }
            const middle = Math.floor((low + high - 1) / 2);
            const order = await compare(indexValue(input, middle), target, budget);
            if (order === 0) { found = middle; break; }
            if (order < 0) low = middle + 1;
            else high = middle;
          }
          yield found ?? -low - 1;
        }
      }
      return;
    }
    if (name === "combinations") {
      let width = 0;
      for await (const length of this.run(args[0] ?? { kind: "call", name: "length", args: [] }, input)) {
        if (!isNumber(length)) throw new JqError("combinations requires a number");
        width += Math.max(0, Math.ceil(numberValue(length as Numeric)));
        budget.collection(width);
      }
      if (width === 0) { yield []; return; }
      const values: Json[] = [];
      const iterators: AsyncGenerator<[string | number, Json]>[] = [];
      let depth = 0;
      try {
        while (depth >= 0) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          if (!iterators[depth]) iterators[depth] = entries(args.length ? input : indexValue(input, depth), budget);
          const next = await iterators[depth]!.next();
          if (next.done) {
            iterators.pop();
            values.pop();
            depth--;
          } else {
            values[depth] = next.value[1];
            if (depth + 1 === width) {
              budget.value(values);
              yield [...values];
            } else depth++;
          }
        }
      } finally {
        for (const iterator of iterators) await iterator.return(undefined);
      }
      return;
    }
    if (name === "transpose") {
      let width = 0;
      for await (const [, row] of entries(input, budget)) {
        for await (const length of this.run({ kind: "call", name: "length", args: [] }, row)) {
          width = Math.max(width, numberValue(length as number));
        }
      }
      budget.collection(Math.ceil(width));
      const result: Json[] = [];
      let bytes = 2;
      for (let column = 0; column < width; column++) {
        { const _p = budget.tickSync(); if (_p) await _p; }
        const values: Json[] = [];
        bytes += 2 + (column ? 1 : 0);
        for await (const [, row] of entries(input, budget)) {
          const value = indexValue(row, column);
          bytes += budget.value(value) + (values.length ? 1 : 0);
          if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          budget.collection(values.length + 1);
          values.push(value);
        }
        result.push(values);
      }
      budget.value(result); yield result; return;
    }
    if (name === "length") {
      if (input === null) yield 0;
      else if (input instanceof Decimal) {
        if (input.negative) {
          const pending = budget.tickSync(Math.ceil(input.text.length / 32));
          if (pending) await pending;
          const text = input.text === "null" ? "null" : input.text.slice(1);
          budget.text(text);
          yield new Decimal(input.digits, input.exponent, false, text, Math.abs(input.double));
        } else yield input;
      }
      else if (typeof input === "number") yield Math.abs(input);
      else if (typeof input === "string") {
        { const _p = budget.tickSync(input.length); if (_p) await _p; }
        let length = 0;
        for (let offset = 0; offset < input.length; length++) {
          if (length % 32 === 0) { const _p = budget.tickSync(0); if (_p) await _p; }
          offset += input.codePointAt(offset)! > 0xffff ? 2 : 1;
        }
        yield length;
      }
      else if (Array.isArray(input)) yield input.length;
      else if (isObject(input)) {
        let length = 0;
        for (const key of objectKeyIterator(input)) { { const _p = budget.tickSync(); if (_p) await _p; } void key; length++; }
        yield length;
      }
      else throw new JqError(`${describe(input, budget)} has no length`);
      return;
    }
    if (name === "keys" || name === "keys_unsorted") {
      let result: Json[];
      if (Array.isArray(input)) {
        budget.collection(input.length);
        { const _p = budget.tickSync(input.length); if (_p) await _p; }
        result = [];
        let bytes = 2;
        if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        for (let index = 0; index < input.length; index++) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          bytes += String(index).length + (index ? 1 : 0);
          if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          result.push(index);
        }
      } else if (isObject(input)) {
        let bytes = 2;
        let count = 0;
        if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        for (const key of objectKeyIterator(input)) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          budget.collection(++count);
          const separator = count > 1 ? 1 : 0;
          bytes += separator + await measureValue(key, budget, 1, budget.limits.maxValueBytes - bytes - separator);
        }
        if (name === "keys") result = await sortedKeys(input, budget);
        else {
          result = [];
          for (const key of objectKeyIterator(input)) {
            { const _p = budget.tickSync(); if (_p) await _p; }
            budget.collection(result.length + 1);
            result.push(key);
          }
        }
      } else throw new JqError("keys requires an object or array");
      yield result; return;
    }
    if (name === "map" || name === "map_values") {
      const result: Json = name === "map_values" && isObject(input) ? object() : [];
      let bytes = 2;
      for await (const [key, value] of entries(input, budget)) for await (const mapped of this.run(args[0]!, value)) {
        bytes += budget.value(mapped) + 1 + (Array.isArray(result) ? 0 : utf8ByteLength(JSON.stringify(String(key))) + 1);
        if (bytes - 1 > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
        if (Array.isArray(result)) { budget.collection(result.length + 1); result.push(mapped); }
        else put(result, String(key), mapped);
        if (name === "map_values") break;
      }
      budget.value(result); yield result; return;
    }
    if (name === "contains" || name === "inside") {
      for await (const argument of this.run(args[0]!, input)) {
        const container = name === "contains" ? input : argument;
        const needle = name === "contains" ? argument : input;
        if (type(container) !== type(needle) || (typeof container === "boolean" && container !== needle)) {
          throw new JqError(`${describe(container, budget)} and ${describe(needle, budget)} cannot have their containment checked`);
        }
        yield contains(container, needle, budget);
      }
      return;
    }
    if (name === "gsub" || name === "sub") {
      for await (const pattern of this.run(args[0]!, input)) {
        for await (const flags of args[2] ? this.run(args[2], input) : [""]) {
          yield* substituteRegex(input, pattern, flags, captures => this.run(args[1]!, captures), budget, name === "gsub");
        }
      }
      return;
    }
    if (name === "splits") {
      for await (const separator of this.run(args[0]!, input)) {
        for await (const flags of args[1] ? this.run(args[1], input) : [null]) yield* splitRegex(input, separator, budget, flags);
      }
      return;
    }
    if (name === "split") {
      for await (const separator of this.run(args[0]!, input)) {
        if (!args[1]) { yield await splitString(input, separator, budget); continue; }
        for await (const flags of this.run(args[1], input)) {
          const parts: Json[] = [];
          let bytes = 2;
          for await (const part of splitRegex(input, separator, budget, flags)) {
            budget.collection(parts.length + 1);
            bytes += budget.value(part) + (parts.length ? 1 : 0);
            if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
            parts.push(part);
          }
          yield parts;
        }
      }
      return;
    }
    if (name === "join") {
      for await (const separator of this.run(args[0]!, input)) {
        const separatorBytes = budget.value(separator);
        let result = "";
        let bytes = 2;
        let first = true;
        const append = (text: string, encodedBytes: number): void => {
          bytes += encodedBytes - 2;
          if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          result += text;
        };
        for await (const [, item] of entries(input, budget)) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          if (!first && separator !== null) {
            if (typeof separator !== "string") await binary("+", result, separator, budget);
            if (typeof separator !== "string") throw new JqError("join separator must be a string or null when used");
            append(separator, separatorBytes);
          }
          first = false;
          if (isObject(item) || Array.isArray(item)) await binary("+", result, item, budget);
          const text = item === null ? "" : typeof item === "string" ? item : await stringify(item, budget);
          append(text, budget.value(text));
        }
        budget.value(result); yield result;
      }
      return;
    }
    if (name === "first" || name === "last") {
      if (!args.length) {
        if (!Array.isArray(input) && input !== null) throw new JqError(`${name} requires an array`);
        yield input === null ? null : input[name === "first" ? 0 : input.length - 1] ?? null; return;
      }
      let last: Json | undefined;
      for await (const value of this.run(args[0]!, input)) { if (name === "first") { yield value; return; } last = value; }
      if (last !== undefined) yield last; return;
    }
    if (name === "skip") {
      for await (const count of this.run(args[0]!, input)) {
        if (await binary(">", count, 0, budget)) {
          let remaining = count;
          for await (const value of this.run(args[1]!, input)) {
            remaining = await binary("-", remaining, 1, budget);
            if (await binary("<", remaining, 0, budget)) yield value;
          }
        } else if (await equal(count, 0, budget)) {
          yield* this.run(args[1]!, input);
        } else {
          throw new JqError("skip doesn't support negative count");
        }
      }
      return;
    }
    if (name === "limit") {
      for await (const argument of this.run(args[0]!, input)) {
        if (isNumber(argument) && numberValue(argument) < 0) throw new JqError("limit doesn't support negative count");
        if (!isNumber(argument) || !Number.isSafeInteger(Math.ceil(numberValue(argument)))) throw new JqError("limit requires a nonnegative number within the safe integer range");
        const count = numberValue(argument);
        if (count === 0) continue;
        let emitted = 0;
        for await (const value of this.run(args[1]!, input)) { yield value; if (++emitted >= count) break; }
      }
      return;
    }
    if (name === "range") {
      for await (const start of args.length === 1 ? [0] : this.run(args[0]!, input))
        for await (const end of this.run(args[args.length === 1 ? 0 : 1]!, input))
          for await (const increment of args[2] ? this.run(args[2], input) : [1]) {
            if (!isNumber(start) || !isNumber(end) || !isNumber(increment)) throw new JqError("range requires numbers");
            const step = numberValue(increment);
            const stop = numberValue(end);
            if (step === 0) continue;
            for (let value: Numeric = start; step > 0 ? numberValue(value) < stop : numberValue(value) > stop;) {
              { const _p = budget.tickSync(); if (_p) await _p; } yield value;
              const next = numberValue(value) + step;
              if (!Number.isFinite(next)) throw new JqError("nonfinite range increment");
              if (next === numberValue(value)) throw new JqError("range increment makes no progress"); value = next;
            }
          }
      return;
    }
    if (name === "tostring" || name === "tojson") {
      if (typeof input === "string" && name === "tostring") { await measureValue(input, budget); yield input; }
      else yield await stringify(input, budget, false, budget.limits.maxValueBytes, "maxValueBytes", true);
      return;
    }
    if (name === "toboolean") {
      if (typeof input === "boolean") { yield input; return; }
      if (input === "true" || input === "false") { yield input === "true"; return; }
      throw new JqError(`${describe(input, budget)} cannot be parsed as a boolean`);
    }
    if (name === "tonumber" || name === "fromjson") {
      if (name === "tonumber" && isNumber(input)) { yield input; return; }
      if (typeof input !== "string") throw new JqError(name === "fromjson" ? `${describe(input, budget)} only strings can be parsed` : `${describe(input, budget)} cannot be parsed as a number`);
      if (name === "tonumber" && (input.includes("\0") || input.trim() !== input)) {
        throw new JqError(`string (${await stringify(input, budget)}) cannot be parsed as a number`);
      }
      let result: Json;
      try { result = parseJson(input, budget); }
      catch (error) {
        if (!(error instanceof JqParseError)) throw error;
        throw new JqError(`${error.diagnostic()} (while parsing '${input.split("\0", 1)[0]}')`);
      }
      if (name === "tonumber" && !isNumber(result)) throw new JqError(`${describe(input, budget)} cannot be parsed as a number`);
      yield result; return;
    }
    if (name === "to_entries") {
      if (Array.isArray(input)) { const _p = budget.tickSync(input.length); if (_p) await _p; }
      const result: Json[] = [];
      let bytes = 2;
      if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      for await (const [key, value] of entries(input, budget)) {
        budget.collection(result.length + 1);
        budget.collection(2);
        const overhead = 17 + (result.length ? 1 : 0);
        const keyBytes = await measureValue(key, budget, 2, budget.limits.maxValueBytes - bytes - overhead);
        const valueBytes = await measureValue(value, budget, 2, budget.limits.maxValueBytes - bytes - overhead - keyBytes);
        { const _p = budget.tickSync(4); if (_p) await _p; }
        bytes += overhead + keyBytes + valueBytes;
        const entry = object();
        put(entry, "key", key); put(entry, "value", value);
        result.push(entry);
      }
      yield result; return;
    }
    if (name === "from_entries" || name === "with_entries") {
      let values = input;
      if (name === "with_entries") {
        values = [];
        let bytes = 2;
        for await (const [key, value] of entries(input, budget)) for await (const mapped of this.run(args[0]!, copyObject({ key, value }))) {
          budget.collection(values.length + 1); bytes += budget.value(mapped) + (values.length ? 1 : 0);
          if (bytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
          values.push(mapped);
        }
      }
      const result = object();
      for await (const [, entry] of entries(values, budget)) {
        { const _p = budget.tickSync(); if (_p) await _p; }
        if (!isObject(entry)) throw new JqError(`Cannot index ${type(entry)} with string "key"`);
        const key = ["key", "Key", "name", "Name"].find(candidate => Object.hasOwn(entry, candidate) && truth(entry[candidate]!));
        const value = ["value", "Value"].find(candidate => Object.hasOwn(entry, candidate));
        if (key === undefined || typeof entry[key] !== "string") throw new JqError("from_entries requires string keys");
        put(result, entry[key] as string, value === undefined ? null : entry[value]!);
      }
      budget.value(result); yield result; return;
    }
    if (name === "any" || name === "all") {
      const generator: Ast = args.length === 2 ? args[0]! : { kind: "iterate", base: { kind: "identity" } };
      const condition: Ast = args[args.length === 2 ? 1 : 0] ?? { kind: "identity" };
      for await (const item of this.run(generator, input)) {
        for await (const value of this.run(condition, item)) {
          { const _p = budget.tickSync(); if (_p) await _p; }
          if (truth(value) === (name === "any")) { yield name === "any"; return; }
        }
      }
      yield name === "all"; return;
    }
    if (name === "add") {
      const generator: Ast = args[0] ?? { kind: "iterate", base: { kind: "identity" } };
      let result: Json = null;
      for await (const item of this.run(generator, input)) { { const _p = budget.tickSync(); if (_p) await _p; } result = await binary("+", result, item, budget); budget.value(result); }
      yield result; return;
    }
    if (name === "reverse" && input === null) { yield []; return; }
    if (!Array.isArray(input)) {
      if (name === "sort") throw new JqError(`${describe(input, budget)} cannot be sorted, as it is not an array`);
      if (name === "min" || name === "max") {
        const label = describe(input, budget);
        throw new JqError(`${label} and ${label} cannot be iterated over`);
      }
      if (name === "unique" || ["sort_by", "group_by", "unique_by", "min_by", "max_by"].includes(name)) {
        const identity: Ast = { kind: "identity" };
        const keys = await this.collect({ kind: "binary", operator: "|", left: { kind: "iterate", base: identity },
          right: { kind: "array", body: args[0] ?? identity } }, input);
        const problem = name === "min_by" || name === "max_by" ? "cannot be iterated over" : "cannot be sorted, as they are not both arrays";
        throw new JqError(`${describe(input, budget)} and ${describe(keys, budget)} ${problem}`);
      }
      throw new JqError(`${name} requires an array`);
    }
    if (name === "reverse") {
      { const _p = budget.tickSync(input.length); if (_p) await _p; }
      await measureValue(input, budget);
      const result: Json[] = [];
      for (let index = input.length - 1; index >= 0; index--) { { const _p = budget.tickSync(0); if (_p) await _p; } result.push(input[index]!); }
      yield result; return;
    }
    const keyed: { key: Json; value: Json }[] = [];
    const minimum = name === "min" || name === "min_by";
    const extrema = minimum || name === "max" || name === "max_by";
    let best: { key: Json; value: Json } | undefined;
    let keyBytes = 0;
    for (const value of input) {
      { const _p = budget.tickSync(); if (_p) await _p; } const key = args[0] ? await this.collect(args[0], value) : value;
      keyBytes += budget.value(key);
      if (keyBytes > budget.limits.maxValueBytes) throw new JqLimitError("maxValueBytes");
      if (extrema) {
        if (!best || ((await compareMaybeSync(key, best.key, budget)) < 0) === minimum) best = { value, key };
      } else keyed.push({ value, key });
    }
    if (extrema) { yield best?.value ?? null; return; }
    await stableSort(keyed, budget, (left, right) => compareMaybeSync(left.key, right.key, budget));
    if (name === "sort" || name === "sort_by") { yield keyed.map(item => item.value); return; }
    if (name === "unique" || name === "unique_by") { yield keyed.filter((item, index) => index === 0 || !equal(item.key, keyed[index - 1]!.key, budget)).map(item => item.value); return; }
    if (name === "group_by") {
      const groups: Json[][] = [];
      let previous: Json | undefined;
      for (const item of keyed) {
        if (previous === undefined || !equal(previous, item.key, budget)) groups.push([]);
        groups[groups.length - 1]!.push(item.value); previous = item.key;
      }
      budget.value(groups); yield groups; return;
    }
    throw new JqError(`unsupported function ${name}`);
  }
}
