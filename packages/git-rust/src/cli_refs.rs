use crate::{GitError, MemoryFs};
use std::cmp::Ordering;

pub(crate) enum FormatPart<'a> {
    Literal(&'a [u8]),
    Byte(u8),
    Field(&'a str),
}

pub(crate) fn parse_format(mut format: &str) -> Result<Vec<FormatPart<'_>>, GitError> {
    let mut parts = Vec::new();
    while let Some(index) = format.find('%') {
        parts.push(FormatPart::Literal(&format.as_bytes()[..index]));
        format = &format[index + 1..];
        if let Some(rest) = format.strip_prefix('(') {
            let end = rest
                .find(')')
                .ok_or_else(|| GitError::internal("malformed format string"))?;
            let field = &rest[..end];
            if !matches!(
                field,
                "refname"
                    | "refname:short"
                    | "objectname"
                    | "objectname:short"
                    | "*objectname"
                    | "objecttype"
                    | "*objecttype"
                    | "subject"
                    | "contents:subject"
                    | "contents"
                    | "taggername"
                    | "taggeremail"
                    | "taggerdate:iso-strict"
            ) {
                return Err(GitError::internal(&format!("unknown field name: {field}")));
            }
            parts.push(FormatPart::Field(field));
            format = &rest[end + 1..];
        } else if let Some(rest) = format.strip_prefix('%') {
            parts.push(FormatPart::Byte(b'%'));
            format = rest;
        } else if format
            .as_bytes()
            .get(..2)
            .is_some_and(|bytes| bytes.iter().all(u8::is_ascii_hexdigit))
        {
            parts.push(FormatPart::Byte(
                u8::from_str_radix(&format[..2], 16).unwrap(),
            ));
            format = &format[2..];
        } else {
            parts.push(FormatPart::Byte(b'%'));
        }
    }
    parts.push(FormatPart::Literal(format.as_bytes()));
    Ok(parts)
}

pub(crate) fn format_ref(
    fs: &MemoryFs,
    gitdir: &str,
    name: &str,
    oid: &str,
    parts: &[FormatPart<'_>],
    out: &mut Vec<u8>,
) -> Result<(), GitError> {
    let object = crate::_read_object(fs, gitdir, oid, "content")?;
    let text = String::from_utf8_lossy(&object.object);
    let (headers, contents) = if matches!(object.obj_type.as_str(), "tag" | "commit") {
        text.split_once("\n\n").unwrap_or((&text, ""))
    } else {
        ("", "")
    };
    let tagger = headers
        .lines()
        .find_map(|line| line.strip_prefix("tagger "))
        .map(crate::utils::parse_author);
    let target = if object.obj_type == "tag" {
        headers
            .lines()
            .find_map(|line| line.strip_prefix("object "))
    } else {
        None
    };
    let peeled = if parts
        .iter()
        .any(|part| matches!(part, FormatPart::Field("*objecttype")))
    {
        target
            .map(|oid| crate::_read_object(fs, gitdir, oid, "content"))
            .transpose()?
    } else {
        None
    };
    for part in parts {
        match part {
            FormatPart::Literal(bytes) => out.extend_from_slice(bytes),
            FormatPart::Byte(byte) => out.push(*byte),
            FormatPart::Field(field) => {
                let value = match *field {
                    "refname" => name.to_string(),
                    "refname:short" => name
                        .strip_prefix("refs/heads/")
                        .or_else(|| name.strip_prefix("refs/tags/"))
                        .or_else(|| name.strip_prefix("refs/remotes/"))
                        .unwrap_or(name)
                        .to_string(),
                    "objectname" => oid.to_string(),
                    "objectname:short" => oid[..7.min(oid.len())].to_string(),
                    "objecttype" => object.obj_type.clone(),
                    "*objectname" => target.unwrap_or("").to_string(),
                    "*objecttype" => peeled
                        .as_ref()
                        .map(|obj| obj.obj_type.clone())
                        .unwrap_or_default(),
                    "subject" | "contents:subject" => crate::cli_history::subject(contents),
                    "contents" => contents.to_string(),
                    "taggername" => tagger
                        .as_ref()
                        .map(|who| who.name.clone())
                        .unwrap_or_default(),
                    "taggeremail" => tagger
                        .as_ref()
                        .map(|who| format!("<{}>", who.email))
                        .unwrap_or_default(),
                    "taggerdate:iso-strict" => tagger
                        .as_ref()
                        .map(crate::cli_history::iso_strict_date)
                        .unwrap_or_default(),
                    _ => unreachable!("format was validated before listing"),
                };
                out.extend_from_slice(value.as_bytes());
            }
        }
    }
    out.push(b'\n');
    Ok(())
}

fn version_cmp(a: &str, b: &str) -> Ordering {
    let (mut a, mut b) = (a.as_bytes(), b.as_bytes());
    while !a.is_empty() && !b.is_empty() {
        if a[0].is_ascii_digit() && b[0].is_ascii_digit() {
            let an = a.iter().take_while(|c| c.is_ascii_digit()).count();
            let bn = b.iter().take_while(|c| c.is_ascii_digit()).count();
            let av = a[..an]
                .iter()
                .skip_while(|c| **c == b'0')
                .copied()
                .collect::<Vec<_>>();
            let bv = b[..bn]
                .iter()
                .skip_while(|c| **c == b'0')
                .copied()
                .collect::<Vec<_>>();
            let cmp = av.len().cmp(&bv.len()).then_with(|| av.cmp(&bv));
            if cmp != Ordering::Equal {
                return cmp;
            }
            a = &a[an..];
            b = &b[bn..];
        } else {
            let cmp = a[0].cmp(&b[0]);
            if cmp != Ordering::Equal {
                return cmp;
            }
            a = &a[1..];
            b = &b[1..];
        }
    }
    a.len().cmp(&b.len())
}

pub(crate) fn sort_refs(
    fs: &MemoryFs,
    gitdir: &str,
    refs: &mut [String],
    keys: &[&str],
) -> Result<(), GitError> {
    // Last key is primary, as in Git. Precompute dates before sorting.
    let mut dates = std::collections::BTreeMap::new();
    for r in refs.iter().filter(|_| {
        keys.iter()
            .any(|key| matches!(key.trim_start_matches('-'), "committerdate" | "creatordate"))
    }) {
        let oid = crate::resolve_ref(fs, gitdir, r, None)?;
        let object = crate::_read_object(fs, gitdir, &oid, "content")?;
        let commit_date = if object.obj_type == "commit" {
            crate::models::GitCommit::from_bytes(&object.object)
                .parse()
                .committer
                .timestamp
        } else {
            0
        };
        let creator_date = crate::commands::plumbing::read_tag(fs, gitdir, &oid)
            .map(|t| t.tag.tagger.timestamp)
            .unwrap_or(commit_date);
        dates.insert(r.clone(), (commit_date, creator_date));
    }
    for key in keys {
        let field = key.strip_prefix('-').unwrap_or(key);
        if !matches!(
            field,
            "refname" | "committerdate" | "creatordate" | "version:refname" | "v:refname"
        ) {
            return Err(GitError::internal(&format!("unknown sort field: {field}")));
        }
    }
    refs.sort_by(|a, b| {
        for key in keys.iter().rev() {
            let field = key.strip_prefix('-').unwrap_or(key);
            let cmp = match field {
                "committerdate" => dates[a].0.cmp(&dates[b].0),
                "creatordate" => dates[a].1.cmp(&dates[b].1),
                "version:refname" | "v:refname" => version_cmp(a, b),
                _ => a.cmp(b),
            };
            let cmp = if key.starts_with('-') {
                cmp.reverse()
            } else {
                cmp
            };
            if cmp != Ordering::Equal {
                return cmp;
            }
        }
        a.cmp(b)
    });
    Ok(())
}
