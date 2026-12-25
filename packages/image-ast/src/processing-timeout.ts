/** One deadline per output operation; cooperative checks also work during synchronous CPU work. */
export class ProcessingTimeout {
  readonly signal: AbortSignal;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(seconds: number, parent?: AbortSignal) {
    const controller = new AbortController();
    this.signal = parent ? AbortSignal.any([parent, controller.signal]) : controller.signal;
    if (seconds === 0) return;
    const deadline = performance.now() + seconds * 1000;
    const expire = () => controller.abort(new Error(`Processing timeout after ${seconds} seconds`));
    const throwIfAborted = this.signal.throwIfAborted.bind(this.signal);
    this.signal.throwIfAborted = () => {
      if (this.timer !== undefined && !this.signal.aborted && performance.now() >= deadline) expire();
      throwIfAborted();
    };
    this.timer = setTimeout(expire, seconds * 1000);
  }

  close(): void { clearTimeout(this.timer); this.timer = undefined; }
}

export function runImageSteps<T>(steps: Generator<void, T, void>, signal?: AbortSignal): T {
  try {
    while (true) {
      signal?.throwIfAborted();
      const next = steps.next();
      signal?.throwIfAborted();
      if (next.done) return next.value;
    }
  } finally { steps.return(undefined as never); }
}
