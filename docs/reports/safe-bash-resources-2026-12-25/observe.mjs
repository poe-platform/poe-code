const memories = new Set();
const observed = new WeakSet();
function remember(memory) {
  if (!observed.has(memory)) { observed.add(memory); memories.add(new WeakRef(memory)); }
}
const compiledBytes = [];
const nativeMemory = WebAssembly.Memory;
WebAssembly.Memory = new Proxy(nativeMemory, {
  construct(target, args) {
    const memory = Reflect.construct(target, args);
    remember(memory);
    return memory;
  },
});
const observeInstance = value => {
  const instance = value instanceof WebAssembly.Instance ? value : value?.instance;
  if (instance) for (const value of Object.values(instance.exports)) {
    if (value instanceof nativeMemory) remember(value);
  }
  return value;
};
for (const name of ['instantiate', 'instantiateStreaming']) {
  const original = WebAssembly[name];
  WebAssembly[name] = async function(...args) {
    if (args[0]?.byteLength) compiledBytes.push(args[0].byteLength);
    return observeInstance(await original.apply(this, args));
  };
}
const originalInstance = WebAssembly.Instance;
WebAssembly.Instance = new Proxy(originalInstance, {
  construct(target, args) { return observeInstance(Reflect.construct(target, args)); },
});
export function mark(phase, details = {}) {
  console.log('@audit ' + JSON.stringify({phase, monoNs: String(process.hrtime.bigint()),
    cpu: process.cpuUsage(), memory: process.memoryUsage(),
    observedMainThreadWasmBytes: [...memories].flatMap(ref => { const memory = ref.deref(); if (!memory) { memories.delete(ref); return []; } return [memory.buffer.byteLength]; }),
    compiledInputBytes: compiledBytes, ...details}));
}
