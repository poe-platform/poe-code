use super::{
    AwkCond, AwkState, AwkTarget, Scalar, decode_awk_string, exec_awk_statements,
    is_valid_awk_ident,
};
use crate::budget::alloc::AllocationScope;
use crate::vfs::{ChunkReader, bytes_to_stream_string};
use std::sync::Arc;

enum Source<'a> {
    Stdin,
    File(ChunkReader<'a>),
    Named(String),
    Buffered,
}

pub(super) struct Reader<'a> {
    source: Source<'a>,
    chunk: Vec<u8>,
    at: usize,
    previous: Option<u8>,
    retained: Option<Arc<AllocationScope>>,
}

impl<'a> Reader<'a> {
    fn record(
        &mut self,
        rs: &str,
        traditional: bool,
        stdin: &mut super::super::CommandInput,
        output: &mut super::AwkOutput,
        fs: &'a dyn super::FuseFileSystem,
        budget: &'a super::ExecutionBudget,
    ) -> Result<Option<(String, String)>, String> {
        let separator = crate::vfs::stream_string_to_bytes(rs);
        let regex = (!traditional && separator.len() > 1).then(|| super::ZeroRegex::awk(rs, false));
        let memory = budget.alloc_guard.scope();
        let mut partial = Vec::new();
        let mut newlines = 0;
        loop {
            budget.check_cancelled()?;
            if self.at == self.chunk.len() {
                if !matches!(self.source, Source::Buffered) && !output.flush() {
                    return Err(String::new());
                }
                match &mut self.source {
                    Source::Stdin => stdin.next_stdin_chunk(&mut self.chunk)?,
                    Source::Named(path) => {
                        let mut next = super::super::coreutils::open_record_input(
                            path, "/", fs, budget, false, 65536,
                        )?;
                        next(&mut self.chunk)?;
                        self.source = Source::File(next);
                    }
                    Source::File(next) => next(&mut self.chunk)?,
                    Source::Buffered => self.chunk.clear(),
                }
                self.at = 0;
                self.retained = None;
                let retained = budget.alloc_guard.scope();
                retained
                    .reserve(self.chunk.len())
                    .map_err(|error| budget.record_exceeded(error))?;
                self.retained = Some(retained);
                if self.chunk.is_empty() {
                    self.source = Source::Buffered;
                }
            }
            let eof = self.chunk.is_empty();
            let rest = &self.chunk[self.at..];
            if let Some(regex) = &regex {
                // Cover the retained bytes, vector growth and lossless output
                // strings before extending a record across input chunks.
                memory
                    .reserve(rest.len().saturating_mul(6))
                    .map_err(|error| budget.record_exceeded(error))?;
                partial.extend_from_slice(rest);
                self.at = self.chunk.len();
                self.retained = None;
                if let Some((start, end)) =
                    regex.awk_record_separator(&partial, self.previous, eof, budget)?
                {
                    let record = bytes_to_stream_string(&partial[..start]);
                    let rt = bytes_to_stream_string(&partial[start..end]);
                    self.previous = Some(partial[end - 1]);
                    self.chunk = partial;
                    self.at = end;
                    self.retained = Some(memory);
                    return Ok(Some((record, rt)));
                }
                if !eof {
                    continue;
                }
            }
            if eof {
                if partial.is_empty() {
                    return Ok(None);
                }
                self.previous = partial.last().copied();
                let rt = if separator.is_empty() {
                    let rt = bytes_to_stream_string(&partial[partial.len() - newlines..]);
                    partial.truncate(partial.len() - newlines);
                    rt
                } else {
                    String::new()
                };
                return Ok(Some((bytes_to_stream_string(&partial), rt)));
            }
            if let Some(&sep) = separator.first() {
                if let Some(n) = rest.iter().position(|&b| b == sep) {
                    self.at += n + 1;
                    self.previous = Some(sep);
                    let rt = bytes_to_stream_string(&[sep]);
                    if partial.is_empty() {
                        return Ok(Some((bytes_to_stream_string(&rest[..n]), rt)));
                    }
                    partial.extend_from_slice(&rest[..n]);
                    return Ok(Some((bytes_to_stream_string(&partial), rt)));
                }
                partial.extend_from_slice(rest);
                self.at = self.chunk.len();
            } else {
                for &b in rest {
                    if b != b'\n' && newlines >= 2 {
                        let rt = bytes_to_stream_string(&partial[partial.len() - newlines..]);
                        partial.truncate(partial.len() - newlines);
                        self.previous = Some(b'\n');
                        return Ok(Some((bytes_to_stream_string(&partial), rt)));
                    }
                    self.at += 1;
                    if partial.is_empty() && b == b'\n' {
                        continue;
                    }
                    newlines = if b == b'\n' { newlines + 1 } else { 0 };
                    partial.push(b);
                }
            }
        }
    }
}

impl AwkState<'_> {
    pub(super) fn read_getline_from_file(&mut self, name: &str, into_var: Option<&str>) -> Scalar {
        let target = into_var.and_then(|name| AwkTarget::resolve(name, self));
        if self.runtime_err.is_some() {
            return Scalar::Unset;
        }
        if let Some(target) = &target {
            target.get(self);
        }
        if name.is_empty() {
            self.runtime_err = Some("awk: getline requires a nonempty filename\n".into());
            return Scalar::Number(-1.0);
        }
        if name.contains('\0') {
            self.set_var(
                "ERRNO",
                Scalar::Text(format!("EINVAL: invalid argument '{name}'")),
            );
            return Scalar::Number(-1.0);
        }
        let path = crate::vfs::path::absolute_operand(&self.cwd, name);
        let stdin = matches!(name, "-" | "/dev/stdin");
        let reader = self
            .getline_files
            .entry(path.clone())
            .or_insert_with(|| Reader {
                source: if stdin {
                    Source::Stdin
                } else {
                    Source::Named(path.clone())
                },
                chunk: Vec::new(),
                at: 0,
                previous: None,
                retained: None,
            });
        match reader.record(
            &self.rs,
            self.traditional,
            &mut self.stdin,
            &mut self.output,
            self.vfs,
            self.budget,
        ) {
            Ok(Some((line, rt))) => {
                if !self.traditional {
                    self.set_var("RT", Scalar::Text(rt));
                }
                if let Some(target) = target {
                    target.set(Scalar::input(line), self);
                } else {
                    self.set_line(&line);
                }
                Scalar::Number(1.0)
            }
            Ok(None) => Scalar::Number(0.0),
            Err(e) => {
                self.getline_files.remove(&path);
                if e.is_empty() || stdin {
                    self.runtime_err = Some(if e.is_empty() {
                        e
                    } else {
                        format!("awk: {e}\n")
                    });
                    self.error_status = 1;
                } else {
                    self.set_var("ERRNO", Scalar::Text(e));
                }
                Scalar::Number(-1.0)
            }
        }
    }

    fn run_file_rules(&mut self, begin: bool) {
        self.file_hook = Some(if begin { "BEGINFILE" } else { "ENDFILE" });
        let rules = std::mem::take(&mut self.file_rules);
        if begin
            && rules
                .iter()
                .any(|rule| matches!(rule.cond, AwkCond::BeginFile))
        {
            self.set_line("");
        }
        for rule in &rules {
            if matches!(
                (begin, &rule.cond),
                (true, AwkCond::BeginFile) | (false, AwkCond::EndFile)
            ) {
                exec_awk_statements(&rule.body, self);
            }
            if self.exit_requested || self.nextfile_requested || self.runtime_err.is_some() {
                break;
            }
        }
        self.file_rules = rules;
        self.file_hook = None;
    }

    fn finish_main_file(&mut self) {
        self.reader = None;
        self.next_requested = false;
        self.nextfile_requested = false;
        self.run_file_rules(false);
    }

    pub(super) fn read_main(&mut self) -> Option<String> {
        if let Some(hook) = self.file_hook {
            self.runtime_err = Some(format!(
                "awk: non-redirected getline is invalid in {hook}\n"
            ));
            return None;
        }
        loop {
            if self.exit_requested || self.runtime_err.is_some() {
                return None;
            }
            self.next_requested = false;
            if self.nextfile_requested {
                self.finish_main_file();
                continue;
            }
            if self.reader.is_none() {
                let (name, argind) = loop {
                    if let Err(error) = self.budget.tick_loop() {
                        self.runtime_err = Some(format!("awk: {error}\n"));
                        return None;
                    }
                    if self.argument as f64 >= self.get_var("ARGC").number() {
                        if self.saw_file {
                            return None;
                        }
                        break ("-".to_owned(), 0);
                    }
                    let next = self
                        .arrays
                        .get("ARGV")
                        .and_then(|a| a.get(&self.argument.to_string()))
                        .cloned()
                        .unwrap_or_default();
                    let next = self.formatted(next.text(Some(&self.convfmt)));
                    self.argument += 1;
                    if next.is_empty() {
                        continue;
                    }
                    if self.operand_assignments
                        && let Some((k, v)) = next.split_once('=')
                        && is_valid_awk_ident(k)
                    {
                        // GNU awk ignores FNR assignments between input operands.
                        if k != "FNR" {
                            self.set_var(k, Scalar::input(decode_awk_string(v)));
                        }
                        continue;
                    }
                    break (next, self.argument - 1);
                };
                self.saw_file = true;
                let path = crate::vfs::path::absolute_operand(&self.cwd, &name);
                self.reader = Some(Reader {
                    source: if name == "-" || name == "/dev/stdin" {
                        Source::Stdin
                    } else {
                        Source::Named(path)
                    },
                    chunk: Vec::new(),
                    at: 0,
                    previous: None,
                    retained: None,
                });
                self.set_var("FILENAME", Scalar::Text(name));
                self.set_var("ARGIND", Scalar::Number(argind as f64));
                if argind != 0 {
                    self.fnr = 0;
                    self.vars.remove("FNR");
                }
                self.run_file_rules(true);
                if self.exit_requested || self.nextfile_requested || self.runtime_err.is_some() {
                    continue;
                }
            }
            match self.reader.as_mut().unwrap().record(
                &self.rs,
                self.traditional,
                &mut self.stdin,
                &mut self.output,
                self.vfs,
                self.budget,
            ) {
                Ok(Some((line, rt))) => {
                    if !self.traditional {
                        self.set_var("RT", Scalar::Text(rt));
                    }
                    self.nr = self.nr.wrapping_add(1);
                    self.fnr = self.fnr.wrapping_add(1);
                    self.vars.remove("NR");
                    self.vars.remove("FNR");
                    return Some(line);
                }
                Ok(None) => self.finish_main_file(),
                Err(e) => {
                    self.runtime_err = Some(format!("awk: {e}\n"));
                    self.error_status = 1;
                    return None;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{ExecutionBudget, MemoryVfs, ShellLimits};

    #[test]
    fn record_profiles_preserve_records_across_every_chunk_boundary() {
        for (traditional, rs, input, expected) in [
            (
                true,
                "ab",
                "1a2b3ab4",
                vec![("1", "a"), ("2b3", "a"), ("b4", "")],
            ),
            (true, "[|]+", "a[b|c", vec![("a", "["), ("b|c", "")]),
            (
                true,
                "",
                "\n\na\nb\n\n\nc\n",
                vec![("a\nb", "\n\n\n"), ("c", "\n")],
            ),
            (
                false,
                "[|]+",
                "a||b|c",
                vec![("a", "||"), ("b", "|"), ("c", "")],
            ),
            (false, "::", "a::b::", vec![("a", "::"), ("b", "::")]),
            (false, "x*", "abxxcd", vec![("ab", "xx"), ("cd", "")]),
            (false, "ab+c|b", "xabbbcy", vec![("x", "abbbc"), ("y", "")]),
            (false, "ab+c|a", "xabbbcy", vec![("x", "abbbc"), ("y", "")]),
            (false, "[|]+$", "a||b||", vec![("a||b", "||")]),
            (false, "^[|]+", "||a||b", vec![("", "||"), ("a||b", "")]),
            (false, "(ab)+", "xababy", vec![("x", "abab"), ("y", "")]),
            (
                false,
                "[|]+",
                "é||日本|z",
                vec![("é", "||"), ("日本", "|"), ("z", "")],
            ),
            (
                false,
                "",
                "\n\na\nb\n\n\nc\n",
                vec![("a\nb", "\n\n\n"), ("c", "\n")],
            ),
            (false, "\n", "a\nb", vec![("a", "\n"), ("b", "")]),
        ] {
            for width in 1..=input.len() {
                let budget = ExecutionBudget::default();
                let fs = MemoryVfs::new().fuse();
                let mut chunks = input.as_bytes().chunks(width);
                let mut reader = Reader {
                    source: Source::File(Box::new(move |chunk| {
                        *chunk = chunks.next().unwrap_or_default().to_vec();
                        Ok(())
                    })),
                    chunk: Vec::new(),
                    at: 0,
                    previous: None,
                    retained: None,
                };
                let mut text = String::new();
                let mut stdin = super::super::super::CommandInput {
                    text: &mut text,
                    file: None,
                };
                let mut send = |_, _: &str| true;
                let mut output = super::super::AwkOutput {
                    pending: String::new(),
                    send: &mut send,
                };
                let mut actual = Vec::new();
                while let Some(record) = reader
                    .record(rs, traditional, &mut stdin, &mut output, &fs, &budget)
                    .unwrap()
                {
                    actual.push(record);
                }
                assert_eq!(
                    actual,
                    expected
                        .iter()
                        .map(|&(a, b)| (a.into(), b.into()))
                        .collect::<Vec<_>>(),
                    "traditional={traditional}, RS={rs}, width={width}"
                );
                drop(reader);
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
            }
        }
    }

    #[test]
    fn regex_rs_stops_after_a_complete_separator() {
        let budget = ExecutionBudget::default();
        let fs = MemoryVfs::new().fuse();
        let mut chunks = [Ok(b"a||b".to_vec()), Err("must not read ahead".to_owned())].into_iter();
        let mut reader = Reader {
            source: Source::File(Box::new(move |chunk| {
                *chunk = chunks.next().unwrap()?;
                Ok(())
            })),
            chunk: Vec::new(),
            at: 0,
            previous: None,
            retained: None,
        };
        let mut text = String::new();
        let mut stdin = super::super::super::CommandInput {
            text: &mut text,
            file: None,
        };
        let mut send = |_, _: &str| true;
        let mut output = super::super::AwkOutput {
            pending: String::new(),
            send: &mut send,
        };
        assert_eq!(
            reader
                .record("[|]+", false, &mut stdin, &mut output, &fs, &budget)
                .unwrap(),
            Some(("a".into(), "||".into()))
        );
        assert!(budget.alloc_guard.current_bytes() > 0);
        drop(reader);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }

    #[test]
    fn regex_rs_honors_memory_work_and_cancellation_limits() {
        for (limits, cancelled, expected) in [
            (
                ShellLimits {
                    max_memory_bytes: 32,
                    ..Default::default()
                },
                false,
                "Memory budget exceeded",
            ),
            (
                ShellLimits {
                    max_loop_iterations: 8,
                    ..Default::default()
                },
                false,
                "maxLoopIterations",
            ),
            (ShellLimits::default(), true, "cancelled"),
        ] {
            let budget = ExecutionBudget::new(limits, None);
            if cancelled {
                budget.cancel_token.cancel();
            }
            let fs = MemoryVfs::new().fuse();
            let mut reader = Reader {
                source: Source::Buffered,
                chunk: b"aaaaaaaaaaaaaaaa||b".to_vec(),
                at: 0,
                previous: None,
                retained: None,
            };
            let mut text = String::new();
            let mut stdin = super::super::super::CommandInput {
                text: &mut text,
                file: None,
            };
            let mut send = |_, _: &str| true;
            let mut output = super::super::AwkOutput {
                pending: String::new(),
                send: &mut send,
            };
            let error = reader
                .record("[|]+", false, &mut stdin, &mut output, &fs, &budget)
                .unwrap_err();
            assert!(error.contains(expected), "{error}");
            drop(reader);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
