//! Runs the existing QuickJS-NG artifact and Node compatibility sources in Rust.
use serde_json::{Value, json};
use std::sync::OnceLock;
use wasmi::{
    AsContextMut, Caller, Engine, ExternType, Instance, Linker, Memory, Module, Store, StoreLimits,
    StoreLimitsBuilder, Val,
};

type Result<T> = std::result::Result<T, String>;

mod native_compression;
include!(concat!(env!("OUT_DIR"), "/locales.rs"));

pub trait Host {
    fn read_file(&mut self, path: &Value) -> Result<Vec<u8>>;
    fn write_file(&mut self, args: &[Value], bytes: &[u8]) -> Result<Value>;
    fn decode(&self, bytes: &[u8], encoding: &str) -> Result<String>;
    fn call(&mut self, operation: &str, args: &[Value]) -> Result<Value>;
    fn check(&self) -> Result<()>;
    fn reserve(&self, bytes: usize) -> Result<()>;
    fn working_memory(&self, bytes: usize) -> Result<Box<dyn std::any::Any>>;
}

struct State<'a> {
    host: &'a mut dyn Host,
    time_origin: f64,
    instance: Option<Instance>,
    memory: Option<Memory>,
    limits: StoreLimits,
    exit: Option<i32>,
    fuel_remaining: u64,
    runtime: i32,
    failure: Option<String>,
}

impl wasmi::core::ResourceLimiter for State<'_> {
    fn instances(&self) -> usize {
        1
    }
    fn tables(&self) -> usize {
        1
    }
    fn memories(&self) -> usize {
        2 // The imported memory and the instance admission.
    }
    fn memory_growing(
        &mut self,
        current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> std::result::Result<bool, wasmi::core::LimiterError> {
        if !self.limits.memory_growing(current, desired, maximum)? {
            self.failure = Some("Node memory limit exceeded".into());
            return Ok(false);
        }
        self.host
            .reserve(desired - current)
            .map_err(|_| wasmi::core::LimiterError::ResourceLimiterDeniedAllocation)?;
        Ok(true)
    }
    fn table_growing(
        &mut self,
        current: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> std::result::Result<bool, wasmi::core::LimiterError> {
        self.limits.table_growing(current, desired, maximum)
    }
}

fn invoke<'a>(
    mut store: impl AsContextMut<Data = State<'a>>,
    name: &str,
    args: &[Val],
) -> Result<Vec<Val>> {
    let instance = store
        .as_context()
        .data()
        .instance
        .ok_or("QuickJS not initialized")?;
    let function = instance
        .get_func(&store, name)
        .ok_or_else(|| format!("QuickJS export {name} missing"))?;
    let mut results: Vec<_> = function
        .ty(&store)
        .results()
        .iter()
        .copied()
        .map(Val::default)
        .collect();
    let mut call = function.call_resumable(&mut store, args, &mut results);
    loop {
        match call.map_err(|e| e.to_string())? {
            wasmi::ResumableCall::Finished => break,
            wasmi::ResumableCall::HostTrap(trap) => return Err(trap.host_error().to_string()),
            wasmi::ResumableCall::OutOfFuel(invocation) => {
                store.as_context().data().host.check()?;
                let amount = 100_000_u64.max(invocation.required_fuel());
                let state = store.as_context_mut();
                if state.data().fuel_remaining < amount {
                    return Err("Node operation limit exceeded".into());
                }
                store.as_context_mut().data_mut().fuel_remaining -= amount;
                store
                    .as_context_mut()
                    .set_fuel(amount)
                    .map_err(|e| e.to_string())?;
                call = invocation.resume(&mut store, &mut results);
            }
        }
    }
    Ok(results)
}
fn int<'a>(
    mut store: impl AsContextMut<Data = State<'a>>,
    name: &str,
    args: &[i32],
) -> Result<i32> {
    let args: Vec<_> = args.iter().copied().map(Val::I32).collect();
    Ok(invoke(&mut store, name, &args)?
        .first()
        .and_then(Val::i32)
        .unwrap_or(0))
}
fn bytes<'a>(mut store: impl AsContextMut<Data = State<'a>>, bytes: &[u8]) -> Result<i32> {
    let ptr = int(&mut store, "x", &[(bytes.len() + 1) as i32])?;
    if ptr == 0 {
        return Err("Node memory limit exceeded".into());
    }
    let memory = store.as_context().data().memory.unwrap();
    memory
        .write(&mut store, ptr as usize, bytes)
        .map_err(|e| e.to_string())?;
    memory
        .write(&mut store, ptr as usize + bytes.len(), &[0])
        .map_err(|e| e.to_string())?;
    Ok(ptr)
}
fn cstring<'a>(store: impl wasmi::AsContext<Data = State<'a>>, ptr: i32) -> Result<String> {
    if ptr == 0 {
        return Err("Node memory limit exceeded".into());
    }
    let context = store.as_context();
    let data = context.data().memory.unwrap().data(&store);
    let tail = data.get(ptr as usize..).ok_or("Invalid QuickJS string")?;
    let length = tail
        .iter()
        .position(|b| *b == 0)
        .ok_or("Unterminated QuickJS string")?;
    Ok(String::from_utf8_lossy(&tail[..length]).into_owned())
}
fn string<'a>(
    mut store: impl AsContextMut<Data = State<'a>>,
    ctx: i32,
    value: i32,
) -> Result<String> {
    let ptr = int(&mut store, "da", &[ctx, value])?;
    let value = cstring(&store, ptr)?;
    int(&mut store, "W", &[ctx, ptr])?;
    Ok(value)
}
fn new_string<'a>(
    mut store: impl AsContextMut<Data = State<'a>>,
    ctx: i32,
    value: &str,
) -> Result<i32> {
    let ptr = bytes(&mut store, value.as_bytes())?;
    let result = int(&mut store, "ca", &[ctx, ptr]);
    int(&mut store, "Q", &[ptr])?;
    result
}

fn write_file(
    mut caller: wasmi::StoreContextMut<'_, State<'_>>,
    ctx: i32,
    argv: i32,
    args: &[Value],
) -> Result<Value> {
    let size = args
        .get(1)
        .and_then(Value::as_u64)
        .and_then(|size| usize::try_from(size).ok())
        .ok_or("EINVAL: expected byte length")?;
    let _memory = caller.data().host.working_memory(size)?;
    let mut data = vec![0; size];
    let callback = int(&mut caller, "Ia", &[argv, 2])?;
    let undefined = int(&mut caller, "G", &[])?;
    for offset in (0..size).step_by(65536) {
        caller.data().host.check()?;
        let index = invoke(
            &mut caller,
            "aa",
            &[Val::I32(ctx), Val::F64((offset as f64).into())],
        )?[0]
            .i32()
            .unwrap();
        let params = bytes(&mut caller, &index.to_le_bytes())?;
        let chunk = int(&mut caller, "qa", &[ctx, callback, undefined, 1, params]);
        int(&mut caller, "Q", &[params])?;
        int(&mut caller, "T", &[ctx, index])?;
        let chunk = checked(&mut caller, ctx, chunk?)?;
        let result = (|| {
            let length = int(&mut caller, "fa", &[ctx, chunk])? as u32 as usize;
            if length != (size - offset).min(65536) {
                return Err("EINVAL: invalid file transfer length".into());
            }
            // QTS_GetArrayBuffer returns a copy in the metered Wasmi memory.
            // Release both the copy and the guest handle before requesting more.
            let ptr = int(&mut caller, "ea", &[ctx, chunk])?;
            if ptr == 0 {
                return Err("Node memory limit exceeded".into());
            }
            let memory = caller.data().memory.unwrap();
            let result = memory
                .read(
                    &caller,
                    ptr as u32 as usize,
                    &mut data[offset..offset + length],
                )
                .map_err(|e| e.to_string());
            int(&mut caller, "Q", &[ptr])?;
            result
        })();
        int(&mut caller, "T", &[ctx, chunk])?;
        result?;
    }
    caller.data_mut().host.write_file(args, &data)
}

fn import(
    mut caller: Caller<'_, State<'_>>,
    name: &str,
    args: &[Val],
    results: &mut [Val],
) -> std::result::Result<(), wasmi::Error> {
    let get = |index: usize| args[index].i32().unwrap_or(0);
    let result: Result<i32> = (|| match name {
        "h" => {
            caller.data().host.check()?;
            Ok(i32::from(caller.data().exit.is_some()))
        }
        "j" => {
            let ctx = get(0);
            let argv = get(3);
            let operation = int(&mut caller, "Ia", &[argv, 0])?;
            let payload = int(&mut caller, "Ia", &[argv, 1])?;
            let operation = string(&mut caller, ctx, operation)?;
            let payload = string(&mut caller, ctx, payload)?;
            let values: Vec<Value> = serde_json::from_str(&payload).map_err(|e| e.to_string())?;
            if operation == "exit" {
                caller.data_mut().exit = Some(values[0].as_i64().unwrap_or(0) as i32);
                return Err("Node process exited".into());
            }
            caller.data().host.check()?;
            if operation == "performanceNow" {
                let now = caller
                    .data_mut()
                    .host
                    .call("time", &[])?
                    .as_f64()
                    .ok_or("Invalid clock")?;
                let elapsed = now - caller.data().time_origin;
                return new_string(&mut caller, ctx, &json!({"value":elapsed}).to_string());
            }
            if operation == "localeData" {
                let data = locale_data(values.first().and_then(Value::as_str).unwrap_or(""))
                    .map(|data| {
                        miniz_oxide::inflate::decompress_to_vec_zlib(data)
                            .map_err(|_| "Invalid locale data".to_owned())
                    })
                    .transpose()?;
                let source = data.as_ref().map(|data| String::from_utf8_lossy(data));
                return new_string(&mut caller, ctx, &json!({"value":source}).to_string());
            }
            let service = match operation.as_str() {
                "subtle" => Some("subtle"),
                "dateTimeFormat" => Some("intl"),
                "zlibOpen" | "zlibPush" | "zlibNext" | "zlibClose" | "zlibSync" => Some("codecs"),
                _ => None,
            };
            if let Some(name) = service {
                let expression = format!(
                    "(async()=>{{try{{return JSON.stringify({{value:await __services[{}]({}, {})}})}}catch(e){{return JSON.stringify({{error:{{message:e.message,name:e.name,code:e.code}}}})}}}})()",
                    json!(name),
                    json!(operation),
                    json!(values)
                );
                let promise = eval(
                    &mut caller,
                    ctx,
                    &expression,
                    "[native service call]",
                    false,
                    0,
                )?;
                while int(&mut caller, "Aa", &[ctx, promise])? == 0 {
                    let runtime = caller.data().runtime;
                    if int(&mut caller, "ja", &[runtime])? == 0 {
                        return Err("Native Node service did not settle".into());
                    }
                    let context = bytes(&mut caller, &[0; 4])?;
                    let value = int(&mut caller, "ka", &[runtime, 1, context])?;
                    int(&mut caller, "Q", &[context])?;
                    let value = checked(&mut caller, ctx, value)?;
                    int(&mut caller, "T", &[ctx, value])?;
                }
                let value = int(&mut caller, "Ba", &[ctx, promise])?;
                let response = string(&mut caller, ctx, value)?;
                for value in [value, promise] {
                    int(&mut caller, "T", &[ctx, value])?;
                }
                return new_string(&mut caller, ctx, &response);
            }
            let mut _decode_memory = None;
            let result = if operation == "read" {
                match caller
                    .data_mut()
                    .host
                    .read_file(values.first().unwrap_or(&Value::Null))
                {
                    Ok(data) => {
                        let _memory = caller.data().host.working_memory(data.len())?;
                        let ptr = bytes(&mut caller, &data)?;
                        // QTS_NewArrayBuffer takes ownership of the allocation. The
                        // shared runtime copies it into a guest-owned Buffer.
                        let value = int(&mut caller, "$", &[ctx, ptr, data.len() as i32])?;
                        return checked(&mut caller, ctx, value);
                    }
                    Err(error) => Err(error),
                }
            } else if operation == "decode" {
                let buffer = int(&mut caller, "Ia", &[argv, 2])?;
                let length = int(&mut caller, "fa", &[ctx, buffer])? as u32 as usize;
                // Cover the decoded string and its JSON response. The input
                // allocation is inside the already-metered Wasmi memory.
                _decode_memory = Some(
                    caller
                        .data()
                        .host
                        .working_memory(length.saturating_mul(9))?,
                );
                let ptr = int(&mut caller, "ea", &[ctx, buffer])?;
                if ptr == 0 && length != 0 {
                    return Err("Node memory limit exceeded".into());
                }
                let memory = caller.data().memory.unwrap();
                let result = memory
                    .data(&caller)
                    .get(ptr as u32 as usize..)
                    .and_then(|data| data.get(..length))
                    .ok_or_else(|| "Invalid QuickJS buffer".to_owned())
                    .and_then(|data| {
                        caller.data().host.decode(
                            data,
                            values.first().and_then(Value::as_str).unwrap_or("utf8"),
                        )
                    })
                    .map(Value::String);
                // QTS_GetArrayBuffer returns a copy owned by the caller.
                int(&mut caller, "Q", &[ptr])?;
                result
            } else if operation == "fileWrite" {
                // Keep one host write even when the guest transfer spans chunks.
                write_file(caller.as_context_mut(), ctx, argv, &values)
            } else if operation == "brotli" {
                native_compression::run(caller.data_mut().host, &values)
            } else {
                caller.data_mut().host.call(&operation, &values)
            };
            let response = match result {
                Ok(value) => json!({"value":value}),
                Err(error) => {
                    json!({"error":{"code":error.split(':').next().unwrap_or("EIO"),"message":error}})
                }
            };
            new_string(&mut caller, ctx, &response.to_string())
        }
        "f" => {
            let ctx = get(1);
            let base = cstring(&caller, get(2))?;
            let name = cstring(&caller, get(3))?;
            let source = format!(
                "__modules.resolve({}, {}, 'import')",
                json!(name),
                json!(if base.starts_with('/') {
                    base
                } else {
                    "/[eval]".into()
                })
            );
            let value = eval(&mut caller, ctx, &source, "[resolve]", false, 0)?;
            let name = string(&mut caller, ctx, value)?;
            int(&mut caller, "T", &[ctx, value])?;
            bytes(&mut caller, name.as_bytes())
        }
        "g" => {
            let ctx = get(1);
            let name = cstring(&caller, get(2))?;
            let expression = format!(
                "JSON.stringify(__builtinExports[{}] ?? null)",
                json!(name.strip_prefix("node:").unwrap_or(&name))
            );
            let value = eval(&mut caller, ctx, &expression, "[module exports]", false, 0)?;
            let exports: Value = serde_json::from_str(&string(&mut caller, ctx, value)?)
                .map_err(|e| e.to_string())?;
            int(&mut caller, "T", &[ctx, value])?;
            let source = if let Some(exports) = exports.as_array() {
                let mut source = format!(
                    "const value = globalThis.require({}); export default value;\n",
                    json!(name)
                );
                for (index, name) in exports
                    .iter()
                    .filter(|v| v.as_str() != Some("default"))
                    .enumerate()
                {
                    source.push_str(&format!(
                        "const e{index} = value[{name}]; export {{e{index} as {name}}};\n"
                    ));
                }
                source
            } else {
                let expression = format!("__modules.format({}) ?? ''", json!(name));
                let value = eval(&mut caller, ctx, &expression, "[module format]", false, 0)?;
                let format = string(&mut caller, ctx, value)?;
                int(&mut caller, "T", &[ctx, value])?;
                if format == "commonjs" || format == "json" {
                    format!("export default globalThis.require({});", json!(name))
                } else {
                    caller
                        .data_mut()
                        .host
                        .call("source", &[json!(name)])?
                        .as_str()
                        .ok_or("Invalid module source")?
                        .to_owned()
                }
            };
            bytes(&mut caller, source.as_bytes())
        }
        "k" => {
            let memory = caller.data().memory.unwrap();
            let current = memory.data_size(&caller);
            let wanted = get(0) as u32 as usize;
            let pages = wanted.saturating_sub(current).div_ceil(65536);
            memory
                .grow(&mut caller, pages as u64)
                .map_err(|_| "Node memory limit exceeded".to_string())?;
            Ok(1)
        }
        "p" => {
            let time = caller
                .data_mut()
                .host
                .call("wallTime", &[])?
                .as_f64()
                .ok_or("Invalid clock")?;
            if let Some(result) = results.first_mut() {
                *result = Val::F64(time.into());
            }
            Ok(0)
        }
        "q" => {
            let memory = caller.data().memory.unwrap();
            let time = caller
                .data_mut()
                .host
                .call(if get(0) == 0 { "wallTime" } else { "time" }, &[])?
                .as_f64()
                .ok_or("Invalid clock")?;
            memory
                .write(
                    &mut caller,
                    get(2) as usize,
                    &((time * 1_000_000.0) as u64).to_le_bytes(),
                )
                .map_err(|e| e.to_string())?;
            Ok(0)
        }
        "m" => {
            let seconds = args[0].i64().ok_or("Invalid local time")?;
            let fields = caller
                .data_mut()
                .host
                .call("localtime", &[json!(seconds)])?;
            let memory = caller.data().memory.unwrap();
            for (index, value) in fields
                .as_array()
                .ok_or("Invalid local time fields")?
                .iter()
                .enumerate()
            {
                memory
                    .write(
                        &mut caller,
                        get(1) as usize + index * 4,
                        &(value.as_i64().unwrap_or(0) as i32).to_le_bytes(),
                    )
                    .map_err(|e| e.to_string())?;
            }
            Ok(0)
        }
        "n" => {
            let memory = caller.data().memory.unwrap();
            for index in 0..2 {
                memory
                    .write(&mut caller, get(index) as usize, &0_i32.to_le_bytes())
                    .map_err(|e| e.to_string())?;
            }
            for index in 2..4 {
                memory
                    .write(&mut caller, get(index) as usize, b"UTC\0")
                    .map_err(|e| e.to_string())?;
            }
            Ok(0)
        }
        "u" | "v" | "l" => Ok(0),
        "e" => {
            let memory = caller.data().memory.unwrap();
            for index in 0..2 {
                memory
                    .write(&mut caller, get(index) as usize, &0_u32.to_le_bytes())
                    .map_err(|e| e.to_string())?;
            }
            Ok(0)
        }
        "d" => Ok(0),
        "c" | "o" => Ok(52),
        "b" | "r" => Err("QuickJS aborted (memory or internal limit)".into()),
        _ => Err(format!("Unsupported QuickJS import {name}")),
    })();
    match result {
        Ok(value) => {
            if let Some(Val::I32(result)) = results.first_mut() {
                *result = value;
            }
            Ok(())
        }
        Err(error) => Err(wasmi::Error::new(error)),
    }
}

fn checked<'a>(
    mut store: impl AsContextMut<Data = State<'a>>,
    ctx: i32,
    value: i32,
) -> Result<i32> {
    let exception = int(&mut store, "ra", &[ctx, value])?;
    if exception != 0 {
        let message = string(&mut store, ctx, exception)
            .unwrap_or_else(|_| "Node memory limit exceeded".into());
        int(&mut store, "T", &[ctx, exception])?;
        int(&mut store, "T", &[ctx, value])?;
        return Err(message);
    }
    Ok(value)
}
fn eval<'a>(
    mut store: impl AsContextMut<Data = State<'a>>,
    ctx: i32,
    source: &str,
    filename: &str,
    detect: bool,
    flags: i32,
) -> Result<i32> {
    let code = bytes(&mut store, source.as_bytes())?;
    let filename = bytes(&mut store, filename.as_bytes())?;
    let value = int(
        &mut store,
        "ta",
        &[
            ctx,
            code,
            source.len() as i32,
            filename,
            i32::from(detect),
            flags,
        ],
    );
    int(&mut store, "Q", &[code])?;
    int(&mut store, "Q", &[filename])?;
    checked(&mut store, ctx, value?)
}

pub fn execute(
    host: &mut dyn Host,
    source: &str,
    configuration: Value,
    memory_bytes: usize,
    fuel: u64,
) -> Result<i32> {
    let time_origin = host.call("time", &[])?.as_f64().ok_or("Invalid clock")?;
    static ENGINE: OnceLock<std::result::Result<(Engine, Module), String>> = OnceLock::new();
    let (engine, module) = ENGINE
        .get_or_init(|| {
            let mut config = wasmi::Config::default();
            config.consume_fuel(true);
            config.set_stack_limits(wasmi::StackLimits::new(1024, 1024 * 1024, 8192).unwrap());
            let engine = Engine::new(&config);
            let module = Module::new(
                &engine,
                include_bytes!(concat!(env!("OUT_DIR"), "/quickjs.wasm")).as_slice(),
            )
            .map_err(|e| e.to_string())?;
            Ok((engine, module))
        })
        .as_ref()
        .map_err(Clone::clone)?;
    host.reserve(8 * 1024 * 1024)?;
    let mut store = Store::new(
        engine,
        State {
            host,
            time_origin,
            instance: None,
            memory: None,
            limits: StoreLimitsBuilder::new().memory_size(memory_bytes).build(),
            exit: None,
            fuel_remaining: fuel.saturating_sub(100_000),
            runtime: 0,
            failure: None,
        },
    );
    store.limiter(|s| s);
    store
        .set_fuel(fuel.min(100_000))
        .map_err(|e| e.to_string())?;
    let mut linker = Linker::new(engine);
    for item in module.imports() {
        match item.ty() {
            ExternType::Memory(ty) => {
                let memory = Memory::new(&mut store, *ty).map_err(|e| e.to_string())?;
                store.data_mut().memory = Some(memory);
                linker
                    .define(item.module(), item.name(), memory)
                    .map_err(|e| e.to_string())?;
            }
            ExternType::Func(ty) => {
                let name = item.name().to_owned();
                linker
                    .func_new(
                        item.module(),
                        item.name(),
                        ty.clone(),
                        move |caller, args, results| import(caller, &name, args, results),
                    )
                    .map_err(|e| e.to_string())?;
            }
            _ => return Err("Unsupported QuickJS import type".into()),
        }
    }
    let instance = linker
        .instantiate(&mut store, module)
        .map_err(|e| e.to_string())?
        .start(&mut store)
        .map_err(|e| e.to_string())?;
    store.data_mut().instance = Some(instance);
    int(&mut store, "w", &[])?;
    static SNAPSHOT: OnceLock<std::result::Result<Vec<u8>, String>> = OnceLock::new();
    let snapshot = SNAPSHOT
        .get_or_init(|| {
            miniz_oxide::inflate::decompress_to_vec_zlib(include_bytes!(concat!(
                env!("OUT_DIR"),
                "/snapshot.bin"
            )))
            .map_err(|_| "Invalid Node initialization image".into())
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let runtime = i32::from_le_bytes(snapshot[0..4].try_into().unwrap());
    let ctx = i32::from_le_bytes(snapshot[4..8].try_into().unwrap());
    let memory = store.data().memory.unwrap();
    let size = memory.data_size(&store);
    if snapshot.len() - 8 > size {
        memory
            .grow(
                &mut store,
                (snapshot.len() - 8 - size).div_ceil(65536) as u64,
            )
            .map_err(|_| "Node memory limit exceeded")?;
    }
    memory
        .write(&mut store, 0, &snapshot[8..])
        .map_err(|e| e.to_string())?;
    int(
        &mut store,
        "A",
        &[runtime, memory_bytes.min(i32::MAX as usize) as i32],
    )?;
    run(&mut store, runtime, ctx, source, configuration)
}

fn run(
    store: &mut Store<State<'_>>,
    runtime: i32,
    ctx: i32,
    source: &str,
    mut configuration: Value,
) -> Result<i32> {
    store.data_mut().runtime = runtime;
    let result = (|| {
        let mut source = source.to_owned();
        let mut selected = Value::Null;
        if let Some(args) = configuration.get("args") {
            let expression = format!(
                "JSON.stringify(__node.nodeInvocation({args},{{version:'v22.0.0'}},false))"
            );
            let value = eval(&mut *store, ctx, &expression, "[node options]", false, 0)
                .map_err(|e| format!("node usage: {e}"))?;
            selected = serde_json::from_str(&string(&mut *store, ctx, value)?)
                .map_err(|e| e.to_string())?;
            int(&mut *store, "T", &[ctx, value])?;
            if selected["help"] == true || selected["output"].is_string() {
                let output = selected["output"].as_str().unwrap_or(
                    "Usage: node [--check | -e SOURCE | -p EXPRESSION] [FILE | -] [ARG...]\n",
                );
                store
                    .data_mut()
                    .host
                    .call("output", &[json!(output), json!(false)])?;
                return Ok(0);
            }
            let file = selected["file"].as_str().unwrap_or("-");
            let filename = if selected["source"].is_string() {
                source = selected["source"].as_str().unwrap().into();
                "[eval]".into()
            } else if file == "-" {
                store.data_mut().host.call("inputClose", &[])?;
                "[stdin]".into()
            } else {
                if selected["inputType"].is_string() {
                    return Err(
                        "node usage: --input-type can only be used with eval or stdin".into(),
                    );
                }
                let expression = format!(
                    "__node.resolvePath({}, {})",
                    configuration["cwd"],
                    json!(file)
                );
                let value = eval(&mut *store, ctx, &expression, "[node path]", false, 0)?;
                let filename = string(&mut *store, ctx, value)?;
                int(&mut *store, "T", &[ctx, value])?;
                source = store
                    .data_mut()
                    .host
                    .call("readSource", &[json!(filename)])?
                    .as_str()
                    .ok_or("Invalid source")?
                    .to_owned();
                filename
            };
            let mut argv = vec![json!("/virtual/bin/node")];
            if filename != "[eval]" {
                argv.push(json!(filename));
            }
            argv.extend(selected["args"].as_array().cloned().unwrap_or_default());
            configuration["argv"] = json!(argv);
            configuration["filename"] = json!(filename);
        }

        let setup = format!(
            "Object.assign(__config, {}); process.env=__config.env; process.argv=__config.argv; __filename=__config.filename; __dirname=__filename.startsWith('/')?require('path').dirname(__filename):__config.cwd; delete require.cache['/[entry]']; module.filename=__filename.startsWith('/')?__filename:require('path').resolve(__config.cwd,__filename); require.cache[module.filename]=module;",
            configuration
        );
        let value = eval(&mut *store, ctx, &setup, "[node configuration]", false, 0)?;
        int(&mut *store, "T", &[ctx, value])?;
        if let Some(files) = selected["envFiles"]
            .as_array()
            .filter(|files| !files.is_empty())
        {
            let expression = format!(
                "process.env=__node.nodeEnvironment({},process.env,process.cwd(),path=>require('fs').readFileSync(path,'utf8'),{{throwIfAborted(){{}}}},Number.MAX_SAFE_INTEGER)",
                json!(files)
            );
            let value = eval(
                &mut *store,
                ctx,
                &expression,
                "[node environment]",
                false,
                0,
            )?;
            int(&mut *store, "T", &[ctx, value])?;
        }
        if let Some(preloads) = selected["preloads"].as_array() {
            for preload in preloads {
                let value = eval(
                    &mut *store,
                    ctx,
                    &format!("require({preload})"),
                    "[preload]",
                    false,
                    0,
                )?;
                int(&mut *store, "T", &[ctx, value])?;
            }
        }
        store
            .data_mut()
            .host
            .call("sourceBytes", &[json!(source.len())])?;
        let filename = configuration["filename"].as_str().unwrap_or("[eval]");
        if source.starts_with("#!") {
            source = source
                .find('\n')
                .map_or("", |end| &source[end..])
                .to_owned();
        }
        let mut module_mode = selected["inputType"] == "module";
        if filename.starts_with('/') {
            let expression = format!("__modules.format({}) ?? ''", json!(filename));
            let value = eval(&mut *store, ctx, &expression, "[entry format]", false, 0)?;
            module_mode |= string(&mut *store, ctx, value)? == "module";
            int(&mut *store, "T", &[ctx, value])?;
        }
        if selected["print"] == true {
            source = format!("console.log(({source}));");
        }
        let flags = i32::from(module_mode) | if selected["check"] == true { 32 } else { 0 };
        let entry = eval(
            &mut *store,
            ctx,
            &source,
            filename,
            selected["inputType"].is_null(),
            flags,
        )?;
        if selected["check"] == true {
            int(&mut *store, "T", &[ctx, entry])?;
            return Ok(0);
        }
        let mut before_exit = false;
        loop {
            store.data().host.check()?;
            let value = eval(&mut *store, ctx, "__ticks()", "[node ticks]", false, 0)?;
            int(&mut *store, "T", &[ctx, value])?;
            while int(&mut *store, "ja", &[runtime])? != 0 {
                let context = bytes(&mut *store, &[0; 4])?;
                let value = int(&mut *store, "ka", &[runtime, 1, context])?;
                int(&mut *store, "Q", &[context])?;
                let value = checked(&mut *store, ctx, value)?;
                int(&mut *store, "T", &[ctx, value])?;
            }
            let value = eval(
                &mut *store,
                ctx,
                "__drain() ? 1 : 0",
                "[node tasks]",
                false,
                0,
            )?;
            let more = invoke(&mut *store, "ba", &[Val::I32(ctx), Val::I32(value)])?[0]
                .f64()
                .unwrap()
                .to_float()
                != 0.0;
            int(&mut *store, "T", &[ctx, value])?;
            if !more {
                if before_exit {
                    break;
                }
                let value = eval(
                    &mut *store,
                    ctx,
                    "process.emit('beforeExit',process.exitCode ?? 0)",
                    "[beforeExit]",
                    false,
                    0,
                )?;
                int(&mut *store, "T", &[ctx, value])?;
                before_exit = true;
            } else {
                before_exit = false;
            }
        }
        let rejection = int(&mut *store, "N", &[ctx])?;
        if rejection != 0 {
            let error = string(&mut *store, ctx, rejection)?;
            int(&mut *store, "T", &[ctx, rejection])?;
            return Err(error);
        }
        let pending = int(&mut *store, "Aa", &[ctx, entry])? == 0;
        int(&mut *store, "T", &[ctx, entry])?;
        let value = eval(
            &mut *store,
            ctx,
            &format!(
                "process.exitCode ??= {}; process.emit('exit', process.exitCode); process.exitCode",
                if pending { 13 } else { 0 }
            ),
            "[node exit]",
            false,
            0,
        )?;
        let code = invoke(&mut *store, "ba", &[Val::I32(ctx), Val::I32(value)])?[0]
            .f64()
            .unwrap()
            .to_float() as i32;
        int(&mut *store, "T", &[ctx, value])?;
        Ok(code & 255)
    })();
    let exit = store.data().exit;
    // The entire WASM store owns the engine, context and all guest allocations.
    // Dropping it also tears down trapped/terminated executions.
    if let Some(failure) = &store.data().failure {
        return Err(failure.clone());
    }
    exit.map(|code| Ok(code & 255)).unwrap_or(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[derive(Default)]
    struct Output(String, f64);
    impl Host for Output {
        fn read_file(&mut self, _: &Value) -> Result<Vec<u8>> {
            Err("ENOENT: no test file".into())
        }
        fn write_file(&mut self, _: &[Value], _: &[u8]) -> Result<Value> {
            Err("EBADF: no test file".into())
        }
        fn decode(&self, bytes: &[u8], _: &str) -> Result<String> {
            Ok(String::from_utf8_lossy(bytes).into_owned())
        }
        fn check(&self) -> Result<()> {
            Ok(())
        }
        fn working_memory(&self, _: usize) -> Result<Box<dyn std::any::Any>> {
            Ok(Box::new(()))
        }
        fn reserve(&self, _: usize) -> Result<()> {
            Ok(())
        }
        fn call(&mut self, op: &str, args: &[Value]) -> Result<Value> {
            match op {
                "sourceBytes" => Ok(Value::Null),
                "childPoll" => Ok(json!([])),
                "childPending" => Ok(json!(false)),
                "wallTime" => Ok(json!(0)),
                "time" => Ok(json!(self.1)),
                "encode" => Ok(json!(args[0].as_str().unwrap().as_bytes())),
                "output" => {
                    let bytes: Vec<u8> = args[0]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|v| v.as_u64().unwrap() as u8)
                        .collect();
                    self.0.push_str(std::str::from_utf8(&bytes).unwrap());
                    if bytes == b"advance\n" {
                        self.1 += 0.25;
                    }
                    Ok(Value::Null)
                }
                "dirname" => Ok(json!("/")),
                "path" | "resolve" => Ok(json!("/[eval]")),
                _ => Err(format!("unexpected operation: {op}")),
            }
        }
    }
    #[test]
    fn pinned_quickjs_runs_shared_node_bootstrap() {
        let mut host = Output::default();
        let result = execute(
            &mut host,
            "console.log(6 * 7)",
            json!({"cwd":"/","env":{},"argv":["node"],"filename":"[eval]","moduleMode":false}),
            64 * 1024 * 1024,
            10_000_000_000,
        );
        assert_eq!(result, Ok(0));
        assert_eq!(host.0, "42\n");
        host.0.clear();
        let result = execute(
            &mut host,
            "console.log(process.env.FRESH); globalThis.leak=42",
            json!({"cwd":"/","env":{"FRESH":"yes"},"argv":["node"],"filename":"[eval]","moduleMode":false}),
            64 * 1024 * 1024,
            10_000_000_000,
        );
        assert_eq!(result, Ok(0));
        assert_eq!(host.0, "yes\n");
        host.0.clear();
        let result = execute(
            &mut host,
            "console.log(typeof leak)",
            json!({"cwd":"/","env":{},"argv":["node"],"filename":"[eval]","moduleMode":false}),
            64 * 1024 * 1024,
            10_000_000_000,
        );
        assert_eq!(result, Ok(0));
        assert_eq!(host.0, "undefined\n");
    }
    #[test]
    fn performance_now_uses_the_native_invocation_clock() {
        let mut host = Output(String::new(), 12345.5);
        for _ in 0..2 {
            host.0.clear();
            let result = execute(
                &mut host,
                "const {performance:p}=require('node:perf_hooks'); const a=p.now(); console.log('advance'); const b=p.now(); console.log(a,b-a,Number.isFinite(b)&&b>=a); console.log(require('node:path').sep)",
                json!({"cwd":"/","env":{},"argv":["node"],"filename":"[eval]","moduleMode":false}),
                64 * 1024 * 1024,
                10_000_000_000,
            );
            assert_eq!(result, Ok(0));
            assert_eq!(host.0, "advance\n0 0.25 true\n/\n");
        }
    }
    #[test]
    fn v8_serialization_roundtrips_in_the_native_guest() {
        let mut host = Output::default();
        let result = execute(
            &mut host,
            "const v=require('node:v8');const value={n:12n,m:new Map([['a',1]])};value.self=value;const x=v.deserialize(v.serialize(value));console.log(x.n===12n && x.m.get('a')===1 && x.self===x);console.log(structuredClone(value).n===12n,typeof process.binding)",
            json!({"cwd":"/","env":{},"argv":["node"],"filename":"[eval]","moduleMode":false}),
            64 * 1024 * 1024,
            10_000_000_000,
        );
        assert_eq!(result, Ok(0));
        assert_eq!(host.0, "true\ntrue undefined\n");
    }
    #[test]
    fn portable_intl_preserves_dates_calendars_and_locale_names() {
        for (source, expected) in [
            (
                "const f=new Intl.DateTimeFormat('en-US-u-ca-iso8601',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});const p=Object.fromEntries(f.formatToParts(new Date('2024-03-10T10:00:00Z')).map(p=>[p.type,p.value]));console.log(p.year,p.month,p.day,p.hour,f.resolvedOptions().calendar)",
                "2024 03 10 03 iso8601\n",
            ),
            (
                "console.log(new Intl.DateTimeFormat('fr-FR',{timeZone:'UTC',month:'long'}).format(0))",
                "janvier\n",
            ),
        ] {
            let mut host = Output::default();
            let result = execute(
                &mut host,
                source,
                json!({"cwd":"/","env":{},"argv":["node"],"filename":"[eval]","moduleMode":false}),
                64 * 1024 * 1024,
                10_000_000_000,
            );
            assert_eq!(result, Ok(0), "{source}");
            assert_eq!(host.0, expected);
        }
    }
}
