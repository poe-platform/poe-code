import { formatHelp } from "./format-help.js";
import { AudioMemory } from "./memory.js";
import { inputGlob } from "./input-glob.js";
import { environmentArguments } from "./environment-options.js";
import { effectFileArguments } from "./effects-file.js";
import { audioAnnotations } from "./annotations.js";
import { mp3InfoSamples } from "./mp3-info.js";
import { effects, formatNames, numeric, resolveFileFormat } from "./parameters.js";
import { playlistFiles, playlistType } from "./playlist.js";
import { normalizePath, readFuseFileStream, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { parseAudio } from "@poe-code/audio-ast";
import {
  getCommandArguments,
  readBytes,
  writeBytes,
  type CommandContext,
  type CommandDefinition,
  type VirtualShellPlugin
} from "safe-bash-contracts";
import { writeFileOutput } from "safe-bash-contracts/filesystem-output-budget";
import type { FormatOptions, ProcessingOptions } from "./process.js";
import { outputFilename, type CombineMode } from "./combine.js";
export interface SoxLimits {
  readonly maxInputBytes: number;
  readonly maxOutputBytes: number;
  readonly maxSamples: number;
  readonly maxWorkSamples: number;
  readonly maxFiles: number;
}
export interface SoxCommandsOptions {
  readonly replace?: boolean;
  readonly limits?: Partial<SoxLimits>;
}
export function audioLimits(options: SoxCommandsOptions): SoxLimits {
  const limits = {
    maxInputBytes: 32 * 1024 * 1024,
    maxOutputBytes: 32 * 1024 * 1024,
    maxSamples: 4 * 1024 * 1024,
    maxWorkSamples: 128 * 1024 * 1024,
    maxFiles: 64,
    ...options.limits
  };
  for (const value of Object.values(limits))
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("Invalid audio limit");
  return limits;
}
export async function readAudio(
  context: CommandContext,
  file: string,
  maxBytes: number,
  memory = new AudioMemory()
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const source = file === "-" ? readBytes(context.stdin, context.signal) : readFuseFileStream(
    context.fs, file.startsWith("/") ? file : context.cwd + "/" + file,
    { signal: context.signal, maxBytes }
  );
  try {
    for await (const chunk of source) {
      if (chunk.length === 0) continue;
      length += chunk.length;
      if (length > maxBytes) throw new Error("Input byte limit exceeded");
      chunks.push(memory.allocate(chunk.length, () => new Uint8Array(chunk)));
    }
    if (chunks.length === 1) return chunks.pop()!;
    const data = memory.allocate(length, () => new Uint8Array(length));
    let offset = 0;
    for (const chunk of chunks) {
      data.set(chunk, offset);
      offset += chunk.length;
    }
    return data;
  } finally {
    memory.free(chunks);
  }
}

function infoSeconds(seconds: number, digits: number): string {
  // Scale the exact binary64 fraction: multiplying the Number first can turn
  // a value just below a decimal tie (such as .015) into an exact halfway value.
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, seconds);
  const bits = view.getBigUint64(0);
  const exponent = Number(bits >> 52n);
  const mantissa = (bits & ((1n << 52n) - 1n)) | (exponent ? 1n << 52n : 0n);
  const shift = (exponent || 1) - 1023 - 52;
  const numerator = mantissa * 10n ** BigInt(digits) << BigInt(Math.max(0, shift));
  const denominator = 1n << BigInt(Math.max(0, -shift));
  let rounded = numerator / denominator;
  const remainder = numerator % denominator;
  if (2n * remainder > denominator || (2n * remainder === denominator && rounded % 2n === 1n)) rounded++;
  const decimal = String(rounded).padStart(digits + 1, "0");
  return `${decimal.slice(0, -digits)}.${decimal.slice(-digits)}`;
}
function infoDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:${infoSeconds(seconds - minutes * 60, 2).padStart(5, "0")}`;
}
function infoMetric(value: number): string {
  let unit = 0;
  while (value >= 1000 && unit < 4) { value /= 1000; unit++; }
  return `${unit ? value.toPrecision(3) : Number(value.toPrecision(3))}${["", "k", "M", "G", "T"][unit]}`;
}
export async function audioInfo(
  context: CommandContext,
  args: readonly string[],
  limits: SoxLimits
): Promise<number> {
  const memory = new AudioMemory(context.memoryBudget);
  let flag: string | undefined;
  let totals = false;
  let verbosity = 2;
  let index = 0;
  for (; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") {
      index++;
      break;
    }
    if (!arg.startsWith("-") || arg === "-") break;
    for (let offset = 1; offset < arg.length; offset++) {
      const option = arg[offset]!;
      if (option === "T") totals = true;
      else if (option === "V") {
        const value = arg.slice(offset + 1).trim();
        if (offset + 1 === arg.length) verbosity++;
        else {
          const digits = value.startsWith("+") || value.startsWith("-") ? value.slice(1) : value;
          if (!digits || [...digits].some((digit) => digit < "0" || digit > "9") ||
              !Number.isSafeInteger(Number(value)) || Number(value) < 0)
            throw new Error(`Verbosity value '${value}' is not a non-negative integer`);
          verbosity = Number(value);
        }
        break;
      }
      else if ("trcsdDbBpea".includes(option)) flag = option;
      else throw new Error(`Unsupported info option -${option}`);
    }
  }
  try {
    const files = args.slice(index);
    if (!files.length || files.length > limits.maxFiles)
      throw new Error("Expected bounded input files");
    if (totals && flag && !["s", "d", "D"].includes(flag)) {
      await writeBytes(context.stderr, new TextEncoder().encode("soxi: ignoring -T; n/a with other given option"), context.signal);
      totals = false;
    }
    let totalBytes = 0,
      totalSamples = 0,
      totalDuration = 0;
    let outputBytes = 0, inputFiles = 0, successfulFiles = 0;
    const command = (context.args[0] === "--i" || context.args[0] === "--info") ? "sox" : "soxi";
    async function reportFailure(file: string, error: unknown): Promise<number> {
      context.signal.throwIfAborted();
      if (verbosity !== 0)
        await writeBytes(context.stderr, new TextEncoder().encode(`${command}: ${file}: ${error instanceof Error ? error.message : String(error)}\n`), context.signal);
      return 1;
    }
    async function output(text: string): Promise<void> {
      const bytes = new TextEncoder().encode(text);
      outputBytes += bytes.length;
      if (outputBytes > limits.maxOutputBytes) throw new Error("Output byte limit exceeded");
      if (bytes.length) await writeBytes(context.stdout, bytes, context.signal);
    }
    async function inspect(file: string): Promise<number> {
      context.signal.throwIfAborted();
      if (++inputFiles > limits.maxFiles) throw new Error("Expected bounded input files");
      let data: Uint8Array;
      try {
        data = await readAudio(context, file, limits.maxInputBytes - totalBytes, memory);
      } catch (error) {
        // Quotas and stdin failures terminate the invocation; ordinary file errors
        // only fail this operand. Shell input-budget failures stay outside this catch.
        if (file === "-" || (error instanceof Error && "code" in error && error.code === "EFBIG")) throw error;
        return reportFailure(file, error);
      }
      totalBytes += data.length;
      context.inputBudget?.check(totalBytes);
      const releaseMetadata = memory.reserve(data.length * 32 + 4096);
      try {
      const playlist = playlistType(file);
      if (playlist) {
        for (const entry of playlistFiles(new TextDecoder("utf-8", { ignoreBOM: true }).decode(data), file, playlist)) {
          const errors = await inspect(entry);
          // SoX stops this playlist on a failed audio callback, while nested
          // playlist failures do not stop its parent. Reading the list succeeded.
          if (errors && !playlistType(entry)) break;
        }
        return 0;
      }
      let audio: ReturnType<typeof parseAudio>;
      try {
        audio = parseAudio(data, { maxAtomDepth: 64 });
        if (!audio.streams[0]) throw new Error("No audio stream");
        const fmt = audio.format === "wav" ? audio.nodes.find((node) => node.type === "fmt ") : undefined;
        if (fmt?.fields?.format === 0xfffe &&
            new DataView(fmt.data.buffer, fmt.data.byteOffset, fmt.data.byteLength).getUint16(18, true) !== audio.streams[0].bitsPerSample)
          throw new Error("WAVE file fmt with padded samples is not supported yet");
      } catch (error) {
        return reportFailure(file, error);
      }
      const s = audio.streams[0]!;
      let samples = s.samples, seconds = s.duration, bitrate = audio.bitrate;
      if (audio.format === "mp3" && file !== "-") {
        const scanned = mp3InfoSamples(audio, context.signal);
        if (scanned !== undefined) {
          samples = scanned;
          seconds = samples / s.sampleRate;
          bitrate = seconds ? data.length * 8 / seconds : 0;
        }
      }
      successfulFiles++;
      let text = "";
      totalSamples += samples;
      totalDuration += seconds;
      const duration = infoDuration(seconds);
      const encoding =
        s.codec === "pcm"
          ? audio.format === "wav" && s.bitsPerSample === 8
            ? "Unsigned Integer PCM"
            : "Signed Integer PCM"
          : ((
              {
                pcm_u8: "Unsigned Integer PCM",
                adpcm_ms: "MS ADPCM",
                adpcm_ima_wav: "IMA ADPCM",
                adpcm_sbpro_4: "CL ADPCM (from 8-bit)",
                adpcm_sbpro_3: "CL ADPCM (from 8-bit)",
                adpcm_sbpro_2: "CL ADPCM (from 8-bit)",
                adpcm_ct: "CL ADPCM (from 16-bit)",
                pcm_float: "Floating Point PCM",
                pcm_mulaw: "u-law",
                pcm_alaw: "A-law",
                mp3: "MPEG audio (layer I, II or III)",
                flac: "FLAC",
                vorbis: "Vorbis",
                opus: "Opus"
              } as Record<string, string>
            )[s.codec] ?? s.codec);
      const bits = s.bitsPerSample ?? 0;
      const precision = s.codec === "pcm_float" ? bits === 64 ? 54 : bits === 32 ? 25 : 0
        : s.codec === "pcm_mulaw" ? 14 : s.codec === "pcm_alaw" ? 13
        : s.codec === "adpcm_ms" ? 14 : ["adpcm_ima_wav", "adpcm_ct"].includes(s.codec) ? 13
        : ["adpcm_sbpro_2", "adpcm_sbpro_3", "adpcm_sbpro_4"].includes(s.codec) ? 8
        : ["vorbis", "opus", "mp3"].includes(s.codec) ? 16 : bits;
      const values: Record<string, string> = {
        t: audio.format,
        r: String(s.sampleRate),
        c: String(s.channels),
        s: String(samples),
        d: duration,
        D: infoSeconds(seconds, 6),
        b: String(bits),
        p: String(precision),
        B: infoMetric(bitrate),
        e: encoding
      };
      if (flag) {
        if (flag === "a") {
          const comments = await audioAnnotations(audio, context.signal);
          text = comments.map(comment => comment + "\n").join("");
        } else if (!totals) text += values[flag] + "\n";
      } else {
        const sampleBits = bits ? `${bits}-bit ` : "";
        const comments = await audioAnnotations(audio, context.signal);
        const format = audio.format === "ogg" ? s.codec
          : audio.format === "aiff" && data[11] === 67 ? "aifc" : audio.format;
        const aliases: Record<string, string[]> = {
          wav: ["wav", "wavpcm", "amb"], aiff: ["aiff", "aif"], aifc: ["aifc", "aiffc"],
          au: ["au", "snd"], mp3: ["mp3", "mp2"], vorbis: ["vorbis", "ogg"]
        };
        const basename = file.slice(file.lastIndexOf("/") + 1);
        const extension = basename.includes(".") ? basename.slice(basename.lastIndexOf(".") + 1).toLowerCase() : "";
        const suffix = (aliases[format] ?? [format]).includes(extension) ? "" : ` (${format})`;
        text += `\nInput File     : '${file}'${suffix}\nChannels       : ${s.channels}\nSample Rate    : ${s.sampleRate}\nPrecision      : ${precision}-bit`;
        if (samples) {
          text += `\nDuration       : ${duration} = ${samples} samples ${s.sampleRate === 44100 ? "=" : "~"} ${Number((seconds * 75).toPrecision(6))} CDDA sectors`;
          if (file !== "-") text += `\nFile Size      : ${infoMetric(data.length)}\nBit Rate       : ${values.B}`;
        }
        text += `\nSample Encoding: ${sampleBits}${encoding}\n`;
        if (comments.length > 1) text += `Comments       : \n${comments.join("\n")}\n`;
        else if (comments.length) text += `Comment        : '${comments[0]}'\n`;
        text += "\n";
      }
      await output(text);
      return 0;
      } finally {
        releaseMetadata();
        memory.free([data]);
      }
    }
    let errors = 0;
    for (const file of files) errors += await inspect(file);
    let text = "";
    if (totals && flag)
      text +=
        (flag === "s"
          ? totalSamples.toFixed(6)
          : flag === "D"
            ? infoSeconds(totalDuration, 6)
            : infoDuration(totalDuration)) + "\n";
    else if (!flag && successfulFiles > 1 && totalDuration > 0)
      text += `Total Duration of ${successfulFiles} files: ${infoDuration(totalDuration)}\n`;
    await output(text);
    return errors;
  } catch (error) {
    context.signal.throwIfAborted();
    if (verbosity !== 0 || (error instanceof Error && "code" in error && error.code === "EPIPE")) throw error;
    return 1;
  } finally {
    memory.release();
  }
}
export function createSoxCommand(options: SoxCommandsOptions = {}): CommandDefinition {
  const limits = audioLimits(options);
  return {
    name: "sox",
    description: "Transform audio in the virtual filesystem",
    async execute(context) {
      let budgetFailed = false;
      const checkBudget = () => {
        context.signal.throwIfAborted();
        try { context.checkBudget?.(); }
        catch (error) { budgetFailed = true; throw error; }
      };
      checkBudget();
      let args = getCommandArguments(context).args;
      const memory = new AudioMemory(context.memoryBudget);
      const processingMemory = new AudioMemory(context.memoryBudget);
      try {
        if (args[0] === "--i" || args[0] === "--info") {
          return { exitCode: await audioInfo(context, args.slice(1), limits) };
        }
        const environment = context.env.SOX_OPTS ?? "";
        // Bound the text before allocating UTF-8 or token buffers.
        if (environment.length > 64 * 1024) throw new Error("SOX_OPTS byte limit exceeded");
        memory.reserve(environment.length * 8);
        memory.reserve(args.reduce((sum, arg) => sum + arg.length * 8 + 64, 0));
        const environmentBytes = new TextEncoder().encode(environment).length;
        if (environmentBytes > 64 * 1024) throw new Error("SOX_OPTS byte limit exceeded");
        if (environmentBytes > limits.maxInputBytes) throw new Error("Input byte limit exceeded");
        if (environmentBytes > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
        if (environmentBytes) context.inputBudget?.check(environmentBytes);
        const environmentArgs = environmentArguments(environment);
        const environmentWork = environmentBytes + environmentArgs.length;
        if (environmentWork > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
        args = [...environmentArgs, ...args];
        let files: { name: string; options: FormatOptions; noGlob?: boolean }[] = [];
        let noGlob = false;
        const commentFiles: string[] = [];
        let noClobber = false;
        let pending: FormatOptions = {};
        let commentBytes = 0;
        let bufferSize: number | undefined;
        let effectsFile: string | undefined;
        let inputBufferSize: number | undefined;
        const processing: ProcessingOptions = {};
        let index = 0;
        for (; index < args.length; index++) {
          const arg = args[index] === "--null" ? "-n" : args[index]!;
          if (effects.has(arg) || [":", "newfile", "restart"].includes(arg)) break;
          if (arg === "--version") {
            const bytes = new TextEncoder().encode("sox: SoX 14.4.2-compatible subset (Safe Bash)\n");
            if (bytes.length > limits.maxOutputBytes) throw new Error("Output byte limit exceeded");
            await writeBytes(context.stdout, bytes, context.signal);
            return { exitCode: 0 };
          }
          if (arg === "--help" || arg === "-h") {
            const bytes = new TextEncoder().encode("Usage: sox [GLOBAL] [FORMAT] INPUT... [FORMAT] OUTPUT [EFFECT ...]\n       sox --help-effect NAME\n       sox --i [-V[level]] [-T] [-t|-r|-c|-s|-d|-D|-b|-B|-p|-e|-a] FILE...\nGLOBAL: --combine concatenate|sequence|mix|mix-power|merge|multiply\n        -m mix, -M merge, -T multiply, --norm[=DB], -G, -D, -R\n        -S, --show-progress reports input details and completion\nINPUT:  -v FACTOR adjusts the next input volume\n        --ignore-length reads WAV audio through EOF\nFORMAT: -t|--type TYPE -r|--rate RATE -c|--channels CHANNELS\n        -b|--bits BITS -e|--encoding ENCODING -L|-B|-x\n        Types: wav raw aiff au flac mp3 ogg. -n is the null device.\nEffects:\n  sinc FREQUENCY (high-pass) | -FREQUENCY (low-pass)\n  trim pad delay echo echos norm gain vol rate speed downsample upsample channels remix oops fade reverse swap repeat\n  allpass band bandreject bandpass bass biquad deemph equalizer fir hilbert highpass lowpass riaa treble tempo pitch silence vad reverb compand\n  mcompand contrast tremolo dcshift chorus flanger earwax overdrive phaser stat stats synth\n  noiseprof [FILE]\n  spectrogram [-r] [-A] [-l] [-s] [-Z MAX_DBFS] [-x WIDTH] [-y HEIGHT] [-S START] [-o PNG] (mono only)\n  stretch (factor 1 only)\n  bend START,CENTS,END ...\n  loudness [GAIN [REFERENCE [FILTER_SIZE]]]\nChains: EFFECT ... : EFFECT ... ; : newfile : restart splits output\n");
            if (bytes.length > limits.maxOutputBytes) throw new Error("Output byte limit exceeded");
            await writeBytes(context.stdout, bytes, context.signal);
            return { exitCode: 0 };
          }
          if (arg === "--clobber" || arg === "--no-clobber") {
            noClobber = arg === "--no-clobber";
            continue;
          }
          if (arg === "--no-glob") {
            noGlob = true;
            continue;
          }
          if (arg === "-V1") {
            processing.warnings = false;
            continue;
          }
          // Thread hints preserve the same bounded processing without starting workers.
          if (arg === "--single-threaded" || arg === "--multi-threaded") continue;
          if (
            ["-m", "-M", "-T"].includes(arg) ||
            arg === "--combine" ||
            arg.startsWith("--combine=")
          ) {
            const mode =
              arg === "-m"
                ? "mix"
                : arg === "-M"
                  ? "merge"
                  : arg === "-T"
                    ? "multiply"
                    : arg.startsWith("--combine=")
                      ? arg.slice("--combine=".length)
                      : args[++index];
            if (
              !mode ||
              !["concatenate", "sequence", "mix", "mix-power", "merge", "multiply"].includes(mode)
            )
              throw new Error("Invalid combine method");
            processing.combine = mode as CombineMode;
            continue;
          }
          if (arg === "--ignore-length") {
            pending.ignoreLength = true;
            continue;
          }
          if (arg === "-v" || arg === "--volume" || arg.startsWith("--volume=")) {
            pending.volume = numeric(
              arg.startsWith("--volume=") ? arg.slice("--volume=".length) : args[++index],
              "volume"
            );
            continue;
          }
          if (arg === "-S" || arg === "--show-progress") {
            processing.progress = true;
            continue;
          }
          if (arg === "-G" || arg === "--guard") {
            processing.guard = true;
            continue;
          }
          if (arg === "-q" || arg === "--no-show-progress") {
            processing.progress = false;
            continue;
          }
          if (arg === "-D" || arg === "--no-dither") continue; // PCM encoding is deterministic, without automatic dither.
          if (arg === "-R") { processing.repeatable = true; continue; }
          if (arg === "--norm" || arg.startsWith("--norm=")) {
            processing.norm =
              arg === "--norm" ? 0 : numeric(arg.slice("--norm=".length), "normalization level");
            if (!Number.isFinite(10 ** (processing.norm / 20)))
              throw new Error("Normalization level is out of range");
            continue;
          }
          const separator = arg.startsWith("--") ? arg.indexOf("=") : -1;
          const option = separator < 0 ? arg : arg.slice(0, separator);
          if (pending.endian !== undefined && ["-x", "-B", "-L", "--endian"].includes(option))
            throw new Error("only one endian option per file is allowed");
          if (option === "--help-effect" || option === "--help-format") {
            const name = separator < 0 ? args[index + 1] : arg.slice(separator + 1);
            const effect = option === "--help-effect";
            const names = effect ? [...effects.keys()] : [...formatNames];
            if (name && name !== "all" && !names.includes(effect ? name : name.toLowerCase())) {
              const bytes = new TextEncoder().encode(
                `Cannot find ${effect ? "an effect" : "a format"} called \`${name}'.\n` +
                `${effect ? "EFFECTS" : "AUDIO FILE FORMATS"}: ${names.sort().join(" ")}\n`
              );
              if (bytes.length > limits.maxOutputBytes) throw new Error("Output byte limit exceeded");
              await writeBytes(context.stdout, bytes, context.signal);
              return { exitCode: 1 };
            }
          }
          if (option === "--help-effect") {
            const name = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (!name) throw new Error("Missing --help-effect name");
            const usage = name === "all" ? [...effects.values()].sort().join("\n") : effects.get(name);
            if (usage === undefined) throw new Error(`Unknown effect ${name}`);
            const bytes = new TextEncoder().encode(usage + "\n");
            if (bytes.length > limits.maxOutputBytes) throw new Error("Output byte limit exceeded");
            await writeBytes(context.stdout, bytes, context.signal);
            return { exitCode: 0 };
          }
          if (option === "--help-format") {
            const name = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (!name) throw new Error("Missing --help-format name");
            const help = name === "all"
              ? [...new Set(formatHelp.values())].sort().join("\n")
              : formatHelp.get(name.toLowerCase());
            if (!help) throw new Error(`Format help is unavailable for ${name}`);
            const bytes = new TextEncoder().encode(help);
            if (bytes.length > limits.maxOutputBytes) throw new Error("Output byte limit exceeded");
            await writeBytes(context.stdout, bytes, context.signal);
            return { exitCode: 0 };
          }
          if (option === "--temp") {
            const directory = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (!directory) throw new Error("Missing --temp directory");
            // Processing is bounded in memory; this hint never opens host or spill storage.
            continue;
          }
          if (option === "--replay-gain") {
            const mode = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (mode !== "off" && mode !== "track" && mode !== "album")
              throw new Error("--replay-gain supports only off, track or album");
            processing.replayGain = mode;
            continue;
          }
          if (option === "--comment" || option === "--add-comment") {
            const value = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (value === undefined) throw new Error(`Missing ${option}`);
            // Count UTF-8 without allocating an encoded copy of discarded WAV metadata.
            for (const character of value) {
              context.signal.throwIfAborted();
              const point = character.codePointAt(0)!;
              commentBytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
              if (environmentBytes + commentBytes > limits.maxInputBytes) throw new Error("Input byte limit exceeded");
              if (environmentWork + commentBytes > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
            }
            context.inputBudget?.check(environmentBytes + commentBytes);
            pending.comment = value;
            continue;
          }
          if (option === "--comment-file") {
            const file = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (!file) throw new Error("Missing --comment-file filename");
            if (commentFiles.length >= limits.maxFiles) throw new Error("Input file limit exceeded");
            commentFiles.push(file);
            pending.comment = "";
            continue;
          }
          if (option === "--effects-file") {
            effectsFile = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (!effectsFile) throw new Error("Missing --effects-file filename");
            continue;
          }
          if (option === "--plot") {
            const value = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (value === undefined) throw new Error("Missing --plot mode");
            if (value !== "off" && value !== "gnuplot") throw new Error(`Unsupported plot mode: ${value}`);
            processing.plot = value;
            continue;
          }
          if (option === "--buffer" || option === "--input-buffer") {
            const value = separator < 0 ? args[++index] : arg.slice(separator + 1);
            const size = Number(value);
            if (!Number.isSafeInteger(size) || size <= 16)
              throw new Error(`Buffer size '${value}' must be an integer > 16`);
            if (option === "--buffer") bufferSize = size;
            else inputBufferSize = size;
            continue;
          }
          if (option === "--endian") {
            const value = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (value === undefined) throw new Error("Missing --endian");
            if (value === "little") pending.endian = "le";
            else if (value === "big") pending.endian = "be";
            else if (value === "swap")
              pending.endian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1 ? "be" : "le";
            else throw new Error(`Unsupported endian: ${value}`);
            continue;
          }
          // Shortest unique prefixes in SoX 14.4.2's complete long-option table;
          // buffer, combine/comment/compression/clobber, endian/effects-file,
          // replay-gain/reverse-*, and temp keep shorter spellings ambiguous.
          const formatOption = ([
            ["--rate", "--ra", "-r"], ["--channels", "--ch", "-c"],
            ["--bits", "--bi", "-b"], ["--encoding", "--enc", "-e"],
            ["--type", "--ty", "-t"]
          ] as const).find(([name, prefix]) => name.startsWith(option) && option.startsWith(prefix))?.[2] ?? arg;
          if (["-r", "-c", "-b", "-e", "-t"].includes(formatOption)) {
            const value = separator < 0 ? args[++index] : arg.slice(separator + 1);
            if (value === undefined) throw new Error(`Missing ${arg}`);
            if (formatOption === "-e")
              pending.encoding =
                (
                  {
                    signed: "signed-integer",
                    unsigned: "unsigned-integer",
                    float: "floating-point"
                  } as Record<string, string>
                )[value] ?? value;
            else if (formatOption === "-t") {
              const type = value.toLowerCase();
              if (!formatNames.includes(type)) throw new Error("Unsupported audio format");
              pending.type = type;
            } else {
              const number = numeric(value, arg);
              if (!Number.isInteger(number) || number < 1) throw new Error(`Invalid ${arg}`);
              if (formatOption === "-r") pending.rate = number;
              else if (formatOption === "-c") {
                if (number > 64) throw new Error("Channel limit exceeded");
                pending.channels = number;
              } else pending.bits = number;
            }
          } else if (arg.startsWith("-") && arg !== "-" && arg !== "-n") {
            for (const flag of arg.slice(1)) {
              if (flag === "X") pending.reverseBits = true;
              else if (flag === "N") pending.reverseNibbles = true;
              else if (flag === "x" || flag === "B" || flag === "L") {
                if (pending.endian !== undefined)
                  throw new Error("only one endian option per file is allowed");
                // Typed arrays use native byte order; -x selects its opposite.
                pending.endian = flag === "x"
                  ? new Uint8Array(Uint16Array.of(1).buffer)[0] === 1 ? "be" : "le"
                  : flag === "B" ? "be" : "le";
              } else throw new Error(`Unknown option ${arg}`);
            }
          } else {
            files.push({ name: arg, options: pending, noGlob });
            pending = {};
            noGlob = false;
          }
        }
        if (Object.keys(pending).length || noGlob) throw new Error("Format options require a file");
        if (files.length < 2 || files.length > limits.maxFiles + 1)
          throw new Error("Expected input and output files");
        const output = files.pop()!;
        let globBytes = 0, globWork = 0;
        const expanded: typeof files = [];
        for (const file of files) {
          const remaining = limits.maxFiles - expanded.length - commentFiles.length - Number(effectsFile !== undefined);
          if (remaining < 1) throw new Error("Input file limit exceeded");
          const result = file.noGlob ? { names: [file.name], bytes: 0, work: 0 } : await inputGlob(file.name, context, {
            ...limits, maxFiles: remaining,
            maxInputBytes: limits.maxInputBytes - environmentBytes - commentBytes - globBytes,
            maxWorkSamples: limits.maxWorkSamples - environmentWork - commentBytes - globWork
          }, memory);
          globBytes += result.bytes;
          globWork += result.work;
          if (result.bytes) context.inputBudget?.check(environmentBytes + commentBytes + globBytes);
          for (const name of result.names) expanded.push({ ...file, name, options: { ...file.options } });
        }
        files = expanded;
        for (const file of [...files, output]) resolveFileFormat(file.options, file.name);
        if (!output.options.type && output.name !== "-" && output.name !== "-n")
          throw new Error("Unknown output format; specify -t TYPE");
        if (output.options.volume !== undefined) throw new Error("Volume is an input-only option");
        if (files.some((file) => file.options.comment !== undefined))
          throw new Error("Comment is an output-only option");
        if (output.options.comment !== undefined && output.options.type !== "wav")
          throw new Error("Comments are supported only for WAV output");
        let effectArgs = args.slice(index);
        let total = environmentBytes + commentBytes + globBytes;
        let effectWork = environmentWork + commentBytes + globWork;
        let inputFiles = files.length + commentFiles.length + Number(effectsFile !== undefined);
        if (inputFiles > limits.maxFiles) throw new Error("Input file limit exceeded");
        for (const file of commentFiles) {
          const path = file.startsWith("/") ? file : context.cwd + "/" + file;
          const data = await readAudio(context, path, Math.min(limits.maxInputBytes - total, limits.maxWorkSamples - effectWork), memory);
          total += data.length;
          effectWork += data.length;
          context.inputBudget?.check(total);
          // WAV omits comments, so no decoded text or retained metadata is needed.
          memory.free([data]);
          context.signal.throwIfAborted();
        }
        if (effectsFile !== undefined) {
          const path = effectsFile.startsWith("/") ? effectsFile : context.cwd + "/" + effectsFile;
          const data = await readAudio(context, path, Math.min(64 * 1024, limits.maxInputBytes - total), memory);
          memory.reserve(data.length * 8);
          total += data.length;
          context.inputBudget?.check(total);
          // Admit text scanning before decoding/tokenizing, then charge all expanded
          // tokens (including chain separators) before reading or processing audio.
          if (total > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
          effectArgs = effectFileArguments(new TextDecoder().decode(data));
          memory.free([data]);
          effectWork = total - globBytes + globWork + environmentArgs.length + effectArgs.length;
          if (effectWork > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
          context.signal.throwIfAborted();
        }
        const multiple = effectArgs.includes("newfile");
        if (multiple && output.name === "-")
          throw new Error("Multiple output files require a filename");
        // Validate filename substitutions before rendering or writing any output.
        if (multiple) outputFilename(output.name, 1);
        async function checkDestination(name: string): Promise<void> {
          if (!noClobber || name === "-" || name === "-n") return;
          const path = name.startsWith("/") ? name : context.cwd + "/" + name;
          try {
            await statFusePath(context.fs, path, { signal: context.signal });
          } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
            throw error;
          }
          throw new Error(`Output file '${name}' already exists`);
        }
        await checkDestination(multiple ? outputFilename(output.name, 1) : output.name);
        // Buffer hints do not change whole-file processing or its audio budgets.
        if ((inputBufferSize ?? bufferSize ?? 0) > limits.maxInputBytes)
          throw new Error("Input buffer byte limit exceeded");
        if ((bufferSize ?? 0) > limits.maxOutputBytes)
          throw new Error("Output buffer byte limit exceeded");
        const inputs: Uint8Array[] = [];
        const inputOptions: (FormatOptions & { name: string })[] = [];
        const activePlaylists = new Set<string>();
        async function readInput(input: (typeof files)[number]): Promise<void> {
          context.signal.throwIfAborted();
          const playlist = playlistType(input.name);
          if (playlist) {
            if (input.name.includes("://")) throw new Error("Playlists require local virtual files");
            const path = normalizePath(input.name, context.cwd);
            if (activePlaylists.has(path)) throw new Error("Recursive playlist");
            if (activePlaylists.size >= 64) throw new Error("Playlist nesting limit exceeded");
            const data = await readAudio(context, path, Math.min(
              64 * 1024, limits.maxInputBytes - total, limits.maxWorkSamples - effectWork
            ), memory);
            const releasePlaylist = memory.reserve(data.length * 8);
            total += data.length;
            effectWork += data.length;
            context.inputBudget?.check(total);
            context.signal.throwIfAborted();
            activePlaylists.add(path);
            for (const name of playlistFiles(new TextDecoder("utf-8", { ignoreBOM: true }).decode(data), path, playlist)) {
              if (++inputFiles > limits.maxFiles) throw new Error("Input file limit exceeded");
              if (++effectWork > limits.maxWorkSamples) throw new Error("Audio work limit exceeded");
              if (name.includes("://")) throw new Error("Playlists require local virtual files");
              await readInput({ ...input, name });
            }
            activePlaylists.delete(path);
            releasePlaylist();
            memory.free([data]);
            return;
          }
          const data = await readAudio(context, input.name, limits.maxInputBytes - total, memory);
          total += data.length;
          context.inputBudget?.check(total);
          const options = { ...input.options, name: input.name };
          resolveFileFormat(options, input.name);
          inputs.push(data);
          inputOptions.push(options);
        }
        for (const input of files) {
          if (input.name === "-n") {
            if (files.length !== 1) throw new Error("Null input must stand alone");
            continue;
          }
          await readInput(input);
        }
        if (inputs.length === 0 && files[0]?.name !== "-n") throw new Error("Empty playlist");
        for (let position = 0; position < effectArgs.length; position++) {
          const effect = effectArgs[position];
          if (effect !== "noisered" && effect !== "fir") continue;
          if (effect === "fir") {
            let end = position + 1;
            while (end < effectArgs.length && !effects.has(effectArgs[end]!) &&
              ![":", "newfile", "restart"].includes(effectArgs[end]!)) end++;
            if (end - position !== 2) continue;
            if (effectArgs[position + 1] === "-") throw new Error("fir stdin coefficients are unsupported");
          }
          const next = effectArgs[position + 1];
          const name = next && !effects.has(next) && ![":", "newfile", "restart"].includes(next)
            ? effectArgs[++position]! : "-";
          if (name === "-" && files.some((file) => file.name === "-"))
            throw new Error("stdin already in use by audio input");
          const sources = effect === "fir" ? processing.firFiles ??= new Map() : processing.noiseProfiles ??= new Map();
          if (sources.has(name)) continue;
          if (++inputFiles > limits.maxFiles) throw new Error("Input file limit exceeded");
          const data = await readAudio(context, name, limits.maxInputBytes - total, memory);
          total += data.length;
          context.inputBudget?.check(total);
          // Keep the original bytes; processing charges parsing before decoding.
          sources.set(name, data);
        }
        if (output.name === "-n") output.options.type = "null";
        const nullOptions = files[0]?.name === "-n" ? files[0].options : {};
        const { processAudioCooperatively } = await import("./process.js");
        checkBudget();
        const result = await processAudioCooperatively(
          inputs,
          effectArgs,
          { ...nullOptions, ...output.options },
          { ...limits, maxWorkSamples: limits.maxWorkSamples - effectWork },
          inputOptions,
          { ...processing, signal: context.signal, checkBudget, memory: processingMemory,
            noClobber: noClobber && output.name !== "-" && output.name !== "-n" }
        );
        inputs.length = 0;
        processing.noiseProfiles?.clear();
        processing.firFiles?.clear();
        memory.release();
        if (result.stdout !== undefined) {
          checkBudget();
          await writeBytes(context.stdout, result.stdout, context.signal);
          return { exitCode: result.exitCode };
        }
        if (output.name === "-" && result.profiles.some((profile) => profile.name === "-"))
          throw new Error("stdout already in use by audio output");
        checkBudget();
        for (const profile of result.profiles) {
          checkBudget();
          if (profile.name === "-") await writeBytes(context.stdout, profile.bytes, context.signal);
          else {
            const path = profile.name.startsWith("/") ? profile.name : context.cwd + "/" + profile.name;
            await writeFileOutput(context, profile.bytes, (data) =>
              writeFuseFile(context.fs, path, data, { signal: context.signal })
            );
          }
        }
        for (const [index, bytes] of result.outputs.entries()) {
          checkBudget();
          const name = multiple ? outputFilename(output.name, index + 1) : output.name;
          const clipped = result.outputClips[index]!;
          if (clipped && processing.warnings !== false) {
            processingMemory.reserve(512 + name.length * 2);
            result.stderr += `sox WARN sox: \`${name}' output clipped ${clipped} samples; decrease volume?\n`;
          }
          if (output.name === "-") await writeBytes(context.stdout, bytes, context.signal);
          else if (output.name !== "-n") {
            await checkDestination(name);
            checkBudget();
            const path = name.startsWith("/") ? name : context.cwd + "/" + name;
            await writeFileOutput(context, bytes, (data) =>
              writeFuseFile(context.fs, path, data, { signal: context.signal })
            );
          }
        }
        if (result.exitCode === 2) result.stderr += `sox: Output file '${output.name}' already exists\n`;
        if (result.stderr) await writeBytes(context.stderr, new TextEncoder().encode(result.stderr), context.signal);
        return { exitCode: result.exitCode };
      } catch (error) {
        if (budgetFailed) throw error;
        context.signal.throwIfAborted();
        if (error instanceof Error && "code" in error && error.code === "EPIPE") throw error;
        await writeBytes(
          context.stderr,
          new TextEncoder().encode(error instanceof AggregateError
            ? error.errors.map(message => `sox FAIL sox: ${message}\n`).join("")
            : `sox: ${error instanceof Error ? error.message : String(error)}\n`),
          context.signal
        );
        return { exitCode: 1 };
      } finally {
        processingMemory.release();
        memory.release();
      }
    }
  };
}
export function createSoxCommands(options: SoxCommandsOptions = {}): readonly CommandDefinition[] {
  return [createSoxCommand(options)];
}
export function soxCommands(options: SoxCommandsOptions = {}): VirtualShellPlugin {
  const command = createSoxCommand(options);
  return {
    name: "sox-commands",
    setup(host) {
      host.commands.register(command, { replace: options.replace ?? false });
    }
  };
}
