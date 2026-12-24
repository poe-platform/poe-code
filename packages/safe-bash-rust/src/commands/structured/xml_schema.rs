//! Run the bundled libxml2 validator without JavaScript, host files or networking.
//! Guest instructions, memory and every Fuse read share the shell's budgets.
use super::{BuiltinOutcome, err_out, xml};
use crate::budget::{ExecutionBudget, alloc::AllocationScope};
use crate::commands::{CommandInput, operand_stat};
use crate::vfs::{
    bytes_to_stream_string, fuse::FuseFileSystem, fuse_runtime::*, path::absolute_operand,
};
use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::{Arc, OnceLock};
use wasmi::core::{LimiterError, ResourceLimiter};
use wasmi::{
    Config, Engine, ExternType, Linker, Memory, Module, Store, TypedFunc, TypedResumableCall, Val,
    WasmParams, WasmResults,
};

const FUEL_SLICE: u64 = 100_000;

fn module() -> Result<&'static Module, String> {
    static MODULE: OnceLock<Result<Module, String>> = OnceLock::new();
    MODULE
        .get_or_init(|| {
            let mut config = Config::default();
            config.consume_fuel(true);
            Module::new(
                &Engine::new(&config),
                include_bytes!("../../../../safe-bash-command-xmllint/vendor/libxml.wasm")
                    .as_slice(),
            )
            .map_err(|e| e.to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

enum File<'a> {
    Input {
        bytes: Vec<u8>,
        position: usize,
    },
    Output {
        path: String,
        target: Box<FusePublicationTarget<'a>>,
        bytes: Vec<u8>,
    },
}

struct Host<'a> {
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    cwd: &'a str,
    allocations: Arc<AllocationScope>,
    memory_bytes: usize,
    table_entries: usize,
    input_bytes: usize,
    output_bytes: usize,
    files: BTreeMap<i32, Rc<RefCell<File<'a>>>>,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    exit: Option<i32>,
}

impl ResourceLimiter for Host<'_> {
    fn instances(&self) -> usize {
        1
    }
    fn tables(&self) -> usize {
        1
    }
    fn memories(&self) -> usize {
        // Wasmi's instantiation admission also counts the already-created import.
        2
    }
    fn memory_growing(
        &mut self,
        _: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> Result<bool, LimiterError> {
        if desired > 32 * 1024 * 1024 || maximum.is_some_and(|max| desired > max) {
            return Ok(false);
        }
        self.allocations
            .reserve(desired.saturating_sub(self.memory_bytes))
            .map_err(|error| {
                self.budget.record_exceeded(error);
                LimiterError::ResourceLimiterDeniedAllocation
            })?;
        self.memory_bytes = self.memory_bytes.max(desired);
        Ok(true)
    }
    fn table_growing(
        &mut self,
        _: usize,
        desired: usize,
        maximum: Option<usize>,
    ) -> Result<bool, LimiterError> {
        if desired > 10_000 || maximum.is_some_and(|max| desired > max) {
            return Ok(false);
        }
        self.allocations
            .reserve(desired.saturating_sub(self.table_entries) * 16)
            .map_err(|error| {
                self.budget.record_exceeded(error);
                LimiterError::ResourceLimiterDeniedAllocation
            })?;
        self.table_entries = self.table_entries.max(desired);
        Ok(true)
    }
}

fn string(memory: &[u8], address: usize) -> Result<&str, String> {
    let bytes = memory.get(address..).ok_or("Invalid XML guest address")?;
    let length = bytes
        .iter()
        .position(|b| *b == 0)
        .ok_or("Invalid XML guest string")?;
    std::str::from_utf8(&bytes[..length]).map_err(|_| "XML filenames require valid UTF-8".into())
}

fn word(memory: &[u8], address: usize) -> Result<usize, String> {
    let bytes = memory
        .get(address..address + 4)
        .ok_or("Invalid XML guest address")?;
    Ok(u32::from_le_bytes(bytes.try_into().unwrap()) as usize)
}

fn put(memory: &mut [u8], address: usize, bytes: &[u8]) -> Result<(), String> {
    memory
        .get_mut(address..address + bytes.len())
        .ok_or("Invalid XML guest address")?
        .copy_from_slice(bytes);
    Ok(())
}

impl<'a> Host<'a> {
    fn open(&mut self, path: &str, flags: i32) -> Result<i32, String> {
        if self.files.len() >= 256 {
            return Ok(-33);
        } // EMFILE
        let path = absolute_operand(self.cwd, path);
        let file = if flags & 3 == 0 {
            let options = FuseReadOptions {
                resolution: self.budget.fuse_path_options(&path)?,
                max_bytes: Some(
                    self.budget
                        .limits
                        .max_input_bytes
                        .saturating_sub(self.input_bytes),
                ),
                ..Default::default()
            };
            let stream = run_fuse_future(read_fuse_file_stream(self.fs, path.as_bytes(), &options));
            let stream = match stream {
                Ok(stream) => stream,
                Err(error) => {
                    let error = crate::commands::operand_read_error(self.budget, error);
                    self.budget.check_cancelled()?;
                    self.budget.check_exceeded()?;
                    return if error.starts_with("EACCES") {
                        Ok(-2)
                    } else {
                        Ok(-44)
                    };
                }
            };
            let mut bytes = Vec::new();
            for chunk in stream {
                let chunk = chunk
                    .map_err(|error| crate::commands::operand_read_error(self.budget, error))?;
                self.allocations.reserve(chunk.len())?;
                self.input_bytes += chunk.len();
                bytes.extend_from_slice(&chunk);
            }
            File::Input { bytes, position: 0 }
        } else {
            let target = match xml::resolve_output(self.fs, self.budget, &path) {
                Ok(target) => target,
                Err(_) => {
                    self.budget.check_exceeded()?;
                    return Ok(-2);
                }
            };
            File::Output {
                path,
                target: Box::new(target),
                bytes: Vec::new(),
            }
        };
        let fd = (3..).find(|fd| !self.files.contains_key(fd)).unwrap();
        self.files.insert(fd, Rc::new(RefCell::new(file)));
        Ok(fd)
    }

    fn call(&mut self, name: &str, p: &[Val], memory: &mut [u8]) -> Result<i32, String> {
        self.budget.check_cancelled()?;
        let int = |i: usize| p[i].i32().unwrap();
        let ptr = |i: usize| int(i) as u32 as usize;
        match name {
            "exit" => {
                self.exit = Some(int(0));
                Err("XML guest exited".into())
            }
            "__syscall_openat" => {
                let path = string(memory, ptr(1))?;
                if int(0) != -100 && !path.starts_with('/') {
                    return Ok(-8);
                }
                self.open(path, int(2))
            }
            "__syscall_stat64" => {
                let path = absolute_operand(self.cwd, string(memory, ptr(0))?);
                let stat = match operand_stat(self.fs, self.budget, &path, true) {
                    Ok(stat) => stat,
                    Err(_) => {
                        self.budget.check_exceeded()?;
                        return Ok(-44);
                    }
                };
                let address = ptr(1);
                put(memory, address, &[0; 96])?;
                put(memory, address + 4, &stat.metadata.mode.to_le_bytes())?;
                put(memory, address + 8, &1u32.to_le_bytes())?;
                put(memory, address + 24, &stat.metadata.size.to_le_bytes())?;
                put(memory, address + 32, &4096u32.to_le_bytes())?;
                Ok(0)
            }
            "__syscall_dup" | "__syscall_fcntl64" => {
                if name == "__syscall_fcntl64" && int(1) != 0 {
                    return Ok(0);
                }
                let Some(file) = self.files.get(&int(0)).cloned() else {
                    return Ok(-8);
                };
                if self.files.len() >= 256 {
                    return Ok(-33);
                }
                let fd = (3..).find(|fd| !self.files.contains_key(fd)).unwrap();
                self.files.insert(fd, file);
                Ok(fd)
            }
            "__syscall_ioctl" => Ok(-59), // ENOTTY
            "_mmap_js" => Ok(-52),        // ENOSYS: libxml2 falls back to bounded reads.
            "_munmap_js" => Ok(0),
            "environ_sizes_get" => {
                put(memory, ptr(0), &0u32.to_le_bytes())?;
                put(memory, ptr(1), &0u32.to_le_bytes())?;
                Ok(0)
            }
            "environ_get" => Ok(0),
            "fd_close" => {
                if let Some(file) = self.files.remove(&int(0))
                    && let Ok(file) = Rc::try_unwrap(file)
                    && let File::Output {
                        path,
                        target,
                        bytes,
                    } = file.into_inner()
                {
                    xml::write_output(self.fs, self.budget, &path, *target, &bytes)?;
                    self.output_bytes -= bytes.len();
                }
                Ok(0)
            }
            "fd_seek" => {
                let Some(file) = self.files.get(&int(0)) else {
                    return Ok(8);
                };
                let mut file = file.borrow_mut();
                let File::Input { bytes, position } = &mut *file else {
                    return Ok(70);
                };
                let offset = p[1].i64().unwrap();
                let base = match int(2) {
                    0 => 0,
                    1 => *position as i64,
                    2 => bytes.len() as i64,
                    _ => return Ok(28),
                };
                let Some(next) = base.checked_add(offset).filter(|next| *next >= 0) else {
                    return Ok(28);
                };
                *position = next as usize;
                put(memory, ptr(3), &next.to_le_bytes())?;
                Ok(0)
            }
            "fd_read" | "fd_write" => {
                let mut total = 0u32;
                for i in 0..ptr(2) {
                    self.budget.check_cancelled()?;
                    let address = word(memory, ptr(1) + i * 8)?;
                    let length = word(memory, ptr(1) + i * 8 + 4)?;
                    let buffer = memory
                        .get_mut(address..address + length)
                        .ok_or("Invalid XML guest buffer")?;
                    if name == "fd_read" {
                        let Some(file) = self.files.get(&int(0)) else {
                            return Ok(8);
                        };
                        let mut file = file.borrow_mut();
                        let File::Input { bytes, position } = &mut *file else {
                            return Ok(8);
                        };
                        let count = buffer.len().min(bytes.len().saturating_sub(*position));
                        if count != 0 {
                            buffer[..count].copy_from_slice(&bytes[*position..*position + count]);
                        }
                        *position += count;
                        total += count as u32;
                        if count < length {
                            break;
                        }
                    } else {
                        if length
                            > self
                                .budget
                                .remaining_output_bytes()
                                .saturating_sub(self.output_bytes)
                        {
                            return Err(self.budget.record_exceeded(
                                crate::ShellLimits::limit_error(
                                    "maxOutputBytes",
                                    self.budget.limits.max_output_bytes,
                                ),
                            ));
                        }
                        self.allocations.reserve(length)?;
                        self.output_bytes += length;
                        match int(0) {
                            1 => self.stdout.extend_from_slice(buffer),
                            2 => self.stderr.extend_from_slice(buffer),
                            fd => {
                                let Some(file) = self.files.get(&fd) else {
                                    return Ok(8);
                                };
                                let mut file = file.borrow_mut();
                                let File::Output { bytes, .. } = &mut *file else {
                                    return Ok(8);
                                };
                                bytes.extend_from_slice(buffer);
                            }
                        }
                        total += length as u32;
                    }
                }
                put(memory, ptr(3), &total.to_le_bytes())?;
                Ok(0)
            }
            _ => Err(format!("Unsupported XML guest import: {name}")),
        }
    }
}

fn call<P: WasmParams, R: WasmResults>(
    store: &mut Store<Host<'_>>,
    function: TypedFunc<P, R>,
    args: P,
) -> Result<R, String> {
    store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
    let mut call = function.call_resumable(&mut *store, args);
    loop {
        store.data().budget.check_cancelled()?;
        match call {
            Ok(TypedResumableCall::Finished(result)) => return Ok(result),
            Ok(TypedResumableCall::OutOfFuel(invocation)) => {
                store.data().budget.tick_loop()?;
                store
                    .set_fuel(FUEL_SLICE.max(invocation.required_fuel()))
                    .map_err(|e| e.to_string())?;
                call = invocation.resume(&mut *store);
            }
            Ok(TypedResumableCall::HostTrap(trap)) => return Err(trap.host_error().to_string()),
            Err(error) => return Err(error.to_string()),
        }
    }
}

pub(super) fn execute(
    args: &[String],
    stdin: Option<CommandInput<'_>>,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let run = || -> Result<BuiltinOutcome, String> {
        budget.check_cancelled()?;
        let module = module()?;
        budget.check_cancelled()?;
        let allocations = budget.alloc_guard.scope();
        let input = if let Some(stdin) = stdin {
            let text = stdin.buffered()?;
            let length = crate::vfs::stream_byte_len(text);
            if length > budget.limits.max_input_bytes {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxInputBytes",
                    budget.limits.max_input_bytes,
                )));
            }
            allocations.reserve(length)?;
            crate::vfs::stream_string_to_bytes(text)
        } else {
            Vec::new()
        };
        let host = Host {
            fs,
            budget,
            cwd,
            allocations,
            memory_bytes: 0,
            table_entries: 0,
            input_bytes: input.len(),
            output_bytes: 0,
            files: [(
                0,
                Rc::new(RefCell::new(File::Input {
                    bytes: input,
                    position: 0,
                })),
            )]
            .into(),
            stdout: Vec::new(),
            stderr: Vec::new(),
            exit: None,
        };
        let mut store = Store::new(module.engine(), host);
        store.limiter(|host| host);
        let mut linker = Linker::<Host<'_>>::new(module.engine());
        let memory_type = module
            .imports()
            .find_map(|import| match import.ty() {
                ExternType::Memory(ty) => Some(*ty),
                _ => None,
            })
            .ok_or("Missing XML guest memory")?;
        let memory = Memory::new(&mut store, memory_type).map_err(|e| e.to_string())?;
        linker
            .define("env", "memory", memory)
            .map_err(|e| e.to_string())?;
        for import in module.imports() {
            let ExternType::Func(ty) = import.ty() else {
                continue;
            };
            let name = import.name().to_owned();
            linker
                .func_new(
                    import.module(),
                    import.name(),
                    ty.clone(),
                    move |mut caller, params, results| {
                        if name == "emscripten_resize_heap" {
                            let requested = params[0].i32().unwrap() as u32 as usize;
                            let pages = requested
                                .saturating_sub(memory.data_size(&caller))
                                .div_ceil(65536) as u64;
                            results[0] =
                                Val::I32(i32::from(memory.grow(&mut caller, pages).is_ok()));
                            return Ok(());
                        }
                        if name == "emscripten_date_now" {
                            results[0] = Val::F64(0.0.into());
                            return Ok(());
                        }
                        let (memory, host) = memory.data_and_store_mut(&mut caller);
                        let result = host
                            .call(&name, params, memory)
                            .map_err(wasmi::Error::new)?;
                        if let Some(output) = results.first_mut() {
                            *output = Val::I32(result);
                        }
                        Ok(())
                    },
                )
                .map_err(|e| e.to_string())?;
        }
        store.set_fuel(FUEL_SLICE).map_err(|e| e.to_string())?;
        let instance = linker
            .instantiate(&mut store, module)
            .and_then(|instance| instance.start(&mut store))
            .map_err(|e| e.to_string())?;
        let init = instance
            .get_typed_func::<(), ()>(&store, "__wasm_call_ctors")
            .map_err(|e| e.to_string())?;
        call(&mut store, init, ())?;
        let malloc = instance
            .get_typed_func::<i32, i32>(&store, "malloc")
            .map_err(|e| e.to_string())?;
        let argv: Vec<&str> = ["xmllint", "--nonet", "--nocatalogs"]
            .into_iter()
            .chain(args.iter().map(String::as_str))
            .collect();
        let pointers = call(&mut store, malloc, ((argv.len() + 1) * 4) as i32)? as usize;
        if pointers == 0 {
            return Err("XML argument memory limit exceeded".into());
        }
        for (index, arg) in argv.iter().enumerate() {
            if arg.contains('\0') {
                return Err("XML arguments cannot contain NUL".into());
            }
            let pointer = call(&mut store, malloc, (arg.len() + 1) as i32)? as usize;
            if pointer == 0 {
                return Err("XML argument memory limit exceeded".into());
            }
            let memory = memory.data_mut(&mut store);
            put(
                memory,
                pointers + index * 4,
                &(pointer as u32).to_le_bytes(),
            )?;
            put(memory, pointer, arg.as_bytes())?;
            put(memory, pointer + arg.len(), &[0])?;
        }
        put(
            memory.data_mut(&mut store),
            pointers + argv.len() * 4,
            &0u32.to_le_bytes(),
        )?;
        let main = instance
            .get_typed_func::<(i32, i32), i32>(&store, "__main_argc_argv")
            .map_err(|e| e.to_string())?;
        let result = call(&mut store, main, (argv.len() as i32, pointers as i32));
        let status = match result {
            Ok(code) => code,
            Err(_) if store.data().exit.is_some() => store.data().exit.unwrap(),
            Err(e) => return Err(e),
        };
        let host = store.data();
        Ok(BuiltinOutcome {
            stdout: bytes_to_stream_string(&host.stdout),
            stderr: bytes_to_stream_string(&host.stderr),
            exit_code: status,
        })
    };
    run().unwrap_or_else(|error| err_out(&format!("xmllint: {error}\n"), 5))
}
