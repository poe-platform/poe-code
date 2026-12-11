import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

interface NativeRow {
  name: string;
  mode: "bash" | "sh";
  cwd: string;
  source: string;
  result: { stdoutHex: string; stderrHex: string; status: number };
}

interface NativeProfile {
  name: "GNU-5.3" | "historical-3.2";
  executableHash: string;
  observations: NativeRow[];
}

const reference = JSON.parse(readFileSync(new URL("../../shell/invocation-discovery-fixes-native.json", import.meta.url), "utf8")) as { profiles: NativeProfile[] };

export function discoveryProfile(name: NativeProfile["name"]): NativeProfile {
  const profile = reference.profiles.find(candidate => candidate.name === name);
  assert.ok(profile);
  return structuredClone(profile);
}
