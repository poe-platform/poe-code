/* global ENVIRONMENT_IS_NODE, ENVIRONMENT_IS_PTHREAD, Module, worker_threads */
if (ENVIRONMENT_IS_NODE && !ENVIRONMENT_IS_PTHREAD && Module['workerSource']) {
  const NodeWorker = worker_threads.Worker;
  global.Worker = class extends NodeWorker {
    constructor(_url, options) {
      super(Module['workerSource'], { ...options, eval: true });
    }
  };
}
