import type { MediaProbeResult } from "@poe-code/mp4-ast";

export function parseImageFrameRate(frameRate: string) {
  const rate = (frameRate === "film" ? "24" : frameRate === "ntsc" ? "30000/1001" : frameRate).split("/").map(Number);
  let numerator = rate[0]!, denominator = rate[1] ?? 1;
  const decimal = frameRate.split(".");
  if (rate.length === 1 && decimal.length === 2 && decimal.every(part => Array.from(part).every(char => char >= "0" && char <= "9"))) {
    numerator = Number(decimal.join(""));
    denominator = 10 ** decimal[1]!.length;
  }
  if (rate.length > 2 || !Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator) || numerator <= 0 || denominator <= 0)
    throw new Error("image2 input requires a positive integer, decimal or fraction for -framerate");
  let divisor = numerator, remainder = denominator;
  while (remainder !== 0) [divisor, remainder] = [remainder, divisor % remainder];
  numerator /= divisor;
  denominator /= divisor;
  return { numerator, denominator };
}

export function applyImageFrameRate(probe: MediaProbeResult, frameRate: string): MediaProbeResult {
  const { numerator, denominator } = parseImageFrameRate(frameRate);
  const duration = (denominator / numerator).toFixed(6);
  return { ...probe,
    streams: probe.streams.map(stream => ({ ...stream,
      r_frame_rate: `${numerator}/${denominator}`, avg_frame_rate: `${numerator}/${denominator}`,
      time_base: `${denominator}/${numerator}`, duration })),
    format: { ...probe.format, duration,
      bit_rate: String(Math.floor(Number(probe.format.size) * 8 * numerator / denominator)) },
    packets: probe.packets?.map(packet => ({ ...packet, duration_time: duration })),
    frames: probe.frames?.map(frame => ({ ...frame,
      ...(frame.duration_time !== undefined ? { duration_time: duration } : {}),
      ...(frame.pkt_duration_time !== undefined ? { pkt_duration_time: duration } : {}) }))
  };
}
