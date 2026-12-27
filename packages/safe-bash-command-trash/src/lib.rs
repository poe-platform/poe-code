//! Trash commands use a provider's atomic operation. No copy/delete fallback.

pub struct Item {
    pub name: String,
    pub path: String,
    pub deletion_date: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Usage(String),
    Operation(String),
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Output {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
}

#[derive(PartialEq, Eq)]
enum PutMode {
    Normal,
    Force,
    Interactive,
}

pub fn run(
    command: &str,
    args: &[String],
    cwd: &str,
    mut read_selection: impl FnMut(&str) -> Result<String, String>,
    put: impl Fn(&str) -> Result<(), String>,
    list: impl Fn(&str) -> Result<Vec<Item>, String>,
    restore: impl Fn(&str, &str) -> Result<(), String>,
) -> Result<Output, Error> {
    if command == "trash-restore" {
        return restore_candidates(args, cwd, read_selection, list, restore)
            .map(|stdout| Output {
                stdout,
                ..Output::default()
            })
            .map_err(Error::Operation);
    }
    match command {
        "trash-put" => {
            let mut operands = Vec::new();
            let mut information = None;
            let mut ended = false;
            let mut verbose = false;
            let mut mode = PutMode::Normal;
            for arg in args {
                if ended || arg == "-" || !arg.starts_with('-') {
                    operands.push(arg);
                    continue;
                }
                match arg.as_str() {
                    "--" => ended = true,
                    "--help" => information = Some(true),
                    "--version" => information = Some(false),
                    "--verbose" => verbose = true,
                    "--force" => mode = PutMode::Force,
                    "--interactive" => mode = PutMode::Interactive,
                    "--directory" | "--recursive" => {}
                    _ if !arg.starts_with("--") => {
                        for flag in arg[1..].chars() {
                            match flag {
                                'h' => information = Some(true),
                                'v' => verbose = true,
                                'f' => mode = PutMode::Force,
                                'i' => mode = PutMode::Interactive,
                                'd' | 'r' | 'R' => {}
                                _ => {
                                    return Err(Error::Usage(format!(
                                        "unrecognized option '{arg}'"
                                    )));
                                }
                            }
                        }
                    }
                    _ => {
                        return Err(Error::Usage(format!("unrecognized option '{arg}'")));
                    }
                }
            }
            if let Some(help) = information {
                return Ok(Output {
                    stdout: if help {
                        "Usage: trash-put [OPTION]... PATH...\n  -h, --help     show help and exit\n  --version      show implementation information\n  -i, --interactive ask before each disposal\n  -f, --force    ignore missing files\n  -v, --verbose  explain successful trash operations\n  --             treat remaining arguments as paths\n"
                    } else {
                        "trash-put (safe-bash)\n"
                    }.into(),
                    ..Output::default()
                });
            }
            if operands.is_empty() {
                return Err(Error::Usage("missing operand".into()));
            }
            if operands.len() > 10_000 {
                return Err(Error::Operation("too many operands".into()));
            }
            if operands
                .iter()
                .any(|arg| arg.is_empty() || arg.contains('\0'))
            {
                return Err(Error::Operation("invalid path".into()));
            }
            let mut output = Output::default();
            let mut output_bytes = 0;
            for arg in operands {
                if mode == PutMode::Interactive {
                    let prompt = format!("trash-put: trash '{arg}'? ");
                    output_bytes += prompt.len();
                    if output_bytes > 16 * 1024 * 1024 {
                        return Err(Error::Operation("trash output exceeds output limit".into()));
                    }
                    let answer = read_selection(&prompt).map_err(Error::Operation)?;
                    if answer.len() > 16 * 1024 * 1024 {
                        return Err(Error::Operation(
                            "trash confirmation exceeds input limit".into(),
                        ));
                    }
                    let answer = answer.lines().next().unwrap_or("").trim();
                    if !answer.eq_ignore_ascii_case("y") && !answer.eq_ignore_ascii_case("yes") {
                        continue;
                    }
                }
                let path = if arg.starts_with('/') {
                    arg.clone()
                } else {
                    format!("{cwd}/{arg}")
                };
                let line = match put(&path) {
                    Ok(()) if verbose => format!("{command}: trashed '{arg}'\n"),
                    Ok(()) => continue,
                    Err(error) => {
                        if error.starts_with("ECANCELED:") || error.contains("Execution aborted:") {
                            return Err(Error::Operation(error));
                        }
                        if mode == PutMode::Force
                            && (error == "ENOENT" || error.starts_with("ENOENT:"))
                        {
                            continue;
                        }
                        output.exit_code = 74;
                        format!("{command}: {error}\n")
                    }
                };
                output_bytes += line.len();
                if output_bytes > 16 * 1024 * 1024 {
                    return Err(Error::Operation("trash output exceeds output limit".into()));
                }
                output.stderr.push_str(&line);
            }
            Ok(output)
        }
        "trash-list" if args.is_empty() || args == ["--"] => {
            let mut output = String::new();
            for item in list(cwd).map_err(Error::Operation)? {
                output.push_str(&format!(
                    "{} {}\n",
                    item.deletion_date.replacen('T', " ", 1),
                    item.path
                ));
                if output.len() > 16 * 1024 * 1024 {
                    return Err(Error::Operation(
                        "trash listing exceeds output limit".into(),
                    ));
                }
            }
            Ok(Output {
                stdout: output,
                ..Output::default()
            })
        }
        _ => Err(Error::Operation(format!(
            "usage: {command}{}",
            if command == "trash-restore" {
                " ITEM"
            } else {
                ""
            }
        ))),
    }
}

fn restore_candidates(
    args: &[String],
    cwd: &str,
    mut read_selection: impl FnMut(&str) -> Result<String, String>,
    list: impl Fn(&str) -> Result<Vec<Item>, String>,
    restore: impl Fn(&str, &str) -> Result<(), String>,
) -> Result<String, String> {
    let mut sort = "date";
    let mut operand = None;
    let mut ended = false;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        if !ended && arg == "--" {
            ended = true;
            continue;
        }
        if !ended && matches!(arg.as_str(), "--help" | "-h") {
            return Ok("Usage: trash-restore [--sort=date|path|none] [PATH|ITEM]\n".into());
        }
        if !ended && arg == "--version" {
            return Ok("trash-restore (safe-bash)\n".into());
        }
        if !ended && (arg == "--sort" || arg.starts_with("--sort=")) {
            sort = if arg == "--sort" {
                args.next().map(String::as_str).unwrap_or("")
            } else {
                &arg[7..]
            };
            if !matches!(sort, "date" | "path" | "none") {
                return Err("--sort requires date, path or none".into());
            }
        } else {
            if !ended && arg.starts_with('-') {
                return Err(format!("unrecognized option '{arg}'"));
            }
            if operand.replace(arg.as_str()).is_some() || arg.is_empty() || arg.contains('\0') {
                return Err("usage: trash-restore [PATH|ITEM]".into());
            }
        }
    }
    if let Some(id) = operand
        && !id.contains('/')
        && !matches!(id, "." | "..")
    {
        restore(cwd, id)?;
        return Ok(String::new());
    }
    let operand = operand.unwrap_or(".");
    let path = if operand.starts_with('/') {
        operand.to_owned()
    } else {
        format!("{cwd}/{operand}")
    };
    let mut parts = Vec::new();
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            _ => parts.push(part),
        }
    }
    let path = format!("/{}", parts.join("/"));
    let mut items = list(cwd)?;
    if items.len() > 10_000 {
        return Err("trash listing exceeds item limit".into());
    }
    items.retain(|item| {
        path == "/" || item.path == path || item.path.starts_with(&format!("{path}/"))
    });
    match sort {
        "date" => items.sort_by(|a, b| a.deletion_date.cmp(&b.deletion_date)),
        "path" => items.sort_by_key(|item| format!("{}{}", item.path, item.deletion_date)),
        _ => {}
    }
    if items.is_empty() {
        return Ok(format!("No files trashed from current dir ('{cwd}')\n"));
    }
    let mut output = String::new();
    for (index, item) in items.iter().enumerate() {
        output.push_str(&format!("{index:4} {} {}\n", item.deletion_date, item.path));
        if output.len() > 16 * 1024 * 1024 - 100 {
            return Err("trash listing exceeds output limit".into());
        }
    }
    output.push_str(&format!("What file to restore [0..{}]: ", items.len() - 1));
    let answer = read_selection(&output)?;
    output.clear();
    if answer.len() > 16 * 1024 * 1024 {
        return Err("trash selection exceeds input limit".into());
    }
    let answer = answer.lines().next().unwrap_or("").trim();
    if answer.is_empty() {
        output.push_str("No files were restored\n");
        return Ok(output);
    }
    let mut selected = Vec::new();
    for part in answer.split(',') {
        let range = part
            .split('-')
            .map(|value| {
                let value = value.trim();
                if value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                    return Err("Invalid entry: not an index".to_owned());
                }
                value
                    .parse::<usize>()
                    .ok()
                    .filter(|&i| i < items.len())
                    .ok_or("Invalid entry: out of range".to_owned())
            })
            .collect::<Result<Vec<_>, _>>()?;
        if range.len() > 2 {
            return Err("Invalid entry: expected index or range".into());
        }
        for index in range[0]..=*range.last().unwrap() {
            if selected.len() >= 10_000 {
                return Err("trash selection exceeds item limit".into());
            }
            selected.push(index);
        }
    }
    for index in selected {
        restore(cwd, &items[index].name)?;
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    #[test]
    fn routes_operands_and_refuses_unsupported_or_invalid_restore() {
        let requests = RefCell::new(Vec::new());
        let command = |name: &str, args: &[String], cwd: &str| {
            run(
                name,
                args,
                cwd,
                |_| Ok(String::new()),
                |path| {
                    requests.borrow_mut().push(path.to_owned());
                    Ok(())
                },
                |_| {
                    Ok(vec![Item {
                        name: "item".into(),
                        path: "/a".into(),
                        deletion_date: "2026-11-25T10:00:00".into(),
                    }])
                },
                |_, item| {
                    requests.borrow_mut().push(item.to_owned());
                    Ok(())
                },
            )
        };
        command("trash-put", &["note".into(), "/folder".into()], "/work").unwrap();
        assert_eq!(*requests.borrow(), ["/work/note", "/folder"]);
        assert!(
            run(
                "trash-put",
                &["a".into()],
                "/",
                |_| Ok(String::new()),
                |_| Err("ENOTSUP: atomic trash is unavailable".into()),
                |_| unreachable!(),
                |_, _| unreachable!()
            )
            .unwrap()
            .exit_code
                == 74
        );
        assert!(command("trash-restore", &["../item".into()], "/").is_ok());
        assert!(
            command("trash-list", &[], "/")
                .unwrap()
                .stdout
                .eq("2026-11-25 10:00:00 /a\n")
        );
        command("trash-restore", &["item".into()], "/").unwrap();
        assert_eq!(*requests.borrow(), ["/work/note", "/folder", "item"]);
    }
}

#[cfg(test)]
mod restore_tests {
    use super::*;
    use std::cell::RefCell;
    #[test]
    fn lists_current_directory_candidates() {
        let calls = RefCell::new(Vec::new());
        let mut prompt = String::new();
        let output = run(
            "trash-restore",
            &[],
            "/work",
            |text| {
                prompt.push_str(text);
                Ok("0-1".into())
            },
            |_| Ok(()),
            |_| {
                Ok(vec![
                    Item {
                        name: "b".into(),
                        path: "/work/b".into(),
                        deletion_date: "2026-12-02".into(),
                    },
                    Item {
                        name: "a".into(),
                        path: "/work/a".into(),
                        deletion_date: "2026-12-01".into(),
                    },
                ])
            },
            |_, id| {
                calls.borrow_mut().push(id.to_owned());
                Ok(())
            },
        )
        .unwrap();
        assert!(prompt.starts_with("   0 2026-12-01 /work/a\n"));
        assert!(output.stdout.is_empty());
        assert_eq!(*calls.borrow(), ["a", "b"]);
    }
}
