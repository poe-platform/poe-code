import { parseFilterExpression } from "./filter-expression.js";

export function createAudioSideDataSelection(argument: string, sampleRate: number) {
  let mode = 0;
  let type = -1;
  let enable: string | undefined;
  let named = false;
  const variables = { n: 0, t: 0, pos: NaN, w: 0, h: 0 };
  const parts = argument ? argument.split(":") : [];
  if (argument.endsWith(":")) parts.pop();
  for (const [index, option] of parts.entries()) {
    const separator = option.indexOf("=");
    const key = separator < 0 && !named ? ["mode", "type"][index] : option.slice(0, separator);
    const value = option.slice(separator + 1).trim();
    named ||= separator >= 0;
    if (key === "enable") {
      enable = value;
      parseFilterExpression(enable, "asidedata enable", variables, undefined, new Float64Array(10), []);
    } else if (key === "mode" || key === "type") {
      const constants: Record<string, number> = key === "mode" ? { select: 0, delete: 1 } : {
        PANSCAN: 0, A53_CC: 1, STEREO3D: 2, MATRIXENCODING: 3, DOWNMIX_INFO: 4,
        REPLAYGAIN: 5, DISPLAYMATRIX: 6, AFD: 7, MOTION_VECTORS: 8, SKIP_SAMPLES: 9,
        AUDIO_SERVICE_TYPE: 10, MASTERING_DISPLAY_METADATA: 11, GOP_TIMECODE: 12,
        SPHERICAL: 13, CONTENT_LIGHT_LEVEL: 14, ICC_PROFILE: 15, S12M_TIMECOD: 16,
        DYNAMIC_HDR_PLUS: 17, REGIONS_OF_INTEREST: 18, SEI_UNREGISTERED: 20,
        DETECTION_BOUNDING_BOXES: 22
      };
      const min = key === "mode" ? 0 : -1;
      const max = key === "mode" ? 1 : 2147483647;
      const parsed = parseFilterExpression(value, "asidedata", { ...constants, min, max, default: min });
      if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new RangeError(`asidedata: invalid ${key}`);
      const nearest = Math.round(parsed);
      const rounded = Math.abs(parsed - nearest) === 0.5 && nearest % 2 !== 0 ? nearest - 1 : nearest;
      if (key === "mode") mode = rounded;
      else type = rounded;
    } else throw new Error(`asidedata: unsupported option ${key}`);
  }
  if (mode === 0 && type === -1) throw new Error("asidedata: Side data type must be set");
  // The maintained audio decoders expose PCM and dictionary tags, not AVFrame side
  // data. Deletion preserves both; selection drops every enabled frame.
  if (mode === 1) return undefined;
  const registers = new Float64Array(10);
  const randomStates: BigUint64Array[] = [];
  return (frame?: { pts: number; pos?: number | undefined }) => {
    if (!frame || enable === undefined) return false;
    variables.t = frame.pts / sampleRate;
    variables.pos = frame.pos !== undefined && frame.pos >= 0 ? frame.pos : NaN;
    // Generic timelines evaluate on consumption and before filter_frame.
    parseFilterExpression(enable, "asidedata enable", variables, undefined, registers, randomStates);
    const enabled = Math.abs(parseFilterExpression(enable, "asidedata enable", variables, undefined, registers, randomStates)) >= 0.5;
    variables.n++;
    return !enabled;
  };
}
