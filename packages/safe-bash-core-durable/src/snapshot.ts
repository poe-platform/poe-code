import { identifier, type Script } from "./parse.js";
import type { Limits, Snapshot } from "./machine.js";

export function readSnapshot(source: string, snapshot: string, program: Script[], limits: Limits = {}): Snapshot {
  const invalid = (): never => { throw new TypeError("Invalid durable shell snapshot"); };
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
  const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === "string");
  const variables = (value: unknown): boolean => record(value) && Object.entries(value).every(([key, entry]) => identifier(key) && typeof entry === "string");
  const functions = new Map<number, string>();
  for (const script of program) for (const list of script.lists) for (const command of list.commands) {
    if (command.kind === "function") functions.set(command.body, command.name);
  }
  const bytes = (value: unknown): boolean => Array.isArray(value) && value.every(byte => integer(byte) && byte <= 255);
  let value: unknown;
  try { value = JSON.parse(snapshot); } catch { return invalid(); }
  if (!record(value)) return invalid();
  if (value.source !== source) throw new TypeError("Snapshot source does not match");
  if (value.version !== 5 || !Array.isArray(value.frames) || !variables(value.variables) ||
    !strings(value.exported) || value.exported.some(key => !identifier(key)) || !strings(value.positional) ||
    !record(value.functions) || Object.entries(value.functions).some(([name, body]) => !integer(body) || functions.get(body) !== name) ||
    typeof value.cwd !== "string" || !value.cwd.startsWith("/") || !integer(value.status) || value.status > 255 ||
    !bytes(value.stdout) || !bytes(value.stderr) || !integer(value.commands) || !integer(value.iterations) || !integer(value.sequence) || !record(value.limits)) return invalid();
  for (const [name, limit] of Object.entries(value.limits)) {
    if (!["maxCommands", "maxOutputBytes", "maxSyntaxDepth", "maxLoopIterations", "maxCallDepth"].includes(name) || !integer(limit)) return invalid();
  }
  const calls = value.frames.filter(frame => record(frame) && frame.kind === "call");
  if (calls.length > value.commands || value.frames.length > program.length * 3 * (calls.length + 1) + 1) return invalid();
  for (let index = 0; index < value.frames.length; index++) {
    const frame: unknown = value.frames[index];
    if (!record(frame) || !integer(frame.list) || !integer(frame.script)) return invalid();
    const script = program[frame.script];
    if (!script) return invalid();
    const parent = value.frames[index - 1] as Record<string, unknown> | undefined;
    if (frame.kind === "unwind") {
      const command = integer(frame.command) ? script.lists[frame.list]?.commands[frame.command] : undefined;
      if (index !== value.frames.length - 1 || !parent || command?.kind !== "simple" ||
        !["before", "pop"].includes(String(frame.phase)) || !["break", "continue", "exit", "return"].includes(String(frame.action)) ||
        !integer(frame.status) || frame.status > 255 || !Number.isSafeInteger(frame.target)) return invalid();
      if (parent.kind === "simple" && (parent.phase !== "complete" || parent.script !== frame.script ||
        parent.list !== frame.list || parent.command !== frame.command)) return invalid();
      if (frame.action === "exit") {
        if (frame.target !== -1) return invalid();
      } else {
        if (!integer(frame.target) || frame.target >= index) return invalid();
        const target = value.frames[frame.target] as Record<string, unknown>;
        if (frame.action === "return") {
          if (target.kind !== "call" || target.phase !== "body") return invalid();
        } else if (target.kind !== "for" && target.kind !== "while" && target.kind !== "until" ||
          target.phase !== "body" && target.phase !== "condition") return invalid();
        if (value.frames.slice(frame.target + 1, index).some(entry => entry.kind === "call")) return invalid();
      }
      continue;
    }
    if (frame.kind === "script") {
      if (frame.list > script.lists.length) return invalid();
      if (index === 0) {
        if (frame.script !== 0) return invalid();
      } else {
        if (!parent || !["group", "for", "if", "while", "until", "call"].includes(String(parent.kind))) return invalid();
        const command = program[parent.script as number]!.lists[parent.list as number]!.commands[parent.command as number]!;
        if (parent.kind === "call") {
          if (parent.phase !== "body" || parent.body !== frame.script) return invalid();
        } else if (parent.kind === "if" && command.kind === "if") {
          const branch = command.branches[parent.branch as number];
          const expected = parent.phase === "condition" ? branch?.condition
            : parent.phase === "body" ? branch?.body ?? command.otherwise : undefined;
          if (expected !== frame.script) return invalid();
        } else if ((parent.kind === "while" || parent.kind === "until") && (command.kind === "while" || command.kind === "until")) {
          const expected = parent.phase === "condition" ? command.condition : parent.phase === "body" ? command.body : undefined;
          if (expected !== frame.script) return invalid();
        } else if (parent.kind !== "group" && parent.kind !== "for" || parent.phase !== "body" ||
          command.kind === "simple" || command.kind === "if" || command.body !== frame.script) return invalid();
      }
    } else {
      const list = script.lists[frame.list];
      if (!list || !integer(frame.command) || !parent || parent.script !== frame.script) return invalid();
      if (frame.kind === "and-or") {
        if (parent.kind !== "script" || frame.command > list.commands.length || parent.list !== frame.list + 1) return invalid();
      } else {
        if (parent.kind !== "and-or" || frame.command >= list.commands.length || parent.list !== frame.list || parent.command !== frame.command + 1) return invalid();
        const command = list.commands[frame.command]!;
        if (frame.kind === "function") {
          if (command.kind !== "function") return invalid();
        } else if (frame.kind === "call") {
          if (command.kind !== "simple" || !integer(frame.body) || functions.get(frame.body) !== frame.name ||
            !["enter", "body", "finish"].includes(String(frame.phase)) || !strings(frame.args) || !variables(frame.assignments) ||
            !strings(frame.positional) || !record(frame.locals) || Object.entries(frame.locals).some(([name, previous]) =>
              !identifier(name) || !record(previous) || previous.value !== null && typeof previous.value !== "string" || typeof previous.exported !== "boolean") ||
            frame.phase === "enter" && Object.keys(frame.locals).length !== 0) return invalid();
        } else if (frame.kind === "group") {
          if (command.kind !== "group" || !["enter", "body", "finish"].includes(String(frame.phase))) return invalid();
        } else if (frame.kind === "while" || frame.kind === "until") {
          if (command.kind !== frame.kind || !["enter", "test", "condition", "iterate", "body"].includes(String(frame.phase)) ||
            !integer(frame.index) || !integer(frame.status) || frame.status > 255 || frame.phase === "body" && frame.index === 0 ||
            frame.phase === "enter" && (frame.index !== 0 || frame.status !== 0)) return invalid();
        } else if (frame.kind === "if") {
          if (command.kind !== "if" || !["test", "condition", "body"].includes(String(frame.phase)) || !integer(frame.branch) ||
            frame.branch > command.branches.length || frame.branch === command.branches.length && (frame.phase !== "body" || command.otherwise === null)) return invalid();
        } else if (frame.kind === "for") {
          if (command.kind !== "for" || !["expand", "iterate", "assign", "body"].includes(String(frame.phase)) ||
            !strings(frame.values) || !integer(frame.index) || frame.index > frame.values.length || !integer(frame.status) || frame.status > 255 ||
            frame.phase === "expand" && (frame.index !== 0 || frame.values.length !== 0 || frame.status !== 0) ||
            frame.phase === "assign" && frame.index === frame.values.length || frame.phase === "body" && frame.index === 0) return invalid();
        } else if (frame.kind !== "simple" || command.kind !== "simple" ||
          !["expand", "dispatch", "complete"].includes(String(frame.phase)) || !strings(frame.args) || !variables(frame.assignments) ||
          frame.phase === "expand" && (frame.args.length !== 0 || Object.keys(frame.assignments as object).length !== 0)) return invalid();
      }
    }
  }
  const state = value as unknown as Snapshot;
  for (const name of ["maxCommands", "maxOutputBytes", "maxSyntaxDepth", "maxLoopIterations", "maxCallDepth"] as const) {
    const requested = limits[name];
    const saved = state.limits[name];
    if (requested !== undefined) state.limits[name] = saved === undefined ? requested : Math.min(requested, saved);
  }
  if (state.limits.maxCommands !== undefined && state.commands > state.limits.maxCommands ||
    state.limits.maxCallDepth !== undefined && calls.filter(frame => frame.phase !== "enter").length > state.limits.maxCallDepth ||
    state.limits.maxLoopIterations !== undefined && state.iterations > state.limits.maxLoopIterations ||
    state.limits.maxOutputBytes !== undefined && state.stdout.length + state.stderr.length > state.limits.maxOutputBytes) return invalid();
  if (state.limits.maxSyntaxDepth !== undefined) {
    const depths = [0];
    for (let script = 0; script < program.length; script++) {
      if (depths[script]! > state.limits.maxSyntaxDepth) return invalid();
      for (const list of program[script]!.lists) for (const command of list.commands) {
        if (command.kind === "if") {
          for (const branch of command.branches) {
            depths[branch.condition] = depths[script]! + 1;
            depths[branch.body] = depths[script]! + 1;
          }
          if (command.otherwise !== null) depths[command.otherwise] = depths[script]! + 1;
        } else if (command.kind !== "simple") {
          depths[command.body] = depths[script]! + 1;
          if (command.kind === "while" || command.kind === "until") depths[command.condition] = depths[script]! + 1;
        }
      }
    }
  }
  return state;
}
