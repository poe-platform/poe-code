import { createSuspendingCallback } from "./stream-adapter.js";
import { FsError } from "@poe-code/safe-fs/contracts";
import { createDeviceFuseFileSystem, scopeFuseFileSystem, getFuseRuntimeIdentity } from "@poe-code/safe-fs/runtime-core";
import { companionFuseView, nativeFuseView, seedNative } from "./fuse-bridge.js";
import { createFuseImports, fuseDriver } from "./fuse-driver.js";
import { bindExternalFs, createExternalFsBinding } from "./fuse-host.js";
import { createZipDescriptor } from "./zip-descriptor.js";
import { instantiateCore, callbackModule, posix, fsOperationError } from "#wasm-platform";
const encoder = new TextEncoder();
const FS_ERROR_BRAND = Symbol.for("@poe-code/safe-fs.FsError");
const decoder = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

function createWasmInstance() {
  const collators = new Map();
  let zoneName, zoneFormatter;
  let instance;
  const fuse = createFuseImports(suspendingCallback);
  const loaded = instantiateCore({
    safe_bash_host: fuse.imports,
    safe_bash: {
      wall_clock_ms: () => Date.now(),
      timezone_fields(ptr, len, seconds, offsetPtr, labelPtr, capacity) {
        const memory = instance.exports.memory.buffer;
        const name = decoder.decode(new Uint8Array(memory, ptr >>> 0, len >>> 0));
        try {
          if (zoneName !== name) {
            zoneFormatter = new Intl.DateTimeFormat("en-US-u-ca-gregory-nu-latn", {
              timeZone: name || undefined, year: "numeric", month: "2-digit", day: "2-digit", era: "short",
              hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", timeZoneName: "short",
            });
            zoneName = name;
          }
          const fields = Object.fromEntries(zoneFormatter.formatToParts(seconds * 1000).map(p => [p.type,p.value]));
          const wall = new Date(0);
          wall.setUTCFullYear(fields.era === "BC" ? 1 - Number(fields.year) : Number(fields.year), Number(fields.month)-1, Number(fields.day));
          wall.setUTCHours(Number(fields.hour),Number(fields.minute),Number(fields.second),0);
          const label = encoder.encode(fields.timeZoneName);
          if (label.length > capacity || !Number.isFinite(wall.getTime())) return -1;
          new DataView(memory).setInt32(offsetPtr >>> 0,wall.getTime()/1000-seconds,true);
          new Uint8Array(memory,labelPtr >>> 0,label.length).set(label);
          return label.length;
        } catch (e) {
          if (e instanceof RangeError) return -1;
          throw e;
        }
      },
      collator_open(ptr, len, lowerFirst, primary) {
        const tag = decoder.decode(new Uint8Array(instance.exports.memory.buffer, ptr >>> 0, len >>> 0));
        try {
          if (!Intl.Collator.supportedLocalesOf([tag]).length) return 0;
          let id = collators.size + 1;
          while (collators.has(id)) id++;
          collators.set(id, new Intl.Collator(tag, { caseFirst: lowerFirst ? "lower" : undefined, sensitivity: primary ? "base" : "variant" }));
          return id;
        } catch (error) {
          if (error instanceof RangeError) return 0;
          throw error;
        }
      },
      collator_compare(id, a, alen, b, blen) {
        const memory = instance.exports.memory.buffer;
        return Math.sign(collators.get(id).compare(
          decoder.decode(new Uint8Array(memory, a >>> 0, alen >>> 0)),
          decoder.decode(new Uint8Array(memory, b >>> 0, blen >>> 0)),
        ));
      },
      collator_close(id) { collators.delete(id); },
      fill_random_bytes(ptr, len) {
        try {
          const bytes = new Uint8Array(len >>> 0);
          globalThis.crypto.getRandomValues(bytes);
          new Uint8Array(instance.exports.memory.buffer, ptr >>> 0, bytes.length).set(bytes);
          return 0;
        } catch {
          return -1;
        }
      },
    },
  });
  const attach = value => {
    instance = value;
    fuse.attach(instance.exports);
    return value;
  };
  return loaded instanceof Promise ? loaded.then(attach) : attach(loaded);
}

export class ShellLimitError extends Error {
  constructor(limit) {
    super(`Shell limit exceeded: ${limit}`);
    this.name = "ShellLimitError";
    this.limit = limit;
  }
}

// JSPI preserves the Wasm VM stack. Rust also keeps addressable locals in
// linear memory. Save that range while awaiting input so another shell can run.
const streamHosts = new WeakMap();
function suspendingCallback(read, resume) {
  return createSuspendingCallback(callbackModule(), read, resume);
}

function streamHost(x) {
  let host = streamHosts.get(x);
  if (host) return host;
  const jobs = new Map(), frames = new Map(), table = x.__indirect_function_table;
  const next = suspendingCallback(async (id, ptr, ms, callId) => {
      const job = jobs.get(id);
      const frame = { sp: x.__stack_pointer.value };
      frame.stack = new Uint8Array(x.memory.buffer.slice(frame.sp, job.top));
      frames.set(callId, frame);
      x.__stack_pointer.value = job.top;
      try {
        job.signal?.throwIfAborted();
        if (ms === 0) {
          const request = new DataView(x.memory.buffer), token = request.getUint32(ptr, true), delay = request.getUint32(ptr + 4, true);
          const waiters = fuseDriver(job.shell).sleepWaiters;
          let timer, cancel;
          const callbacks = waiters.get(token) ?? new Set();
          waiters.set(token, callbacks);
          try {
            await untilAbort(new Promise(resolve => {
              cancel = () => { frame.timerFailed = true; resolve(); };
              callbacks.add(cancel);
              timer = setTimeout(resolve, delay);
            }), job.signal);
          } finally {
            clearTimeout(timer);
            callbacks.delete(cancel);
            if (!callbacks.size) waiters.delete(token);
          }
          return;
        }
        const read = job.iterator.next();
        const result = await (job.signal ? untilAbort(read, job.signal) : read);
        job.done = Boolean(result.done);
        if (!job.done) {
          let bytes = result.value;
          if (!(bytes instanceof Uint8Array)) throw new TypeError("Shell stdin must yield Uint8Array");
          job.emptyChunks = bytes.length ? 0 : (job.emptyChunks ?? 0) + 1;
          if (job.emptyChunks === 1024) {
            job.emptyChunks = 0;
            await new Promise(resolve => setTimeout(resolve, 0));
            job.signal?.throwIfAborted();
          }
          // Allocating the transfer buffer can grow and detach Wasm memory.
          if (bytes.buffer === x.memory.buffer) bytes = new Uint8Array(bytes);
          frame.data = job.shell._allocBytes(bytes);
        }
        frame.status = job.done ? 0 : 1;
      } catch {
        if (ms === 0) { frame.timerFailed = true; return; }
        job.failed = true;
        frame.status = -1;
        frame.data = job.shell._allocBytes(encoder.encode("internal error"));
      }
    }, (id,p,n,callId) => {
      const job = jobs.get(id), frame = frames.get(callId);
      frames.delete(callId);
      fuseDriver(job.shell).context.enter(undefined);
      new Uint8Array(x.memory.buffer, frame.sp, frame.stack.length).set(frame.stack);
      x.__stack_pointer.value = frame.sp;
      frame.stack = undefined;
      if (job.signal?.aborted || frame.timerFailed) return -2;
      if (n === 0) return 0;
      if (frame.data) {
        const v = new DataView(x.memory.buffer);
        v.setUint32(p,frame.data.ptr,true); v.setUint32(n,frame.data.len,true);
        frame.data = undefined; // Rust now owns this allocation.
      }
      return frame.status;
    });
  const slot = table.grow(1);
  table.set(slot,next);
  host = { jobs, slot, exec:WebAssembly.promising(x.safe_bash_exec_stream) };
  streamHosts.set(x,host);
  return host;
}

// Each executing fork leases its own slots: concurrent handlers can resume in any order.
const freeCommandSlots = new WeakMap();
function bindHostCommands(shell, definitions, commandContract, diagnostics, scopeFuseFileSystem, bindFileOutputBudget, fs, options, middleware, composeMiddleware, creationUmask, cleanupFailures, domains) {
  const boundScopes = new Map();
  const admissionOwners = new WeakMap();
  const x = shell.exports, table = x.__indirect_function_table;
  const free = freeCommandSlots.get(x) ?? [];
  freeCommandSlots.set(x, free);
  const slots = [], top = x.__stack_pointer.value;
  const executionSignal = options.signal ?? new AbortController().signal, childSignals = [];
  const {onInternalError} = options;
  const terminals = middleware.length ? new Map(definitions.map(d=>[d.name,d])) : undefined;
  const release = () => {
    for (const slot of slots) { table.set(slot, null); free.push(slot); }
  };
  try {
    for (const definition of middleware.length ? [...definitions,null] : definitions) {
      const jobs = new Map();
      const slot = free.pop() ?? table.grow(1);
      slots.push(slot);
      table.set(slot, suspendingCallback(async (ptr, len, reply) => {
        const header = new DataView(x.memory.buffer), status = header.getInt32(reply+72,true);
        const job = status === -1 ? {} : jobs.get(ptr);
        const sp = x.__stack_pointer.value;
        job.sp = sp; job.stack = new Uint8Array(x.memory.buffer.slice(sp,top));
        x.__stack_pointer.value = top;
        job.next = Promise.withResolvers();
        if (status !== -1) {
          childSignals.pop();
          const start = header.getUint32(reply+64,true), size = header.getUint32(reply+68,true);
          const bytes = new Uint8Array(x.memory.buffer,start,size).slice();
          job.resume(status,bytes,header.getUint32(reply+20,true),header.getUint32(reply+28,true));
          return job.next.promise;
        }
        const signal = childSignals.at(-1) ?? executionSignal;
        jobs.set(ptr,job);
        const packet = new Uint8Array(x.memory.buffer, ptr, len).slice();
        let remaining = header.getUint32(reply + 20, true);
        const sharedOutput = header.getUint32(reply + 24, true) !== 0;
        const maxComponents = header.getUint32(reply + 32, true), maxInput = header.getUint32(reply+84,true);
        const stdinIsDefault = header.getUint32(reply + 52, true) !== 0;
        const access = header.getUint32(reply + 56, true);
        const directoryMode = header.getUint32(reply + 60, true);
        const viewScope = header.getBigUint64(reply + 96, true);
        const admittedFd = header.getUint32(reply + 104, true);
        job.descriptorPosition = header.getBigUint64(reply + 112, true);
        const badDescriptor = () => Object.assign(new diagnostics.PublicDiagnostic("Bad file descriptor"), {code:"EBADF"});
        let active = true, outputOpen = true, cleanups, destroyCommandFs, privateFs, descriptorFs, privateReader, consumed = 0, code = 1;
        let fileOutput = 0;
        const streams = [[], []], credits = [0,0], unpaid = [0,0];
        let tail = Promise.resolve(), busy, children, stopped, nativeFlow;
        const run = async () => { try {
          const view = new DataView(packet.buffer);
          let offset = 0;
          const word = () => { const n = view.getUint32(offset, true); offset += 4; return n; };
          const field = () => { const n = word(); offset += n; return packet.subarray(offset - n, offset); };
          const argc = word(), envc = word(), explicit = word(), cwd = decoder.decode(field());
          const command = definition?.name ?? decoder.decode(field());
          const argv0 = explicit ? decoder.decode(field()) : undefined;
          const argumentValues = commandContract.createCommandArguments(Array.from({length:argc}, field));
          const env = Object.fromEntries(Array.from({length:envc}, () => [decoder.decode(field()),decoder.decode(field())]));
          const initialEnv = definition ? undefined : {...env};
          const check = (open = active) => { signal.throwIfAborted(); if (stopped) throw stopped; if (!open) throw new Error("Command has finished"); };
          const chargeFs = () => {
            check();
            if (code === -3) throw new ShellLimitError("maxOutputBytes");
            const admitted = x.safe_bash_command_fs_admit(shell.sessionId, ptr, 1);
            if (admitted === 0) return;
            if (admitted === -5) {
              code = -5;
              void destroyCommandFs().catch(()=>{});
              throw new ShellLimitError("maxFileSystemOperations");
            }
            if (admitted === -2) {
              code = -2;
              signal.throwIfAborted();
              throw stopped ?? new Error("Execution aborted");
            }
            throw new FsError("EBADF");
          };
          const wrapDescriptors = (backing, handles) => {
            const sources = new Map();
            return createDeviceFuseFileSystem(backing, { keys:() => [], get(fd) {
              if (!sources.has(fd)) sources.set(fd, commandContract.createAdmittedFuseSource(handles, fd, maxInput,
                () => { throw new ShellLimitError("maxInputBytes"); }, cleanupFailures));
              return sources.get(fd);
            } });
          };
          const inherited = boundScopes.get(viewScope);
          let sourceFs = inherited?.fs ?? fs, handles = inherited?.handles;
          if (!inherited && viewScope !== 0n) sourceFs = privateFs = nativeFuseView(shell, false, domains, undefined, viewScope);
          if (admittedFd !== 0xffffffff) {
            privateReader = await createZipDescriptor(sourceFs, admittedFd, job.descriptorPosition, signal, shell.maxDescriptorReadBytes, shell.maxDescriptorOperations, shell.maxAdmittedHandles);
            handles = privateReader.handles;
            sourceFs = descriptorFs = wrapDescriptors(sourceFs, handles);
          }
          const creationMask = 0o777 & ~directoryMode;
          const commandFs = scopeFuseFileSystem(sourceFs, chargeFs, signal, {
            creationMask,
            maxPathComponents: maxComponents,
          });
          destroyCommandFs = commandFs.destroy.bind(commandFs);
          Object.defineProperty(commandFs, creationUmask, {value:creationMask, enumerable:true});
          const stdin = {async *[Symbol.asyncIterator]() {
            check();
            if (!(access & 1)) throw badDescriptor();
            if (busy) await busy;
            if (!definition) {
              for (;;) {
                const call = tail.then(()=>exchange([Uint8Array.of(132,0,0,0)],signal));
                tail = call.catch(()=>{});
                const {bytes} = await call;
                if (!bytes.length) return;
                yield bytes;
              }
            }
            const start = offset+consumed;
            if (start < packet.length) { consumed = packet.length-offset; yield packet.subarray(start); }
          }};
          const append = (index,bytes,paid) => {
            check(outputOpen);
            if (!(access & (2 << index))) throw badDescriptor();
            if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected Uint8Array");
            const length = bytes.byteLength;
            if (code === -5) throw new ShellLimitError("maxFileSystemOperations");
            if (code === -3 || !paid && length > remaining) { code = -3; throw new ShellLimitError("maxOutputBytes"); }
            const channel = sharedOutput ? 0 : index;
            if (paid) credits[channel] += length;
            else { remaining -= length; unpaid[channel] += length; }
            if (length) streams[channel].push(new Uint8Array(bytes));
          };
          const exchange = async (parts,childSignal) => {
            check();
            const done = Promise.withResolvers();
            busy = done.promise;
            job.resume = (status,bytes,output) => {
              busy = undefined; remaining = output;
              if (status < 0 && decoder.decode(bytes).startsWith("Execution aborted:")) stopped = new Error(decoder.decode(bytes));
              done.resolve({status,bytes});
            };
            job.childSignal = childSignal; job.request = parts; job.fsOps = 0;
            job.reserve = unpaid.slice(); job.fileOutput = fileOutput;
            for (let i=0;i<2;i++) { credits[i] += unpaid[i]; unpaid[i]=0; }
            job.next.resolve();
            const {status,bytes} = await done.promise;
            childSignal.throwIfAborted();
            if (status < 0) throw stopped ?? new Error(decoder.decode(bytes));
            check(); return {status,bytes};
          };
          const writeSink = async (i,bytes,paid) => {
            if (busy) await busy;
            if (!(access & (8 << i))) { append(i,bytes,paid); return; }
            check();
            if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected Uint8Array");
            const tag = new Uint8Array([128+i+(paid?2:0),0,0,0]);
            const data = bytes.slice();
            const call = tail.then(()=>exchange([tag,data],signal));
            tail = call.catch(()=>{});
            await call;
          };
          const sinks = [0,1].map(i=>({write:bytes=>writeSink(i,bytes,false)}));
          const invoke = async (name,args,settings={},proceed) => {
            check();
            settings.signal?.throwIfAborted();
            if (typeof name !== "string" || name.includes("\0") || !Array.isArray(args) || (proceed === undefined && args.some(a=>typeof a !== "string" || a.includes("\0"))))
              throw new TypeError("invoke requires a command and literal string arguments without NUL");
            if (settings.argv0 !== undefined && (typeof settings.argv0 !== "string" || settings.argv0.includes("\0"))) throw new TypeError("invoke argv0 must be a string without NUL");
            if (settings.processSignals) throw new Error("Unsupported child process capabilities");
            const carrier = commandContract.getCommandArguments({args,argumentValues:settings.argumentValues});
            const childCwd = proceed === undefined ? posix.resolve("/",context.cwd,settings.cwd ?? ".") : settings.cwd;
            const entries = Object.entries(proceed !== undefined || settings.replaceEnv ? settings.env ?? {}
              : {...context.env,...settings.env,PWD:childCwd});
            if (entries.some(([k,v])=>k.includes("\0") || k.includes("=") || typeof v !== "string" || v.includes("\0"))) throw new TypeError(proceed === undefined ? "Invalid invoke environment entry" : "Invalid middleware environment value");
            const inherited = settings.stdin === undefined || settings.stdin === stdin;
            children ??= new AbortController();
            const childSignal = AbortSignal.any([signal,children.signal,...(settings.signal ? [settings.signal] : [])]);
            let supplied;
            try { if (!inherited) supplied = await collectAsyncStdin(settings.stdin,childSignal,maxInput); }
            catch (error) {
              if (error instanceof ShellLimitError && error.limit === "maxInputBytes") { code = -9; stopped = error; }
              throw error;
            }
            const stdout = settings.stdout ?? sinks[0], stderr = settings.stderr ?? sinks[1];
            const call = tail.then(async () => {
              check(); childSignal.throwIfAborted();
              const input = inherited ? packet.subarray(offset+consumed) : supplied;
              const size = input.length;
              const childHandles = admissionOwners.get(settings.admittedHandles) ?? settings.admittedHandles ?? handles;
              const childDevices = childHandles && childHandles !== handles ? wrapDescriptors(sourceFs, childHandles) : undefined;
              const childFs = childDevices ?? sourceFs;
              let binding, childFailed = false;
              try {
                if (childHandles) {
                  binding = createExternalFsBinding(shell, childFs, {...options,signal:childSignal}, free, true, domains);
                  if (boundScopes.has(binding.scope)) throw new Error("Child filesystem scope is already active");
                  boundScopes.set(binding.scope, {fs:childFs,handles:childHandles});
                }
              const parts = [], word = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0,n,true); parts.push(b); };
              const wide = n => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0,n,true); parts.push(b); };
              const field = v => { const b = typeof v === "string" ? encoder.encode(v) : v; word(b.length); parts.push(b); };
              if (proceed !== undefined) {
                word(64 | (binding ? 512 : 0)); field(proceed);
                word(settings.cwd !== cwd ? 1 : 0);
                if (settings.cwd !== cwd) field(settings.cwd);
                const changes = entries.filter(([key,value])=>!Object.hasOwn(initialEnv,key) || initialEnv[key]!==value);
                const removed = Object.keys(initialEnv).filter(key=>!Object.hasOwn(settings.env,key));
                word(changes.length); word(removed.length);
                for (const [key,value] of changes) { field(key); field(value); }
                for (const key of removed) field(key);
                if (name !== command || carrier !== argumentValues) {
                  field(name);
                  for (let i=0;i<args.length;i++) field(carrier.bytes(i));
                }
              }
              else {
                word(1 | 4 | (!definition && inherited?256:0) | (settings.argv0!==undefined?2:0) | (settings.externalInvocation?8:0)
                  | ((settings.stdin===undefined?stdinIsDefault:settings.stdinIsDefault)?16:0)
                  | (stdout===stderr || sharedOutput && sinks.includes(stdout) && sinks.includes(stderr) ? 32:0)
                  | (binding ? 512:0));
                word(args.length); word(entries.length); field(name);
                field(childCwd);
                if (settings.argv0 !== undefined) field(settings.argv0);
                for (let i=0;i<args.length;i++) field(carrier.bytes(i));
                for (const [k,v] of entries) { field(k); field(v); }
                field(input);
              }
              if (binding) {
                word(binding.call); wide(binding.scope); wide(binding.rootId);
                word(binding.fsync); word(binding.maxPathBytes); word(binding.maxPathComponents); word(binding.symlinkPublication);
              }
              const {status,bytes} = await exchange(parts,childSignal);
              if (status === 256) return {bytes,status};
              const view = new DataView(bytes.buffer);
              const left = view.getUint32(0,true);
              if (definition && inherited) consumed += size-left;
              return {bytes,status};
              } catch (error) { childFailed = true; throw error; }
              finally {
                if (binding) boundScopes.delete(binding.scope);
                const settled = await Promise.allSettled([binding?.release(), childDevices?.destroy()]);
                const failures = settled.filter(result => result.status === "rejected").map(result => result.reason);
                if (failures.length) {
                  if (childFailed) cleanupFailures.push(...failures);
                  // eslint-disable-next-line no-unsafe-finally -- This branch only replaces success; child failures are preserved above.
                  else throw new AggregateError(failures, "Child descriptor filesystem cleanup failed");
                }
              }
            });
            tail = call.catch(()=>{});
            const {bytes,status} = await call;
            if (status === 256) return;
            const view = new DataView(bytes.buffer);
            let pos = 4;
            for (const sink of [stdout,stderr]) {
              const n = view.getUint32(pos,true); pos += 4;
              const data = bytes.subarray(pos,pos+n); pos += n;
              if (!n) continue;
              const dest = sinks.indexOf(sink);
              if (dest < 0) await untilAbort(Promise.resolve(sink.write(data)),childSignal);
              else await writeSink(dest,data,true);
            }
            if (status >= 257 && status <= 260) {
              const kind = ["exit","return","break","continue"][status-257], previous=view.getInt32(pos+8,true);
              nativeFlow = {name:"Flow",message:kind,kind,status:view.getInt32(pos,true),levels:view.getUint32(pos+4,true),
                previousStatus:previous<0?undefined:previous,expansionFailure:false};
              throw nativeFlow;
            }
            return {exitCode:status};
          };
          check();
          const registerCleanup = cleanup => {
            check();
            if (typeof cleanup !== "function") throw new TypeError("Cleanup must be callable");
            (cleanups ??= []).push(cleanup);
          };
          const reserveFileOutput = bytes => {
            check();
            if (!(bytes instanceof Uint8Array)) throw new TypeError("Expected Uint8Array");
            const length = bytes.byteLength;
            if (code === -3 || length > remaining) { code = -3; throw new ShellLimitError("maxOutputBytes"); }
            remaining -= length;
            fileOutput += length;
            return length;
          };
          bindFileOutputBudget({registerCleanup}, sink => ({async write(bytes) {
            if (busy) await busy;
            reserveFileOutput(bytes);
            await sink.write(bytes);
          }}), async (bytes,write,preserveReceipt) => {
            if (busy) await busy;
            const reserved = reserveFileOutput(bytes);
            const count = await write();
            if (busy) await busy;
            if (!Number.isSafeInteger(count) || count < 0 || count > reserved) throw fsOperationError("EIO","write");
            fileOutput -= reserved-count;
            remaining += reserved-count;
            if (!preserveReceipt) signal.throwIfAborted();
            return count;
          });
          const admittedHandles = handles && { async acquire(fd, rights, caller) {
            if (!active) throw new FsError("EBADF");
            check();
            const pending = handles.acquire(fd, rights, caller);
            registerCleanup(() => pending.then(lease => lease.close(), () => {}));
            const lease = await pending;
            if (!active) throw new FsError("EBADF");
            check();
            const borrowed = {
              get identity() { return lease.identity; },
              get position() { return lease.position; },
              get consumerClosed() { return lease.consumerClosed; },
              close:() => lease.close(),
            };
            for (const method of ["read","write","seek","stat","fileInfo","seekEnd","probeRead"]) {
              if (typeof lease[method] !== "function") continue;
              borrowed[method] = async (...args) => {
                if (!active) throw new FsError("EBADF");
                check();
                if (method !== "seek") chargeFs();
                return lease[method](...args);
              };
            }
            return borrowed;
          } };
          if (admittedHandles) admissionOwners.set(admittedHandles, handles);
          const context = {onInternalError, registerCleanup, command, argv0, args:argumentValues.args, argumentValues,
            cwd, env, stdin, stdinIsDefault, invoke:(name,args,settings)=>invoke(name,args,settings), fs:commandFs, stdout:sinks[0], stderr:sinks[1], signal, capabilities:options.capabilities,
            inputBudget: {maxBytes: maxInput, check(totalBytes) {
              check();
              if (!Number.isSafeInteger(totalBytes) || totalBytes < 0) throw new RangeError("Input byte total must be a nonnegative safe integer");
              if (totalBytes > maxInput) {
                code = -9;
                stopped = new ShellLimitError("maxInputBytes");
                throw stopped;
              }
            }},
            ...(admittedHandles ? {admittedHandles} : {})};
          const pending = definition ? definition.execute(context)
            : composeMiddleware(middleware,async forwarded=>{
              const {command:name,args,argumentValues:values,argv0} = forwarded;
              const handler = terminals.get(posix.basename(name));
              const result = await invoke(name,args,{argumentValues:values,cwd:forwarded.cwd,env:forwarded.env,admittedHandles:forwarded.admittedHandles},handler?.name ?? "");
              if (result !== undefined) return result;
              return handler.execute(handler.name===name ? forwarded : {...forwarded,command:handler.name,argv0:argv0 ?? name});
            })(context);
          const result = await (options.signal || childSignals.length ? untilAbort(pending, signal) : pending);
          if (code >= 0) {
            code = commandContract.validateExitCode(result.exitCode);
          }
        } catch (error) {
          if (signal.aborted) code = -2;
          else if (nativeFlow && error === nativeFlow) code = -8;
          else if (code >= 0) {
            const message = diagnostics.publicDiagnosticMessage(error, onInternalError);
            if (message === "internal error") code = -4;
            else { code = -6; streams.push([encoder.encode(message)]); }
          }
        } finally {
          active = false;
          children?.abort(new Error("Command has finished"));
          await tail;
          if (cleanups) {
            await Promise.all(cleanups.map(async cleanup => {
              try { await cleanup(); } catch (error) { cleanupFailures.push(error); }
            }));
          }
          try { await destroyCommandFs?.(); } catch (error) { cleanupFailures.push(error); }
          try { await descriptorFs?.destroy(); } catch (error) { cleanupFailures.push(error); }
          try { await privateReader?.close(); } catch (error) { cleanupFailures.push(error); }
          if (privateReader) job.descriptorPosition = privateReader.position;
          try { await privateFs?.destroy(); } catch (error) { cleanupFailures.push(error); }
          // Report a cleanup error after routing accepted writes, while preserving hard limits.
          if (cleanupFailures.length && (code >= 0 || code === -4 || code === -6)) code = -2;
          else if (code === -3 || code === -5) cleanupFailures.length = 0;
          outputOpen = false;
        }
        job.finish = {streams,credits,consumed,fsOps:0,code};
        job.fileOutput = fileOutput;
        job.next.resolve();
        };
        void run().catch(error => job.next.reject(error));
        return job.next.promise;
      }, (ptr, _len, reply) => {
        const job = jobs.get(ptr);
        fuseDriver(shell).context.enter(undefined);
        new Uint8Array(x.memory.buffer,job.sp,job.stack.length).set(job.stack);
        x.__stack_pointer.value = job.sp;
        job.stack = undefined;
        new DataView(x.memory.buffer).setUint32(reply+88,job.fileOutput,true);
        new DataView(x.memory.buffer).setBigUint64(reply+112,job.descriptorPosition,true);
        if (job.request) {
          const parts = job.request, len = parts.reduce((n,b)=>n+b.length,0);
          const p = x.safe_bash_alloc(len), dest = new Uint8Array(x.memory.buffer,p,len);
          let pos=0; for (const b of parts) { dest.set(b,pos); pos+=b.length; }
          const view = new DataView(x.memory.buffer);
          view.setUint32(reply+44,p,true); view.setUint32(reply+48,len,true); view.setUint32(reply+36,job.fsOps,true);
          for (let i=0;i<2;i++) view.setUint32(reply+76+i*4,job.reserve[i],true);
          job.request = undefined;
          childSignals.push(job.childSignal);
          return -7;
        }
        jobs.delete(ptr);
        const {streams,credits,consumed,fsOps,code} = job.finish;
        for (const [i,chunks] of streams.entries()) {
          const len = chunks.reduce((n,chunk) => n + chunk.length, 0);
          if (!len) continue;
          const p = x.safe_bash_alloc(len);
          const dest = new Uint8Array(x.memory.buffer,p,len);
          let offset = 0;
          for (const chunk of chunks) { dest.set(chunk,offset); offset += chunk.length; }
          const v = new DataView(x.memory.buffer);
          const entry = reply + (i === 2 ? 44 : i * 8);
          v.setUint32(entry,p,true); v.setUint32(entry + 4,len,true);
        }
        const view = new DataView(x.memory.buffer);
        view.setUint32(reply + 16,consumed,true);
        view.setUint32(reply + 36,fsOps,true);
        for (let i=0;i<2;i++) view.setUint32(reply+76+i*4,credits[i],true);
        return (childSignals.at(-1) ?? executionSignal).aborted ? -2 : code;
      }));
      if (!definition) {
        if (x.safe_bash_register_middleware(shell.sessionId,slot) !== 0) throw new Error("Could not register middleware");
        continue;
      }
      const name = shell._allocBytes(encoder.encode(definition.name));
      try {
        if (x.safe_bash_register_command(shell.sessionId,name.ptr,name.len,slot) !== 0) throw new Error("Could not register command: " + definition.name);
      } finally { shell._freeBytes(name); }
    }
    return release;
  } catch (error) { release(); throw error; }
}

async function untilAbort(pending, signal) {
  let onAbort;
  const aborted = new Promise((_,reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort",onAbort,{once:true});
    if (signal.aborted) onAbort();
  });
  try { return await Promise.race([pending,aborted]); }
  finally { signal.removeEventListener("abort",onAbort); }
}

async function execAsyncStdin(shell, script, source, signal, cleanupFailures) {
  // Start on an idle linear stack, including for calls from a reentrant host callback.
  await Promise.resolve();
  signal?.throwIfAborted();
  const x = shell.exports, id = shell.sessionId, host = streamHost(x);
  const iterator = source[Symbol.asyncIterator]();
  const job = {shell,iterator,signal,top:x.__stack_pointer.value};
  const code = shell._allocBytes(encoder.encode(script));
  host.jobs.set(id,job);
  try {
    fuseDriver(shell).context.enter(undefined);
    await host.exec(id,code.ptr,code.len,host.slot);
    signal?.throwIfAborted();
    return shell._execResult(cleanupFailures);
  } catch (error) {
    job.failed = true;
    throw error;
  } finally {
    host.jobs.delete(id);
    shell._freeBytes(code);
    if (job.data) shell._freeBytes(job.data);
    if (!job.done && iterator.return) {
      const closed = Promise.resolve().then(()=>iterator.return());
      if (signal?.aborted) closed.catch(()=>{});
      else {
        await (signal ? untilAbort(closed,signal) : closed).catch(error => {
          if (signal?.aborted || !job.failed) throw error;
        });
      }
    }
  }
}

async function collectAsyncStdin(source, signal, maximum) {
  const iterator = source[Symbol.asyncIterator]?.() ?? source[Symbol.iterator]();
  let bytes = new Uint8Array(0), length = 0;
  async function read() {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await iterator.next();
      signal?.throwIfAborted();
      if (done) return bytes.subarray(0, length);
      if (maximum !== undefined && !(value instanceof Uint8Array)) throw new TypeError("Expected Uint8Array");
      const data = value instanceof Uint8Array ? value : encoder.encode(String(value));
      const end = length + data.byteLength;
      if (maximum !== undefined && end > maximum) throw new ShellLimitError("maxInputBytes");
      if (end > bytes.length) {
        const grown = new Uint8Array(Math.min(maximum ?? Infinity, Math.max(end, bytes.length * 2)));
        grown.set(bytes.subarray(0, length));
        bytes = grown;
      }
      // The producer may reuse its buffer as soon as next() is called.
      bytes.set(data, length);
      length = end;
    }
  }
  try {
    return signal ? await untilAbort(read(), signal) : await read();
  } catch (error) {
    bytes = new Uint8Array(0);
    const closed = Promise.resolve().then(() => iterator.return?.()).catch(() => {});
    if (!signal?.aborted) await closed;
    throw error;
  }
}

const SAFE_DETERMINISTIC_CMDS = new Set([
  "true",
  "false",
  ":",
  "pwd",
  "cd",
  "export",
  "unset",
  "mkdir",
]);

function validateEnvEntry(key, value) {
  if (key.includes("\0") || key.includes("=") || typeof value !== "string" || value.includes("\0")) {
    throw new TypeError("Invalid environment entry");
  }
}

class WasmShell {
  constructor(exports, sessionId, cwd, env, limitError) {
    this.exports = exports;
    this.sessionId = sessionId;
    this.state = { cwd, env: { ...env }, vars: {}, functions: {} };
    this.ShellLimitError = limitError;
  }

  _allocBytes(bytes) {
    const len = bytes.byteLength;
    if (len === 0) {
      return { ptr: 0, len: 0 };
    }
    const ptr = this.exports.safe_bash_alloc(len) >>> 0;
    const mem = new Uint8Array(this.exports.memory.buffer, ptr, len);
    mem.set(bytes);
    return { ptr, len };
  }

  _freeBytes({ ptr, len }) {
    if (ptr !== 0 && len > 0) {
      this.exports.safe_bash_dealloc(ptr, len);
    }
  }

  setLimits(limits) {
    if (!limits || typeof limits !== "object" || !this.exports.safe_bash_set_limit) {
      return;
    }
    const entries = Object.entries(limits);
    for (const [k, v] of entries) {
      if (k === "commandLimits") {
        if (v === undefined) continue;
        if (!v || typeof v !== "object" || Array.isArray(v)) throw new RangeError("Invalid command-family limits");
        for (const [family, profile] of Object.entries(v)) {
          if (!["split", "htmlToMarkdown", "archive"].includes(family)) throw new RangeError("Invalid command-family limits");
          if (profile === undefined) continue;
          if (!profile || typeof profile !== "object" || Array.isArray(profile)) throw new RangeError(`Invalid ${family} limits`);
          for (const [name, value] of Object.entries(profile)) {
            if (family === "archive" && !["maxArchiveBytes", "maxInputMemoryBytes", "maxEntryBytes", "maxTotalBytes", "maxMembers", "maxPathBytes", "maxDepth", "maxPaxBytes", "maxFilesFromBytes", "maxArgumentBytes", "maxTextBytes", "maxDiagnosticBytes", "maxPatternSteps", "maxBufferedFileBytes", "chunkSize"].includes(name)) {
              throw new RangeError(`Invalid archive limit: ${name}`);
            }
            if (family === "archive" && value === undefined) continue;
            if (value !== Infinity && (!Number.isSafeInteger(value) || value < 1)) throw new RangeError(`Invalid ${family} limit: ${name}`);
            if (family === "archive" && name === "chunkSize" && value !== Infinity && (value < 512 || value > 1048576)) throw new RangeError("Archive chunkSize must be between 512 and 1048576");
          }
        }
        continue;
      }
      const unlimited = k === "maxMemoryBytes" || k === "maxWallClockMs" || k === "maxCpuMs";
      if (v === undefined || unlimited && v === Infinity) continue;
      if (!Number.isSafeInteger(v) || v < 0) {
        throw new RangeError(`${k} must be a nonnegative safe integer${unlimited ? " or Infinity" : ""}`);
      }
      // The native backend has no CPU checkpoints. Reject before applying any limits.
      if (k === "maxCpuMs") throw new TypeError("Rust-WASM does not support finite maxCpuMs");
    }
    for (const [k, v] of entries) {
      if (v !== undefined && k !== "maxCpuMs") {
        if (k === "commandLimits") {
          this.commandLimits = { ...this.commandLimits };
          for (const [family, profile] of Object.entries(v)) {
            if (profile !== undefined) this.commandLimits[family] = { ...this.commandLimits[family], ...profile };
          }
          continue;
        }
        if (k === "maxWallClockMs" || k === "maxDescriptorReadBytes" || k === "maxDescriptorOperations" || k === "maxAdmittedHandles") {
          this[k] = v;
          continue;
        }
        const kb = this._allocBytes(encoder.encode(k));
        try {
          // Wasm32 cannot address more than 4 GiB. Saturate an unlimited or
          // larger host allowance instead of wrapping it into a smaller quota.
          this.exports.safe_bash_set_limit(this.sessionId, kb.ptr, kb.len, Math.min(v, 0xffffffff));
        } finally {
          this._freeBytes(kb);
        }
      }
    }
  }

  setEnv(key, value) {
    validateEnvEntry(key, value);
    Object.defineProperty(this.state.env, key, {
      value, writable: true, enumerable: true, configurable: true,
    });
    this._setBinding(key, value);
  }

  _setBinding(key, value) {
    if (key === "\0cwd") {
      this.state.cwd = value;
      this.state.env.PWD = value;
    }
    const k = this._allocBytes(encoder.encode(key));
    const v = this._allocBytes(encoder.encode(value));
    try {
      this.exports.safe_bash_set_env(this.sessionId, k.ptr, k.len, v.ptr, v.len);
    } finally {
      this._freeBytes(k);
      this._freeBytes(v);
    }
  }

  restoreSession(state) {
    if ("rawHistory" in state) throw new TypeError("Command history cannot restore a shell session");
    const data = this._allocBytes(encoder.encode(JSON.stringify(state)));
    try {
      const n = this.exports.safe_bash_restore_session(this.sessionId, data.ptr, data.len);
      if (n !== 0) {
        const message = decoder.decode(new Uint8Array(this.exports.memory.buffer, this.exports.safe_bash_output_ptr(this.sessionId), n));
        const prefix = "Shell limit exceeded: ";
        if (message.startsWith(prefix)) throw new this.ShellLimitError(message.slice(prefix.length));
        throw new TypeError(message);
      }
    } finally { this._freeBytes(data); }
  }

  snapshot(status) {
    const n = this.exports.safe_bash_session_snapshot(this.sessionId, status);
    return JSON.parse(decoder.decode(new Uint8Array(this.exports.memory.buffer, this.exports.safe_bash_output_ptr(this.sessionId), n)));
  }

  _execResult(cleanupFailures) {
    const outPtr = this.exports.safe_bash_output_ptr(this.sessionId);
    const outLen = this.exports.safe_bash_output_len(this.sessionId);
    if (outLen < 16) {
      const empty = new Uint8Array(0);
      return {
        stdout: "",
        stderr: "",
        stdoutBytes: empty,
        stderrBytes: empty,
        exitCode: 1,
        cwd: this.state.cwd,
        env: this.state.env,
      };
    }
    const view = new DataView(this.exports.memory.buffer, outPtr, outLen);
    const exitCode = view.getInt32(0, true);
    const stdoutLen = view.getUint32(4, true);
    const stderrLen = view.getUint32(8, true);
    const cwdLen = view.getUint32(12, true);
    let offset = outPtr + 16;
    const stdoutBytes = new Uint8Array(this.exports.memory.buffer.slice(offset, offset + stdoutLen));
    const stdout = decoder.decode(stdoutBytes);
    offset += stdoutLen;
    const stderrBytes = new Uint8Array(this.exports.memory.buffer.slice(offset, offset + stderrLen));
    const stderr = decoder.decode(stderrBytes);
    offset += stderrLen;
    const cwd = decoder.decode(new Uint8Array(this.exports.memory.buffer, offset, cwdLen));
    this.state.cwd = cwd;
    if (exitCode === -124) {
      const overlay = ", overlay '";
      const at = stderr.indexOf(overlay);
      if (at > 0 && stderr.endsWith("'") && stderr.startsWith("E")) {
        const colon = stderr.indexOf(": ");
        throw fsOperationError(stderr, "overlay", stderr.slice(at + overlay.length, -1), undefined, stderr.slice(colon + 2, at));
      }
      const m = /Shell limit exceeded: (\w+)/.exec(stderr);
      if (m) {
        throw new this.ShellLimitError(m[1]);
      }
      if (cleanupFailures?.length) {
        const failures = cleanupFailures.splice(0);
        if (failures.length === 1) throw failures[0];
        throw new AggregateError(failures, "Invocation cleanup failed");
      }
      throw new Error(stderr.trim() || "Execution aborted");
    }
    return {
      stdout,
      stderr,
      stdoutBytes,
      stderrBytes,
      exitCode,
      cwd,
      env: this.state.env,
    };
  }

  execSync(script, stdin) {
    if (!this.sessionId) throw new Error("Shell session is disposed");
    const s = this._allocBytes(encoder.encode(script));
    let i;
    try {
      i = this._allocBytes(stdin === undefined || typeof stdin === "string" ? encoder.encode(stdin) : stdin);
      fuseDriver(this).context.enter(undefined);
      this.exports.safe_bash_exec(this.sessionId, s.ptr, s.len, i.ptr || (stdin === undefined ? 0 : s.ptr), i.len);
      return this._execResult();
    } catch (err) {
      if (i === undefined || err?.[FS_ERROR_BRAND] || err instanceof ShellLimitError || err instanceof this.ShellLimitError) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      const stderrBytes = encoder.encode(msg + "\n");
      return {
        stdout: "",
        stderr: msg + "\n",
        stdoutBytes: new Uint8Array(0),
        stderrBytes,
        exitCode: 1,
        cwd: this.state.cwd,
        env: this.state.env,
      };
    } finally {
      if (i !== undefined) this._freeBytes(i);
      this._freeBytes(s);
    }
  }

  dispose() {
    if (this.sessionId) {
      const id = this.sessionId;
      this.sessionId = 0;
      const destroy = this.exports.safe_bash_destroy_session;
      const driver = fuseDriver(this);
      driver.context.enter(undefined);
      return driver.hasJspi ? WebAssembly.promising(destroy)(id) : destroy(id);
    }
  }
}

export class RustWasmBash extends WasmShell {
  #sessions = new Set();
  #nativeDomains = new Map();
  #ghFilesystems = new WeakMap();
  #nextGhFilesystem = 1;
  #companion;
  #hostRoot;
  #hostDevices;
  #providedDevices;
  #nativeFs;
  #previousNativeViews = [];
  #companionFs;
  #executions = new Set();
  #closed = false;
  #lifetime = new AbortController();
  #filesystems = new Map();
  #ready;
  #commands;
  #commandContract;
  #bindFileOutputBudget;
  #diagnostics;
  #onInternalError;
  #creationUmask;
  #plugins = [];
  #middleware = [];
  #composeMiddleware;
  #providedCapabilities;
  #pluginLifetime;
  #activePlugins = new Set();
  #disposal;

  constructor(options = {}, instance) {
    if (options.onInternalError !== undefined && typeof options.onInternalError !== "function") throw new TypeError("onInternalError must be callable");
    if (options.deviceView !== undefined && !["provided", "default"].includes(options.deviceView)) {
      throw new TypeError("deviceView must be default or provided");
    }
    if (options.fs != null && [options.files, options.directories, options.symlinks, options.profile, options.memoryFsOptions].some(v => v !== undefined)) {
      throw new TypeError("Seed and configure a host filesystem before supplying it to the shell");
    }
    const memoryKeys = ["maxBytes", "maxFileBytes", "maxRetainedBytes", "maxMetadataUnits"];
    const memoryLimits = memoryKeys.map(() => Infinity);
    const memoryOptions = options.memoryFsOptions;
    if (memoryOptions !== undefined) {
      if (typeof memoryOptions !== "object" || memoryOptions === null || Array.isArray(memoryOptions)
          || ![Object.prototype, null].includes(Object.getPrototypeOf(memoryOptions))) {
        throw new TypeError("memoryFsOptions must be a plain record");
      }
      for (const key of Reflect.ownKeys(memoryOptions)) {
        const index = memoryKeys.indexOf(key);
        if (index < 0) throw new TypeError(`Unknown memory option: ${String(key)}`);
        const property = Object.getOwnPropertyDescriptor(memoryOptions, key);
        if (!("value" in property)) throw new TypeError(`memory option ${key} must be a data property`);
        if (property.value !== undefined) memoryLimits[index] = property.value;
      }
      for (const [index, key] of memoryKeys.entries()) {
        const value = memoryLimits[index];
        if (value !== Infinity && (typeof value !== "number" || !Number.isSafeInteger(value) || value < (key === "maxMetadataUnits" ? 1 : 0))) {
          throw new RangeError(`${key} must be a ${key === "maxMetadataUnits" ? "positive" : "nonnegative"} safe integer or Infinity`);
        }
      }
    }
    instance ??= createWasmInstance();
    super(instance.exports, instance.exports.safe_bash_create_session(...memoryLimits), options.cwd ?? "/workspace", options.env, options.ShellLimitError ?? ShellLimitError);
    if (this.sessionId === 0) throw new FsError("ENOSPC", { message: "Memory limits cannot admit the initial shell namespace" });
    this.instance = instance;
    this.shell = this;

    this.forceNative = options.forceNative ?? true;
    this.companionFactory = options.companionFactory ?? null;
    this.companionSeed = options.companionSeed ?? null;
    this._companion = null;
    this._companionSyncPromise = null;
    this._history = [];
    this.hooks = options.hooks;
    this.#onInternalError = options.onInternalError;

    try {
      const providedDevices = options.deviceView === "provided" || options.profile === "strict-budgets-mount-dev";
      this.#providedDevices = providedDevices;
      if (options.fs) {
        const devices = providedDevices ? options.fs : createDeviceFuseFileSystem(options.fs, undefined, "null");
        if (devices !== options.fs) this.#hostDevices = devices;
        this.#hostRoot = scopeFuseFileSystem(devices, () => {}, this.#lifetime.signal);
        this.#ghFilesystems.set(getFuseRuntimeIdentity(this.#hostRoot), 0);
      }
      if (providedDevices) {
        this.exports.safe_bash_use_provided_devices(this.sessionId);
      }
      if (!this.#hostRoot && (options.directories || options.files || options.symlinks || options.cwd && options.cwd !== "/workspace")) {
        seedNative(this, options);
      }
      if (options.env) {
        for (const [k, v] of Object.entries(options.env)) {
          this.setEnv(k, v);
        }
      }
      if (options.limits) {
        this.setLimits(options.limits);
      }
      if (options.cwd && options.cwd !== "/workspace") {
        this._setBinding("\0cwd", options.cwd);
      }
      if (options.profile === "overlay-cow-fs") {
        this.exports.safe_bash_configure_profile(this.sessionId, 1);
      } else if (options.profile === "strict-budgets-mount-dev") {
        this.exports.safe_bash_configure_profile(this.sessionId, 2);
      }
      if (!this.#hostRoot) this.#refreshNativeFs();
    } catch (error) {
      const report = failure => { try { options.onInternalError?.(failure); } catch { /* Preserve the construction failure. */ } };
      // Construction has only touched the private native session. Retire it
      // before a caller catching a rejected seed can see that session again.
      try { Promise.resolve(super.dispose()).catch(report); } catch (failure) { report(failure); }
      void this.dispose().catch(report);
      throw error;
    }
  }

  get fs() {
    if (this.#closed) return this.#companionFs ?? this.#hostRoot ?? this.#nativeFs;
    if (this.#hostRoot) return this.#hostRoot;
    if (this.companionFactory && (!this.forceNative || this._companion)) {
      const companion = this._getOrCreateCompanionSync();
      return this.#companionFs ??= companionFuseView(companion.fs, () => this._ensureCompanionSynced(), this.#lifetime.signal);
    }
    return this.#nativeFs;
  }

  #stopExecutions() {
    this.#closed = true;
    this.#lifetime.abort(new Error("Shell is disposed"));
    return Promise.allSettled([...this.#executions]);
  }

  #requireNativeFs() {
    if (this.#hostRoot) throw new TypeError("Use async exec() or fs methods with a host filesystem");
  }

  #refreshNativeFs() {
    const next = nativeFuseView(this, true, this.#nativeDomains, async () => {
      if (this.#nativeFs !== next) return;
      await this.#stopExecutions();
      const retired = await Promise.allSettled(this.#previousNativeViews.splice(0).map(view => view.destroy()));
      const failed = retired.find(result => result.status === "rejected");
      if (failed) throw failed.reason;
    });
    if (this.#nativeFs) this.#previousNativeViews.push(this.#nativeFs);
    this.#nativeFs = next;
    this.#ghFilesystems.set(getFuseRuntimeIdentity(next), 0);
  }

  mountDevices() {
    this.#requireNativeFs();
    if (this.exports.safe_bash_configure_profile(this.sessionId, 3) !== 0) {
      throw new Error("Unable to mount virtual devices");
    }
    this.#refreshNativeFs();
  }

  #forkShell() {
    const id = this.exports.safe_bash_fork_session(this.sessionId);
    if (!id) throw new Error("Shell is disposed");
    const shell = new WasmShell(this.exports, id, this.state.cwd, this.state.env, this.ShellLimitError);
    shell.maxDescriptorReadBytes = this.maxDescriptorReadBytes;
    shell.maxDescriptorOperations = this.maxDescriptorOperations;
    shell.maxAdmittedHandles = this.maxAdmittedHandles;
    shell.commandLimits = this.commandLimits;
    return shell;
  }

  async exec(script, options = {}) {
    if (this.#closed) throw new Error("Shell is disposed");
    let settle, timer;
    const admitted = new Promise(resolve => { settle = resolve; });
    this.#executions.add(admitted);
    try {
      const maximum = options.limits?.maxWallClockMs ?? this.maxWallClockMs ?? Infinity;
      if (maximum !== Infinity) {
        if (!Number.isSafeInteger(maximum) || maximum < 0) {
          throw new RangeError("maxWallClockMs must be a nonnegative safe integer or Infinity");
        }
        const controller = new AbortController(), deadline = Date.now() + maximum;
        options = {...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal};
        const arm = () => {
          const remaining = deadline - Date.now();
          if (remaining <= 0) controller.abort(new this.ShellLimitError("maxWallClockMs"));
          else timer = setTimeout(arm, Math.min(remaining, 0x7fffffff));
        };
        arm();
      }
      options.signal?.throwIfAborted();
      const result = await this.#run(script, options);
      options.signal?.throwIfAborted();
      return result;
    } finally { clearTimeout(timer); this.#executions.delete(admitted); settle(); }
  }

  async #run(script, options) {
    if (!this.sessionId) throw new Error("Shell is disposed");
    if (options.onInternalError !== undefined && typeof options.onInternalError !== "function") throw new TypeError("onInternalError must be callable");
    if (this.#hostRoot && options.fs == null) options = {...options, fs: this.#hostRoot};
    if (this.#onInternalError && options.onInternalError === undefined) options = {...options, onInternalError:this.#onInternalError};
    if (!this.#ready) return this.#exec(script, options);
    const signal = options.signal ? AbortSignal.any([options.signal, this.#pluginLifetime.signal]) : this.#pluginLifetime.signal;
    signal.throwIfAborted();
    await untilAbort(this.#ready, signal);
    signal.throwIfAborted();
    const capabilities = Object.freeze({...this.#providedCapabilities,...options.capabilities});
    const run = this.#exec(script, {...options, signal, capabilities}, Boolean(options.signal));
    this.#activePlugins.add(run);
    try { return await run; } finally { this.#activePlugins.delete(run); }
  }

  async #exec(script, options, legacySleep = options.signal) {
    const filesystem = options.fs;
    if (options.signal || filesystem || this.#commands || options.stdin?.[Symbol.asyncIterator]) {
      options = { ...options, signal: options.signal ? AbortSignal.any([options.signal, this.#lifetime.signal]) : this.#lifetime.signal };
    }
    const signal = options.signal ?? this.#lifetime.signal;
    const externalFs = filesystem != null && (this.#hostRoot != null || filesystem !== this.fs);
    if (externalFs && this.companionFactory && !this.forceNative && !this._companion) {
      // The call has its own filesystem. It neither needs the default
      // filesystem's history nor transfers ownership of subsequent calls.
      return this.#getCompanion().shell.exec(script, options);
    }
    if (this.companionFactory && (!this.forceNative || this._companion)) {
      if (this._companion || !this.canRunNative(script, options)) {
        this._getOrCreateCompanionSync();
        await this._ensureCompanionSynced();
        const hasOpts = options && Object.keys(options).length > 0;
        return hasOpts
          ? this._companion.shell.exec(script, options)
          : this._companion.shell.exec(script);
      }
    }
    const hostWait = options.signal && typeof WebAssembly.Suspending === "function" && typeof WebAssembly.promising === "function";
    if (legacySleep && !hostWait) {
      options.signal.throwIfAborted();
      const sleepMatch = /\bsleep\s+([0-9.]+)/.exec(script);
      if (sleepMatch) {
        const waitMs = Math.min(Math.max(1, Number(sleepMatch[1]) * 1000), 2000);
        await new Promise((resolve, reject) => {
          const onAbort = () => {
            clearTimeout(t);
            reject(options.signal.reason);
          };
          const t = setTimeout(() => {
            options.signal.removeEventListener("abort", onAbort);
            resolve();
          }, waitMs);
          options.signal.addEventListener("abort", onAbort, { once: true });
        });
      }
    }
    options.signal?.throwIfAborted();
    const shell = this.#forkShell();
    const domains = externalFs ? new Map() : this.#nativeDomains;
    let commandFs, releaseCommands, releaseFs, elapsedMs, timerHost;
    let res, failed = false;
    const failures = [];
    try {
      const before = options.hooks?.beforeExec ?? this.hooks?.beforeExec;
      const env = Object.entries(options.env ?? {});
      if (before && options.state == null) {
        for (const [key, value] of env) validateEnvEntry(key, value);
      }
      const state = options.state ?? (before && await untilAbort(before({source: script, options}), signal));
      signal.throwIfAborted();
      if (options.limits) shell.setLimits(options.limits);
      if (externalFs) {
        if (!WebAssembly.Suspending || !WebAssembly.promising) throw new TypeError("Executing with a host filesystem requires WebAssembly Promise Integration");
        const slots = freeCommandSlots.get(shell.exports) ?? [];
        freeCommandSlots.set(shell.exports, slots);
        releaseFs = bindExternalFs(shell, filesystem, options, slots, this.#providedDevices || filesystem === this.#hostRoot, domains);
        const owner = getFuseRuntimeIdentity(filesystem);
        let state = this.#ghFilesystems.get(owner);
        if (state === undefined) {
          if (this.#nextGhFilesystem > 0xffffffff) throw new RangeError("Too many GitHub filesystem states");
          state = this.#nextGhFilesystem++;
          this.#ghFilesystems.set(owner, state);
        }
        if (this.exports.safe_bash_set_gh_state_owner(shell.sessionId, state) !== 0) {
          throw new Error("Could not bind GitHub filesystem state");
        }
      }
      if (state !== undefined) shell.restoreSession(state);
      for (const [name, value] of env) {
        shell.setEnv(name, value);
      }
      if (options.cwd !== undefined) shell._setBinding("\0cwd", options.cwd);
      const pi = options.capabilities?.predicateIdentity;
      if (pi?.effectiveUid !== undefined) shell._setBinding("\0euid", String(pi.effectiveUid));
      if (pi?.effectiveGid !== undefined) shell._setBinding("\0egid", String(pi.effectiveGid));
      if (options.limits) {
        const limits = options.limits;
        const sharedKeys = ["maxCommands", "maxLoopIterations", "maxSourceBytes", "maxParseUnits", "maxExpansionBytes", "maxExpansionFields", "maxPipelineStages", "maxPipelineBytes", "maxSubstitutionDepth", "maxFunctionDepth", "maxCpuMs"];
        if (sharedKeys.some(k => limits[k] !== undefined && limits[k] !== Infinity)) shell._setBinding("\0has_finite_shared_quota", "1");
      }
      const split = shell.commandLimits?.split?.maxFiles;
      const html = shell.commandLimits?.htmlToMarkdown?.maxInputBytes;
      if (split !== undefined) shell._setBinding("\0limit_split_max_files", String(split));
      if (html !== undefined) shell._setBinding("\0limit_html_to_markdown_max_input_bytes", String(html));
      if (fuseDriver(shell).hasJspi && shell.exports.safe_bash_enable_background(shell.sessionId) !== 0) {
        throw new Error("Could not enable background execution");
      }
      let stdinData = options.stdin ?? "";
      const asyncInput = stdinData && typeof stdinData === "object" && !(stdinData instanceof Uint8Array) && Symbol.asyncIterator in stdinData;
      if (this.#commands) {
        const definitions = this.#commands.list();
        if (definitions.length || this.#middleware.length) {
          if (typeof WebAssembly.Suspending !== "function" || typeof WebAssembly.promising !== "function") {
            throw new Error("Standalone JavaScript command handlers require WebAssembly Promise Integration");
          }
          commandFs = nativeFuseView(shell, false, domains);
          releaseCommands = bindHostCommands(shell, definitions, this.#commandContract, this.#diagnostics, scopeFuseFileSystem, this.#bindFileOutputBudget, commandFs, options, this.#middleware, this.#composeMiddleware, this.#creationUmask, failures, domains);
        }
      }
      if (hostWait) {
        timerHost = streamHost(shell.exports);
        if (shell.exports.safe_bash_set_sleep_wait(shell.sessionId, timerHost.slot) !== 0) throw Error("Could not bind sleep timer");
        if (!asyncInput) timerHost.jobs.set(shell.sessionId, {shell, signal:options.signal, top:shell.exports.__stack_pointer.value});
      }
      if (asyncInput && typeof WebAssembly.Suspending === "function" && typeof WebAssembly.promising === "function") {
        res = await execAsyncStdin(shell,script,stdinData,options.signal,failures);
      } else if (releaseCommands || releaseFs || timerHost || fuseDriver(shell).hasJspi) {
        const scriptBytes = shell._allocBytes(encoder.encode(script));
        let input;
        try {
          input = shell._allocBytes(typeof stdinData === "string" ? encoder.encode(stdinData) : stdinData);
          // A null pointer means omitted stdin; an explicit empty slice can borrow the script address.
          const ptr = input.ptr || (options.stdin === undefined ? 0 : scriptBytes.ptr);
          fuseDriver(shell).context.enter(undefined);
          await WebAssembly.promising(shell.exports.safe_bash_exec)(shell.sessionId,scriptBytes.ptr,scriptBytes.len,ptr,input.len);
          options.signal?.throwIfAborted();
          res = shell._execResult(failures);
        } finally { shell._freeBytes(scriptBytes); if (input) shell._freeBytes(input); }
      } else {
        if (asyncInput) {
          stdinData = await collectAsyncStdin(stdinData, options.signal, shell.exports.safe_bash_max_input_bytes(shell.sessionId) >>> 0);
          options.signal?.throwIfAborted();
        }
        res = shell.execSync(script, options.stdin === undefined ? undefined : stdinData);
      }
      elapsedMs = this.exports.safe_bash_last_elapsed_ms?.(shell.sessionId) >>> 0;
      if (state || options.onState || options.hooks || this.hooks) res.state = shell.snapshot(res.exitCode);
    } catch (error) { failed = true; throw error; }
    finally {
      timerHost?.jobs.delete(shell.sessionId);
      for (const retire of [releaseCommands, commandFs && (() => commandFs.destroy()), () => shell.dispose(), releaseFs]) {
        if (!retire) continue;
        try { await retire(); } catch (error) { failures.push(error); }
      }
      if (externalFs) domains.clear();
      if (failed) for (const error of failures) {
        try { options.onInternalError?.(error); } catch { /* Preserve the execution failure. */ }
      }
    }
    if (failures.length) throw failures[0];
    if (!hostWait && elapsedMs > 0 && res.exitCode !== 1) {
      const waitMs = Math.min(elapsedMs, 50);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    signal.throwIfAborted();
    if (options.stdout && typeof options.stdout.write === "function" && res.stdoutBytes.byteLength > 0) {
      await untilAbort(options.stdout.write(res.stdoutBytes), signal);
      signal.throwIfAborted();
    }
    if (options.stderr && typeof options.stderr.write === "function" && res.stderrBytes.byteLength > 0) {
      await untilAbort(options.stderr.write(res.stderrBytes), signal);
      signal.throwIfAborted();
    }
    if (options.captureOutput === false) {
      res.stdout = res.stderr = "";
      res.stdoutBytes = res.stderrBytes = new Uint8Array(0);
    }
    if (this.companionFactory && !this.forceNative) {
      // Hybrid execution only admits native scripts without per-call options.
      this._history.push(script);
    }
    if (res.state) {
      await options.onState?.(res.state, res);
      signal.throwIfAborted();
      await untilAbort((options.hooks?.afterExec ?? this.hooks?.afterExec)?.(res.state, res), signal);
      signal.throwIfAborted();
    }
    return res;
  }

  canRunNative(script, options) {
    if (!this.companionFactory || this.forceNative) {
      return true;
    }
    if (options && Object.keys(options).length > 0) {
      return false;
    }
    if (!/^[\x09\x0a\x20-\x7e]*$/.test(script)) {
      return false;
    }
    if (/[\\|&;<>()`$'"*?\]{}~!]/.test(script)) {
      return false;
    }
    const lines = script
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"));
    for (const line of lines) {
      const parts = line.split(/\s+/);
      const first = parts[0] ?? "";
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(first) && parts.length === 1) {
        continue;
      }
      if (!SAFE_DETERMINISTIC_CMDS.has(first)) {
        return false;
      }
    }
    return true;
  }

  #getCompanion() {
    return this.#companion ??= this.companionFactory?.();
  }

  _getOrCreateCompanionSync() {
    return this._companion ??= this.#getCompanion();
  }

  async _ensureCompanionSynced() {
    const comp = this._getOrCreateCompanionSync();
    if (!comp) return;
    if (!this._companionSyncPromise) {
      this._companionSyncPromise = (async () => {
        if (this.companionSeed) {
          await this.companionSeed(comp.fs);
        }
        for (const script of this._history) await comp.shell.exec(script);
        this._history.length = 0;
      })();
    }
    await this._companionSyncPromise;
  }

  #install(setup) {
    this.#pluginLifetime ??= new AbortController();
    this.#ready = (this.#ready ?? Promise.all([import("safe-bash-contracts/command"), import("safe-bash-contracts/runtime-control"), import("safe-bash-contracts/diagnostics"), import("safe-bash-contracts/filesystem-output-budget"), import("safe-bash-contracts/plugin")]).then(([commandContract, {creationUmask}, diagnostics, {bindFileOutputBudget}, {composeMiddleware}]) => {
      this.#creationUmask = creationUmask;
      this.#diagnostics = diagnostics;
      this.#commands = new commandContract.CommandRegistry();
      this.#commandContract = commandContract;
      this.#composeMiddleware = composeMiddleware;
      this.#bindFileOutputBudget = bindFileOutputBudget;
    })).then(setup);
    this.#ready.catch(() => {});
  }

  use(plugin) {
    this.#pluginLifetime?.signal.throwIfAborted();
    if (!this.sessionId) throw new Error("Shell is disposed");
    if (this.companionFactory) {
      this.forceNative = false;
      this._getOrCreateCompanionSync().shell.use(plugin);
    } else if (typeof plugin === "function") {
      this.#install(()=>{this.#middleware.push(plugin);});
    } else {
      if (typeof plugin?.setup !== "function") throw new TypeError("Expected a shell plugin with setup");
      this.#install(async () => {
        let active = true;
        try {
          await plugin.setup({commands:this.#commands, use: middleware => {
            if (this.#pluginLifetime.signal.aborted) throw new Error("Shell is disposed");
            if (typeof middleware !== "function") throw new TypeError("Expected middleware function");
            this.#middleware.push(middleware);
          }, registerFileSystem:(scheme, factory) => {
            if (this.#closed && !active) throw new Error("Shell is disposed");
            this.#registerFileSystem(scheme, factory);
          },
            provideCapabilities: defaults => {
              if (this.#pluginLifetime.signal.aborted) throw new Error("Shell is disposed");
              this.#providedCapabilities = {...this.#providedCapabilities,...defaults};
            },
          });
          this.#plugins.push(plugin);
        } finally { active = false; }
      });
    }
    return this;
  }

  register(cmd, options) {
    this.#pluginLifetime?.signal.throwIfAborted();
    if (!this.sessionId) throw new Error("Shell is disposed");
    if (this.companionFactory) {
      this.forceNative = false;
      this._getOrCreateCompanionSync().shell.register(cmd, options);
    } else this.#install(() => { this.#commands.register(cmd, options); });
    return this;
  }

  execSync(script, stdin) {
    if (this.#closed) throw new Error("Shell is disposed");
    this.#requireNativeFs();
    if (this.#ready) throw new Error("Use exec() after installing a JavaScript plugin");
    return super.execSync(script, stdin);
  }

  registerFileSystem(scheme, factory) {
    if (this.#closed || !this.sessionId) throw new Error("Shell is disposed");
    if (this.companionFactory) {
      this.#getCompanion().shell.registerFileSystem(scheme, factory);
      return;
    }
    this.#registerFileSystem(scheme, factory);
  }

  #registerFileSystem(scheme, factory) {
    if (!this.sessionId) throw new Error("Shell is disposed");
    if (!/^[a-z][a-z0-9+.-]*$/u.test(scheme)) throw new TypeError("Invalid filesystem scheme");
    if (this.#filesystems.has(scheme)) throw new Error(`Filesystem already registered: ${scheme}`);
    this.#filesystems.set(scheme, factory);
  }

  async createFileSystem(scheme, options = {}) {
    if (this.#closed || !this.sessionId) throw new Error("Shell is disposed");
    if (!this.companionFactory) {
      if (this.#ready) await this.#ready;
      const factory = this.#filesystems.get(scheme);
      if (!factory) throw new Error(`Unknown filesystem scheme: ${scheme}`);
      return factory(options);
    }
    if (!this.forceNative || this._companion) await this._ensureCompanionSynced();
    return this.#getCompanion().shell.createFileSystem(scheme, options);
  }

  createSession(initialState) {
    this.#pluginLifetime?.signal.throwIfAborted();
    if (this.companionFactory && !this.forceNative) {
      const comp = this._getOrCreateCompanionSync();
      const inner = comp.shell.createSession(initialState);
      const self = this;
      return {
        get state() {
          return inner.state;
        },
        set state(val) {
          inner.state = val;
        },
        dispose() { return inner.dispose(); },
        async exec(script, opts) {
          await self._ensureCompanionSynced();
          if (self.#hostRoot && opts?.fs == null) opts = {...opts, fs:self.#hostRoot};
          return opts === undefined ? inner.exec(script) : inner.exec(script, opts);
        },
      };
    }
    if (!this.sessionId) throw new Error("Shell is disposed");
    if (initialState && "rawHistory" in initialState) throw new TypeError("Command history cannot restore a shell session");
    const owner = this;
    const controller = new AbortController();
    this.#sessions.add(controller);
    let tail = Promise.resolve();
    const session = {
      state: initialState,
      async dispose() {
        controller.abort(new Error("Shell session is disposed"));
        owner.#sessions.delete(controller);
        await tail;
      },
      exec(script, opts = {}) {
        const turn = tail.then(() => {
          controller.signal.throwIfAborted();
          return owner.exec(script, {
            ...opts,
            signal: opts.signal ? AbortSignal.any([opts.signal, controller.signal]) : controller.signal,
            state: opts.state ?? session.state,
            async onState(state, result) {
              session.state = state;
              await opts.onState?.(state, result);
            },
          });
        });
        tail = turn.catch(() => {});
        return turn;
      },
    };
    return session;
  }

  dispose() {
    if (this.#disposal) return this.#disposal;
    this.#disposal = Promise.resolve().then(async () => {
      await Promise.allSettled([this.#ready, ...this.#executions]);
      const failures = [];
      const retire = async action => { try { await action(); } catch (error) { failures.push(error); } };
      for (const plugin of this.#plugins.splice(0).reverse()) await retire(() => plugin.dispose?.());
      const pluginFailures = failures.splice(0);
      this.#middleware.length = 0;
      this.#providedCapabilities = undefined;
      this.#filesystems.clear();
      await retire(() => this.#companionFs?.destroy());
      await retire(() => this.#companion?.shell.dispose());
      await retire(() => this.#hostRoot?.destroy());
      await retire(() => this.#hostDevices?.destroy());
      await retire(async () => {
        try { await this.#nativeFs?.destroy(); }
        catch (error) {
          // A raw host callback can retire the entire native session before
          // the wrapper closes. Its filesystem resources have already drained.
          if (!error?.[FS_ERROR_BRAND] || error.code !== "EBADF"
            || this.exports.safe_bash_session_snapshot?.(this.sessionId, 0) !== -1) throw error;
        }
      });
      await retire(() => super.dispose());
      this.#nativeDomains.clear();
      if (pluginFailures.length) throw new AggregateError([...failures, ...pluginFailures], "Plugin disposal failed");
      if (failures.length) throw failures[0];
    });
    void this.#stopExecutions();
    this.#pluginLifetime?.abort(new Error("Shell is disposed"));
    for (const controller of this.#sessions) controller.abort(new Error("Shell session is disposed"));
    this.#sessions.clear();
    return this.#disposal;
  }
}

export function createRustWasmBash(options = {}) {
  const loaded = createWasmInstance();
  return loaded instanceof Promise
    ? loaded.then(instance => new RustWasmBash(options, instance))
    : new RustWasmBash(options, loaded);
}
