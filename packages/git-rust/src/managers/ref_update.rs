use crate::errors::GitError;
use crate::fs::{MemoryFs, VfsState, discover_gitdir, mkdirp};
use crate::models::GitPackedRefs;
use crate::utils::{dirname, join};

use super::{GitRefManager, assert_writable_ref};

fn read_ref_file(state: &VfsState, path: &str) -> Result<Option<String>, GitError> {
    match state.read_file(path) {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| GitError::internal(&format!("Invalid ref contents: {path}"))),
        Err(error) if error.code == "ENOENT" => Ok(None),
        Err(error) => Err(GitError::internal(&error.message)),
    }
}

impl GitRefManager {
    /// Compare and mutate under the same storage lock, including symbolic and packed refs.
    pub fn update_ref(
        fs: &MemoryFs,
        gitdir: &str,
        ref_name: &str,
        new_oid: Option<&str>,
        expected_old: Option<&str>,
    ) -> Result<(), GitError> {
        for oid in new_oid.into_iter().chain(expected_old) {
            if oid.len() != 40 || !oid.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err(GitError::invalid_oid(oid));
            }
        }
        let gitdir = discover_gitdir(fs, gitdir);
        let mut state = fs.state.write().unwrap();
        let mut target = ref_name.to_string();
        // Git symbolic refs are bounded independently of repository size.
        for _ in 0..32 {
            assert_writable_ref(&target)?;
            let path = join(&[&gitdir, &target]);
            let loose = read_ref_file(&state, &path)?;
            if let Some(next) = loose
                .as_deref()
                .and_then(|s| s.trim().strip_prefix("ref: "))
            {
                target = next.to_string();
                continue;
            }
            // An update of a loose ref never needs to load packed-refs.
            let packed_path = join(&[&gitdir, "packed-refs"]);
            let mut packed = if loose.is_none() || new_oid.is_none() {
                read_ref_file(&state, &packed_path)?.map(|text| GitPackedRefs::from(&text))
            } else {
                None
            };
            let current = loose.as_deref().map(str::trim).or_else(|| {
                packed
                    .as_ref()
                    .and_then(|refs| refs.refs.get(&target).map(String::as_str))
            });
            if let Some(old) = expected_old {
                let matches = match current {
                    Some(current) => {
                        current.eq_ignore_ascii_case(old) && old.bytes().any(|b| b != b'0')
                    }
                    None => old.bytes().all(|b| b == b'0'),
                };
                if !matches {
                    return Err(GitError::internal(&format!(
                        "cannot lock ref '{ref_name}': is {} but expected {old}",
                        current.unwrap_or("missing")
                    )));
                }
            }
            if let Some(new_oid) = new_oid {
                mkdirp(|p| state.mkdir_single(p), &dirname(&path), 64)
                    .map_err(|error| GitError::internal(&error.message))?;
                state
                    .write_file_with_mode(
                        &path,
                        format!("{}\n", new_oid.to_ascii_lowercase()).as_bytes(),
                        0o100644,
                    )
                    .map_err(|error| GitError::internal(&error.message))?;
            } else {
                if let Some(ref mut packed) = packed
                    && packed.refs.contains_key(&target)
                {
                    packed.delete(&target);
                    state
                        .write_file_with_mode(&packed_path, packed.to_string().as_bytes(), 0o100644)
                        .map_err(|error| GitError::internal(&error.message))?;
                }
                if let Err(error) = state.unlink(&path)
                    && error.code != "ENOENT"
                {
                    return Err(GitError::internal(&error.message));
                }
            }
            return Ok(());
        }
        Err(GitError::internal("Symbolic reference depth exceeds 32"))
    }
}
