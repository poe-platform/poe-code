use super::{CommandInput, CommandWriter};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::fuse::FuseFileSystem;
use crate::{ExecutionBudget, ShellLimits};
use typst_syntax::ast::{Expr, Markup};

// Bound the uninterrupted upstream parser call as well as its syntax-tree
// storage. This profile never evaluates Typst code or performs layout.
const MAX_SOURCE_BYTES: usize = 64 * 1024;

#[derive(serde::Serialize)]
#[serde(tag = "func", rename_all = "lowercase")]
enum Content<'a> {
    Text { text: &'a str },
    Space,
    Sequence { children: Vec<Content<'a>> },
}

pub(super) fn run(
    args: &[String],
    mut input: CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut CommandWriter,
) -> BuiltinOutcome {
    let mut out = BuiltinOutcome {
        stdout: String::new(),
        stderr: String::new(),
        exit_code: 1,
    };
    let result = (|| -> Result<(), String> {
        if args.len() == 1 && matches!(args[0].as_str(), "-h" | "--help") {
            out.stdout = "Usage: typst query INPUT heading --field body [--one] [--format json]\nNative literal-heading profile; INPUT may be - for stdin.\nSupports literal headings and paragraphs, up to 65536 UTF-8 source bytes.\nTypst code, rich markup, layout, imports and other options are unsupported.\n".into();
            out.exit_code = 0;
            return Ok(());
        }
        if args.first().map(String::as_str) != Some("query") {
            return Err("unsupported action; use typst query INPUT heading --field body".into());
        }
        let mut operands = [None; 2];
        let mut count = 0;
        let mut field = None;
        let mut one = false;
        let mut options = true;
        let mut args = args[1..].iter();
        while let Some(arg) = args.next() {
            budget.tick_iteration()?;
            if options && arg == "--" {
                options = false;
                continue;
            }
            if options && arg == "--one" {
                one = true;
                continue;
            }
            if options && arg.starts_with('-') && arg != "-" {
                let (name, attached) = arg
                    .split_once('=')
                    .map_or((arg.as_str(), None), |(name, value)| (name, Some(value)));
                if !matches!(name, "--field" | "--format") {
                    return Err(format!("unsupported option: {name}"));
                }
                let value = attached
                    .or_else(|| args.next().map(String::as_str))
                    .filter(|value| !value.is_empty())
                    .ok_or_else(|| format!("missing value for {name}"))?;
                if name == "--field" {
                    field = Some(value);
                } else if value != "json" {
                    return Err(format!("unsupported query format: {value}"));
                }
            } else {
                if count == operands.len() {
                    return Err("expected INPUT and heading selector".into());
                }
                operands[count] = Some(arg.as_str());
                count += 1;
            }
        }
        let [Some(path), Some("heading")] = operands else {
            return Err("this profile requires INPUT and the heading selector".into());
        };
        if field != Some("body") {
            return Err("this profile requires --field body".into());
        }

        let memory = budget.alloc_guard.scope();
        let memory_error = |_| {
            budget.record_exceeded(ShellLimits::limit_error(
                "maxMemoryBytes",
                budget.limits.max_memory_bytes,
            ))
        };
        memory.reserve(1024).map_err(memory_error)?;
        let mut bytes = Vec::new();
        let mut admission = Ok(());
        let read = input.read_operand(path, cwd, fs, budget, false, |chunk| {
            admission = (|| {
                budget.tick_iteration()?;
                let size = bytes.len().saturating_add(chunk.len());
                if size > budget.limits.max_input_bytes {
                    return Err(budget.record_exceeded(ShellLimits::limit_error(
                        "maxInputBytes",
                        budget.limits.max_input_bytes,
                    )));
                }
                if size > MAX_SOURCE_BYTES {
                    return Err(format!(
                        "native heading query source limit exceeded ({MAX_SOURCE_BYTES} bytes)"
                    ));
                }
                // Conservatively admit source, tree nodes, JSON values and
                // serialization before allocating any of them (including
                // temporary copies). Even one node per byte fits this charge.
                memory
                    .reserve(chunk.len().saturating_mul(512))
                    .map_err(memory_error)?;
                bytes
                    .try_reserve_exact(chunk.len())
                    .map_err(|_| "cannot allocate Typst input")?;
                bytes.extend_from_slice(chunk);
                Ok(())
            })();
            admission.is_ok()
        });
        admission?;
        read?;
        let source = std::str::from_utf8(&bytes).map_err(|_| "input must be valid UTF-8")?;
        // Exclude recursive markup/code before entering the upstream parser,
        // so rejected input cannot consume an unbounded parser stack.
        for byte in source.bytes() {
            budget.tick_iteration()?;
            if matches!(byte, b'#' | b'*' | b'_' | b'$' | b'@' | b'`') {
                return Err("unsupported document syntax; only literal headings and paragraphs are supported".into());
            }
        }
        for line in source.split(typst_syntax::is_newline) {
            let line = line.trim_start();
            let marker = line.strip_prefix(['-', '+', '/']).or_else(|| {
                let (number, rest) = line.split_once('.')?;
                (!number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()))
                    .then_some(rest)
            });
            if marker.is_some_and(|rest| rest.is_empty() || rest.starts_with(char::is_whitespace)) {
                return Err(
                    "unsupported document syntax; lists are outside the literal-heading profile"
                        .into(),
                );
            }
        }
        let tree = typst_syntax::parse(source);
        budget.check_cancelled()?;
        if tree.erroneous() {
            return Err("invalid Typst document syntax".into());
        }
        let markup = tree.cast::<Markup>().ok_or("invalid Typst document")?;
        let mut bodies = Vec::new();
        for expr in markup.exprs() {
            budget.tick_iteration()?;
            match expr {
                Expr::Heading(heading) => {
                    let mut children = Vec::new();
                    for child in heading.body().exprs() {
                        budget.tick_iteration()?;
                        children.push(match child {
                            Expr::Text(text) => Content::Text { text: text.get().as_str() },
                            Expr::Space(_) => Content::Space,
                            _ => return Err("unsupported document syntax; only literal headings and paragraphs are supported".into()),
                        });
                    }
                    bodies.push(if children.len() == 1 { children.pop().unwrap() }
                        else { Content::Sequence { children } });
                }
                Expr::Text(_) | Expr::Space(_) | Expr::Parbreak(_) => {}
                _ => return Err("unsupported document syntax; only literal headings and paragraphs are supported".into()),
            }
        }
        if one && bodies.len() != 1 {
            return Err(format!(
                "Expected exactly one query result, found {}",
                bodies.len()
            ));
        }
        let mut json = if one {
            serde_json::to_string(&bodies[0])
        } else {
            serde_json::to_string(&bodies)
        }
        .map_err(|error| error.to_string())?;
        json.push('\n');
        budget.check_cancelled()?;
        if json.len() > budget.limits.max_output_bytes {
            return Err(budget.record_exceeded(ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        if write(1, &crate::vfs::shell_text(&json), &mut out) {
            out.exit_code = 0;
        }
        Ok(())
    })();
    if let Err(error) = result {
        out.stderr = format!("typst: {error}\n");
        out.exit_code = 1;
    }
    out
}
