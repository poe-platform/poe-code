import { formatIntrospectionOutput } from "safe-bash-command-ffprobe/media";
import { tempoHelp } from "./audio-tempo.js";

export function filterHelp(target: string | undefined): string | undefined {
  if (!target?.startsWith("filter=")) return undefined;
  const name = target.slice("filter=".length);
  if (name === "atempo") return tempoHelp;
  const known = formatIntrospectionOutput("-filters", []).split("\n").some(line =>
    line.startsWith("  ") && line.trimStart().split(" ", 1)[0] === name);
  if (!known) return `Unknown filter '${name}'.\n`;
  return undefined;
}
