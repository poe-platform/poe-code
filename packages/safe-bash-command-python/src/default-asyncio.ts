// Keep CPython's task, timer and cancellation machinery without a socket-based
// wakeup pipe. WASI has no guest threads or descriptor readiness to service.
export const defaultPythonAsyncio = `
import sys
_path = sys.path
sys.path = [sys.base_prefix + '/lib/python%d%d.zip' % sys.version_info[:2]]
try:
 import asyncio
finally:
 sys.path = _path
import time

class _TimerSelector:
 def select(self, timeout=None):
  if timeout is None or timeout > 0:
   time.sleep(86400 if timeout is None else timeout)
  return []

class _EventLoop(asyncio.BaseEventLoop):
 def __init__(self):
  super().__init__()
  self._selector = _TimerSelector()

 def _process_events(self, events):
  pass

 def _write_to_self(self):
  # Async-generator finalizers enqueue callbacks on this same guest thread.
  pass

class _EventLoopPolicy(asyncio.DefaultEventLoopPolicy):
 _loop_factory = _EventLoop

asyncio.set_event_loop_policy(_EventLoopPolicy())
`;
