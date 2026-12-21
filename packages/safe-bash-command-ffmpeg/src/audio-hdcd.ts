/*!
 *  Copyright (C) 2010, Chris Moeller,
 *  All rights reserved.
 *  Optimizations by Gumboot
 *  Additional work by Burt P.
 *  Original code reverse engineered from HDCD decoder library by Christopher Key,
 *  which was likely reverse engineered from Windows Media Player.
 *
 *  Redistribution and use in source and binary forms, with or without modification,
 *  are permitted provided that the following conditions are met:
 *    1. Redistributions of source code must retain the above copyright
 *       notice, this list of conditions and the following disclaimer.
 *    2. Redistributions in binary form must reproduce the above copyright
 *       notice, this list of conditions and the following disclaimer in the
 *       documentation and/or other materials provided with the distribution.
 *    3. The names of its contributors may not be used to endorse or promote
 *       products derived from this software without specific prior written
 *       permission.
 *  THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
 *  "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
 *  LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
 *  A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT OWNER OR
 *  CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
 *  EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
 *  PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
 *  PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
 *  LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
 *  NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
 *  SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */
import type { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { yieldTurn } from "safe-bash-contracts/yield";
import { parseFilterBoolean } from "./filter-boolean.js";

// Exact linear runs of FFmpeg 7.0.2's HDCD peak-extension table:
// [first PCM16 magnitude, PCM32 value there, increment per PCM16 unit].
const peakSegments = [
  [22913, 750813952, 33536],
  [23425, 767985408, 34560],
  [24449, 803378688, 38400],
  [25046, 826303232, 38144],
  [25047, 826341632, 38400],
  [25473, 842703872, 42240],
  [25985, 864331520, 43008],
  [26112, 869793792, 43264],
  [26113, 869836800, 43008],
  [26497, 886356736, 47872],
  [27009, 910868480, 49152],
  [27521, 936040448, 55296],
  [27713, 946657024, 55040],
  [27714, 946712320, 55296],
  [28033, 964356352, 59904],
  [28459, 989875712, 60160],
  [28460, 989935616, 59904],
  [28545, 995033088, 65536],
  [29057, 1028596224, 74240],
  [29313, 1047601408, 73984],
  [29314, 1047675648, 74240],
  [29569, 1066619648, 87040],
  [30081, 1111203072, 105984],
  [30593, 1165484800, 123904],
  [30849, 1197227776, 147456],
  [31105, 1235006208, 177152],
  [31163, 1245281280, 177408],
  [31164, 1245458432, 177152],
  [31233, 1257688064, 183296],
  [31302, 1270335232, 183040],
  [31303, 1270518528, 183296],
  [31361, 1281193728, 227328],
  [31489, 1310326528, 262144],
  [31617, 1343911680, 292864],
  [31638, 1350062080, 293120],
  [31639, 1350354944, 292864],
  [31681, 1362716672, 354304],
  [31745, 1385414656, 376832],
  [31753, 1388429056, 376576],
  [31754, 1388805888, 376832],
  [31809, 1409638144, 483328],
  [31873, 1440653056, 565248],
  [31937, 1476951808, 688128],
  [32001, 1521092352, 788480],
  [32064, 1570766848, 788736],
  [32065, 1571586048, 819200],
] as const;

export async function hdcdAudio(
  channels: readonly (Float32Array | Float64Array)[], sampleRate: number, argument: string,
  sampleFormat: string, budget: MediaBudgetTracker, signal?: AbortSignal
): Promise<void> {
  let bitsPerSample = "16";
  let forcePe = false;
  let analyzePe = false;
  const options = argument ? argument.split(":") : [];
  if (options.at(-1) === "") options.pop();
  for (const [position, option] of options.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 ? ["disable_autoconvert", "process_stereo", "cdt_ms", "force_pe"][position] : option.slice(0, separator).trim();
    const value = option.slice(separator + 1).trim();
    if (key === "force_pe") forcePe = parseFilterBoolean(value, "hdcd: invalid force_pe");
    else if (key === "analyze_mode") {
      if (!["off", "0", "pe", "2"].includes(value)) throw new Error("hdcd: unsupported analyze_mode");
      analyzePe = value === "pe" || value === "2";
    }
    else if (key === "bits_per_sample") {
      if (value !== "16" && value !== "24") throw new Error("hdcd: unsupported bits_per_sample");
      bitsPerSample = value;
    }
    else if (key === "disable_autoconvert") parseFilterBoolean(value, "hdcd: invalid disable_autoconvert");
    else throw new Error(`hdcd: unsupported option ${key}`);
  }
  if (sampleFormat !== (bitsPerSample === "24" ? "s32" : "s16") || channels.length !== 2) {
    throw new Error(`hdcd: expected stereo PCM${bitsPerSample} input${bitsPerSample === "24" ? " in signed 32-bit containers" : ""}`);
  }
  if (bitsPerSample === "24" && (forcePe || analyzePe)) {
    throw new Error("hdcd: 24-bit peak extension and analysis are unsupported");
  }
  // Unencoded PCM needs no detector state. All table values are multiples of
  // 256, so normalized PCM32 remains exact even in the existing Float32 buffers.
  // Work in bounded blocks in place: no duration-sized output or scratch copy.
  for (const channel of channels) {
    let toneSample = 0;
    for (let start = 0; start < channel.length; start += 1024) {
      await yieldTurn(signal);
      signal?.throwIfAborted();
      budget.checkCpu();
      const end = Math.min(start + 1024, channel.length);
      for (let i = start; i < end; i++) {
        if (bitsPerSample === "24") {
          // Aligned PCM24 is already normalized by the PCM32 input decoder.
          // The unencoded HDCD transfer halves it without reducing precision.
          channel[i] = channel[i]! / 2;
          continue;
        }
        const sample = channel[i]! * 32768;
        const magnitude = Math.abs(sample);
        let output = sample * 32768;
        if (analyzePe) {
          // Match FFmpeg's 300 Hz tone, inclusive phase wrap, and retained bits:
          // bit 0 is the input LSB; bit 1 marks samples above the PE threshold.
          const peak = magnitude >= peakSegments[0][0];
          const tone = Math.trunc(Math.sin(6.28318530718 * toneSample * 300 / sampleRate) * 0.1 * 32767);
          const flags = (sample & 1) | (peak ? 2 : 0);
          output = ((tone & ~3) | flags) * 32768 * (forcePe && peak ? 19 : 1);
          if (++toneSample > Math.trunc(sampleRate / 300)) toneSample = 0;
        } else if (forcePe && magnitude >= peakSegments[0][0]) {
          let low = 0;
          let high: number = peakSegments.length;
          while (low + 1 < high) {
            const middle = (low + high) >>> 1;
            if (peakSegments[middle]![0] <= magnitude) low = middle;
            else high = middle;
          }
          const [first, value, step] = peakSegments[low]!;
          output = Math.sign(sample) * (value + (magnitude - first) * step);
        }
        channel[i] = output / 2147483648;
      }
    }
  }
}
