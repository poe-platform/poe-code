use std::collections::{BTreeMap, BTreeSet};

pub(crate) mod pack_cache;
pub(crate) mod quarantine;

use crate::errors::GitError;
use crate::fs::{discover_gitdir, MemoryFs};
use crate::models::git_object::UnwrappedObject;
use crate::models::{
    CommitObject, GitAnnotatedTag, GitCommit, GitObject, GitPackIndex, GitTree, TagObject,
    TreeEntry,
};
use crate::utils::{join, zlib_inflate};
#[cfg(not(test))]
use crate::utils::zlib_deflate;
#[cfg(test)]
mod tests;
#[cfg(test)]
use tests::zlib_deflate;

#[derive(Debug, Clone, PartialEq)]
pub enum ParsedObject {
    Blob(Vec<u8>),
    BlobString(String),
    Commit(CommitObject),
    Tree(Vec<TreeEntry>),
    Tag(TagObject),
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReadObjectResult {
    pub oid: String,
    pub obj_type: String,
    pub format: String,
    pub object: Vec<u8>,
    pub parsed: Option<ParsedObject>,
    pub source: Option<String>,
}

pub fn read_object_loose(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
) -> Option<(Vec<u8>, String)> {
    if !crate::ObjectFormat::from_repo(fs, gitdir).valid_oid(oid) {
        return None;
    }
    let source = format!("objects/{}/{}", &oid[0..2], &oid[2..]);
    let filepath = join(&[gitdir, &source]);
    let bytes = quarantine::read_incoming(fs, gitdir, &source).or_else(|| fs.read(&filepath))?;
    Some((bytes, source))
}

pub fn load_pack_indexes(
    fs: &MemoryFs,
    gitdir: &str,
) -> Result<Vec<(String, GitPackIndex)>, GitError> {
    let pack_dir = join(&[gitdir, "objects/pack"]);
    let Ok(entries) = fs.readdir(&pack_dir) else {
        return Ok(Vec::new());
    };
    let mut packfiles: Vec<String> = entries
        .into_iter()
        .filter(|name| name.ends_with(".pack"))
        .collect();
    packfiles.sort();

    let mut result = Vec::new();
    for pack_name in packfiles {
        let idx_name = pack_name.trim_end_matches(".pack").to_string() + ".idx";
        let pack_path = join(&[&pack_dir, &pack_name]);
        let idx_path = join(&[&pack_dir, &idx_name]);
        let Some(pack_bytes) = fs.read(&pack_path) else {
            continue;
        };
        let get_ext = |ext_oid: &str| -> Result<UnwrappedObject, GitError> {
            let r = read_object_raw(fs, gitdir, ext_oid, "content")?;
            Ok(UnwrappedObject {
                object_type: r.obj_type,
                object: r.object,
            })
        };
        let mut p = if let Some(idx_bytes) = fs.read(&idx_path) {
            match GitPackIndex::from_idx_with_format(&idx_bytes, crate::ObjectFormat::from_repo(fs, gitdir))? {
                Some(mut idx) => {
                    idx.load(pack_bytes);
                    idx
                }
                None => GitPackIndex::from_pack_with_format(&pack_bytes, Some(&get_ext), crate::ObjectFormat::from_repo(fs, gitdir))?,
            }
        } else {
            GitPackIndex::from_pack_with_format(&pack_bytes, Some(&get_ext), crate::ObjectFormat::from_repo(fs, gitdir))?
        };
        if p.pack.is_none()
            && let Some(pb) = fs.read(&pack_path) {
                p.load(pb);
            }
        let source = format!("objects/pack/{pack_name}");
        result.push((source, p));
    }
    Ok(result)
}

pub fn read_object_packed(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
) -> Result<Option<ReadObjectResult>, GitError> {
    let pack_dir = join(&[gitdir, "objects/pack"]);
    let entries: BTreeSet<_> = fs
        .readdir(&pack_dir)
        .unwrap_or_default()
        .into_iter()
        .collect();
    // Indexed archives come first. Only archives without an index need a full scan.
    let mut names: Vec<_> = entries
        .iter()
        .filter_map(|name| name.strip_suffix(".idx").map(|base| format!("{base}.pack")))
        .collect();
    names.extend(
        entries
            .iter()
            .filter(|name| {
                name.ends_with(".pack")
                    && !entries.contains(&(name.trim_end_matches(".pack").to_string() + ".idx"))
            })
            .cloned(),
    );
    fs.pack_cache
        .retain(&pack_dir, &names.iter().cloned().collect());
    for name in names {
        let path = join(&[&pack_dir, &name]);
        let Some(index) = fs.pack_cache.index(fs, gitdir, &path, false)? else {
            continue;
        };
        if !index.offsets.contains_key(oid) {
            continue;
        }
        let index = if index.pack.is_some() {
            index
        } else {
            fs.pack_cache
                .index(fs, gitdir, &path, true)?
                .ok_or_else(|| GitError::not_found(&path))?
        };
        let external = |ext_oid: &str| -> Result<UnwrappedObject, GitError> {
            let object = read_object_raw(fs, gitdir, ext_oid, "content")?;
            Ok(UnwrappedObject {
                object_type: object.obj_type,
                object: object.object,
            })
        };
        let object = index.read_with_external(oid, Some(&external))?;
        return Ok(Some(ReadObjectResult {
            oid: oid.to_string(),
            obj_type: object.object_type,
            format: "content".to_string(),
            object: object.object,
            parsed: None,
            source: Some(format!("objects/pack/{name}")),
        }));
    }
    Ok(None)
}

thread_local! {
    static REPLACE_ENABLED: std::cell::Cell<bool> = const { std::cell::Cell::new(true) };
}

pub(crate) struct ReplacementScope(bool);
impl ReplacementScope {
    pub(crate) fn new(enabled: bool) -> Self {
        Self(REPLACE_ENABLED.with(|v| v.replace(enabled)))
    }
}
impl Drop for ReplacementScope {
    fn drop(&mut self) { REPLACE_ENABLED.with(|v| v.set(self.0)); }
}

pub fn _read_object(fs: &MemoryFs, gitdir: &str, oid: &str, format: &str) -> Result<ReadObjectResult, GitError> {
    let mut target = oid.to_string();
    if REPLACE_ENABLED.with(|v| v.get()) {
        let gdir = discover_gitdir(fs, gitdir);
        let mut seen = BTreeSet::new();
        while let Ok(next) = crate::resolve_ref(fs, &gdir, &format!("refs/replace/{target}"), None) {
            if !seen.insert(target.clone()) {
                return Err(GitError::internal("replacement object cycle"));
            }
            target = next;
        }
    }
    let mut result = read_object_raw(fs, gitdir, &target, format)?;
    result.oid = oid.to_string();
    Ok(result)
}

fn read_object_raw(
    fs: &MemoryFs,
    raw_gitdir: &str,
    oid: &str,
    format: &str,
) -> Result<ReadObjectResult, GitError> {
    let gitdir_buf = discover_gitdir(fs, raw_gitdir);
    let gitdir = gitdir_buf.as_str();
    if !matches!(format, "deflated" | "wrapped" | "content") {
        return Err(GitError::internal(&format!(
            "invalid requested format \"{format}\""
        )));
    }

    let mut result: Option<ReadObjectResult> = None;
    if oid == crate::ObjectFormat::from_repo(fs, gitdir).empty_tree() {
        result = Some(ReadObjectResult {
            oid: oid.to_string(),
            obj_type: "wrapped".to_string(),
            format: "wrapped".to_string(),
            object: b"tree 0\0".to_vec(),
            parsed: None,
            source: None,
        });
    }

    if result.is_none()
        && let Some((bytes, source)) = read_object_loose(fs, gitdir, oid) {
            result = Some(ReadObjectResult {
                oid: oid.to_string(),
                obj_type: "deflated".to_string(),
                format: "deflated".to_string(),
                object: bytes,
                parsed: None,
                source: Some(source),
            });
        }

    if result.is_none() {
        result = read_object_packed(fs, gitdir, oid)?;
    }

    let mut res = result.ok_or_else(|| GitError::not_found(oid))?;
    if res.format == format {
        return Ok(res);
    }

    if res.format == "content" {
        res.object = GitObject::wrap(&res.obj_type, &res.object);
        res.format = "wrapped".to_string();
        res.obj_type = "wrapped".to_string();
    } else if res.format == "deflated" {
        res.object = zlib_inflate(&res.object)?;
        res.format = "wrapped".to_string();
        res.obj_type = "wrapped".to_string();
    }

    if format == "deflated" {
        res.object = zlib_deflate(&res.object);
        res.format = "deflated".to_string();
        res.obj_type = "deflated".to_string();
        return Ok(res);
    }

    if format == "wrapped" {
        return Ok(res);
    }

    let sha = crate::utils::to_hex(&crate::ObjectFormat::from_repo(fs, gitdir).checksum(&res.object));
    if sha != oid {
        return Err(GitError::internal(&format!(
            "SHA check failed! Expected {oid}, computed {sha}"
        )));
    }
    let unwrapped = GitObject::unwrap(&res.object)?;
    res.obj_type = unwrapped.object_type;
    res.object = unwrapped.object;
    res.format = "content".to_string();
    Ok(res)
}

pub fn resolve_tree(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
) -> Result<(String, GitTree), GitError> {
    let mut current = oid.to_string();
    let mut visited = BTreeSet::new();
    loop {
        if !visited.insert(current.clone()) {
            return Err(GitError::internal(&format!("Object cycle while resolving tree {oid}")));
        }
        if current == crate::ObjectFormat::from_repo(fs, gitdir).empty_tree() {
            return Ok((current, GitTree::from_entries(Vec::new())?));
        }
        let obj = _read_object(fs, gitdir, &current, "content")?;
        match obj.obj_type.as_str() {
            "tag" => current = GitAnnotatedTag::from_bytes(&obj.object).parse().object,
            "commit" => current = GitCommit::from_bytes(&obj.object).parse().tree,
            "tree" => return Ok((current, GitTree::from_bytes_with_format(&obj.object, crate::ObjectFormat::from_repo(fs, gitdir))?)),
            other => return Err(GitError::object_type(&current, other, "tree", None)),
        }
    }
}

pub fn resolve_filepath_entry(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
    filepath: &str,
) -> Result<TreeEntry, GitError> {
    if filepath.starts_with('/') {
        return Err(GitError::invalid_filepath(Some("leading-slash")));
    } else if filepath.ends_with('/') {
        return Err(GitError::invalid_filepath(Some("trailing-slash")));
    }
    let root_oid = oid.to_string();
    let (tree_oid, tree) = resolve_tree(fs, gitdir, oid)?;
    if filepath.is_empty() {
        return Ok(TreeEntry {
            mode: "040000".to_string(),
            path: String::new(),
            oid: tree_oid,
            entry_type: "tree".to_string(),
        });
    }
    let parts: Vec<&str> = filepath.split('/').collect();
    resolve_filepath_recursive(fs, gitdir, &tree, &parts, &root_oid, filepath)
}

fn resolve_filepath_recursive(
    fs: &MemoryFs,
    gitdir: &str,
    tree: &GitTree,
    parts: &[&str],
    root_oid: &str,
    filepath: &str,
) -> Result<TreeEntry, GitError> {
    let name = parts[0];
    let rest = &parts[1..];
    for entry in tree.entries() {
        if entry.path == name {
            if rest.is_empty() {
                return Ok(entry.clone());
            } else {
                let sub = _read_object(fs, gitdir, &entry.oid, "content")?;
                if sub.obj_type != "tree" {
                    return Err(GitError::object_type(
                        root_oid,
                        &sub.obj_type,
                        "tree",
                        Some(filepath),
                    ));
                }
                let subtree = GitTree::from_bytes_with_format(&sub.object, crate::ObjectFormat::from_repo(fs, gitdir))?;
                return resolve_filepath_recursive(fs, gitdir, &subtree, rest, root_oid, filepath);
            }
        }
    }
    Err(GitError::not_found(&format!(
        "file or directory found at \"{root_oid}:{filepath}\""
    )))
}

pub fn resolve_filepath(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
    filepath: &str,
) -> Result<String, GitError> {
    Ok(resolve_filepath_entry(fs, gitdir, oid, filepath)?.oid)
}

pub fn read_object(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
    format: Option<&str>,
    filepath: Option<&str>,
    encoding: Option<&str>,
) -> Result<ReadObjectResult, GitError> {
    let requested_format = format.unwrap_or("parsed");
    let resolved_oid = if let Some(fp) = filepath {
        resolve_filepath(fs, gitdir, oid, fp)?
    } else {
        oid.to_string()
    };

    let storage_format = if requested_format == "parsed" {
        "content"
    } else {
        requested_format
    };

    let mut result = _read_object(fs, gitdir, &resolved_oid, storage_format)?;
    result.oid = resolved_oid;

    if requested_format == "parsed" {
        match result.obj_type.as_str() {
            "commit" => {
                result.parsed = Some(ParsedObject::Commit(
                    GitCommit::from_bytes(&result.object).parse(),
                ));
                result.format = "parsed".to_string();
            }
            "tree" => {
                result.parsed = Some(ParsedObject::Tree(
                    GitTree::from_bytes_with_format(&result.object, crate::ObjectFormat::from_repo(fs, gitdir))?.entries().to_vec(),
                ));
                result.format = "parsed".to_string();
            }
            "tag" => {
                result.parsed = Some(ParsedObject::Tag(
                    GitAnnotatedTag::from_bytes(&result.object).parse(),
                ));
                result.format = "parsed".to_string();
            }
            "blob" => {
                if let Some(enc) = encoding {
                    if enc.eq_ignore_ascii_case("utf8") || enc.eq_ignore_ascii_case("utf-8") {
                        let s = String::from_utf8_lossy(&result.object).into_owned();
                        result.parsed = Some(ParsedObject::BlobString(s));
                        result.format = "parsed".to_string();
                    } else {
                        return Err(GitError::internal(&format!("Unsupported encoding: {enc}")));
                    }
                } else {
                    result.parsed = Some(ParsedObject::Blob(result.object.clone()));
                    result.format = "content".to_string();
                }
            }
            other => {
                return Err(GitError::object_type(
                    &result.oid,
                    other,
                    "commit|blob|tree|tag",
                    None,
                ));
            }
        }
    }

    Ok(result)
}

pub fn _write_object(
    fs: &MemoryFs,
    raw_gitdir: &str,
    obj_type: &str,
    object: &[u8],
    format: &str,
    oid_override: Option<&str>,
    dry_run: bool,
) -> Result<String, GitError> {
    let gitdir_buf = discover_gitdir(fs, raw_gitdir);
    let gitdir = gitdir_buf.as_str();
    let (bytes, oid) = if format == "deflated" {
        let oid = match oid_override {
            Some(o) => o.to_string(),
            None => {
                let inflated = zlib_inflate(object)?;
                crate::utils::to_hex(&crate::ObjectFormat::from_repo(fs, gitdir).checksum(&inflated))
            }
        };
        (object.to_vec(), oid)
    } else {
        let wrapped = if format == "wrapped" {
            object.to_vec()
        } else {
            GitObject::wrap(obj_type, object)
        };
        let computed_oid = crate::utils::to_hex(&crate::ObjectFormat::from_repo(fs, gitdir).checksum(&wrapped));
        (wrapped, computed_oid)
    };

    if !dry_run {
        let source = format!("objects/{}/{}", &oid[0..2], &oid[2..]);
        let filepath = join(&[gitdir, &source]);
        if !fs.exists(&filepath) {
            if format == "deflated" {
                fs.write(&filepath, &bytes);
            } else {
                fs.write(&filepath, &zlib_deflate(&bytes));
            }
        }
    }
    Ok(oid)
}

#[allow(clippy::too_many_arguments)]
pub fn write_object(
    fs: &MemoryFs,
    gitdir: &str,
    obj_type: &str,
    format: Option<&str>,
    content_bytes: Option<&[u8]>,
    parsed: Option<&ParsedObject>,
    oid_override: Option<&str>,
    encoding: Option<&str>,
    dry_run: bool,
) -> Result<String, GitError> {
    let fmt = format.unwrap_or("parsed");
    let raw_bytes: Vec<u8> = if fmt == "parsed" {
        match (obj_type, parsed, content_bytes) {
            ("commit", Some(ParsedObject::Commit(c)), _) => GitCommit::from_object(c).to_object(),
            ("tree", Some(ParsedObject::Tree(entries)), _) => {
                GitTree::from_entries(entries.clone())?.to_object()?
            }
            ("tag", Some(ParsedObject::Tag(t)), _) => GitAnnotatedTag::from_object(t).to_object(),
            ("blob", Some(ParsedObject::Blob(b)), _) => b.clone(),
            ("blob", Some(ParsedObject::BlobString(s)), _) => s.as_bytes().to_vec(),
            ("blob", None, Some(b)) => {
                let _ = encoding;
                b.to_vec()
            }
            _ => {
                if let Some(b) = content_bytes {
                    b.to_vec()
                } else {
                    return Err(GitError::object_type(
                        "",
                        obj_type,
                        "blob|commit|tag|tree",
                        None,
                    ));
                }
            }
        }
    } else {
        content_bytes.unwrap_or(&[]).to_vec()
    };

    let storage_fmt = if fmt == "parsed" { "content" } else { fmt };
    _write_object(
        fs,
        gitdir,
        obj_type,
        &raw_bytes,
        storage_fmt,
        oid_override,
        dry_run,
    )
}

pub fn has_object(fs: &MemoryFs, raw_gitdir: &str, oid: &str) -> Result<bool, GitError> {
    let gitdir_buf = discover_gitdir(fs, raw_gitdir);
    let gitdir = gitdir_buf.as_str();
    if oid == crate::ObjectFormat::from_repo(fs, gitdir).empty_tree() {
        return Ok(true);
    }
    if read_object_loose(fs, gitdir, oid).is_some() {
        return Ok(true);
    }
    let packs = load_pack_indexes(fs, gitdir)?;
    for (_source, pack) in packs {
        if pack.offsets.contains_key(oid) {
            return Ok(true);
        }
    }
    Ok(false)
}

pub fn expand_oid(fs: &MemoryFs, raw_gitdir: &str, short: &str) -> Result<String, GitError> {
    if !short.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(GitError::not_found(&format!("an object matching \"{short}\"")));
    }
    let gitdir_buf = discover_gitdir(fs, raw_gitdir);
    let gitdir = gitdir_buf.as_str();
    let mut results: Vec<String> = Vec::new();
    if short.len() >= 2 {
        let prefix_dir = join(&[gitdir, "objects", &short[0..2]]);
        if let Ok(entries) = fs.readdir(&prefix_dir) {
            let suffix_prefix = &short[2..];
            for entry in entries {
                if entry.starts_with(suffix_prefix) {
                    let full = format!("{}{}", &short[0..2], entry);
                    if !results.contains(&full) {
                        results.push(full);
                    }
                }
            }
        }
    }

    let packs = load_pack_indexes(fs, gitdir)?;
    for (_source, pack) in packs {
        for oid in &pack.hashes {
            if oid.starts_with(short) && !results.contains(oid) {
                results.push(oid.clone());
            }
        }
    }

    match results.len() {
        1 => Ok(results.remove(0)),
        0 => Err(GitError::not_found(&format!(
            "an object matching \"{short}\""
        ))),
        _ => Err(GitError::ambiguous("oids", short, results)),
    }
}

pub fn hash_object(obj_type: &str, object: &[u8]) -> String {
    let mut hash = crate::utils::Sha1::new();
    hash.update(format!("{obj_type} {}\0", object.len()).as_bytes());
    hash.update(object);
    crate::utils::to_hex(&hash.finalize())
}

pub fn list_pack_and_loose_objects(fs: &MemoryFs, gitdir: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Ok(packs) = load_pack_indexes(fs, gitdir) {
        for (source, pack) in packs {
            for oid in pack.hashes {
                out.insert(oid, source.clone());
            }
        }
    }
    out
}
