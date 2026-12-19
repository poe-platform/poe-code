import type { MediaBudgetTracker, MediaTrack } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";

type Color = [number, number, number, number];
export interface CaptionColor { offset: number; color: Color }

function assColor(value: string): Color | undefined {
  const number = value.toLowerCase().startsWith("&h") ? parseInt(value.slice(2), 16) : Number(value);
  return value && Number.isFinite(number)
    ? [number & 255, (number >>> 8) & 255, (number >>> 16) & 255, 255 - ((number >>> 24) & 255)] : undefined;
}

/** Decode retained ASS packets for painting, keeping override syntax out of layout. */
export async function assCaptions(track: MediaTrack, forcedColor: Color | undefined,
  budget: MediaBudgetTracker, signal?: AbortSignal) {
  const decode = new TextDecoder();
  const styles = new Map<string, Color>();
  let fields: string[] = [];
  let section = "";
  let width = 0, height = 0;
  const alignments = new Map<string, number>();
  const header = decode.decode(track.codecDescriptions[0]?.extraData);
  budget.allocateMemory(header.length * 2);
  for (const raw of header.split("\n")) {
    signal?.throwIfAborted();
    budget.checkCpu();
    const line = raw.trim();
    if (line.startsWith("[")) section = line;
    if (section === "[Script Info]") {
      const colon = line.indexOf(":");
      const value = Number(line.slice(colon + 1).trim());
      if (colon >= 0 && Number.isFinite(value) && value > 0) {
        if (line.slice(0, colon) === "PlayResX") width = value;
        if (line.slice(0, colon) === "PlayResY") height = value;
      }
    }
    if (section !== "[V4+ Styles]" && section !== "[V4 Styles]") continue;
    if (line.startsWith("Format:")) fields = line.slice(7).split(",").map(field => field.trim());
    if (!line.startsWith("Style:")) continue;
    const values = line.slice(6).trimStart().split(",");
    const name = values[fields.indexOf("Name")]?.trim();
    const color = assColor(values[fields.indexOf("PrimaryColour")]?.trim() ?? "");
    const alignment = Number(values[fields.indexOf("Alignment")]);
    if (name && Number.isInteger(alignment) && alignment >= 1 && alignment <= 9) {
      budget.allocateMemory(64 + name.length * 2);
      alignments.set(name, alignment);
    }
    if (name && color) { budget.allocateMemory(64 + name.length * 2); styles.set(name, color); }
  }
  // libass fills missing PlayRes dimensions with a 4:3 canvas (except 1280x1024).
  if (!width && !height) { width = 384; height = 288; }
  else if (!width) width = height === 1024 ? 1280 : height * 4 / 3;
  else if (!height) height = width === 1280 ? 1024 : width * 3 / 4;
  const cues: { startSec: number; endSec: number; text: string; colors: CaptionColor[];
    position: { x: number; y: number; alignment: number } | undefined }[] = [];
  const timescale = track.timescale || 1000;
  let work = 0;
  for (const sample of track.samples) {
    await yieldTurn(signal);
    signal?.throwIfAborted();
    budget.checkCpu();
    // ReadOrder, Layer, Style, Name, MarginL, MarginR, MarginV, Effect, Text.
    const packet = decode.decode(sample.data).split(",");
    const source = packet.slice(8).join(",");
    budget.allocateMemory(source.length * 2 + 96);
    const base = forcedColor ?? styles.get(packet[2]?.trim() ?? "") ?? styles.get("Default") ?? [255, 255, 255, 255] as Color;
    let styleColor = base;
    let color = base;
    let alignment = alignments.get(packet[2]?.trim() ?? "") ?? alignments.get("Default") ?? 2;
    let aligned = false;
    let position: { x: number; y: number; alignment: number } | undefined;
    let text = "";
    const colors: CaptionColor[] = [];
    let override: string | undefined;
    for (let i = 0; i < source.length; i++) {
      if (++work % 1024 === 0) { await yieldTurn(signal); signal?.throwIfAborted(); budget.checkCpu(); }
      const char = source[i]!;
      if (override !== undefined) {
        if (char === "\\" || char === "}") {
          const command = override.startsWith("\\") ? override.slice(1).trim() : "";
          if (!aligned && command.length === 3 && command.startsWith("an") && "123456789".includes(command[2]!)) {
            alignment = Number(command[2]);
            aligned = true;
          } else if (!position && command.startsWith("pos(") && command.endsWith(")")) {
            const coordinates = command.slice(4, -1).split(",");
            if (coordinates.length === 2 && coordinates.every(value => value.trim() !== "" && Number.isFinite(Number(value)))) {
              position = { x: Number(coordinates[0]) / width, y: Number(coordinates[1]) / height, alignment };
            }
          } else if (command.startsWith("r")) {
            styleColor = forcedColor ?? styles.get(command.slice(1).trim()) ?? base;
            color = styleColor;
          } else if (command.startsWith("1c") || command.startsWith("c")) {
            const value = command.slice(command.startsWith("1c") ? 2 : 1).trim();
            const parsed = assColor(value);
            // Inline primary color changes RGB only, preserving the style alpha.
            if (!value) color = styleColor;
            else if (parsed) color = [parsed[0], parsed[1], parsed[2], color[3]];
          }
          override = char === "}" ? undefined : "\\";
        } else override += char;
        continue;
      }
      if (char === "{") { override = ""; continue; }
      if (colors.at(-1)?.color !== color) {
        budget.allocateMemory(64);
        colors.push({ offset: text.length, color });
      }
      if (char === "\\" && ["N", "n", "h"].includes(source[i + 1]!)) {
        text += source[++i] === "h" ? " " : "\n";
      } else text += char;
    }
    if (position) position.alignment = alignment;
    cues.push({ startSec: sample.pts / timescale, endSec: (sample.pts + sample.duration) / timescale, text, colors, position });
  }
  return cues;
}
