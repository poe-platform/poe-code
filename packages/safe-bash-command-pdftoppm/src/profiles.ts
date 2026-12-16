import { createIccColorTransform, createIccOutputTransform, type PdfColorProfiles } from "@poe-code/pdf-ast";
import type { PdftoppmPlan } from "./parse.js";
import type { PdftoppmCliResult } from "./index.js";

export function prepareProfiles(plan: PdftoppmPlan, files: ReadonlyMap<string, Uint8Array>, cairo: boolean): PdfColorProfiles | PdftoppmCliResult | undefined {
  if (Object.keys(plan.profiles).length === 0) return;
  const profiles: { -readonly [Key in keyof PdfColorProfiles]: PdfColorProfiles[Key] } = {};
  for (const key of ["display", "gray", "rgb", "cmyk"] as const) {
    const path = plan.profiles[key];
    if (path === undefined) continue;
    const bytes = files.get(path);
    const space = bytes && bytes.length >= 20 ? new TextDecoder().decode(bytes.subarray(16, 20)) : "";
    const expected = key === "gray" ? "GRAY" : key === "cmyk" ? "CMYK" : "RGB ";
    if (!bytes || space !== expected || !(key === "display" ? createIccOutputTransform(bytes) : createIccColorTransform(bytes))) {
      return { exitCode: cairo ? 4 : 99, stdout: "", stderr: plan.quiet ? "" : `Could not ${bytes ? "use" : "open"} ICC profile '${path}'\n` };
    }
    profiles[key] = bytes;
  }
  return profiles;
}
