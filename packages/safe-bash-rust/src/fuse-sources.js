function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

// The guest owns demand. Registering a publication must leave an unstarted source untouched.
export function guestSource(source, signal) {
  let iterator, finished = false, closing;
  const done = { done: true, value: undefined };
  const close = () => {
    if (closing) return closing;
    if (finished || !iterator) { finished = true; return Promise.resolve(); }
    finished = true;
    const returned = Promise.resolve().then(() => iterator.return?.());
    if (!signal) return closing = returned;
    // An async generator can queue return() behind a pending next(). Its
    // eventual cleanup cannot hold an already-aborted filesystem call open.
    let stop;
    const stopped = new Promise(resolve => {
      stop = () => resolve();
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    });
    closing = Promise.race([returned, stopped]).finally(() => signal.removeEventListener("abort", stop));
    return closing;
  };
  return {
    async next() {
      signal?.throwIfAborted();
      if (finished) return done;
      iterator ??= source[Symbol.asyncIterator]();
      const pending = Promise.resolve(iterator.next());
      let stop;
      try {
        const result = signal ? await Promise.race([pending, new Promise((_, reject) => {
          stop = () => reject(signal.reason);
          signal.addEventListener("abort", stop, { once: true });
          if (signal.aborted) stop();
        })]) : await pending;
        if (result.done) finished = true;
        else if (!(result.value instanceof Uint8Array)) throw new TypeError("FUSE source must yield Uint8Array");
        return result;
      } finally {
        if (stop) signal.removeEventListener("abort", stop);
      }
    },
    close,
  };
}

// A host provider may reject before asking for input. A step is acknowledged only
// when the provider asks again, closes its input, or settles its publication.
export function hostPublication(publish, diagnostic, batchSize) {
  let terminal, demand, stopped, waiting = deferred();
  const queue = [];
  const advance = () => {
    if (demand || !queue.length || terminal) return;
    demand = queue.shift();
    waiting.resolve(demand.index === undefined ? { tag: demand.tag } : { tag: demand.tag, index: demand.index });
  };
  const ask = (tag, index) => {
    if (terminal) return Promise.resolve({ done: true });
    if (stopped) return Promise.reject(stopped.reason);
    const result = deferred();
    queue.push({ tag, index, result });
    advance();
    return result.promise;
  };
  const finish = status => {
    terminal = status;
    for (const item of [demand, ...queue]) item?.result.resolve({ done: true });
    demand = undefined;
    queue.length = 0;
    waiting.resolve(status);
  };
  const source = index => ({
    [Symbol.asyncIterator]() {
      return { next: () => ask(0, index), return: () => ask(1, index) };
    },
  });
  const sources = batchSize === undefined ? source() : Array.from({ length: batchSize }, (_, index) => source(index));
  const settled = Promise.resolve().then(() => publish(sources)).then(
    value => finish({ tag: 2, value }), error => finish({ tag: 3, error: diagnostic(error) }),
  );
  return {
    status() { return terminal ?? waiting.promise; },
    step(step, index) {
      if (terminal) return terminal;
      if (!demand || index !== demand.index || (demand.tag === 0 ? step.tag === 2 : step.tag < 2)) {
        throw new RangeError("Unexpected FUSE publication step");
      }
      const current = demand;
      demand = undefined;
      waiting = deferred();
      if (step.tag === 3) current.result.reject(new Error(step.error));
      else current.result.resolve(step.tag === 0 ? { done: false, value: step.chunk } : { done: true });
      advance();
      return waiting.promise;
    },
    async stop(error) {
      stopped = { reason: error };
      for (const item of [demand, ...queue]) item?.result.reject(error);
      queue.length = 0;
      demand = undefined;
      await settled;
    },
  };
}
