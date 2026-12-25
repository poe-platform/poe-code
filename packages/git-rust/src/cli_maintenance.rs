use std::collections::BTreeMap;

use crate::cli::CliResult;
use crate::models::git_object::UnwrappedObject;
use crate::models::git_pack_index::{MAX_OBJECT_BYTES, MAX_OBJECTS, MAX_PACK_BYTES};
use crate::models::{GitAnnotatedTag, GitCommit, GitIndex, GitObject, GitPackIndex, GitTree};
use crate::utils::{join, zlib::zlib_inflate_bounded, zlib_deflate};
use crate::{GitError, MemoryFs};

fn read_bounded(fs: &MemoryFs, path: &str, limit: usize) -> Result<Vec<u8>, GitError> {
    let stat = fs.stat(path).map_err(|e| GitError::internal(&e.message))?;
    if !stat.is_file() || stat.size > limit as u64 {
        return Err(GitError::internal(&format!(
            "Invalid or oversized file: {path}"
        )));
    }
    fs.read_file(path)
        .map_err(|e| GitError::internal(&e.message))
}

fn check_link(
    objects: &BTreeMap<String, String>,
    oid: &str,
    expected: &str,
) -> Result<(), GitError> {
    match objects.get(oid) {
        Some(kind) if expected.is_empty() || kind == expected => Ok(()),
        Some(kind) => Err(GitError::internal(&format!(
            "{oid}: expected {expected}, found {kind}"
        ))),
        None => Err(GitError::internal(&format!(
            "missing {expected} object {oid}"
        ))),
    }
}

fn inspect_object(
    oid: &str,
    object: &UnwrappedObject,
    shallow: bool,
    format: crate::ObjectFormat,
) -> Result<Vec<(String, String)>, GitError> {
    GitObject::validate_with_format(&object.object_type, &object.object, format)
        .map_err(|e| GitError::internal(&format!("{oid}: {}", e.message)))?;
    let mut links = Vec::new();
    match object.object_type.as_str() {
        "commit" => {
            let commit = GitCommit::from_bytes(&object.object).parse();
            links.push((commit.tree, "tree".into()));
            if !shallow {
                links.extend(commit.parent.into_iter().map(|oid| (oid, "commit".into())));
            }
        }
        "tree" => {
            for entry in GitTree::from_bytes_with_format(&object.object, format)?.entries() {
                // Gitlinks belong to another repository.
                if entry.mode != "160000" {
                    links.push((entry.oid.clone(), entry.entry_type.clone()));
                }
            }
        }
        "tag" => {
            let tag = GitAnnotatedTag::from_bytes(&object.object).parse();
            links.push((tag.object, tag.object_type));
        }
        _ => {}
    }
    Ok(links)
}

/// Validate physical objects before trusting refs or removing redundant storage.
fn inspect_repository(fs: &MemoryFs, gitdir: &str) -> Result<BTreeMap<String, String>, GitError> {
    let format = crate::ObjectFormat::from_repo(fs, gitdir);
    let mut objects = BTreeMap::new();
    let mut links = Vec::new();
    let shallow = crate::GitShallowManager::read(fs, gitdir);
    let mut bytes = 0usize;
    let mut count = 0usize;
    let mut inspect = |oid: &str, object: UnwrappedObject| -> Result<(), GitError> {
        bytes = bytes.saturating_add(object.object.len());
        count += 1;
        if count > MAX_OBJECTS || bytes > MAX_PACK_BYTES {
            return Err(GitError::internal(
                "Repository exceeds maintenance object budget",
            ));
        }
        links.extend(inspect_object(oid, &object, shallow.contains(oid), format)?);
        objects.insert(oid.to_owned(), object.object_type);
        Ok(())
    };
    let objects_dir = join(&[gitdir, "objects"]);
    for fanout in fs
        .readdir(&objects_dir)
        .map_err(|e| GitError::internal(&e.message))?
    {
        if fanout.len() != 2 || !fanout.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }
        let dir = join(&[&objects_dir, &fanout]);
        for name in fs
            .readdir(&dir)
            .map_err(|e| GitError::internal(&e.message))?
        {
            let oid = format!("{fanout}{name}");
            if !format.valid_oid(&oid) {
                return Err(GitError::internal(&format!(
                    "Invalid loose object name {oid}"
                )));
            }
            let checked = (|| {
                let compressed = read_bounded(fs, &join(&[&dir, &name]), MAX_PACK_BYTES)?;
                let (wrapped, consumed) = zlib_inflate_bounded(&compressed, MAX_OBJECT_BYTES + 64)?;
                if consumed != compressed.len() || crate::utils::to_hex(&format.checksum(&wrapped)) != oid {
                    return Err(GitError::internal(
                        "Loose object checksum or trailing data mismatch",
                    ));
                }
                // Avoid passing an inverted header range to the general reader.
                let nul = wrapped.iter().position(|&b| b == 0);
                let space = wrapped.iter().position(|&b| b == b' ');
                if !matches!((space, nul), (Some(s), Some(n)) if s < n) {
                    return Err(GitError::internal("Invalid loose object header"));
                }
                inspect(&oid, GitObject::unwrap(&wrapped)?)
            })();
            checked.map_err(|e| GitError::internal(&format!("{oid}: {}", e.message)))?;
        }
    }
    let pack_dir = join(&[&objects_dir, "pack"]);
    let names = fs.readdir(&pack_dir).unwrap_or_default();
    for name in &names {
        if let Some(stem) = name.strip_suffix(".idx")
            && !names.contains(&format!("{stem}.pack"))
        {
            return Err(GitError::internal(&format!("Missing pack for {name}")));
        }
        if !name.ends_with(".pack") {
            continue;
        }
        let pack = read_bounded(fs, &join(&[&pack_dir, name]), MAX_PACK_BYTES)?;
        let index =
            GitPackIndex::from_pack_with_format::<fn(&str) -> Result<UnwrappedObject, GitError>>(&pack, None, crate::ObjectFormat::from_repo(fs, gitdir))?;
        let idx_path = join(&[
            &pack_dir,
            &format!("{}.idx", name.trim_end_matches(".pack")),
        ]);
        if fs.exists(&idx_path)
            && read_bounded(fs, &idx_path, 8 + 1024 + MAX_OBJECTS * (format.bytes() + 8) + format.bytes() * 2)?
                != index.to_buffer()?
        {
            return Err(GitError::internal(&format!(
                "Pack index mismatch: {idx_path}"
            )));
        }
        for oid in &index.hashes {
            inspect(oid, index.read(oid)?)?;
        }
    }
    for (oid, kind) in links {
        check_link(&objects, &oid, &kind)?;
    }
    for name in crate::list_refs(fs, gitdir, "refs") {
        let name = format!("refs/{name}");
        let oid = crate::resolve_ref(fs, gitdir, &name, None)?;
        check_link(
            &objects,
            &oid,
            if name.starts_with("refs/heads/") {
                "commit"
            } else {
                ""
            },
        )?;
    }
    match crate::resolve_ref(fs, gitdir, "HEAD", None) {
        Ok(oid) => check_link(&objects, &oid, "commit")?,
        Err(error) => {
            // A symbolic HEAD pointing at an unborn branch is valid.
            let head = fs.read_str(&join(&[gitdir, "HEAD"])).unwrap_or_default();
            if !head.trim().starts_with("ref: refs/heads/") {
                return Err(error);
            }
            let target = head.trim().trim_start_matches("ref: ");
            if fs.exists(&join(&[gitdir, target])) {
                return Err(error);
            }
        }
    }
    let index_path = join(&[gitdir, "index"]);
    if fs.exists(&index_path) {
        let index = GitIndex::from_buffer_with_format(&read_bounded(fs, &index_path, MAX_PACK_BYTES)?, format)?;
        for entry in index.entries_flat() {
            if entry.mode != 0o160000 {
                check_link(&objects, &entry.oid, "blob")?;
            }
        }
    }
    for path in fs.readdir_deep(&join(&[gitdir, "logs"])) {
        let log = read_bounded(fs, &path, MAX_PACK_BYTES)?;
        for line in log.split(|&b| b == b'\n').filter(|line| !line.is_empty()) {
            for oid in line.split(|b| b.is_ascii_whitespace()).take(2) {
                if oid.len() != format.bytes() * 2 || oid.iter().any(|&b| b != b'0') {
                    check_link(&objects, &String::from_utf8_lossy(oid), "")?;
                }
            }
        }
    }
    Ok(objects)
}

fn repack(fs: &MemoryFs, gitdir: &str, remove: bool) -> Result<(), GitError> {
    let objects = inspect_repository(fs, gitdir)?;
    if objects.is_empty() {
        return Ok(());
    }
    // Include all objects, preserving staged, reflog-only and unreachable data.
    let packed = crate::commands::plumbing::pack_objects(
        fs,
        gitdir,
        &objects.keys().cloned().collect::<Vec<_>>(),
        false,
    )?;
    let pack = packed.packfile.unwrap();
    let index =
        GitPackIndex::from_pack_with_format::<fn(&str) -> Result<UnwrappedObject, GitError>>(&pack, None, crate::ObjectFormat::from_repo(fs, gitdir))?
            .to_buffer()?;
    let dir = join(&[gitdir, "objects/pack"]);
    let old = fs.readdir(&dir).unwrap_or_default();
    fs.mkdir(&dir).map_err(|e| GitError::internal(&e.message))?;
    let index_name = packed.filename.trim_end_matches(".pack").to_owned() + ".idx";
    for (name, data) in [(&packed.filename, &pack), (&index_name, &index)] {
        fs.write_file(&join(&[&dir, name]), data)
            .map_err(|e| GitError::internal(&e.message))?;
    }
    if remove {
        for oid in objects.keys() {
            let path = join(&[gitdir, "objects", &oid[..2], &oid[2..]]);
            if fs.exists(&path) {
                fs.unlink(&path)
                    .map_err(|e| GitError::internal(&e.message))?;
            }
        }
        for name in old {
            let stem = name
                .strip_suffix(".pack")
                .or_else(|| name.strip_suffix(".idx"));
            if let Some(stem) = stem
                && name != packed.filename
                && name != index_name
                && !fs.exists(&join(&[&dir, &format!("{stem}.keep")]))
            {
                fs.unlink(&join(&[&dir, &name]))
                    .map_err(|e| GitError::internal(&e.message))?;
            }
        }
    }
    Ok(())
}

fn unpack(fs: &MemoryFs, gitdir: &str, input: &[u8]) -> Result<(), GitError> {
    let format = crate::ObjectFormat::from_repo(fs, gitdir);
    let external = |oid: &str| {
        let object = crate::_read_object(fs, gitdir, oid, "content")?;
        Ok(UnwrappedObject {
            object_type: object.obj_type,
            object: object.object,
        })
    };
    let index = GitPackIndex::from_pack_with_format(input, Some(&external), crate::ObjectFormat::from_repo(fs, gitdir))?;
    for oid in &index.hashes {
        let object = index.read_with_external(oid, Some(&external))?;
        GitObject::validate_with_format(&object.object_type, &object.object, format)?;
    }
    for oid in &index.hashes {
        let object = index.read_with_external(oid, Some(&external))?;
        let dir = join(&[gitdir, "objects", &oid[..2]]);
        fs.mkdir(&dir).map_err(|e| GitError::internal(&e.message))?;
        fs.write_file(
            &join(&[&dir, &oid[2..]]),
            &zlib_deflate(&GitObject::wrap(&object.object_type, &object.object)),
        )
        .map_err(|e| GitError::internal(&e.message))?;
    }
    Ok(())
}

pub(crate) fn execute(
    fs: &MemoryFs,
    gitdir: &str,
    command: &str,
    args: &[&str],
    input: &[u8],
) -> CliResult {
    let allowed: &[&str] = match command {
        "fsck" => &["--full", "--strict", "--no-progress"],
        "repack" => &["-a", "-A", "-d", "-q", "--quiet"],
        "gc" => &["-q", "--quiet"],
        "unpack-objects" => &["-q", "--strict"],
        _ => unreachable!(),
    };
    if let Some(arg) = args.iter().find(|arg| !allowed.contains(arg)) {
        return CliResult::err(
            129,
            format!("error: {command}: unsupported argument {arg}\n"),
        );
    }
    let _replacements = crate::storage::ReplacementScope::new(false);
    let result = match command {
        "fsck" => inspect_repository(fs, gitdir).map(|objects| {
            if args.contains(&"--no-progress") {
                return String::new();
            }
            let count = objects.len();
            format!("Checking object directories: 100% ({count}/{count}), done.\n")
        }),
        "unpack-objects" => unpack(fs, gitdir, input).map(|()| String::new()),
        _ => repack(fs, gitdir, command == "gc" || args.contains(&"-d")).map(|()| String::new()),
    };
    match result {
        Ok(output) => CliResult::ok(output),
        Err(error) => CliResult::err(
            if command == "fsck" { 1 } else { 128 },
            format!("error: {}\n", error.message),
        ),
    }
}
