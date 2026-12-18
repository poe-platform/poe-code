import { readProbeToken } from "./token.js";
import { writerOptionAliases } from "./options.js";

/** FFmpeg av_get_token quoting: backslash escapes outside single quotes. */
export function parseWriterOptions(writer: string) {
  let at = 0;
  while (at < writer.length && writer[at] !== "=" && writer[at] !== ":") at++;
  const format = writer.slice(0, at).toLowerCase();
  const settings = new Map<string, string>();
  if (at < writer.length) at++;
  while (at < writer.length) {
    const key = readProbeToken(writer, at, "=");
    at = key.at;
    if (!key.text || writer[at] !== "=") throw new Error("Invalid writer option");
    at++;
    const value = readProbeToken(writer, at, ":");
    at = value.at;
    settings.set(key.text === "s" && format === "flat" ? "sep_char" : writerOptionAliases.get(key.text) ?? key.text, value.text);
    if (at < writer.length) at++;
  }
  return { format, settings };
}
