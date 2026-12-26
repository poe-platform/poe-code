(() => {
  const native = globalThis.__native;
  delete globalThis.__native;
  const host = (op, args) => native(op, JSON.stringify(args));
  const cryptoSource = globalThis.__cryptoSource;
  delete globalThis.__cryptoSource;
  globalThis.__services = {};
  globalThis.__serviceBound = (bytes, resource) => {
    const result = JSON.parse(host("cryptoBound", [bytes, resource]));
    if (result.error) throw new RangeError(result.error.message);
  };
  globalThis.__localeData = (locale) => JSON.parse(host("localeData", [locale])).value;
  globalThis.__brotli = (mode, bytes, options) => {
    const result = JSON.parse(host("brotli", [mode, Array.from(bytes), options]));
    if (result.error) throw new Error(result.error.message);
    return Uint8Array.from(result.value);
  };
  globalThis.__hashUpdate = (id, buffer, length) => {
    const result = JSON.parse(
      host("hashUpdate", [id, Array.from(new Uint8Array(buffer, 0, length))])
    );
    if (result.error) throw new Error(result.error.message);
  };
  globalThis.__host = (op, payload, binary, length) => {
    const args = JSON.parse(payload);
    if (op === "cryptoSource") return JSON.stringify({ value: cryptoSource });
    if (op === "source") {
      if (globalThis.__modules.format(args[0]) === "module")
        return JSON.stringify({
          error: { code: "ERR_REQUIRE_ESM", message: "require() of ES Module is not supported" }
        });
      if (args[0].endsWith(".node"))
        return JSON.stringify({
          error: { code: "ERR_DLOPEN_FAILED", message: "Native modules are not supported" }
        });
    }
    if (op === "path")
      return JSON.stringify({
        value: globalThis.__node.posixPath[args[0]](
          ...args.slice(1).map((value) => (value === null ? undefined : value))
        )
      });
    if (op === "resolve") return JSON.stringify({ value: globalThis.__node.resolvePath(...args) });
    if (op === "dirname") return JSON.stringify({ value: globalThis.__node.dirname(...args) });
    if (op === "moduleResolve")
      return JSON.stringify({ value: globalThis.__modules.resolve(args[1], args[0], "require") });
    if (op === "read" || op === "decode") return native(op, payload, binary);
    if (op === "fileWrite") {
      const size = args[1],
        chunks = [];
      for (let offset = 0; offset < size; offset += 65536) {
        const chunk = new Uint8Array(binary(offset));
        for (let i = 0; i < chunk.length; i++) chunks[offset + i] = chunk[i];
      }
      args[1] = chunks;
    } else if (binary !== undefined) args.push(Array.from(new Uint8Array(binary, 0, length)));
    const result = host(op, args);
    if (op === "encode") {
      const value = JSON.parse(result);
      if (!value.error) return new Uint8Array(value.value).buffer;
    }
    return result;
  };
  globalThis.__hrtime = () => JSON.parse(host("time", [])).value;
  globalThis.__bufferEquals = (a, b) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  const tasks = new Map(),
    ticks = [];
  let id = 0,
    time = 0;
  globalThis.__schedule = (callback, delay, immediate, ref, existing) => {
    const key = existing || ++id;
    tasks.set(key, {
      callback,
      deadline: time + (immediate ? 0 : Math.max(1, Math.trunc(delay) || 1)),
      ref
    });
    return key;
  };
  globalThis.__cancelTimer = (id) => tasks.delete(id);
  globalThis.__timerRef = (id, ref) => {
    const task = tasks.get(id);
    if (task) task.ref = ref;
  };
  globalThis.__nextTick = (callback) => ticks.push(callback);
  globalThis.__reportCallbackError = (error) => {
    throw error;
  };
  globalThis.__exitProcess = (code) => native("exit", JSON.stringify([code]));
  let childEvents;
  globalThis.__childEvents = (callback) => {
    childEvents = callback;
  };
  globalThis.__ticks = () => {
    while (ticks.length) ticks.shift()();
  };
  globalThis.__drain = () => {
    childEvents();
    globalThis.__ticks();
    if (![...tasks.values()].some((task) => task.ref))
      return JSON.parse(host("childPending", [])).value;
    const entry = [...tasks].sort((a, b) => a[1].deadline - b[1].deadline)[0];
    const [id, task] = entry;
    tasks.delete(id);
    if (task.deadline > time) host("sleep", [task.deadline - time]);
    time = task.deadline;
    task.callback();
    return true;
  };
})();
