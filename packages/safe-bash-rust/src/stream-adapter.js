export const adapterBytes = Uint8Array.of(
    0,97,115,109,1,0,0,0,1,16,2,96,3,127,127,127,1,127,96,4,127,127,127,127,1,127,
    2,19,2,0,4,114,101,97,100,0,0,0,6,114,101,115,117,109,101,0,1,
    3,2,1,0,7,8,1,4,110,101,120,116,0,2,10,20,1,18,0,32,0,32,1,32,2,16,0,32,0,32,1,32,2,16,1,11,
  );

export function createSuspendingCallback(module, read, resume) {
  let serial = 0;
  const live = new Set();
  const enter = async (a, b, c) => {
    do { serial = (serial + 1) >>> 0; } while (live.has(serial));
    const id = serial;
    live.add(id);
    try { await read(a, b, c, id); return id; }
    catch (error) { live.delete(id); throw error; }
  };
  const leave = (id, a, b, c) => { live.delete(id >>> 0); return resume(a, b, c, id >>> 0); };
  return new WebAssembly.Instance(module, { "": { read: new WebAssembly.Suspending(enter), resume: leave } }).exports.next;
}
