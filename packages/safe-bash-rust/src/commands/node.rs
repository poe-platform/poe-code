use super::*;
use crate::shell::eval::FdTarget;
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::*;
use crate::vfs::{bytes_to_stream_string, path::resolve_posix_path, stream_string_to_bytes};
use serde_json::{Value, json};
use std::{cell::RefCell, collections::VecDeque, rc::Rc};

struct ChildInput {
    chunks: VecDeque<Vec<u8>>,
    ended: bool,
}
struct Child {
    _task: crate::background::Task,
    cancel: crate::CancellationToken,
    input: Rc<RefCell<ChildInput>>,
    output: [Rc<RefCell<String>>; 2],
    result: Rc<RefCell<Option<Result<BuiltinOutcome, String>>>>,
    signal: Option<String>,
    timeout: Option<f64>,
    kill_signal: String,
    stdio: [String; 3],
    _allocation: std::sync::Arc<crate::budget::alloc::AllocationScope>,
}
impl Drop for Child {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

struct File {
    ino: FuseInode,
    fh: FuseFileHandle,
    position: u64,
    readable: bool,
    writable: bool,
    append: bool,
    bytes: usize,
}
struct Node<'a, 'b> {
    context: &'a crate::CommandContext<'b>,
    children: BTreeMap<u64, Child>,
    next_child: u64,
    child_events: Vec<Value>,
    child_input_bytes: usize,
    fs: &'a dyn FuseFileSystem,
    budget: &'a ExecutionBudget,
    cwd: String,
    input: Vec<u8>,
    input_offset: usize,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    files: BTreeMap<u64, File>,
    next_file: u64,
    hashes: BTreeMap<u64, (Hash, Box<dyn std::any::Any>)>,
    decoders: Vec<(encoding_rs::Decoder, bool, bool)>,
    next_hash: u64,
    allocations: std::sync::Arc<crate::budget::alloc::AllocationScope>,
}
enum Hash {
    Digest(Box<safe_bash_checksum_engine::Digest>),
    Hmac(Box<safe_bash_checksum_engine::Hmac>),
}
impl Drop for Node<'_, '_> {
    fn drop(&mut self) {
        for child in self.children.values() {
            child.cancel.cancel();
        }
        self.children.clear();
        for file in self.files.values() {
            let _ = self
                .fs
                .release(file.ino, file.fh, &FuseReleaseOptions { discard: true });
        }
    }
}
fn text(value: &Value) -> Result<&str, String> {
    value.as_str().ok_or("EINVAL: expected string".into())
}
fn number(value: &Value) -> Result<u64, String> {
    value
        .as_u64()
        .ok_or("EINVAL: expected nonnegative integer".into())
}
fn data(value: &Value) -> Result<Vec<u8>, String> {
    value
        .as_array()
        .ok_or("EINVAL: expected bytes")?
        .iter()
        .map(|v| {
            number(v).and_then(|v| u8::try_from(v).map_err(|_| "EINVAL: expected byte".into()))
        })
        .collect()
}
impl Node<'_, '_> {
    fn path(&self, value: &Value) -> Result<String, String> {
        let value = text(value)?;
        if value.contains('\0') {
            return Err("EINVAL: invalid path".into());
        }
        Ok(resolve_posix_path(&self.cwd, value))
    }
    fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        collect_operand(self.fs, self.budget, path)
    }
    fn operation(&self) -> FuseOptions<'_> {
        FuseOptions {
            cancel: Some(&self.budget.cancel_token),
            ..Default::default()
        }
    }
    fn emit(&mut self, bytes: &[u8], stderr: bool) -> Result<(), String> {
        let total = self
            .stdout
            .len()
            .saturating_add(self.stderr.len())
            .saturating_add(bytes.len());
        if total > self.budget.remaining_output_bytes() {
            return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                self.budget.limits.max_output_bytes,
            )));
        }
        if stderr {
            self.stderr.extend_from_slice(bytes);
        } else {
            self.stdout.extend_from_slice(bytes);
        }
        Ok(())
    }
}
impl safe_bash_command_node::Host for Node<'_, '_> {
    fn read_file(&mut self, path: &Value) -> Result<Vec<u8>, String> {
        self.budget.check_cancelled()?;
        if path.as_u64() == Some(0) {
            let bytes = self.input[self.input_offset..].to_vec();
            self.input_offset = self.input.len();
            Ok(bytes)
        } else {
            self.read(&self.path(path)?)
        }
    }
    fn write_file(&mut self, args: &[Value], bytes: &[u8]) -> Result<Value, String> {
        self.budget.check_cancelled()?;
        self.budget.tick_fs_op()?;
        let arg = |i| args.get(i).unwrap_or(&Value::Null);
        let id = number(arg(0))?;
        let file = self.files.get(&id).ok_or("EBADF: bad file descriptor")?;
        if !file.writable {
            return Err("EBADF: file is not writable".into());
        }
        let position = arg(2).as_u64().unwrap_or(file.position);
        self.budget.add_output_bytes(bytes.len())?;
        let options = FuseMutationOptions {
            operation: self.operation(),
            ..Default::default()
        };
        let (count, next) = if file.append {
            let r = self.fs.append(file.ino, file.fh, bytes, &options)?;
            (r.count, r.position.unwrap_or(position + r.count as u64))
        } else {
            let count = self
                .fs
                .write(file.ino, file.fh, position, bytes, &options)?;
            (count, position + count as u64)
        };
        let file = self.files.get_mut(&id).unwrap();
        file.bytes += count;
        if arg(2).is_null() {
            file.position = next;
        }
        Ok(json!(count))
    }

    fn decode(&self, bytes: &[u8], encoding: &str) -> Result<String, String> {
        match encoding.to_ascii_lowercase().as_str() {
            "utf8" | "utf-8" | "" => Ok(String::from_utf8_lossy(bytes).into_owned()),
            "hex" => Ok(bytes.iter().map(|v| format!("{v:02x}")).collect()),
            "base64" => Ok(super::archive::base64_encode(bytes)),
            "base64url" => Ok(super::archive::base64_encode(bytes)
                .trim_end_matches('=')
                .replace('+', "-")
                .replace('/', "_")),
            "latin1" | "binary" => Ok(bytes.iter().map(|b| char::from(*b)).collect()),
            "ascii" => Ok(bytes.iter().map(|b| char::from(*b & 127)).collect()),
            "utf16le" | "utf-16le" | "ucs2" | "ucs-2" => Ok(String::from_utf16_lossy(
                &bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|b| u16::from_le_bytes([b[0], b[1]]))
                    .collect::<Vec<_>>(),
            )),
            _ => Err("EINVAL: unknown encoding".into()),
        }
    }

    fn working_memory(&self, bytes: usize) -> Result<Box<dyn std::any::Any>, String> {
        let memory = self.budget.alloc_guard.scope();
        memory
            .reserve(bytes)
            .map_err(|error| self.budget.record_exceeded(error))?;
        Ok(Box::new(memory))
    }
    fn reserve(&self, bytes: usize) -> Result<(), String> {
        self.allocations
            .reserve(bytes)
            .map_err(|e| self.budget.record_exceeded(e))
    }
    fn check(&self) -> Result<(), String> {
        self.budget.check_cancelled()?;
        self.budget.tick_loop()
    }
    fn call(&mut self, op: &str, args: &[Value]) -> Result<Value, String> {
        self.budget.check_cancelled()?;
        let arg = |i| args.get(i).unwrap_or(&Value::Null);
        match op {
            "exec" => {
                let command = text(arg(0))?;
                let args: Vec<String> =
                    serde_json::from_value(arg(1).clone()).map_err(|e| e.to_string())?;
                let mut input = bytes_to_stream_string(&data(arg(2))?);
                let cwd = self.path(arg(3))?;
                let env = serde_json::from_value(arg(4).clone()).map_err(|e| e.to_string())?;
                let result = self.context.invoke(
                    command,
                    &args,
                    crate::InvokeOptions {
                        cwd: Some(&cwd),
                        env,
                        replace_env: true,
                        external_invocation: true,
                        ..Default::default()
                    },
                    &mut input,
                )?;
                self.emit(&stream_string_to_bytes(&result.stderr), true)?;
                Ok(
                    json!({"status":result.exit_code,"output":[stream_string_to_bytes(&result.stdout),stream_string_to_bytes(&result.stderr)]}),
                )
            }
            "childStart" => {
                let request = arg(0);
                let command = text(&request["command"])?.to_owned();
                let args: Vec<String> =
                    serde_json::from_value(request["args"].clone()).map_err(|e| e.to_string())?;
                let cwd = self.path(&request["cwd"])?;
                let env =
                    serde_json::from_value(request["env"].clone()).map_err(|e| e.to_string())?;
                let stdio: [String; 3] =
                    serde_json::from_value(request["stdio"].clone()).map_err(|e| e.to_string())?;
                let mut chunks = VecDeque::new();
                if stdio[0] == "inherit" {
                    chunks.push_back(self.input[self.input_offset..].to_vec());
                    self.input_offset = self.input.len();
                }
                let input = Rc::new(RefCell::new(ChildInput {
                    chunks,
                    ended: stdio[0] != "pipe",
                }));
                let output: [Rc<RefCell<String>>; 2] = Default::default();
                let result = Rc::new(RefCell::new(None));
                let completed = result.clone();
                let mut budget = self.budget.clone();
                budget.cancel_token = crate::CancellationToken::linked([&self.budget.cancel_token]);
                let cancel = budget.cancel_token.clone();
                let allocation = self.budget.alloc_guard.scope();
                allocation
                    .reserve(crate::background::STACK_BYTES)
                    .map_err(|error| self.budget.record_exceeded(error))?;
                let pipe = input.clone();
                let streams = [
                    FdTarget::input_stream(false, move |budget| {
                        loop {
                            if let Err(error) = budget.check_cancelled() {
                                return Some(Err(error));
                            }
                            {
                                let mut input = pipe.borrow_mut();
                                if let Some(bytes) = input.chunks.pop_front() {
                                    return Some(Ok(bytes));
                                }
                                if input.ended {
                                    return None;
                                }
                            }
                            crate::background::yield_now();
                        }
                    }),
                    FdTarget::SavedStdout {
                        data: output[0].clone(),
                        pipe_peer_retired: None,
                    },
                    FdTarget::SavedStderr(output[1].clone()),
                ];
                let task = self.context.background(budget, move |context| {
                    let value = context.invoke_with_fs(
                        &command,
                        &args,
                        crate::InvokeOptions {
                            cwd: Some(&cwd),
                            env,
                            replace_env: true,
                            external_invocation: true,
                            ..Default::default()
                        },
                        &mut String::new(),
                        None,
                        Some((context.budget, streams)),
                    );
                    *completed.borrow_mut() = Some(value);
                })?;
                self.next_child += 1;
                let id = self.next_child;
                self.children.insert(
                    id,
                    Child {
                        _task: task,
                        cancel,
                        input,
                        output,
                        result,
                        signal: None,
                        timeout: request["timeout"]
                            .as_f64()
                            .filter(|t| *t > 0.0)
                            .map(|t| super::virtual_clock_elapsed_ms() + t),
                        kill_signal: request["killSignal"].as_str().unwrap_or("SIGTERM").into(),
                        stdio,
                        _allocation: allocation,
                    },
                );
                self.child_events.push(json!({"id":id,"type":"spawn"}));
                Ok(json!(id))
            }
            "childInput" => {
                if let Some(child) = self.children.get(&number(arg(0))?) {
                    let mut input = child.input.borrow_mut();
                    if arg(1).is_null() {
                        input.ended = true;
                    } else {
                        if input.ended {
                            return Err("EPIPE: child stdin is closed".into());
                        }
                        let bytes = data(arg(1))?;
                        self.child_input_bytes = self.child_input_bytes.saturating_add(bytes.len());
                        if self.child_input_bytes > self.budget.limits.max_input_bytes {
                            return Err(self.budget.record_exceeded(
                                crate::ShellLimits::limit_error(
                                    "maxInputBytes",
                                    self.budget.limits.max_input_bytes,
                                ),
                            ));
                        }
                        input.chunks.push_back(bytes);
                    }
                }
                Ok(Value::Null)
            }
            "childKill" => {
                if let Some(child) = self.children.get_mut(&number(arg(0))?) {
                    if child._task.done() {
                        return Ok(json!(false));
                    }
                    child.signal = Some(text(arg(1))?.into());
                    child.cancel.cancel();
                    Ok(json!(true))
                } else {
                    Ok(json!(false))
                }
            }
            "childPending" => Ok(json!(!self.children.is_empty())),
            "childPoll" => {
                for child in self.children.values_mut() {
                    if !child._task.done()
                        && child
                            .timeout
                            .is_some_and(|deadline| super::virtual_clock_elapsed_ms() >= deadline)
                    {
                        child.signal = Some(child.kill_signal.clone());
                        child.cancel.cancel();
                    }
                }
                crate::background::yield_now();
                let mut events = std::mem::take(&mut self.child_events);
                let mut closed = Vec::new();
                let mut inherited = [Vec::new(), Vec::new()];
                for (&id, child) in &self.children {
                    if let Some(result) = child.result.borrow_mut().take() {
                        match result {
                            Ok(result)=>{
                                child.output[0].borrow_mut().push_str(&result.stdout);
                                child.output[1].borrow_mut().push_str(&result.stderr);
                                closed.push((id,json!({"id":id,"type":"close","code":if child.signal.is_some(){Value::Null}else{json!(result.exit_code)},"signal":child.signal})));
                            }
                            Err(error)=>closed.push((id,json!({"id":id,"type":"close","code":null,"signal":child.signal,"error":if child.signal.is_some(){Value::Null}else{json!({"message":error})}}))),
                        }
                    }
                    for (index, name) in ["stdout", "stderr"].iter().enumerate() {
                        let bytes = stream_string_to_bytes(&std::mem::take(
                            &mut *child.output[index].borrow_mut(),
                        ));
                        if bytes.is_empty() {
                            continue;
                        }
                        match child.stdio[index + 1].as_str() {
                            "inherit" => inherited[index].extend(bytes),
                            "pipe" => events.push(json!({"id":id,"type":name,"bytes":bytes})),
                            _ => {}
                        }
                    }
                }
                for (id, event) in closed {
                    self.children.remove(&id);
                    events.push(event);
                }
                self.emit(&inherited[0], false)?;
                self.emit(&inherited[1], true)?;
                Ok(json!(events))
            }
            "sourceBytes" => {
                self.budget.add_source_bytes(number(arg(0))? as usize)?;
                Ok(Value::Null)
            }
            "output" | "write" => {
                let (value, stderr) = if op == "write" {
                    (arg(1), arg(0).as_u64() == Some(2))
                } else {
                    (arg(0), arg(1).as_bool() == Some(true))
                };
                let bytes = if let Some(s) = value.as_str() {
                    s.as_bytes().to_vec()
                } else {
                    data(value)?
                };
                self.emit(&bytes, stderr)?;
                Ok(Value::Null)
            }
            "source" | "readSource" => {
                let bytes = self.read_file(arg(0))?;
                if op == "source" {
                    self.budget.add_source_bytes(bytes.len())?;
                }
                Ok(json!(String::from_utf8_lossy(&bytes)))
            }
            "input" => {
                let size = number(arg(0))? as usize;
                let end = self.input_offset.saturating_add(size).min(self.input.len());
                let value = json!(&self.input[self.input_offset..end]);
                self.input_offset = end;
                Ok(value)
            }
            "inputClose" => {
                self.input_offset = self.input.len();
                Ok(Value::Null)
            }
            "encode" | "byteLength" => {
                let bytes = encode(text(arg(0))?, arg(1).as_str().unwrap_or("utf8"))?;
                Ok(if op == "byteLength" {
                    json!(bytes.len())
                } else {
                    json!(bytes)
                })
            }
            "isEncoding" => Ok(json!(matches!(
                arg(0).as_str().unwrap_or("").to_ascii_lowercase().as_str(),
                "utf8"
                    | "utf-8"
                    | "hex"
                    | "base64"
                    | "base64url"
                    | "latin1"
                    | "binary"
                    | "ascii"
                    | "utf16le"
                    | "utf-16le"
                    | "ucs2"
                    | "ucs-2"
            ))),
            "createDecoder" => {
                let label = text(arg(0))?;
                let encoding = encoding_rs::Encoding::for_label(label.as_bytes())
                    .filter(|e| *e != encoding_rs::REPLACEMENT)
                    .ok_or("RangeError: unsupported text encoding")?;
                let decoder = if arg(2) == true {
                    encoding.new_decoder_without_bom_handling()
                } else {
                    encoding.new_decoder_with_bom_removal()
                };
                self.decoders
                    .push((decoder, arg(1) == true, arg(2) == true));
                Ok(
                    json!({"id":self.decoders.len()-1,"encoding":encoding.name().to_ascii_lowercase()}),
                )
            }
            "decodeText" => {
                let bytes = data(args.last().unwrap_or(&Value::Null))?;
                let (decoder, fatal, ignore_bom) = self
                    .decoders
                    .get_mut(number(arg(0))? as usize)
                    .ok_or("EINVAL: invalid decoder")?;
                let last = arg(1) != true;
                let mut output = String::with_capacity(
                    decoder
                        .max_utf8_buffer_length(bytes.len())
                        .ok_or("Text decoding limit exceeded")?,
                );
                let invalid = if *fatal {
                    let (result, _) =
                        decoder.decode_to_string_without_replacement(&bytes, &mut output, last);
                    !matches!(result, encoding_rs::DecoderResult::InputEmpty)
                } else {
                    let (result, _, _) = decoder.decode_to_string(&bytes, &mut output, last);
                    !matches!(result, encoding_rs::CoderResult::InputEmpty)
                };
                if last {
                    *decoder = if *ignore_bom {
                        decoder.encoding().new_decoder_without_bom_handling()
                    } else {
                        decoder.encoding().new_decoder_with_bom_removal()
                    };
                }
                if invalid {
                    return Err("TypeError: invalid encoded data".into());
                }
                Ok(json!(output))
            }
            "hashCreate" => {
                let algorithm = text(arg(0))?.to_ascii_lowercase().replace('-', "");
                if !["md5", "sha1", "sha256", "sha384", "sha512"].contains(&algorithm.as_str()) {
                    return Err("Unsupported hash algorithm".into());
                }
                let digest = safe_bash_checksum_engine::Digest::checksum(&algorithm, 512)
                    .ok_or("Unsupported hash algorithm")?;
                let size = digest.output_size;
                let memory = self.working_memory(
                    std::mem::size_of::<Hash>()
                        + if arg(1).is_null() {
                            std::mem::size_of::<safe_bash_checksum_engine::Digest>()
                        } else {
                            std::mem::size_of::<safe_bash_checksum_engine::Hmac>()
                        },
                )?;
                let hash = if arg(1).is_null() {
                    Hash::Digest(Box::new(digest))
                } else {
                    Hash::Hmac(Box::new(safe_bash_checksum_engine::Hmac::new(
                        digest,
                        &data(arg(1))?,
                    )))
                };
                self.next_hash += 1;
                self.hashes.insert(self.next_hash, (hash, memory));
                Ok(json!([self.next_hash, size]))
            }
            "hashCopy" => {
                let (Hash::Digest(hash), _) = self
                    .hashes
                    .get(&number(arg(0))?)
                    .ok_or("Invalid hash handle")?
                else {
                    return Err("Cannot copy HMAC".into());
                };
                let memory = self.working_memory(
                    std::mem::size_of::<Hash>()
                        + std::mem::size_of::<safe_bash_checksum_engine::Digest>(),
                )?;
                let copy = Hash::Digest(hash.clone());
                self.next_hash += 1;
                self.hashes.insert(self.next_hash, (copy, memory));
                Ok(json!(self.next_hash))
            }
            "hashDestroy" => {
                self.hashes
                    .remove(&number(arg(0))?)
                    .ok_or("Invalid hash handle")?;
                Ok(Value::Null)
            }
            "hashUpdate" => {
                let (hash, _) = self
                    .hashes
                    .get_mut(&number(arg(0))?)
                    .ok_or("Invalid hash handle")?;
                let bytes = data(arg(1))?;
                match hash {
                    Hash::Digest(hash) => hash.update(&bytes),
                    Hash::Hmac(hash) => hash.update(&bytes),
                };
                Ok(Value::Null)
            }
            "hashDigest" => {
                let (hash, _memory) = self
                    .hashes
                    .remove(&number(arg(0))?)
                    .ok_or("Invalid hash handle")?;
                let size = match &hash {
                    Hash::Digest(hash) => hash.output_size,
                    Hash::Hmac(hash) => hash.output_size(),
                };
                let mut output = vec![0; size];
                match hash {
                    Hash::Digest(hash) => hash.finish(&mut output),
                    Hash::Hmac(hash) => hash.finish(&mut output),
                };
                Ok(json!(output))
            }
            "cryptoBound" => {
                if number(arg(0))? > self.budget.limits.max_input_bytes as u64 {
                    return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes",
                        self.budget.limits.max_input_bytes,
                    )));
                }
                Ok(Value::Null)
            }
            "randomBytes" | "randomUUID" => {
                let size = if op == "randomUUID" {
                    16
                } else {
                    number(arg(0))? as usize
                };
                self.call("cryptoBound", &[json!(size)])?;
                let mut bytes = vec![0; size];
                crate::vfs::memory::fill_random(&mut bytes)?;
                if op == "randomBytes" {
                    return Ok(json!(bytes));
                }
                bytes[6] = bytes[6] & 15 | 64;
                bytes[8] = bytes[8] & 63 | 128;
                let hex = self.decode(&bytes, "hex")?;
                Ok(json!(format!(
                    "{}-{}-{}-{}-{}",
                    &hex[..8],
                    &hex[8..12],
                    &hex[12..16],
                    &hex[16..20],
                    &hex[20..]
                )))
            }
            "encodeInto" => {
                let text = text(arg(0))?;
                let limit = number(arg(1))? as usize;
                let mut bytes = Vec::new();
                let mut read = 0;
                for ch in text.chars() {
                    if bytes.len() + ch.len_utf8() > limit {
                        break;
                    }
                    let mut buf = [0; 4];
                    bytes.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                    read += ch.len_utf16();
                }
                Ok(json!({"read":read,"written":bytes.len(),"bytes":bytes}))
            }
            "fileOpen" => {
                let path = self.path(arg(0))?;
                let flags = text(arg(1))?;
                let writable = flags != "r";
                let readable = flags.starts_with('r') || flags.ends_with('+');
                let access = if readable && writable {
                    FuseAccess::ReadWrite
                } else if writable {
                    FuseAccess::Write
                } else {
                    FuseAccess::Read
                };
                let append = flags.starts_with('a');
                let operation = if append {
                    FuseWriteOperation::Append
                } else {
                    FuseWriteOperation::Write
                };
                let resolution = self.budget.fuse_path_options(&path)?;
                let file = if flags.starts_with('r') {
                    run_fuse_future(open_fuse_file(
                        self.fs,
                        path.as_bytes(),
                        &FuseOpenOptions {
                            access,
                            write_operation: writable.then_some(operation),
                            special: None,
                            synchronization: None,
                        },
                        &resolution,
                    ))?
                } else {
                    let flag = match flags.trim_end_matches('+') {
                        "w" => FuseCreateFlag::Write,
                        "wx" => FuseCreateFlag::WriteExclusive,
                        "a" => FuseCreateFlag::Append,
                        "ax" => FuseCreateFlag::AppendExclusive,
                        _ => return Err("EINVAL: invalid file flag".into()),
                    };
                    run_fuse_future(open_fuse_output(
                        self.fs,
                        path.as_bytes(),
                        &OpenFuseOutputOptions {
                            resolution,
                            flag,
                            access,
                            write_operation: Some(operation),
                            mode: arg(4).as_u64().map(|v| v as u32),
                            ..Default::default()
                        },
                    ))?
                };
                let (ino, fh) = file.into_handle()?;
                self.next_file += 1;
                self.files.insert(
                    self.next_file,
                    File {
                        ino,
                        fh,
                        position: 0,
                        readable,
                        writable,
                        append,
                        bytes: 0,
                    },
                );
                Ok(json!(self.next_file))
            }
            "fileRead" => {
                self.budget.tick_fs_op()?;
                let id = number(arg(0))?;
                let file = self.files.get(&id).ok_or("EBADF: bad file descriptor")?;
                let position = arg(2).as_u64().unwrap_or(file.position);
                if !file.readable {
                    return Err("EBADF: file is not readable".into());
                }
                let size = usize::try_from(number(arg(1))?).unwrap_or(usize::MAX).min(
                    self.budget
                        .limits
                        .max_input_bytes
                        .saturating_sub(file.bytes)
                        .saturating_add(1),
                );
                let bytes = self
                    .fs
                    .read(file.ino, file.fh, position, size, &self.operation())?;
                if file.bytes.saturating_add(bytes.len()) > self.budget.limits.max_input_bytes {
                    return Err(self.budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes",
                        self.budget.limits.max_input_bytes,
                    )));
                }
                let file = self.files.get_mut(&id).unwrap();
                file.bytes += bytes.len();
                if arg(2).is_null() {
                    file.position = position + bytes.len() as u64;
                }
                Ok(json!(bytes))
            }
            "fileTruncate" => {
                self.budget.tick_fs_op()?;
                let file = self
                    .files
                    .get(&number(arg(0))?)
                    .ok_or("EBADF: bad file descriptor")?;
                if !file.writable {
                    return Err("EINVAL: file is not writable".into());
                }
                let size = number(arg(1))?;
                let current = self
                    .fs
                    .getattr(
                        file.ino,
                        Some(file.fh),
                        &FuseGetattrOptions {
                            operation: self.operation(),
                            ..Default::default()
                        },
                    )?
                    .metadata
                    .size;
                self.budget.add_output_bytes(
                    usize::try_from(size.saturating_sub(current)).unwrap_or(usize::MAX),
                )?;
                run_fuse_future(self.fs.setattr(
                    file.ino,
                    &FuseAttributes {
                        size: Some(size),
                        ..Default::default()
                    },
                    Some(file.fh),
                    &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: self.operation(),
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                ))?;
                Ok(Value::Null)
            }
            "fileFlush" => {
                self.budget.tick_fs_op()?;
                let file = self
                    .files
                    .get(&number(arg(0))?)
                    .ok_or("EBADF: bad file descriptor")?;
                self.fs.flush(file.ino, file.fh, &self.operation())?;
                Ok(Value::Null)
            }
            "fileClose" => {
                self.budget.tick_fs_op()?;
                let file = self
                    .files
                    .remove(&number(arg(0))?)
                    .ok_or("EBADF: bad file descriptor")?;
                let flush = if file.writable {
                    self.fs.flush(file.ino, file.fh, &self.operation())
                } else {
                    Ok(())
                };
                let release = self.fs.release(
                    file.ino,
                    file.fh,
                    &FuseReleaseOptions {
                        discard: flush.is_err(),
                    },
                );
                flush?;
                release?;
                Ok(Value::Null)
            }
            "utimes" | "futimes" => {
                let time = |value: &Value| {
                    value
                        .as_f64()
                        .filter(|v| v.is_finite())
                        .map(|v| {
                            (v.trunc() as i128) * 1_000_000_000
                                + ((v.fract() * 1_000_000.0).trunc() as i128) * 1_000
                        })
                        .ok_or("EINVAL: invalid timestamp")
                };
                let changes = FuseAttributes {
                    atime_ns: Some(time(arg(1))?),
                    mtime_ns: Some(time(arg(2))?),
                    ..Default::default()
                };
                if op == "futimes" {
                    self.budget.tick_fs_op()?;
                    let file = self
                        .files
                        .get(&number(arg(0))?)
                        .ok_or("EBADF: bad file descriptor")?;
                    run_fuse_future(self.fs.setattr(
                        file.ino,
                        &changes,
                        Some(file.fh),
                        &FuseSetattrOptions {
                            mutation: FuseMutationOptions {
                                operation: self.operation(),
                                ..Default::default()
                            },
                            ..Default::default()
                        },
                    ))?;
                } else {
                    let path = self.path(arg(0))?;
                    run_fuse_future(setattr_fuse_path(
                        self.fs,
                        path.as_bytes(),
                        &changes,
                        &self.budget.fuse_path_options(&path)?,
                    ))?;
                }
                Ok(Value::Null)
            }
            "stat" | "lstat" | "fstat" => {
                let stat = if op == "fstat" {
                    self.budget.tick_fs_op()?;
                    let file = self
                        .files
                        .get(&number(arg(0))?)
                        .ok_or("EBADF: bad file descriptor")?;
                    self.fs.getattr(
                        file.ino,
                        Some(file.fh),
                        &FuseGetattrOptions {
                            operation: self.operation(),
                            expected: None,
                        },
                    )?
                } else {
                    operand_stat(self.fs, self.budget, &self.path(arg(0))?, op == "stat")?
                };
                let m = &stat.metadata;
                let kind = match m.kind {
                    crate::vfs::VfsEntryKind::File => "file",
                    crate::vfs::VfsEntryKind::Directory => "directory",
                    crate::vfs::VfsEntryKind::Symlink => "symlink",
                    _ => "character",
                };
                let bigint = arg(1) == true;
                let mut value = json!({"type":kind,"size":if bigint {json!(m.size.to_string())} else {json!(m.size)},"mode":m.mode});
                for (field, ns) in [
                    ("atime", stat.atime_ns),
                    ("mtime", stat.mtime_ns),
                    ("ctime", stat.ctime_ns),
                ] {
                    if let Some(ns) = ns {
                        value[format!("{field}Ms")] = if bigint {
                            json!((ns / 1_000_000).to_string())
                        } else {
                            json!(ns as f64 / 1_000_000.0)
                        };
                        if bigint {
                            value[format!("{field}Ns")] = json!(ns.to_string());
                        }
                    }
                }
                Ok(value)
            }
            "realpath" | "readlink" => {
                let path = self.path(arg(0))?;
                let mut options = self.budget.fuse_path_options(&path)?;
                options.follow_final = op == "realpath";
                let mut entry = resolve_fuse_path(self.fs, path.as_bytes(), &options)?;
                let value = if op == "realpath" {
                    Ok(json!(String::from_utf8_lossy(&entry.canonical_path)))
                } else {
                    self.fs
                        .readlink(entry.entry.ino, &options.operation)
                        .map(|v| json!(v))
                };
                let cleanup = entry.forget();
                let value = value?;
                cleanup?;
                Ok(value)
            }
            "access" => {
                let path = self.path(arg(0))?;
                let options = self.budget.fuse_path_options(&path)?;
                let mut entry = resolve_fuse_path(self.fs, path.as_bytes(), &options)?;
                let result = self.fs.access(
                    entry.entry.ino,
                    number(arg(1))? as u32,
                    &FuseAccessOptions {
                        operation: options.operation.clone(),
                        ..Default::default()
                    },
                );
                let cleanup = entry.forget();
                result?;
                cleanup?;
                Ok(Value::Null)
            }
            "rename" => {
                let from = self.path(arg(0))?;
                let to = self.path(arg(1))?;
                run_fuse_future(rename_fuse_path(
                    self.fs,
                    from.as_bytes(),
                    to.as_bytes(),
                    false,
                    &self.budget.fuse_path_options(&from)?,
                ))?;
                Ok(Value::Null)
            }
            "copyFile" => {
                let from = self.path(arg(0))?;
                let to = self.path(arg(1))?;
                let mode = number(arg(2))?;
                if mode & 4 != 0 {
                    return Err("ENOTSUP: forced copy-on-write cloning is unavailable".into());
                }
                let bytes = self.read(&from)?;
                write_operand(
                    self.fs,
                    self.budget,
                    &to,
                    &bytes,
                    if mode & 1 != 0 {
                        FuseCreateFlag::WriteExclusive
                    } else {
                        FuseCreateFlag::Write
                    },
                )?;
                Ok(Value::Null)
            }
            "readdir" => {
                let root = self.path(arg(0))?;
                let mut pending = vec![(root.clone(), String::new())];
                let mut entries = Vec::new();
                while let Some((path, prefix)) = pending.pop() {
                    let items = read_fuse_directory(
                        self.fs,
                        path.as_bytes(),
                        &FuseReadDirectoryOptions {
                            resolution: self.budget.fuse_path_options(&path)?,
                            max_entries: Some(
                                self.budget
                                    .limits
                                    .max_expansion_fields
                                    .saturating_sub(entries.len()),
                            ),
                            max_bytes: Some(self.budget.limits.max_input_bytes),
                        },
                    )?;
                    for item in items {
                        let name = String::from_utf8_lossy(&item.name);
                        let full = format!("{}/{name}", path.trim_end_matches('/'));
                        let stat = operand_stat(self.fs, self.budget, &full, false)?;
                        let kind = match stat.metadata.kind {
                            crate::vfs::VfsEntryKind::File => "file",
                            crate::vfs::VfsEntryKind::Directory => "directory",
                            crate::vfs::VfsEntryKind::Symlink => "symlink",
                            _ => "character",
                        };
                        let relative = format!("{prefix}{name}");
                        if arg(1).as_bool() == Some(true) && kind == "directory" {
                            pending.push((full, format!("{relative}/")));
                        }
                        entries.push(json!({"name":if arg(2).as_bool()==Some(true){item.name}else{relative.into_bytes()},"type":kind,"parentPath":path}));
                    }
                }
                Ok(json!(entries))
            }
            "chdir" => {
                let path = self.path(arg(0))?;
                let stat = operand_stat(self.fs, self.budget, &path, true)?;
                if stat.metadata.kind != crate::vfs::VfsEntryKind::Directory {
                    return Err("ENOTDIR: not a directory".into());
                }
                self.cwd = path;
                Ok(json!(self.cwd))
            }
            "mkdir" => {
                let path = self.path(arg(0))?;
                run_fuse_future(mkdir_fuse_path(
                    self.fs,
                    path.as_bytes(),
                    &FuseMkdirPathOptions {
                        resolution: self.budget.fuse_path_options(&path)?,
                        recursive: arg(1).as_bool() == Some(true),
                        ..Default::default()
                    },
                ))?;
                Ok(Value::Null)
            }
            "unlink" | "rmdir" => {
                let path = self.path(arg(0))?;
                let options = self.budget.fuse_path_options(&path)?;
                if op == "rmdir" {
                    run_fuse_future(rmdir_fuse_path(self.fs, path.as_bytes(), None, &options))?;
                } else {
                    if operand_stat(self.fs, self.budget, &path, false)?
                        .metadata
                        .kind
                        == crate::vfs::VfsEntryKind::Directory
                    {
                        return Err("EISDIR: cannot unlink a directory".into());
                    }
                    run_fuse_future(remove_fuse_path(
                        self.fs,
                        path.as_bytes(),
                        &FuseRemovePathOptions {
                            resolution: options,
                            ..Default::default()
                        },
                    ))?;
                }
                Ok(Value::Null)
            }
            "wallTime" => Ok(json!(crate::vfs::now_ms())),
            "localtime" => {
                let seconds = arg(0).as_i64().ok_or("EINVAL: invalid timestamp")?;
                let days = seconds.div_euclid(86400);
                let time = seconds.rem_euclid(86400);
                let (year, month, day) = super::coreutils::civil_from_days(days);
                let yday = days - super::coreutils::days_from_civil(year, 1, 1);
                Ok(json!([
                    time % 60,
                    time / 60 % 60,
                    time / 3600,
                    day,
                    month - 1,
                    year - 1900,
                    (days + 4).rem_euclid(7),
                    yday,
                    0,
                    0
                ]))
            }
            "time" => Ok(json!(crate::commands::virtual_clock_elapsed_ms())),
            "sleep" => {
                super::advance_virtual_clock(arg(0).as_f64().unwrap_or(0.0), &BTreeMap::new());
                self.budget.check_cancelled()?;
                Ok(Value::Null)
            }
            _ => Err(format!("ENOTSUP: Node host operation {op} is unavailable")),
        }
    }
}
fn encode(value: &str, encoding: &str) -> Result<Vec<u8>, String> {
    match encoding.to_ascii_lowercase().as_str() {
        "utf8" | "utf-8" | "" => Ok(value.as_bytes().to_vec()),
        "hex" => Ok(value
            .as_bytes()
            .as_chunks::<2>()
            .0
            .iter()
            .map_while(|v| u8::from_str_radix(std::str::from_utf8(v).ok()?, 16).ok())
            .collect()),
        "base64" | "base64url" => {
            super::archive::base64_decode(&value.replace('-', "+").replace('_', "/"))
        }
        "latin1" | "binary" | "ascii" => Ok(value.encode_utf16().map(|v| v as u8).collect()),
        "utf16le" | "utf-16le" | "ucs2" | "ucs-2" => {
            Ok(value.encode_utf16().flat_map(u16::to_le_bytes).collect())
        }
        _ => Err("EINVAL: unknown encoding".into()),
    }
}

pub(crate) fn run(context: &mut crate::CommandContext<'_>) -> Result<crate::CommandResult, String> {
    let (args, stdin, cwd, env, fs, budget) = (
        context.args,
        context.stdin,
        context.cwd.as_str(),
        &*context.env,
        context.fs,
        context.budget,
    );
    let mut node = Node {
        context,
        children: BTreeMap::new(),
        next_child: 0,
        child_events: Vec::new(),
        child_input_bytes: 0,
        fs,
        budget,
        cwd: cwd.into(),
        input: stream_string_to_bytes(stdin),
        input_offset: 0,
        stdout: Vec::new(),
        stderr: Vec::new(),
        files: BTreeMap::new(),
        next_file: 2,
        hashes: BTreeMap::new(),
        decoders: Vec::new(),
        next_hash: 0,
        allocations: budget.alloc_guard.scope(),
    };
    let env: BTreeMap<_, _> = env
        .iter()
        .filter(|(key, _)| crate::shell::is_exported_scalar(env, key))
        .collect();
    let configuration =
        json!({"cwd":cwd,"env":env,"args":args,"filename":"[eval]","moduleMode":false});
    let mut result = safe_bash_command_node::execute(
        &mut node,
        stdin,
        configuration,
        budget.limits.max_memory_bytes,
        (budget.limits.max_loop_iterations as u64)
            .saturating_mul(100_000)
            .max(50_000_000),
    )
    .and_then(|code| {
        budget.check_cancelled()?;
        Ok(code)
    });
    for id in node.files.keys().copied().collect::<Vec<_>>() {
        if let Err(error) = safe_bash_command_node::Host::call(&mut node, "fileClose", &[json!(id)])
        {
            if result.is_ok() {
                result = Err(error);
            }
        }
    }
    let exit_code = match result {
        Ok(code) => code,
        Err(error) => {
            node.stderr
                .extend_from_slice(format!("node: {error}\n").as_bytes());
            if error.starts_with("node usage:") {
                9
            } else {
                1
            }
        }
    };
    Ok(crate::CommandResult {
        cwd: cwd.into(),
        env: context.env.clone(),
        stdout: bytes_to_stream_string(&node.stdout),
        stderr: bytes_to_stream_string(&node.stderr),
        exit_code,
    })
}
