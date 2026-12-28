import { pathBytes } from "./paths.js";
import { bytesFrom, concatBytes, latin1Text } from "safe-bash-byte-engine";
import type { Match } from "./matcher.js";
import { SearchError, type Arguments } from "./options.js";
import { Limits, type Line } from "./shared.js";
import { colorStart, defaultColors, type Colors } from "./presentation.js";
import { Replacement } from "./replacement.js";

export function elapsed(milliseconds: number) {
  const totalNanos = Math.round(milliseconds * 1_000_000);
  return { secs: Math.floor(totalNanos / 1_000_000_000), nanos: totalNanos % 1_000_000_000, human: `${(milliseconds / 1000).toFixed(6)}s` };
}
export interface Stats { elapsed: ReturnType<typeof elapsed>; searches: number; searches_with_match: number; bytes_searched: number; bytes_printed: number; matched_lines: number; matches: number }
export const stats = (): Stats => ({ elapsed: elapsed(0), searches: 0, searches_with_match: 0, bytes_searched: 0, bytes_printed: 0, matched_lines: 0, matches: 0 });
export function data(bytes: Uint8Array): { text: string } | { bytes: string } {
  try { return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) }; }
  catch { return { bytes: btoa(latin1Text(bytes)) }; }
}

export class Printer {
  private lastFile: string | undefined;
  private lastLine = 0;
  private headings: Set<string> | undefined;
  private replacement: Replacement | undefined;
  constructor(public args: Arguments, public limits: Limits) {
    this.replacement = args.replacement === undefined ? undefined : new Replacement(args.replacement);
  }
  resetForRun(args: Arguments, limits: Limits): void {
    this.args = args;
    this.limits = limits;
    this.lastFile = undefined;
    this.lastLine = 0;
    this.headings = undefined;
    this.replacement = args.replacement === undefined ? undefined : new Replacement(args.replacement);
  }
  async event(type: string, value: unknown): Promise<void> {
    const ordered = (input: unknown): unknown => input && typeof input === "object" && !Array.isArray(input)
      ? Object.fromEntries(Object.entries(input).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0).map(([key, item]) => [key, ordered(item)])) : input;
    await this.limits.output(`${JSON.stringify(type === "summary" ? ordered({ type, data: value }) : { type, data: value })}\n`);
  }
  private get color(): boolean { return this.args.mode !== "json" && (this.args.color === "always" || this.args.color === "ansi"); }
  private path(label: string): string { return this.args.pathSeparator ? label.split("/").join(this.args.pathSeparator) : label; }
  private styled(value: string, kind: keyof Colors): string {
    if (!this.color) return value;
    const start = colorStart((this.args.colors ?? defaultColors)[kind]);
    return start || kind === "column" ? `\x1b[0m${start}${value}\x1b[0m` : value;
  }
  filenameSyncOrAsync(label: string): Promise<void> | undefined {
    return this.limits.outputFilenameSyncOrAsync(this.styled(this.path(label), "path"), this.args.nullPath);
  }
  filenamePartsSyncOrAsync(dirLabel: string, entryName: string): Promise<void> | undefined {
    if (this.color || this.args.pathSeparator) return this.filenameSyncOrAsync(dirLabel ? `${dirLabel}/${entryName}` : entryName);
    return this.limits.outputFilenamePartsSyncOrAsync(dirLabel, entryName, this.args.nullPath);
  }
  async filename(label: string): Promise<void> { await this.filenameSyncOrAsync(label); }
  countSyncOrAsync(label: string, amount: number, filename: boolean): Promise<void> | undefined {
    if (this.color || this.args.pathSeparator || this.args.fieldMatchSeparator !== ":") {
      return this.limits.output(`${filename ? this.styled(this.path(label), "path") + (this.args.nullPath ? "\0" : this.args.fieldMatchSeparator) : ""}${amount}\n`);
    }
    return this.limits.outputCountSyncOrAsync(label, amount, filename, this.args.nullPath);
  }
  countPartsSyncOrAsync(dirLabel: string, entryName: string, amount: number, filename: boolean): Promise<void> | undefined {
    if (this.color || this.args.pathSeparator || this.args.fieldMatchSeparator !== ":") return this.countSyncOrAsync(dirLabel ? `${dirLabel}/${entryName}` : entryName, amount, filename);
    return this.limits.outputCountPartsSyncOrAsync(dirLabel, entryName, amount, filename, this.args.nullPath);
  }
  async count(label: string, amount: number, filename: boolean): Promise<void> {
    await this.countSyncOrAsync(label, amount, filename);
  }
  async binary(label: string, offset: number, filename: boolean): Promise<void> {
    await this.limits.output(`${filename ? this.styled(this.path(label), "path") + ": " : ""}binary file matches (found "\\0" byte around offset ${offset})\n`);
  }
  async record(label: string, line: Line, matches: readonly Match[], selected: boolean, filename: boolean, multiline = false, sourceLines = 1): Promise<void> {
    if (this.args.mode === "json") {
      await this.event(selected ? "match" : "context", {
        path: data(pathBytes(label)), lines: data(line.rawBytes), line_number: line.number, absolute_offset: line.offset,
        submatches: matches.map(match => ({ match: data(line.content.subarray(match.start, match.end)), start: match.start, end: match.end })),
      });
      return;
    }
    if (this.args.heading && filename && !this.headings?.has(label)) {
      const headings = (this.headings ??= new Set<string>());
      if (headings.size) await this.limits.output("\n");
      await this.limits.output(this.styled(this.path(label), "path") + (this.args.nullPath ? "\0" : "\n"));
      headings.add(label);
    } else if (!this.args.passthru && (this.args.before || this.args.after) && this.lastFile !== undefined && (this.lastFile !== label || line.number > this.lastLine + 1) && this.args.separator !== undefined) {
      await this.limits.output(this.args.separator + "\n");
    }
    const pieces = (this.args.onlyMatching || this.args.vimgrep) && selected && !this.args.invert ? matches : [undefined];
    let expandedCursor = 0, expandedOffset = 0, expandedLine = line.number;
    for (const match of pieces) {
      const separator = selected ? this.args.fieldMatchSeparator : this.args.fieldContextSeparator;
      const onlyMatch = this.args.onlyMatching ? match : undefined;
      const positionedMatch = multiline ? match : onlyMatch;
      if (positionedMatch) {
        if (multiline) for (let index = expandedCursor; index < positionedMatch.start; index++) {
          if (line.content[index] === (this.args.nullData ? 0 : 10)) expandedLine++;
        }
        expandedOffset += positionedMatch.start - expandedCursor;
      }
      let content = onlyMatch ? line.content.subarray(onlyMatch.start, onlyMatch.end) : line.content;
      let spans: readonly Match[] = onlyMatch ? [{ start: 0, end: content.length }] : match ? [match] : matches;
      if (this.replacement && selected && !this.args.invert) {
        const replacedSpans: Match[] = [];
        content = this.replacement.expand(line.content, onlyMatch ? [onlyMatch] : matches, onlyMatch !== undefined, this.limits.maxOutputBytes - this.limits.outputBytes, this.color ? replacedSpans : undefined);
        spans = replacedSpans;
      }
      let start = 0, number = multiline && match ? expandedLine : line.number;
      do {
        const delimiter = multiline ? content.indexOf(this.args.nullData ? 0 : 10, start) : -1;
        let chunk = content.subarray(start, delimiter < 0 ? content.length : delimiter);
        let prefix = filename && !this.args.heading ? this.styled(this.path(label), "path") + (this.args.nullPath ? "\0" : separator) : "";
        if (this.args.lineNumber) prefix += this.styled(String(number), "line") + separator;
        if (this.args.column && matches.length) prefix += this.styled(String((positionedMatch ? expandedOffset : (match ?? matches[0])!.start) + 1), "column") + separator;
        if (this.args.byteOffset) prefix += this.styled(String(line.offset + (positionedMatch ? expandedOffset : start)), "column") + separator;
        let chunkOffset = start;
        let highlightLength = chunk.length;
        if (this.args.trim) {
          let trim = 0;
          while (trim < chunk.length && (chunk[trim] === 32 || chunk[trim]! >= 9 && chunk[trim]! <= 13)) trim++;
          chunk = chunk.subarray(trim);
          chunkOffset += trim;
          highlightLength = chunk.length;
        }
        let outputTerminator = this.args.nullData ? "\0" : this.args.crlf && (onlyMatch || !line.terminated && delimiter < 0) ? "\r\n" : "\n";
        if (this.args.maxColumns > 0) {
          // Ripgrep includes the input terminator, except when printing only a match.
          const lineEndingBytes = onlyMatch ? 0 : delimiter >= 0 ? 1 : line.rawLength - line.content.length;
          if (chunk.length + lineEndingBytes > this.args.maxColumns) {
            if (this.args.maxColumnsPreview) {
              let end = Math.min(this.args.maxColumns, chunk.length);
              // Keep a UTF-8 code point whole when the byte limit splits it.
              while (end < chunk.length && (chunk[end]! & 0xc0) === 0x80) end++;
              highlightLength = end;
              chunk = concatBytes([chunk.subarray(0, end), bytesFrom(" [... omitted end of long line]")]);
            } else {
              highlightLength = 0;
              chunk = bytesFrom(this.replacement && selected && !this.args.invert
                ? `[Omitted long line with ${match ? 1 : matches.length} matches]`
                : `[Omitted long ${selected ? "matching" : "context"} line]`);
            }
            outputTerminator = this.args.nullData ? "\0" : this.args.crlf ? "\r\n" : "\n";
          }
        }
        if (!multiline || !onlyMatch || chunk.length > 0) {
          const parts = [pathBytes(prefix)];
          const style = this.color ? colorStart((this.args.colors ?? defaultColors).match) : "";
          let cursor = 0;
          if (style) for (const span of spans) {
            const from = Math.max(cursor, span.start - chunkOffset, 0);
            const to = Math.min(highlightLength, span.end - chunkOffset);
            if (to <= from) continue;
            parts.push(chunk.subarray(cursor, from), bytesFrom(`\x1b[0m${style}`), chunk.subarray(from, to), bytesFrom("\x1b[0m"));
            cursor = to;
          }
          parts.push(chunk.subarray(cursor), bytesFrom(outputTerminator));
          const size = parts.reduce((total, part) => total + part.length, 0);
          if (size > this.limits.maxOutputBytes - this.limits.outputBytes) throw new SearchError("output byte limit exceeded");
          await this.limits.output(concatBytes(parts, size));
        }
        if (delimiter < 0) break;
        start = delimiter + 1;
        number++;
      } while (start < content.length);
      if (positionedMatch) {
        expandedCursor = positionedMatch.end;
        expandedOffset += content.length;
        expandedLine = number;
      }
    }
    this.lastFile = label; this.lastLine = line.number + sourceLines - 1;
  }
}
