export function createDeviceYield(): (length: number, signal?: AbortSignal) => Promise<void> {
  let bytes = 0;
  let pulls = 0;
  return async (length, signal) => {
    bytes += length;
    if (++pulls >= 64 || bytes >= 65536) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      signal?.throwIfAborted();
      bytes = 0;
      pulls = 0;
    }
  };
}

