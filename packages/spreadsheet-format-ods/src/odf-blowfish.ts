import { RustBlowfishCfb } from "safe-bash-checksum-engine/blowfish";

/** ODF CFB8/CFB64 with owned output, key cleanup and cooperative cancellation.
 * Work and input sizes must be admitted by the package reader/writer first. */
export async function transformOdfBlowfish(key: Uint8Array, iv: Uint8Array, input: Uint8Array,
  signal: AbortSignal, direction: "encrypt" | "decrypt", feedbackBytes: 1 | 8 = 1): Promise<Uint8Array> {
  signal.throwIfAborted();
  const cipher = new RustBlowfishCfb(key, iv, feedbackBytes, direction === "decrypt");
  let output: Uint8Array | undefined;
  try {
    output = new Uint8Array(input);
    for (let at = 0; at < output.length; at += 4096) {
      signal.throwIfAborted();
      cipher.transform(output.subarray(at, at + 4096));
      if (at + 4096 <= output.length) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    signal.throwIfAborted();
    return output;
  } catch (error) { output?.fill(0); throw error; }
  finally { cipher.destroy(); }
}
