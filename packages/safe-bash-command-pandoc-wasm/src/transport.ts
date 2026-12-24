/** A bounded shared window also works where MessagePort has no synchronous receive. */
export async function sendReply(control: Int32Array<SharedArrayBuffer>, payload: Uint8Array<SharedArrayBuffer>, value: unknown,
  error?: { message: string; code?: string }): Promise<void> {
  const binary = error === undefined && value instanceof Uint8Array;
  const bytes = binary ? value : new TextEncoder().encode(JSON.stringify(error === undefined ? { value } : { error }, (_key, item) => typeof item === 'bigint' ? { bigint: item.toString() } : item));
  const status = error === undefined ? binary ? 3 : 1 : 2;
  let offset = 0;
  do {
    if (Atomics.load(control, 1)) return;
    const length = Math.min(bytes.length - offset, payload.length);
    payload.set(bytes.subarray(offset, offset + length));
    Atomics.store(control, 2, bytes.length);
    Atomics.store(control, 3, length);
    Atomics.store(control, 0, status);
    Atomics.notify(control, 0);
    while (Atomics.load(control, 0) === status && !Atomics.load(control, 1)) {
      await Atomics.waitAsync(control, 0, status).value;
    }
    offset += length;
  } while (offset < bytes.length);
}

export function receiveReply(control: Int32Array<SharedArrayBuffer>, payload: Uint8Array<SharedArrayBuffer>): { value?: any; error?: { message: string; code?: string } } {
  let bytes: Uint8Array | undefined, offset = 0, status = 0;
  do {
    while (Atomics.load(control, 0) === 0 && !Atomics.load(control, 1)) Atomics.wait(control, 0, 0);
    if (Atomics.load(control, 1)) throw new Error('Pandoc execution cancelled');
    status = Atomics.load(control, 0);
    const total = Atomics.load(control, 2), length = Atomics.load(control, 3);
    if (total < 0 || length < 0 || length > payload.length || offset + length > total || (bytes && bytes.length !== total)) {
      throw new Error('Invalid Pandoc filesystem reply');
    }
    bytes ??= new Uint8Array(total);
    bytes.set(payload.subarray(0, length), offset);
    offset += length;
    Atomics.store(control, 0, 0);
    Atomics.notify(control, 0);
  } while (offset < bytes.length);
  return status === 3 ? { value: bytes } : JSON.parse(new TextDecoder().decode(bytes), (_key, item) => item && typeof item === 'object' && 'bigint' in item ? BigInt(item.bigint) : item);
}
