//! Trash commands use a provider's atomic operation. No copy/delete fallback.

pub struct Item {
    pub name: String,
    pub path: String,
    pub deletion_date: String,
}

pub fn run(
    command: &str,
    args: &[String],
    cwd: &str,
    put: impl Fn(&str) -> Result<(), String>,
    list: impl Fn(&str) -> Result<Vec<Item>, String>,
    restore: impl Fn(&str, &str) -> Result<(), String>,
) -> Result<String, String> {
    let args = args.strip_prefix(&["--".into()]).unwrap_or(args);
    match command {
        "trash-put" => {
            if args.is_empty() {
                return Err("missing operand".into());
            }
            if args.len() > 10_000 {
                return Err("too many operands".into());
            }
            for arg in args {
                if arg.is_empty() || arg.contains('\0') {
                    return Err("invalid path".into());
                }
                let path = if arg.starts_with('/') {
                    arg.clone()
                } else {
                    format!("{cwd}/{arg}")
                };
                put(&path)?;
            }
            Ok(String::new())
        }
        "trash-list" if args.is_empty() => {
            let mut output = String::new();
            for item in list(cwd)? {
                output.push_str(&format!(
                    "{}\t{}\t{}\n",
                    item.name, item.deletion_date, item.path
                ));
                if output.len() > 16 * 1024 * 1024 {
                    return Err("trash listing exceeds output limit".into());
                }
            }
            Ok(output)
        }
        "trash-restore" if args.len() == 1 => {
            if args[0].is_empty()
                || args[0].contains(['/', '\0'])
                || matches!(args[0].as_str(), "." | "..")
            {
                return Err("invalid trash item".into());
            }
            restore(cwd, &args[0])?;
            Ok(String::new())
        }
        _ => Err(format!(
            "usage: {command}{}",
            if command == "trash-restore" {
                " ITEM"
            } else {
                ""
            }
        )),
    }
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
                |_| Err("ENOTSUP: atomic trash is unavailable".into()),
                |_| unreachable!(),
                |_, _| unreachable!()
            )
            .is_err()
        );
        assert!(command("trash-restore", &["../item".into()], "/").is_err());
        assert!(
            command("trash-list", &[], "/")
                .unwrap()
                .starts_with("item\t2026-11-25T10:00:00\t/a\n")
        );
        command("trash-restore", &["item".into()], "/").unwrap();
        assert_eq!(*requests.borrow(), ["/work/note", "/folder", "item"]);
    }
}
