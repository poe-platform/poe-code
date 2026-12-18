import { writerOptionAliases } from "./options.js";

/** FFmpeg av_get_token quoting: backslash escapes outside single quotes. */
export function parseWriterOptions(writer: string) {
  let at = 0;
  while (at < writer.length && writer[at] !== "=" && writer[at] !== ":") at++;
  const format = writer.slice(0, at).toLowerCase();
  const settings = new Map<string, string>();
  const whitespace = " \t\r\n";
  function token(delimiter: string): string {
    while (at < writer.length && whitespace.includes(writer[at]!)) at++;
    let text = "", protectedEnd = 0;
    while (at < writer.length && writer[at] !== delimiter) {
      const character = writer[at++]!;
      if (character === "\\" && at < writer.length) {
        text += writer[at++]!;
        protectedEnd = text.length;
      } else if (character === "'") {
        while (at < writer.length && writer[at] !== "'") text += writer[at++]!;
        if (at < writer.length) { at++; protectedEnd = text.length; }
      } else text += character;
    }
    let end = text.length;
    while (end > protectedEnd && whitespace.includes(text[end - 1]!)) end--;
    return text.slice(0, end);
  }
  if (at < writer.length) at++;
  while (at < writer.length) {
    const key = token("=");
    if (!key || writer[at] !== "=") throw new Error("Invalid writer option");
    at++;
    const value = token(":");
    settings.set(key === "s" && format === "flat" ? "sep_char" : writerOptionAliases.get(key) ?? key, value);
    if (at < writer.length) at++;
  }
  return { format, settings };
}
