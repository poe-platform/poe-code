import { identifier, type Script } from "./parse.js";
import type { Limits, Snapshot } from "./machine.js";

export function readSnapshot(source: string, snapshot: string, program: Script, limits: Limits = {}): Snapshot {
  const invalid = (): never => { throw new TypeError("Invalid durable shell snapshot"); };
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
  const integer = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
  const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(entry => typeof entry === "string");
  const variables = (value: unknown): boolean => record(value) && Object.entries(value).every(([key, entry]) => identifier(key) && typeof entry === "string");
  const bytes = (value: unknown): boolean => Array.isArray(value) && value.every(byte => integer(byte) && byte <= 255);
  let value: unknown;
  try { value = JSON.parse(snapshot); } catch { return invalid(); }
  if (!record(value)) return invalid();
  if (value.source !== source) throw new TypeError("Snapshot source does not match");
  if (value.version !== 1 || !Array.isArray(value.frames) || !variables(value.variables) ||
    !strings(value.exported) || !record(value.variables) || value.exported.some(key => !Object.hasOwn(value.variables as object, key)) ||
    typeof value.cwd !== "string" || !value.cwd.startsWith("/") || !integer(value.status) || value.status > 255 ||
    !bytes(value.stdout) || !bytes(value.stderr) || !integer(value.commands) || !integer(value.sequence) || !record(value.limits)) return invalid();
  for (const [name, limit] of Object.entries(value.limits)) {
    if (name !== "maxCommands" && name !== "maxOutputBytes" || !integer(limit)) return invalid();
  }
  if (value.frames.length > 3) return invalid();
  for (let index = 0; index < value.frames.length; index++) {
    const frame: unknown = value.frames[index];
    if (!record(frame) || !integer(frame.list)) return invalid();
    if (index === 0) {
      if (frame.kind !== "script" || frame.list > program.lists.length) return invalid();
    } else {
      const list = program.lists[frame.list];
      if (!list || !integer(frame.command)) return invalid();
      const parent = value.frames[index - 1] as Record<string, unknown>;
      if (index === 1) {
        if (frame.kind !== "and-or" || frame.command > list.commands.length || parent.list !== frame.list + 1) return invalid();
      } else if (frame.kind !== "simple" || frame.command >= list.commands.length || parent.list !== frame.list || parent.command !== frame.command + 1 ||
        !["expand", "dispatch", "complete"].includes(String(frame.phase)) || !strings(frame.args) || !variables(frame.assignments) ||
        frame.phase === "expand" && (frame.args.length !== 0 || Object.keys(frame.assignments as object).length !== 0)) return invalid();
    }
  }
  const state = value as unknown as Snapshot;
  for (const name of ["maxCommands", "maxOutputBytes"] as const) {
    const requested = limits[name];
    const saved = state.limits[name];
    if (requested !== undefined) state.limits[name] = saved === undefined ? requested : Math.min(requested, saved);
  }
  if (state.limits.maxCommands !== undefined && state.commands > state.limits.maxCommands ||
    state.limits.maxOutputBytes !== undefined && state.stdout.length + state.stderr.length > state.limits.maxOutputBytes) return invalid();
  return state;
}
