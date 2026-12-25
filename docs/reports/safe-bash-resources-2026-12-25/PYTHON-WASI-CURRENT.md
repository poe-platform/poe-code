# CPython WASI resource and compatibility check — interim

Frozen @antonz/python-wasi 3.12.0 runs the actual CPython interpreter. The same WASM bytes are hosted by Node native WASI, a JS WASI shim on Node, and the shim on Bun. No preopened directories. This is a candidate runtime check, not SafeFS integration.

| Runtime / WASI host / elements | Valid cold trials | Peak RSS range MiB | Median CPU seconds |
|---|---:|---:|---:|
| bun-js-shim-10000 | 10 | 132.7–138.2 | 0.2376 |
| bun-js-shim-100000 | 10 | 136.5–142.4 | 0.2676 |
| bun-js-shim-1000000 | 10 | 159.4–170.4 | 0.3654 |
| node-js-shim-10000 | 10 | 125.2–128.7 | 0.2345 |
| node-js-shim-100000 | 10 | 120.1–131.5 | 0.2494 |
| node-js-shim-1000000 | 10 | 145.7–158.3 | 0.3921 |
| node-node-wasi-10000 | 10 | 121.5–126.8 | 0.2230 |
| node-node-wasi-100000 | 10 | 122.2–128.7 | 0.2358 |
| node-node-wasi-1000000 | 10 | 143.6–156.7 | 0.3965 |

Work is list(range(n)) plus sum, with complete interpreter output checked against the arithmetic formula. Each route also rejects a deliberately incorrect Python assertion. Initialization, file/WASM loading, compilation, execution and output checks are included. Cells with fewer than ten valid cold trials remain provisional.

All three WASI hosts give the same capability results: 18 of 24 probes succeed. Successful comparable values match native CPython. The archive probes round-trip every byte through in-memory ZIP/gzip-TAR; this is stronger than importing modules. SSL version and multiprocessing start-method checks are availability probes only.

| Standard-library task | Result on all three WASI hosts |
|---|---|
| json | Pass |
| decimal | Pass |
| fractions | Pass |
| math | Pass |
| re | Pass |
| datetime | Pass |
| csv | Pass |
| xml | Pass |
| html | Pass |
| email | Pass |
| hashlib | Pass |
| zlib | Pass |
| bz2 | Pass |
| lzma | ModuleNotFoundError: No module named '_lzma' |
| sqlite3 | Pass |
| ssl | ModuleNotFoundError: No module named 'ssl' |
| ctypes | ModuleNotFoundError: No module named 'ctypes' |
| pathlib | Pass |
| statistics | Pass |
| asyncio | OSError: [Errno 58] Not supported |
| multiprocessing | ModuleNotFoundError: No module named 'multiprocessing' |
| socket-local | OSError: [Errno 58] Not supported |
| zipfile | Pass |
| tarfile | Pass |

The unavailable LZMA, TLS, ctypes, asyncio/event-loop, multiprocessing and socket operations are real compatibility limits of this pinned artifact/host configuration. Allocation throughput does not establish compatibility with Pyodide packages or ordinary desktop Python applications. Exact binary/helper hashes are in python-wasi-receipt.json; full capability outputs and native reference are in python-wasi-capability-qualification.json.

Supporting evidence: [python-wasi-receipt.json](python-wasi-receipt.json).
