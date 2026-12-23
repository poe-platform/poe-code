import type { PcmAudio } from "@poe-code/audio-ast";
import { frequency, numeric } from "./parameters.js";

// RBJ audio-EQ cookbook biquads, with SoX's one-pole alternatives and widths.
function filterCoefficients(sampleRate: number, effect: string, args: readonly string[]) {
  if (effect === "deemph") {
    if (args.length) throw new Error("deemph takes no arguments");
    if (sampleRate !== 44100 && sampleRate !== 48000)
      throw new Error("deemph sample rate must be 44100 or 48000");
    // SoX 14.4.2 biquads.c uses these high-shelf settings for CD/DAT deemphasis.
    args = sampleRate === 44100 ? ["-9.477", "5283", "0.4845s"] : ["-9.62", "5356", "0.479s"];
    effect = "treble";
  }
  let gainDb = 0, hz = 0, widthValue = 0, widthName = "band-width(Hz)";
  let b0: number,
    b1: number,
    b2 = 0,
    a0 = 1,
    a1: number,
    a2 = 0;
  if (effect === "riaa") {
    if (args.length) throw new Error("riaa takes no arguments");
    // SoX 14.4.2 biquads.c: RIAA zeros/poles, normalized to 0 dB at 1 kHz.
    const roots = new Map<number, [number, number, number, number]>([
      [44100, [-0.2014898, 0.9233820, 0.7083149, 0.9924091]],
      [48000, [-0.1766069, 0.9321590, 0.7396325, 0.9931330]],
      [88200, [-0.1168735, 0.9648312, 0.8590646, 0.9964002]],
      [96000, [-0.1141486, 0.9676817, 0.8699137, 0.9966946]]
    ]).get(sampleRate);
    if (!roots) throw new Error("riaa sample rate must be 44.1k, 48k, 88.2k, or 96k");
    const [z1, z2, p1, p2] = roots;
    b0 = 1;
    b1 = -(z1 + z2);
    b2 = z1 * z2;
    a1 = -(p1 + p2);
    a2 = p1 * p2;
    const omega = -2 * Math.PI * 1000 / sampleRate;
    const numerator = Math.hypot(1 + b1 * Math.cos(omega) + b2 * Math.cos(2 * omega),
      b1 * Math.sin(omega) + b2 * Math.sin(2 * omega));
    const denominator = Math.hypot(1 + a1 * Math.cos(omega) + a2 * Math.cos(2 * omega),
      a1 * Math.sin(omega) + a2 * Math.sin(2 * omega));
    const gain = denominator / numerator;
    b0 *= gain;
    b1 *= gain;
    b2 *= gain;
  } else if (effect === "biquad") {
    if (args.length !== 6) throw new Error("biquad requires b0 b1 b2 a0 a1 a2");
    b0 = numeric(args[0], "biquad coefficient");
    b1 = numeric(args[1], "biquad coefficient");
    b2 = numeric(args[2], "biquad coefficient");
    a0 = numeric(args[3], "biquad coefficient");
    a1 = numeric(args[4], "biquad coefficient");
    a2 = numeric(args[5], "biquad coefficient");
    if (a0 === 0 || [b0, b1, b2, a1, a2].some((value) => !Number.isFinite(value / a0)))
      throw new Error("Invalid biquad coefficient normalization");
    b0 /= a0;
    b1 /= a0;
    b2 /= a0;
    a1 /= a0;
    a2 /= a0;
    a0 = 1;
  } else {
    let index = 0;
    const constantSkirt = effect === "bandpass" && args[0] === "-c";
    const noise = effect === "band" && args[0] === "-n";
    if (constantSkirt || noise) index++;
    const poles = ["highpass", "lowpass"].includes(effect) && args[0] === "-1" ? 1 : 2;
    if (["highpass", "lowpass"].includes(effect) && ["-1", "-2"].includes(args[0] ?? "")) index++;
    const shelf = effect === "bass" || effect === "treble";
    if (shelf) gainDb = numeric(args[index++], "shelf gain");
    const shelfGain = 10 ** (gainDb / 40);
    if (!Number.isFinite(shelfGain) || shelfGain === 0) throw new Error("Invalid shelf gain");
    hz = frequency(args[index++] ?? (shelf ? effect === "bass" ? "100" : "3000" : undefined));
    if (hz <= 0 || hz >= sampleRate / 2)
      throw new Error("Filter frequency must be below Nyquist");
    const omega = (2 * Math.PI * hz) / sampleRate;
    if (effect === "band") {
      const width = args[index++] ?? `${hz / 2}h`;
      const suffix = width.slice(-1);
      const unit = ["h", "k", "q", "o"].includes(suffix) ? suffix : "h";
      const amount = numeric(unit === suffix ? width.slice(0, -1) : width, "filter width");
      widthValue = amount * (unit === "k" ? 1000 : 1);
      widthName = unit === "q" ? "Q" : unit === "o" ? "band-width(octaves)" : "band-width(Hz)";
      const bandwidth = unit === "q" ? hz / amount : unit === "o"
        ? hz * (2 ** amount - 1) * 2 ** (-amount / 2)
        : amount * (unit === "k" ? 1000 : 1);
      if (amount <= 0 || !Number.isFinite(bandwidth) || bandwidth <= 0)
        throw new Error("Invalid filter width");
      // SoX band.h: Copyright 1991 Lance Norskog And Sundry Contributors.
      // Freely redistributable and usable for any purpose; retain this notice.
      // The authors are not responsible for the consequences of using this software.
      a2 = Math.exp(-2 * Math.PI * bandwidth / sampleRate);
      a1 = -4 * a2 / (1 + a2) * Math.cos(omega);
      b0 = noise
        ? Math.sqrt(((1 + a2) * (1 + a2) - a1 * a1) * (1 - a2) / (1 + a2))
        : Math.sqrt(1 - a1 * a1 / (4 * a2)) * (1 - a2);
      b1 = 0;
      if (!Number.isFinite(b0)) throw new Error("Invalid filter width");
    } else if (poles === 1) {
      a1 = -Math.exp(-omega);
      b0 = effect === "lowpass" ? 1 + a1 : (1 - a1) / 2;
      b1 = effect === "lowpass" ? 0 : -b0;
    } else {
      const width = args[index++] ?? (shelf ? "0.5s" : ["bandreject", "bandpass", "allpass", "equalizer"].includes(effect) ? "" : "0.7071067811865476q");
      const unit = (shelf ? ["s", "h", "k", "o", "q"] : ["h", "k", "o", "q"]).includes(width.slice(-1)) ? width.slice(-1) : ["bandpass", "bandreject", "allpass"].includes(effect) ? "h" : shelf ? "s" : "q";
      const amount = numeric(unit === width.slice(-1) ? width.slice(0, -1) : width, "filter width");
      widthValue = amount * (unit === "k" ? 1000 : 1);
      widthName = unit === "q" ? "Q" : unit === "o" ? "band-width(octaves)" : unit === "s" ? "slope" : "band-width(Hz)";
      if (amount <= 0 || (unit === "s" && amount > 1)) throw new Error("Invalid filter width");
      const sine = Math.sin(omega),
        cosine = Math.cos(omega);
      const alpha =
        unit === "s"
          ? (sine / 2) * Math.sqrt((shelfGain + 1 / shelfGain) * (1 / amount - 1) + 2)
          : unit === "o"
          ? sine * Math.sinh(((Math.LN2 / 2) * amount * omega) / sine)
          : (sine / 2) *
            (unit === "h" || unit === "k" ? (amount * (unit === "k" ? 1000 : 1)) / hz : 1 / amount);
      if (!Number.isFinite(alpha)) throw new Error("Invalid filter width");
      a1 = -2 * cosine;
      if (effect === "bass") {
        // SoX 14.4.2 low-shelf biquad; four history samples per channel, no tail.
        const beta = 2 * Math.sqrt(shelfGain) * alpha;
        b0 = shelfGain * (shelfGain + 1 - (shelfGain - 1) * cosine + beta);
        b1 = 2 * shelfGain * (shelfGain - 1 - (shelfGain + 1) * cosine);
        b2 = shelfGain * (shelfGain + 1 - (shelfGain - 1) * cosine - beta);
        a0 = shelfGain + 1 + (shelfGain - 1) * cosine + beta;
        a1 = -2 * (shelfGain - 1 + (shelfGain + 1) * cosine);
        a2 = shelfGain + 1 + (shelfGain - 1) * cosine - beta;
        if (a0 === 0 || !Number.isFinite(a0) || [b0, b1, b2, a1, a2].some((value) => !Number.isFinite(value / a0)))
          throw new Error("Invalid bass coefficients");
      } else if (effect === "treble") {
        // SoX 14.4.2 high-shelf biquad; fixed state per channel, no tail.
        const beta = 2 * Math.sqrt(shelfGain) * alpha;
        b0 = shelfGain * (shelfGain + 1 + (shelfGain - 1) * cosine + beta);
        b1 = -2 * shelfGain * (shelfGain - 1 + (shelfGain + 1) * cosine);
        b2 = shelfGain * (shelfGain + 1 + (shelfGain - 1) * cosine - beta);
        a0 = shelfGain + 1 - (shelfGain - 1) * cosine + beta;
        a1 = 2 * (shelfGain - 1 - (shelfGain + 1) * cosine);
        a2 = shelfGain + 1 - (shelfGain - 1) * cosine - beta;
        if (a0 === 0 || !Number.isFinite(a0) || [b0, b1, b2, a1, a2].some((value) => !Number.isFinite(value / a0)))
          throw new Error("Invalid treble coefficients");
      } else if (effect === "equalizer") {
        gainDb = numeric(args[index++], "equalizer gain");
        const gain = 10 ** (gainDb / 40);
        if (!Number.isFinite(gain) || gain === 0) throw new Error("Invalid equalizer gain");
        b0 = 1 + alpha * gain;
        b1 = -2 * cosine;
        b2 = 1 - alpha * gain;
        a0 = 1 + alpha / gain;
        a2 = 1 - alpha / gain;
      } else if (effect === "bandreject") {
        b0 = 1;
        b1 = -2 * cosine;
        b2 = 1;
        a0 = 1 + alpha;
        a2 = 1 - alpha;
      } else if (effect === "bandpass") {
        b0 = constantSkirt ? sine / 2 : alpha;
        b1 = 0;
        b2 = -b0;
        a0 = 1 + alpha;
        a2 = 1 - alpha;
      } else if (effect === "allpass") {
        b0 = 1 - alpha;
        b1 = -2 * cosine;
        b2 = 1 + alpha;
        a0 = 1 + alpha;
        a2 = 1 - alpha;
      } else {
        b0 = (1 + (effect === "lowpass" ? -cosine : cosine)) / 2;
        b1 = (effect === "lowpass" ? 2 : -2) * b0;
        b2 = b0;
        a0 = 1 + alpha;
        a2 = 1 - alpha;
      }
    }
    if (index < args.length) throw new Error(`Unexpected ${effect} argument`);
  }
  return { b0, b1, b2, a0, a1, a2, gainDb, hz, widthValue, widthName };
}

export function plotFilter(sampleRate: number, effect: string, args: readonly string[]): string {
  const { b0, b1, b2, a0, a1, a2, gainDb, hz, widthValue, widthName } = filterCoefficients(sampleRate, effect, args);
  const general = (value: number) => {
    const [mantissa, exponent] = value.toExponential(5).split("e");
    const power = Number(exponent);
    return power < -4 || power >= 6
      ? `${Number(mantissa)}e${power < 0 ? "-" : "+"}${String(Math.abs(power)).padStart(2, "0")}`
      : String(Number(value.toPrecision(6)));
  };
  const coefficients = Object.entries({ b0, b1, b2, a1, a2 }).map(([name, value]) => {
    const [mantissa, exponent] = (value / a0).toExponential(15).split("e");
    return `${name}=${mantissa}e${exponent![0]}${exponent!.slice(1).padStart(2, "0")}`;
  }).join("; ");
  return `# gnuplot file
set title 'SoX effect: ${effect} gain=${general(gainDb)} frequency=${general(hz)} ${widthName}=${general(widthValue)} (rate=${general(sampleRate)})'
set xlabel 'Frequency (Hz)'
set ylabel 'Amplitude Response (dB)'
Fs=${general(sampleRate)}
${coefficients}
o=2*pi/Fs
H(f)=sqrt((b0*b0+b1*b1+b2*b2+2.*(b0*b1+b1*b2)*cos(f*o)+2.*(b0*b2)*cos(2.*f*o))/(1.+a1*a1+a2*a2+2.*(a1+a1*a2)*cos(f*o)+2.*a2*cos(2.*f*o)))
set logscale x
set samples 250
set grid xtics ytics
set key off
plot [f=10:Fs/2] [-35:25] 20*log10(H(f))
pause -1 'Hit return to continue'
`;
}

export function filterAudio(pcm: PcmAudio, effect: string, args: readonly string[], charge?: (samples: number) => void): PcmAudio {
  const { b0, b1, b2, a0, a1, a2 } = filterCoefficients(pcm.sampleRate, effect, args);
  return {
    ...pcm,
    channels: pcm.channels.map((channel) => {
      let x1 = 0,
        x2 = 0,
        y1 = 0,
        y2 = 0;
      return channel.map((x, frame) => {
        if (frame % 4096 === 0) charge?.(0);
        const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
        x2 = x1;
        x1 = x;
        y2 = y1;
        y1 = y;
        return y;
      });
    })
  };
}
