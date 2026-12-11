import { recordedNative } from "../../../helpers/recorded-native.js";

export function runNative(script: string, input?: string) {
  const args = ["--noprofile", "--norc", "-c", '"$BASH" --noprofile --norc -c "$1" shell < <(/bin/cat 2>/dev/null); status=$?; producer=$!; kill "$producer" 2>/dev/null || :; wait "$producer" 2>/dev/null || :; exit "$status"', "oracle", script];
  return { ...recordedNative(import.meta.url, 0, "/bin/bash", args, { env: { PATH: "/__safe_bash_oracle_no_path__", LC_ALL: "C" }, ...(input === undefined ? {} : { input }) }), executable: "/bin/bash" };
}
