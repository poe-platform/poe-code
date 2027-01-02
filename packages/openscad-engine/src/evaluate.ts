import { checkParameterRanges } from "./parameter-ranges.js";
import { searchBuiltin } from "./search.js";
import { type Argument, type Diagnostic, type Expression, type Parameter, type SourceLocation, type Statement } from "./ast.js";
import { builtins, type Builtin } from "./builtins.js";
import { dxfBuiltins } from "./dxf.js";
import { importBuiltin } from "./data-import.js";
import { fontBuiltins } from "./font-builtins.js";
import { OpenTypeFont } from "./opentype.js";
import { geometryParameters, legacyImportFormats, type SceneNode } from "./scene.js";
import { loadSources, type LoadedSources, type SourceOptions } from "./sources.js";
import { binary, formatValue, objectMember, rangeValues, truth, valueType, type ScadFunction, type ScadObject, type ScadValue, type Scope } from "./values.js";

export interface EvaluateOptions extends SourceOptions {
  defines?: Readonly<Record<string, ScadValue>>;
  /** Warn about undeclared named and excess positional user-function/module arguments. */
  checkParameters?: boolean;
  /** Enable optional numeric range warnings for builtin geometry modules. */
  checkParameterRanges?: boolean;
  /** Initial $preview value; model assignments and defines can override it. */
  preview?: boolean;
  /** Initial animation $t value; model assignments and defines can override it. */
  time?: number;
  /** Command-line assignments, evaluated in model scope without overwrite warnings. */
  definitions?: string;
  maxSteps?: number;
  maxCallDepth?: number;
  maxValues?: number;
  maxSceneNodes?: number;
  maxOutputBytes?: number;
  onEcho?: (echo: ScadEcho) => void;
}

export interface ScadEcho { text: string; location: SourceLocation }
export interface Evaluation {
  scene: SceneNode[];
  echoes: ScadEcho[];
  diagnostics: Diagnostic[];
  fonts: ReadonlyMap<string, Uint8Array>;
}

export class ScadEvaluationError extends Error {
  constructor(message: string, readonly location: SourceLocation) {
    super(`${location.file}:${location.line}:${location.column}: ${message}`);
    this.name = "ScadEvaluationError";
  }
}

function newScope(parent?: Scope, dynamic = parent): Scope {
  return { ...(parent ? { parent } : {}), ...(dynamic ? { dynamic } : {}), values: new Map(), functions: new Map(), modules: new Map() };
}

function* flattened(statements: readonly Statement[], imports: ReadonlyMap<Statement, Statement[]>, diagnostic: (diagnostic: Diagnostic) => void, active = new Set<readonly Statement[]>()): Generator<Statement> {
  active.add(statements);
  try {
    for (const statement of statements) {
      if (statement.kind === "block") yield* flattened(statement.statements, imports, diagnostic, active);
      else if (statement.kind === "include") {
        const included = imports.get(statement);
        if (!included) continue;
        if (active.has(included)) diagnostic({ severity: "warning", message: `Ignoring recursive include '${statement.path}'`, location: statement.location });
        else yield* flattened(included, imports, diagnostic, active);
      } else yield statement;
    }
  } finally { active.delete(statements); }
}

function lookup(scope: Scope, name: string): { value: ScadValue } | undefined {
  let current: Scope | undefined = scope;
  while (current) {
    if (current.values.has(name)) return { value: current.values.get(name) };
    // $children describes the lexical module, including in forwarded children.
    current = name.startsWith("$") && name !== "$children" ? current.dynamic : current.parent;
  }
  return undefined;
}

class Evaluator {
  readonly result: Evaluation = { scene: [], echoes: [], diagnostics: [], fonts: new Map() };
  private steps = 0;
  private values = 0;
  private callDepth = 0;
  private expressionDepth = 0;
  private sceneNodes = 0;
  private outputBytes = 0;
  private readonly maxSteps: number;
  private readonly maxCallDepth: number;
  private readonly maxValues: number;
  private readonly maxSceneNodes: number;
  private readonly maxOutputBytes: number;
  private location: SourceLocation;
  imports = new Map<Statement, Statement[]>();
  definitions = new Set<Statement>();
  private globals = newScope();
  private readonly libraries = new Map<Statement[], Scope>();
  private textFonts?: OpenTypeFont[];
  private readonly moduleNames: string[] = [];
  private readonly builtins: Record<string, Builtin> = {
    ...builtins,
    search: searchBuiltin(() => this.tick(this.location), message => this.warn(message)),
    ...fontBuiltins(() => this.textFonts ??= [...this.result.fonts.values()].map(bytes => new OpenTypeFont(bytes)), () => this.tick(this.location)),
    parent_module: { parameters: [], variadic: true, evaluate: args => {
      if (args.length > 1) { this.warn(`parent_module() number of parameters does not match: expected 1, found ${args.length}`); return undefined; }
      const value = args.length ? args[0] : 1;
      if (typeof value !== "number") { this.warn(`parent_module() parameter could not be converted: argument 0: expected number, found ${valueType(value)} (${formatValue(value)})`); return undefined; }
      let index = Math.trunc(value);
      if (!Number.isFinite(index) || index < -2147483648 || index > 2147483647) index = -2147483648;
      if (index < 0) { this.warn(`Negative parent module index (${index}) not allowed`); return undefined; }
      if (index >= this.moduleNames.length) { this.warn(`Parent module index (${index}) greater than the number of modules on the stack`); return undefined; }
      return this.moduleNames[this.moduleNames.length - index - 1];
    } }
  };

  constructor(private readonly options: EvaluateOptions) {
    if (options.checkParameterRanges !== undefined && typeof options.checkParameterRanges !== "boolean") throw new TypeError("checkParameterRanges must be a boolean");
    if (options.checkParameters !== undefined && typeof options.checkParameters !== "boolean") throw new TypeError("checkParameters must be a boolean");
    if (options.time !== undefined && !Number.isFinite(options.time)) throw new RangeError("time must be finite");
    this.location = { file: options.filename ?? "<input>", offset: 0, line: 1, column: 1 };
    for (const name of ["maxSteps", "maxCallDepth", "maxValues", "maxSceneNodes", "maxOutputBytes"] as const) {
      const value = options[name];
      if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new RangeError(`${name} must be a nonnegative safe integer`);
    }
    this.maxSteps = options.maxSteps ?? 10_000_000;
    this.maxCallDepth = options.maxCallDepth ?? 128;
    this.maxValues = options.maxValues ?? 1_000_000;
    this.maxSceneNodes = options.maxSceneNodes ?? 100_000;
    this.maxOutputBytes = options.maxOutputBytes ?? 16 * 1024 * 1024;
  }

  private tick(location: SourceLocation, cost = 1): boolean {
    this.location = location;
    this.options.signal?.throwIfAborted();
    this.steps += cost;
    if (this.steps > this.maxSteps) throw new ScadEvaluationError("evaluation step limit exceeded", location);
    return this.steps % 4096 < cost;
  }

  private allocate = (count: number): void => {
    this.values += count;
    if (this.values > this.maxValues) throw new ScadEvaluationError("value limit exceeded", this.location);
  };

  private output = (text: string): void => {
    this.outputBytes += new TextEncoder().encode(text).byteLength;
    if (this.outputBytes > this.maxOutputBytes) throw new ScadEvaluationError("output byte limit exceeded", this.location);
  };

  private warn(message: string, location = this.location): void {
    this.diagnostic({ severity: "warning", message, location });
  }

  diagnostic = (diagnostic: Diagnostic): void => {
    this.output(diagnostic.message);
    this.result.diagnostics.push(diagnostic);
    this.options.onDiagnostic?.(diagnostic);
  };

  private get(scope: Scope, name: string): ScadValue {
    const entry = lookup(scope, name);
    if (entry) return entry.value;
    this.warn(`Ignoring unknown variable "${name}"`);
    return undefined;
  }

  *run(sources: LoadedSources): Generator<void | Promise<void>, Evaluation> {
    const { statements } = sources;
    this.imports = sources.imports;
    this.result.fonts = sources.fonts;
    Object.assign(this.builtins, dxfBuiltins(sources.readFile, () => this.location, cost => this.tick(this.location, cost)));
    this.builtins.import = importBuiltin(sources.readFile, () => this.location, cost => this.tick(this.location, cost));
    const globals = this.globals;
    for (const [name, value] of Object.entries({ PI: Math.PI, $fn: 0, $fa: 12, $fs: 2, $t: this.options.time ?? 0, $preview: this.options.preview ?? false,
      $vpt: [0, 0, 0], $vpr: [55, 0, 25], $vpd: 140, $vpf: 22.5 })) globals.values.set(name, value);
    this.result.scene = yield* this.scope(statements, globals, globals, true);
    return this.result;
  }

  private *isLiteral(expression: Expression): Generator<void, boolean> {
    if (this.tick(expression.location)) yield;
    switch (expression.kind) {
      case "literal": return true;
      case "unary": return yield* this.isLiteral(expression.operand);
      case "vector":
        for (const element of expression.elements) if (!(yield* this.isLiteral(element))) return false;
        return true;
      case "range": return (yield* this.isLiteral(expression.start)) && (yield* this.isLiteral(expression.end))
        && (!expression.step || (yield* this.isLiteral(expression.step)));
      default: return false;
    }
  }

  private *prepare(statements: readonly Statement[], scope: Scope, root = false, parameters?: ReadonlySet<string>): Generator<void | Promise<void>, Statement[]> {
    const flat: Statement[] = [];
    for (const statement of flattened(statements, this.imports, this.diagnostic)) {
      if (this.tick(statement.location)) yield;
      this.allocate(1); flat.push(statement);
    }
    const assignments = new Map<string, Extract<Statement, { kind: "assignment" }>>();
    // Publish local declarations before following use edges. A pair of libraries
    // may refer to one another without recursively evaluating either one's body.
    for (const statement of flat) {
      if (this.tick(statement.location)) yield;
      if (statement.kind === "function") scope.functions.set(statement.name, { kind: "function", parameters: statement.parameters, body: statement.body, scope });
      else if (statement.kind === "module") scope.modules.set(statement.name, { parameters: statement.parameters, body: statement.body, scope });
    }
    for (const statement of flat) {
      if (this.tick(statement.location)) yield;
      if (statement.kind === "use") {
        const document = this.imports.get(statement);
        if (!document) continue;
        let library = this.libraries.get(document);
        if (!library) {
          library = newScope(this.globals);
          this.libraries.set(document, library);
          yield* this.prepare(document, library);
        }
        for (const [name, fn] of library.functions) scope.functions.set(name, fn);
        for (const [name, module] of library.modules) scope.modules.set(name, module);
      } else if (statement.kind === "assignment") {
        if (assignments.has(statement.name) && !this.definitions.has(statement)) this.warn(`"${statement.name}" was assigned on line ${assignments.get(statement.name)!.location.line} but was overwritten`, statement.location);
        assignments.set(statement.name, statement);
      } else if (statement.kind === "function") scope.functions.set(statement.name, { kind: "function", parameters: statement.parameters, body: statement.body, scope });
      else if (statement.kind === "module") scope.modules.set(statement.name, { parameters: statement.parameters, body: statement.body, scope });
    }
    for (const [name, statement] of assignments) {
      if (parameters?.has(name) && (yield* this.isLiteral(statement.value)))
        this.warn(`Parameter "${name}" is overwritten with a literal`, statement.location);
      const defined = root && !this.definitions.has(statement) && this.options.defines && Object.hasOwn(this.options.defines, name);
      scope.values.set(name, defined ? this.options.defines![name] : yield* this.expression(statement.value, scope));
    }
    if (root) for (const [name, value] of Object.entries(this.options.defines ?? {})) {
      const assignment = assignments.get(name);
      if (!assignment || !this.definitions.has(assignment)) scope.values.set(name, value);
    }
    return flat;
  }

  private *scope(statements: readonly Statement[], parent: Scope, dynamic: Scope, root = false, parameters?: ReadonlySet<string>): Generator<void | Promise<void>, SceneNode[]> {
    const scope = newScope(parent, dynamic);
    const flat = yield* this.prepare(statements, scope, root, parameters);
    const result: SceneNode[] = [];
    for (const statement of flat) for (const node of yield* this.statement(statement, scope)) result.push(node);
    return result;
  }

  private *arguments(args: readonly Argument[], scope: Scope): Generator<void | Promise<void>, { name?: string; value: ScadValue }[]> {
    const values: { name?: string; value: ScadValue }[] = [];
    for (const argument of args) values.push({ ...(argument.name === undefined ? {} : { name: argument.name }), value: yield* this.expression(argument.value, scope) });
    return values;
  }

  private *parameters(parameters: readonly Parameter[], args: readonly Argument[], caller: Scope, definition: Scope, receiver?: ScadObject): Generator<void | Promise<void>, Scope> {
    const scope = newScope(definition, caller);
    const values = yield* this.arguments(args, caller);
    const supplied = new Map<string, ScadValue>();
    const named = new Set<string>();
    const declared = new Set(parameters.map(parameter => parameter.name));
    let position = 0;
    const positional = receiver ? parameters.filter(parameter => parameter.name !== "this") : parameters;
    for (const argument of values) {
      while (position < positional.length && named.has(positional[position]!.name)) position++;
      const name = argument.name ?? positional[position++]?.name;
      if (name === undefined) { if (this.options.checkParameters !== false) this.warn("Too many unnamed arguments supplied"); continue; }
      if (argument.name !== undefined) {
        if (named.has(name)) this.warn(`argument "${name}" supplied more than once`);
        else if (supplied.has(name)) this.warn(`argument "${name}" overrides positional argument`);
        else if (this.options.checkParameters !== false && !name.startsWith("$") && !declared.has(name)) this.warn(`variable "${name}" not specified as parameter`);
        named.add(name);
      }
      supplied.set(name, argument.value);
    }
    for (const parameter of parameters) {
      if (receiver && parameter.name === "this") { scope.values.set("this",receiver); continue; }
      if (scope.values.has(parameter.name)) continue;
      scope.values.set(parameter.name, supplied.has(parameter.name) ? supplied.get(parameter.name)
        : parameter.value ? yield* this.expression(parameter.value, newScope(definition, caller)) : undefined);
    }
    for (const [name, value] of supplied) if (name.startsWith("$") || !declared.has(name)) scope.values.set(name, value);
    return scope;
  }

  private *invoke(fn: ScadFunction, args: readonly Argument[], caller: Scope): Generator<void | Promise<void>, ScadValue> {
    if (++this.callDepth > this.maxCallDepth) throw new ScadEvaluationError("call depth limit exceeded", this.location);
    try {
      let scope = yield* this.parameters(fn.parameters, args, caller, fn.scope, fn.receiver);
      let body = fn.body;
      for (;;) {
        if (this.tick(body.location)) yield;
        if (body.kind === "conditional") {
          body = truth(yield* this.expression(body.condition, scope)) ? body.then : body.otherwise;
        } else if (body.kind === "let") {
          scope = yield* this.bindings(body.bindings, scope); body = body.body;
        } else if (body.kind === "prefix") {
          const values = yield* this.arguments(body.arguments, scope);
          if (body.name === "echo") this.echo(values, body.location); else this.assert(values, body.location);
          if (!body.body) return undefined;
          body = body.body;
        } else if (body.kind === "invoke") {
          const target = yield* this.callable(body.callee, scope);
          if (!target || typeof target !== "object" || Array.isArray(target) || target.kind !== "function")
            return yield* this.call(target, body.arguments, scope, body.callee);
          // Retain the effective special variables, not every discarded tail frame.
          const dynamic = newScope();
          for (let current: Scope | undefined = scope; current; current = current.dynamic)
            for (const [name, value] of current.values) if (name.startsWith("$") && !dynamic.values.has(name)) dynamic.values.set(name, value);
          const next = yield* this.parameters(target.parameters, body.arguments, scope, target.scope, target.receiver);
          next.dynamic = dynamic;
          scope = next; body = target.body;
        } else return yield* this.expression(body, scope);
      }
    } finally { this.callDepth--; }
  }

  private *bindings(bindings: readonly Argument[], scope: Scope, previous?: Scope): Generator<void | Promise<void>, Scope> {
    const local = newScope(scope);
    if (previous) local.values = new Map(previous.values);
    const assigned = new Set<string>();
    for (const binding of bindings) {
      const value = yield* this.expression(binding.value, local);
      if (binding.name === undefined) this.warn(`Assignment without variable name ${formatValue(value)}`, binding.value.location);
      else if (assigned.has(binding.name)) this.warn(`Ignoring duplicate variable assignment "${binding.name}" = ${formatValue(value)}`, binding.value.location);
      else { assigned.add(binding.name); local.values.set(binding.name, value); }
    }
    return local;
  }

  private *callable(expression: Expression, scope: Scope): Generator<void | Promise<void>, ScadValue> {
    if (expression.kind === "identifier") {
      for (let current: Scope | undefined = scope; current; current = current.parent) {
        const fn = current.functions.get(expression.name);
        if (fn) return fn;
        const value = current.values.get(expression.name);
        if (value && typeof value === "object" && !Array.isArray(value) && (value.kind === "function" || value.kind === "builtin")) return value;
      }
      if (Object.hasOwn(this.builtins, expression.name)) return { kind: "builtin", name: expression.name };
      return undefined;
    }
    return yield* this.expression(expression, scope);
  }

  private *call(fn: ScadValue, arguments_: readonly Argument[], scope: Scope, callee: Expression): Generator<void | Promise<void>, ScadValue> {
    const location = callee.location;
    if (fn && typeof fn === "object" && !Array.isArray(fn)) {
      if (fn.kind === "function") return yield* this.invoke(fn, arguments_, scope);
      if (fn.kind === "builtin") {
        const builtin = this.builtins[fn.name]!;
        if (fn.name === "is_undef") {
          if (arguments_.length !== 1) { this.warn(`is_undef() number of parameters does not match: expected 1, found ${arguments_.length}`, location); return undefined; }
          if (arguments_[0]!.value.kind === "identifier") return lookup(scope, arguments_[0]!.value.name)?.value === undefined;
        }
        const args = yield* this.arguments(arguments_, scope);
        const values: ScadValue[] = []; let position = 0;
        for (const argument of builtin.variadic ? [] : args) {
          while (position in values) position++;
          const index = argument.name === undefined ? position++ : builtin.parameters.indexOf(argument.name);
          if (index < 0 || index >= builtin.parameters.length) this.warn(`Unexpected argument to ${fn.name}`, location);
          else values[index] = argument.value;
        }
        for (let i = 0; i < builtin.parameters.length; i++) {
          const name = builtin.parameters[i]!;
          if (name.startsWith("$") && !(i in values)) values[i] = lookup(scope, name)?.value;
        }
        const warn = (message: string): void => this.warn(message, location);
        this.location = location;
        const result = builtin.variadic ? builtin.evaluate(args.map(argument => argument.value), this.allocate, warn, args.map(argument => argument.name)) : builtin.evaluate(values, this.allocate, warn);
        return result && typeof result === "object" && "next" in result ? yield* result : result;
      }
    }
    this.warn(callee.kind === "identifier" ? `Ignoring unknown function '${callee.name}'` : "Ignoring unknown function", location); return undefined;
  }

  private echo(args: readonly { name?: string; value: ScadValue }[], location: SourceLocation): void {
    this.output("ECHO: ");
    const text = "ECHO: " + args.map((argument, index) => {
      const prefix = (index ? ", " : "") + (argument.name === undefined ? "" : argument.name + " = ");
      this.output(prefix);
      return prefix + formatValue(argument.value, true, this.output);
    }).join("");
    const echo = { text, location };
    this.result.echoes.push(echo);
    this.options.onEcho?.(echo);
  }

  private assert(args: readonly { name?: string; value: ScadValue }[], location: SourceLocation): void {
    if (!truth(args.find(argument => argument.name === "condition")?.value ?? args[0]?.value))
      throw new ScadEvaluationError(`Assertion failed${args[1] ? ": " + formatValue(args[1].value, false, this.output) : ""}`, location);
  }

  private *iterable(value: ScadValue): Generator<ScadValue> {
    if (value === undefined) return;
    if (Array.isArray(value) || typeof value === "string") { yield* value; return; }
    if (typeof value === "object" && value.kind === "object") { yield* value.members.keys(); return; }
    if (typeof value === "object" && value.kind === "range") {
      yield* rangeValues(value); return;
    }
    yield value;
  }

  private *comprehension(expression: Expression, scope: Scope): Generator<void | Promise<void>, ScadValue[]> {
    if (expression.kind === "for") {
      const result: ScadValue[] = [];
      for (const iteration of this.iterations(expression.bindings, scope)) {
        if (iteration === undefined || iteration instanceof Promise) { yield iteration; continue; }
        for (const item of yield* this.comprehension(expression.body, iteration)) result.push(item);
      }
      return result;
    }
    if (expression.kind === "forC") {
      let iteration = yield* this.bindings(expression.bindings, scope);
      const result: ScadValue[] = [];
      while (truth(yield* this.expression(expression.condition, iteration))) {
        for (const item of yield* this.comprehension(expression.body, iteration)) result.push(item);
        iteration = yield* this.bindings(expression.updates, scope, iteration);
      }
      return result;
    }
    if (expression.kind === "if") {
      const selected = truth(yield* this.expression(expression.condition, scope)) ? expression.then : expression.otherwise;
      return selected ? yield* this.comprehension(selected, scope) : [];
    }
    if (expression.kind === "let") {
      const local = yield* this.bindings(expression.bindings, scope);
      return yield* this.comprehension(expression.body, local);
    }
    if (expression.kind === "each") {
      const result: ScadValue[] = [];
      for (const item of this.iterable(yield* this.expression(expression.body, scope))) {
        if (this.tick(expression.location)) yield;
        this.allocate(1); result.push(item);
      }
      return result;
    }
    this.allocate(1);
    return [yield* this.expression(expression, scope)];
  }

  private *iterations(bindings: readonly Argument[], scope: Scope, index = 0): Generator<void | Promise<void> | Scope> {
    const binding = bindings[index];
    if (!binding) { yield scope; return; }
    for (const value of this.iterable(yield* this.expression(binding.value, scope))) {
      if (this.tick(binding.value.location)) yield;
      const iteration = newScope(scope);
      if (binding.name !== undefined) iteration.values.set(binding.name, value);
      this.allocate(1);
      yield* this.iterations(bindings, iteration, index + 1);
    }
  }

  private *expression(expression: Expression, scope: Scope): Generator<void | Promise<void>, ScadValue> {
    if (this.tick(expression.location)) yield;
    if (++this.expressionDepth > 512) throw new ScadEvaluationError("expression depth limit exceeded", expression.location);
    try {
      switch (expression.kind) {
        case "literal": return expression.value;
        case "identifier": return this.get(scope, expression.name);
        case "vector": {
          const result: ScadValue[] = [];
          for (const element of expression.elements) for (const item of yield* this.comprehension(element, scope)) result.push(item);
          return result;
        }
        case "range": {
          const start = yield* this.expression(expression.start, scope);
          const step = expression.step ? yield* this.expression(expression.step, scope) : 1;
          const end = yield* this.expression(expression.end, scope);
          if (typeof start !== "number" || typeof step !== "number" || typeof end !== "number") { this.warn("Range bounds must be numbers"); return undefined; }
          if (start > end && step > 0) this.warn("begin is greater than the end, but step is positive");
          if (start < end && step < 0) this.warn("begin is smaller than the end, but step is negative");
          return { kind: "range", start, step, end };
        }
        case "unary": {
          const operand = yield* this.expression(expression.operand, scope);
          if (expression.operator === "!") return !truth(operand);
          if (expression.operator === "-") return binary("*", -1, operand, this.allocate);
          if (expression.operator === "+") return typeof operand === "number" || Array.isArray(operand) ? operand : undefined;
          return typeof operand === "number" && Number.isFinite(operand) ? Number(~BigInt.asIntN(64, BigInt(Math.trunc(operand)))) : undefined;
        }
        case "binary": {
          const left = yield* this.expression(expression.left, scope);
          if (expression.operator === "&&") return truth(left) && truth(yield* this.expression(expression.right, scope));
          if (expression.operator === "||") return truth(left) || truth(yield* this.expression(expression.right, scope));
          const right = yield* this.expression(expression.right, scope);
          const value = binary(expression.operator, left, right, this.allocate);
          if (value === undefined) this.warn(`undefined operation (${valueType(left)} ${expression.operator} ${valueType(right)})`, expression.location);
          return value;
        }
        case "conditional": return yield* this.expression(truth(yield* this.expression(expression.condition, scope)) ? expression.then : expression.otherwise, scope);
        case "index": {
          const target = yield* this.expression(expression.target, scope); const index = yield* this.expression(expression.index, scope);
          if (target && typeof target === "object" && !Array.isArray(target) && target.kind === "object" && typeof index === "string") return objectMember(target,index,this.allocate);
          if (typeof index !== "number" || !Number.isFinite(index)) return undefined;
          if (typeof target === "string") return [...target][Math.trunc(index)];
          if (Array.isArray(target)) return target[Math.trunc(index)];
          if (target && typeof target === "object" && target.kind === "range") return [target.start, target.step, target.end][Math.trunc(index)];
          return undefined;
        }
        case "member": {
          const target = yield* this.expression(expression.target, scope);
          if (Array.isArray(target)) return target[["x", "y", "z"].indexOf(expression.name)];
          if (target && typeof target === "object" && target.kind === "object") return objectMember(target,expression.name,this.allocate);
          return undefined;
        }
        case "function": return { kind: "function", parameters: expression.parameters, body: expression.body, scope };
        case "let": {
          const local = yield* this.bindings(expression.bindings, scope);
          return yield* this.expression(expression.body, local);
        }
        case "prefix": {
          const args = yield* this.arguments(expression.arguments, scope);
          if (expression.name === "echo") this.echo(args, expression.location); else this.assert(args, expression.location);
          return expression.body ? yield* this.expression(expression.body, scope) : undefined;
        }
        case "invoke": {
          return yield* this.call(yield* this.callable(expression.callee, scope), expression.arguments, scope, expression.callee);
        }
        case "for": case "forC": case "if": case "each": return yield* this.comprehension(expression, scope);
      }
    } finally { this.expressionDepth--; }
  }

  private *statement(statement: Statement, scope: Scope): Generator<void | Promise<void>, SceneNode[]> {
    if (this.tick(statement.location)) yield;
    if (statement.kind === "if") {
      const selected = truth(yield* this.expression(statement.condition, scope)) ? statement.then : statement.otherwise;
      if (!selected) return [];
      const children = yield* this.scope([selected], scope, scope);
      return children.length !== 1 || children[0]!.modifiers.includes("%") ? [this.scene("union", {}, children, statement)] : children;
    }
    if (statement.kind === "block") return yield* this.scope(statement.statements, scope, scope);
    if (statement.kind !== "call" || statement.modifiers.includes("*")) return [];
    if (statement.modifiers.length) {
      const children = yield* this.statement({ ...statement, modifiers: [] }, scope);
      return [this.scene("union", {}, children, statement)];
    }
    const children = yield* this.moduleCall(statement, scope);
    return children.length > 1 || children[0]?.modifiers.includes("%") ? [this.scene("union", {}, children, statement)] : children;
  }

  private *moduleCall(statement: Extract<Statement, { kind: "call" }>, scope: Scope): Generator<void | Promise<void>, SceneNode[]> {
    if (statement.name === "for" || statement.name === "intersection_for") {
      const children: SceneNode[] = [];
      for (const iteration of this.iterations(statement.arguments, scope)) {
        if (iteration === undefined || iteration instanceof Promise) { yield iteration; continue; }
        for (const child of yield* this.scope(statement.children, iteration, iteration)) children.push(child);
      }
      return statement.name === "for" && children.length ? children : [this.scene(statement.name === "for" ? "union" : "intersection", {}, children, statement)];
    }
    if (statement.name === "let" || statement.name === "assign") {
      const local = statement.name === "let" ? yield* this.bindings(statement.arguments, scope) : newScope(scope);
      if (statement.name === "assign") for (const argument of statement.arguments) {
        if (argument.name === undefined) { this.warn("Binding requires a name"); continue; }
        if (local.values.has(argument.name)) { this.warn(`Duplicate binding '${argument.name}' ignored`); continue; }
        local.values.set(argument.name, yield* this.expression(argument.value, scope));
      }
      const children = yield* this.scope(statement.children, local, local);
      return children.length ? children : [this.scene("union", {}, [], statement)];
    }
    if (statement.name === "echo" || statement.name === "assert") {
      const args = yield* this.arguments(statement.arguments, scope);
      if (statement.name === "echo") this.echo(args, statement.location); else this.assert(args, statement.location);
      return yield* this.scope(statement.children, scope, scope);
    }
    if (statement.name === "children" || statement.name === "child") {
      let owner: Scope | undefined = scope;
      while (owner && !owner.children) owner = owner.parent;
      if (!owner?.children) return [];
      // Child declarations retain their lexical owner while special values
      // come from the module that is currently rendering them.
      const childScope = newScope(owner.children.scope, scope);
      const children = (yield* this.prepare(owner.children.statements, childScope)).filter(child => !["assignment", "module", "function", "empty"].includes(child.kind));
      const args = yield* this.arguments(statement.arguments, scope);
      const indices = statement.name === "child" ? [typeof args[0]?.value === "number" ? args[0].value : 0]
        : args.length ? this.iterable(args[0]?.value) : children.keys();
      const result: SceneNode[] = [];
      for (const index of indices) if (typeof index === "number" && children[Math.trunc(index)]) {
        for (const child of yield* this.statement(children[Math.trunc(index)]!, childScope)) result.push(child);
      }
      return result;
    }
    let definition: Scope | undefined = scope;
    while (definition && !definition.modules.has(statement.name)) definition = definition.parent;
    const module = definition?.modules.get(statement.name);
    if (module) {
      if (++this.callDepth > this.maxCallDepth) throw new ScadEvaluationError("call depth limit exceeded", statement.location);
      this.moduleNames.push(statement.name);
      try {
        const local = yield* this.parameters(module.parameters, statement.arguments, scope, module.scope);
        const parameters = new Set(local.values.keys());
        local.children = { statements: statement.children, scope };
        let count = 0;
        for (const child of flattened(statement.children, this.imports, this.diagnostic)) {
          if (this.tick(child.location)) yield;
          if (!["assignment", "module", "function", "empty"].includes(child.kind)) count++;
        }
        local.values.set("$children", count);
        local.values.set("$parent_modules", this.moduleNames.length);
        const children = yield* this.scope([module.body], local, local, false, parameters);
        return children.length ? children : [this.scene("union", {}, [], statement)];
      } finally { this.moduleNames.pop(); this.callDepth--; }
    }
    const operation = statement.name === "dxf_linear_extrude" ? "linear_extrude" : statement.name === "dxf_rotate_extrude" ? "rotate_extrude" : statement.name;
    const names = Object.hasOwn(geometryParameters, operation) ? geometryParameters[operation] : undefined;
    if (!names) { this.warn(`Ignoring unknown module '${statement.name}'`, statement.location); return []; }
    const args = yield* this.arguments(statement.arguments, scope);
    const firstPositional = args.find(argument => argument.name === undefined);
    const positionalNames = operation === "linear_extrude" && typeof firstPositional?.value === "string"
      ? ["file", "layer", "height", "origin", "scale", "center", "twist", "slices"]
      : operation === "rotate_extrude" && (typeof firstPositional?.value === "string" || statement.name === "dxf_rotate_extrude")
        ? ["file", "layer", "origin", "scale"] : names;
    const parameters: Record<string, ScadValue> = Object.create(null); let position = 0;
    for (const argument of args) {
      while (position < positionalNames.length && Object.hasOwn(parameters, positionalNames[position]!)) position++;
      const name = argument.name ?? positionalNames[position++];
      if (name === undefined || !name.startsWith("$") && !names.includes(name)) { this.warn(`Unexpected argument to ${statement.name}`); continue; }
      parameters[name] = argument.value;
    }
    if (statement.name === "import" || legacyImportFormats.has(statement.name)) {
      for (const [name, alias] of [["file", "filename"], ["layer", "layername"]] as const) {
        if (parameters[name] === undefined && parameters[alias] !== undefined) parameters[name] = parameters[alias];
        delete parameters[alias];
      }
      for (const name of ["layer", "id"]) {
        const value = parameters[name];
        if (value !== undefined && typeof value !== "string") parameters[name] = formatValue(value);
      }
    }
    if (operation === "linear_extrude" && parameters.height !== undefined && parameters.h !== undefined)
      this.warn('Specified both "height" and "h"', statement.location);
    for (const name of ["$fn", "$fa", "$fs"]) if (!Object.hasOwn(parameters, name)) parameters[name] = lookup(scope, name)?.value;
    const childScope = newScope(scope);
    for (const [name, value] of Object.entries(parameters)) if (name.startsWith("$")) childScope.values.set(name, value);
    // Normalize the node after copying dynamic values: children still observe
    // the caller's values and perform their own quality checks.
    const warnQuality = ["sphere", "circle", "cylinder", "linear_extrude", "rotate_extrude", "import"].includes(operation) || legacyImportFormats.has(operation);
    if (warnQuality || statement.name === "text" || statement.name === "offset") {
      for (const name of ["$fn", "$fs", "$fa"]) {
        const value = parameters[name], numeric = typeof value === "number" ? value : 0, minimum = name === "$fn" ? 0 : 0.01;
        if (numeric < minimum) {
          if (warnQuality) this.warn(name === "$fn" ? "$fn negative - setting to 0" : `${name} too small - clamping to 0.010000`, statement.location);
          parameters[name] = minimum;
        } else parameters[name] = numeric;
      }
    }
    if (this.options.checkParameterRanges) checkParameterRanges(statement.name, parameters, message => this.warn(message, statement.location));
    if (statement.name === "sphere" && Object.hasOwn(parameters, "style")) {
      const style = parameters.style;
      if (style !== undefined && typeof style !== "string")
        this.warn(`sphere(..., style=${formatValue(style)}) Invalid type: expected string, found ${valueType(style)}`, statement.location);
      else if (typeof style === "string" && style !== "orig" && style !== "octa")
        this.warn(`sphere(style=${formatValue(style)}) is not "orig" or "octa", using "orig"`, statement.location);
      parameters.style = style === "octa" ? "octa" : "orig";
    }
    if (operation === "linear_extrude" || operation === "rotate_extrude") {
      const file = typeof parameters.file === "string" ? parameters.file
        : operation === "rotate_extrude" && parameters.file !== undefined ? formatValue(parameters.file) : "";
      const layer = parameters.layer, origin = parameters.origin;
      delete parameters.file; delete parameters.layer; delete parameters.origin;
      if (file) {
        // The legacy file path scales the drawing before extrusion. Linear
        // extrusion also applies its scale to the top profile independently.
        const suppliedScale = operation === "linear_extrude" && Array.isArray(parameters.scale) ? parameters.scale[0] : parameters.scale;
        const scale = typeof suppliedScale === "number" && Number.isFinite(suppliedScale)
          ? operation === "rotate_extrude" && suppliedScale <= 0 ? 1 : Math.max(0, suppliedScale) : 1;
        let imported = this.scene("import_dxf", { file, layer: layer === undefined || typeof layer === "string" ? layer : formatValue(layer), origin, scale: scale || 1,
          $fn: parameters.$fn, $fa: parameters.$fa, $fs: parameters.$fs }, [], statement);
        imported.modifiers = [];
        if (scale === 0) {
          imported = this.scene("scale", { v: [0, 0, 1] }, [imported], statement);
          imported.modifiers = [];
        }
        if (operation === "rotate_extrude") delete parameters.scale;
        return [this.scene(operation, parameters, [imported], statement)];
      }
    }
    return [this.scene(operation, parameters, yield* this.scope(statement.children, childScope, childScope), statement)];
  }

  private scene(operation: string, parameters: Record<string, ScadValue>, children: SceneNode[], statement: Extract<Statement, { kind: "call" | "if" }>): SceneNode {
    if (++this.sceneNodes > this.maxSceneNodes) throw new ScadEvaluationError("scene node limit exceeded", statement.location);
    return { operation, parameters, children, modifiers: statement.kind === "call" ? statement.modifiers : [], location: statement.location };
  }
}

export async function evaluateScad(source: string, options: EvaluateOptions = {}): Promise<Evaluation> {
  const evaluator = new Evaluator(options);
  const sources = await loadSources(source + (options.definitions ? `\n${options.definitions}` : ""), { ...options, onDiagnostic: evaluator.diagnostic });
  for (const statement of sources.statements) if (statement.location.offset >= source.length) {
    if (statement.kind === "assignment") evaluator.definitions.add(statement);
    else if (statement.kind !== "empty") throw new ScadEvaluationError("-D requires a variable assignment", statement.location);
  }
  const execution = evaluator.run(sources);
  try {
    for (;;) {
      options.signal?.throwIfAborted();
      const step = execution.next();
      if (step.done) return step.value;
      await (step.value ?? new Promise<void>(resolve => setTimeout(resolve, 0)));
    }
  } finally { execution.return(evaluator.result); }
}
