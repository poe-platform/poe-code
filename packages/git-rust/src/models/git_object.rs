use crate::errors::GitError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnwrappedObject {
    pub object_type: String,
    pub object: Vec<u8>,
}

pub struct GitObject;

impl GitObject {
    pub fn wrap(object_type: &str, object: &[u8]) -> Vec<u8> {
        let header = format!("{object_type} {}\0", object.len());
        crate::execution::reserve(header.len().saturating_add(object.len()));
        let mut out = Vec::with_capacity(header.len() + object.len());
        out.extend_from_slice(header.as_bytes());
        out.extend_from_slice(object);
        out
    }

    pub fn unwrap(buffer: &[u8]) -> Result<UnwrappedObject, GitError> {
        let s = buffer
            .iter()
            .position(|&b| b == b' ')
            .ok_or_else(|| GitError::internal("GitObject.unwrap: missing space in header"))?;
        let i = buffer
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| GitError::internal("GitObject.unwrap: missing NUL in header"))?;
        let object_type = String::from_utf8_lossy(&buffer[..s]).to_string();
        let length_str = String::from_utf8_lossy(&buffer[s + 1..i]);
        let expected_len = length_str
            .parse::<usize>()
            .map_err(|_| GitError::internal("GitObject.unwrap: invalid length in header"))?;
        let actual_len = buffer.len() - (i + 1);
        if expected_len != actual_len {
            return Err(GitError::internal(&format!(
                "Length mismatch: expected {expected_len} bytes but got {actual_len} instead."
            )));
        }
        Ok(UnwrappedObject {
            object_type,
            object: buffer[i + 1..].to_vec(),
        })
    }
}

impl GitObject {
    /// Check raw object structure before hashing or storing untrusted content.
    pub fn validate(object_type: &str, object: &[u8]) -> Result<(), GitError> {
        Self::validate_with_format(object_type, object, crate::ObjectFormat::Sha1)
    }

    pub fn validate_with_format(object_type: &str, object: &[u8], format: crate::ObjectFormat) -> Result<(), GitError> {
        if object.len() > super::git_pack_index::MAX_OBJECT_BYTES {
            return Err(GitError::internal("object exceeds size limit"));
        }
        let valid = match object_type {
            "blob" => true,
            "tree" => valid_tree(object, format),
            "commit" | "tag" => valid_headers(object_type, object, format),
            _ => return Err(GitError::internal("invalid object type")),
        };
        if valid {
            Ok(())
        } else {
            Err(GitError::internal(&format!(
                "malformed {object_type} object"
            )))
        }
    }
}

fn valid_tree(mut bytes: &[u8], format: crate::ObjectFormat) -> bool {
    let mut previous: Option<(&[u8], bool)> = None;
    let mut names = std::collections::BTreeSet::new();
    while !bytes.is_empty() {
        let Some(space) = bytes.iter().position(|&b| b == b' ') else {
            return false;
        };
        let mode = &bytes[..space];
        if !matches!(
            mode,
            b"40000" | b"100644" | b"100755" | b"120000" | b"160000"
        ) {
            return false;
        }
        bytes = &bytes[space + 1..];
        let Some(nul) = bytes.iter().position(|&b| b == 0) else {
            return false;
        };
        let name = &bytes[..nul];
        let Some(oid) = bytes.get(nul + 1..nul + 1 + format.bytes()) else {
            return false;
        };
        if name.is_empty()
            || matches!(name, b"." | b"..")
            || name.eq_ignore_ascii_case(b".git")
            || name.contains(&b'/')
            || oid.iter().all(|&b| b == 0)
            || !names.insert(name)
        {
            return false;
        }
        let directory = mode == b"40000";
        if let Some((old, old_directory)) = previous {
            // Git sorts directories as though their names end with '/'.
            let old_key =
                old.iter()
                    .copied()
                    .chain(std::iter::once(if old_directory { b'/' } else { 0 }));
            let key = name
                .iter()
                .copied()
                .chain(std::iter::once(if directory { b'/' } else { 0 }));
            if old_key.cmp(key) != std::cmp::Ordering::Less {
                return false;
            }
        }
        previous = Some((name, directory));
        bytes = &bytes[nul + 1 + format.bytes()..];
    }
    true
}

fn valid_headers(object_type: &str, bytes: &[u8], format: crate::ObjectFormat) -> bool {
    let headers = if let Some(end) = bytes.windows(2).position(|pair| pair == b"\n\n") {
        &bytes[..end]
    } else if let Some(headers) = bytes.strip_suffix(b"\n") {
        headers
    } else {
        return false;
    };
    if headers.contains(&0) {
        return false;
    }
    let mut lines = headers.split(|&b| b == b'\n').peekable();
    if object_type == "commit" {
        if !valid_oid_line(lines.next(), b"tree ", format) {
            return false;
        }
        while lines
            .peek()
            .is_some_and(|line| line.starts_with(b"parent "))
        {
            if !valid_oid_line(lines.next(), b"parent ", format) {
                return false;
            }
        }
        valid_identity(lines.next(), b"author ")
            && valid_identity(lines.next(), b"committer ")
            && !bytes.contains(&0)
    } else {
        if !valid_oid_line(lines.next(), b"object ", format) {
            return false;
        }
        if !matches!(
            lines.next(),
            Some(b"type blob" | b"type tree" | b"type commit" | b"type tag")
        ) {
            return false;
        }
        let Some(name) = lines.next().and_then(|line| line.strip_prefix(b"tag ")) else {
            return false;
        };
        let Ok(name) = std::str::from_utf8(name) else {
            return false;
        };
        if !crate::managers::is_valid_ref(&format!("refs/tags/{name}"), false) {
            return false;
        }
        valid_identity(lines.next(), b"tagger ") && lines.next().is_none()
    }
}

fn valid_oid_line(line: Option<&[u8]>, prefix: &[u8], format: crate::ObjectFormat) -> bool {
    line.and_then(|line| line.strip_prefix(prefix))
        .is_some_and(|oid| oid.len() == format.bytes() * 2 && oid.iter().all(u8::is_ascii_hexdigit))
}

fn valid_identity(line: Option<&[u8]>, prefix: &[u8]) -> bool {
    let Some(value) = line.and_then(|line| line.strip_prefix(prefix)) else {
        return false;
    };
    let Some(open) = value.iter().position(|&b| b == b'<' || b == b'>') else {
        return false;
    };
    if open == 0 || value[open] != b'<' || value[open - 1] != b' ' {
        return false;
    }
    let email = &value[open + 1..];
    let Some(close) = email.iter().position(|&b| b == b'<' || b == b'>') else {
        return false;
    };
    if email[close] != b'>' {
        return false;
    }
    let Some(date) = email[close + 1..].strip_prefix(b" ") else {
        return false;
    };
    let date = date.trim_ascii_start();
    let Some(space) = date.iter().position(|&b| b == b' ') else {
        return false;
    };
    let timestamp = &date[..space];
    let zone = &date[space + 1..];
    !timestamp.is_empty()
        && timestamp.iter().all(u8::is_ascii_digit)
        && (timestamp.len() == 1 || timestamp[0] != b'0')
        && std::str::from_utf8(timestamp)
            .ok()
            .and_then(|s| s.parse::<i64>().ok())
            .is_some()
        && zone.len() == 5
        && matches!(zone[0], b'+' | b'-')
        && zone[1..].iter().all(u8::is_ascii_digit)
}
