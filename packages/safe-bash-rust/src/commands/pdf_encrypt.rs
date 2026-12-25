// Encrypt the rewritten object graph, including objects introduced by page and attachment edits.
use super::{
    ObjectId, Value,
    pdf_rewrite::{encode, finish_classic},
    pdf_security::{Security, pdf_aes, transform_strings},
    strict_index,
};
use std::io::Write;

pub(super) type EncryptObject<'a> = dyn FnMut(ObjectId, &mut Value<'_>, Option<&[u8]>, usize) -> Result<Option<Vec<u8>>, String> + 'a;

pub(in super::super) struct PreservedEncryption {
    memory: super::Memory,
    security: Security,
    dictionary: Value<'static>,
    document_id: Value<'static>,
}

impl PreservedEncryption {
    pub(in super::super) fn read(bytes: &[u8], password: &str, memory: super::Memory, limits: &crate::ShellLimits) -> Result<Option<Self>, String> {
        let (mut objects, trailer) = super::index(bytes, password, true, limits, memory.clone())?;
        let Some(mut security) = objects.security.take() else { return Ok(None); };
        let mut dictionary = objects.resolve_encryption(trailer.get(b"Encrypt").cloned().ok_or("invalid PDF encryption")?, &mut Default::default(), 0)
            .ok_or("invalid PDF encryption")?.into_owned();
        // QPDF uses one AES crypt filter when preserving V4/V5 credentials,
        // including inputs whose individual streams selected different ciphers.
        security.normalize_output(&mut dictionary).ok_or("invalid PDF encryption")?;
        let document_id = objects.resolve_encryption(trailer.get(b"ID").cloned().unwrap_or_else(|| Value::Array(vec![Value::String { bytes: Vec::new(), hex: true }; 2])), &mut Default::default(), 0)
            .ok_or("invalid PDF document ID")?.into_owned();
        Ok(Some(Self { memory, security, dictionary, document_id }))
    }

    pub(in super::super) fn encrypt(&self, bytes: &[u8], limit: usize) -> Result<Vec<u8>, String> {
        let version = super::header_version(bytes).ok_or("invalid PDF object graph")?;
        write_encrypted(bytes, &self.dictionary, &self.document_id, &version, limit, &self.memory, |id, value, stream, remaining| {
            self.security.encrypt_object(id, value, stream, remaining)
        })
    }
}

pub(in super::super) fn encrypt_document(
    bytes: &[u8],
    user: &str,
    owner: &str,
    permissions: i32,
    revision: usize,
    limit: usize,
    memory: super::Memory,
) -> Result<Vec<u8>, String> {
    if let Some(memory) = &memory { memory.reserve(1048576 + user.len().saturating_add(owner.len()).saturating_mul(8))?; }
    let mut id = vec![0; 16];
    crate::vfs::memory::fill_random(&mut id)?;
    if matches!(revision, 2..=4) {
        let (security, dictionary) = Security::legacy_encryption(user, owner, permissions, revision, &id);
        let id = Value::String { bytes: id, hex: true };
        let version = super::header_version(bytes).ok_or("invalid PDF object graph")?;
        let minimum = if revision == 2 { "1.1" } else if revision == 4 { "1.6" } else { "1.4" };
        return write_encrypted(bytes, &dictionary, &Value::Array(vec![id.clone(), id]), version.as_str().max(minimum), limit, &memory, |id, value, stream, remaining| {
            security.encrypt_object(id, value, stream, remaining)
        });
    }
    if revision != 6 { return Err("unsupported PDF encryption revision".into()); }
    let (key, security) = pdf_aes::encryption(user, owner, permissions)?;
    let id = Value::String { bytes: id, hex: true };
    write_encrypted(bytes, &security, &Value::Array(vec![id.clone(), id]), "2.0", limit, &memory, |_, value, stream, mut remaining| {
        if stream.is_some() && value.get(b"Type").and_then(Value::word) == Some(b"/XRef") {
            return Ok(stream.map(<[u8]>::to_vec));
        }
        transform_strings(value, &mut |data| -> Result<(), String> {
            *data = pdf_aes::encrypt(&key, data, remaining / 2)?;
            remaining -= 2 * data.len();
            Ok(())
        })?;
        stream.map(|data| pdf_aes::encrypt(&key, data, remaining)).transpose()
    })
}

fn write_encrypted(
    bytes: &[u8],
    security: &Value<'_>,
    document_id: &Value<'_>,
    version: &str,
    limit: usize,
    memory: &super::Memory,
    mut encrypt: impl FnMut(ObjectId, &mut Value<'_>, Option<&[u8]>, usize) -> Result<Option<Vec<u8>>, String>,
) -> Result<Vec<u8>, String> {
    if let Some(memory) = memory { memory.reserve(bytes.len().saturating_mul(4).saturating_add(65536))?; }
    let invalid = "invalid PDF object graph";
    let large = "PDF output byte limit exceeded";
    let mut objects = super::Objects::new(bytes, &Default::default());
    objects.tokens.memory = memory.clone();
    let trailer = strict_index(&mut objects, false).ok_or(invalid)?;
    objects.preserve_hex = true;
    // The shared layout writer assigns final object numbers before encryption.
    let linearized = objects.object((1, 0)).is_some_and(|(value, mut cursor)| {
        cursor.skip();
        cursor.0.starts_with(b"endobj") && value.get(b"Linearized").is_some()
    });
    let encrypt_id = objects
        .xref
        .keys()
        .next_back()
        .ok_or(invalid)?
        .0
        .checked_add(1)
        .ok_or(large)?;
    let count = encrypt_id
        .checked_add(1)
        .filter(|&n| n <= limit / 20)
        .ok_or(large)?;
    objects.tokens.reserve(count.saturating_mul(128)).ok_or(super::WORKING_MEMORY_LIMIT)?;
    let mut rows = vec![(0, 0, 65535); count];
    let mut out = format!("%PDF-{version}\n").into_bytes();
    out.extend_from_slice(b"%\xc2\x81\xc2\x81\xc2\x81\xc2\x81\n\n");
    for id in objects.xref.keys().copied().collect::<Vec<_>>() {
        let (mut value, mut cursor) = objects.object(id).ok_or(invalid)?;
        cursor.skip();
        // Compressed members are emitted individually below; their containers
        // and the old cross-reference stream no longer describe this output.
        if cursor.0.starts_with(b"stream") && matches!(value.get(b"Type").and_then(Value::word), Some(b"/ObjStm" | b"/XRef")) { continue; }
        rows[id.0] = (1, out.len(), id.1);
        writeln!(out, "{} {} obj", id.0, id.1).unwrap();
        cursor.skip();
        let stream = if cursor.0.starts_with(b"stream") {
            Some(objects.stream(&value, cursor).ok_or(invalid)?)
        } else {
            None
        };
        let remaining = limit.saturating_sub(out.len());
        if stream.is_some_and(|data| data.len() > remaining) { return Err(large.into()); }
        objects.tokens.reserve(value.allocation_bytes().saturating_add(stream.map_or(0, |bytes| bytes.len().saturating_mul(8))).saturating_add(1024)).ok_or(super::WORKING_MEMORY_LIMIT)?;
        let payload = if linearized { stream.map(<[u8]>::to_vec) } else { encrypt(id, &mut value, stream, remaining)? };
        if let Some(data) = &payload {
            value.set_stream_length(data.len()).ok_or(invalid)?;
        }
        encode(&value, &mut out)?;
        if let Some(data) = &payload {
            if data.len() > limit.saturating_sub(out.len()) {
                return Err(large.into());
            }
            out.extend_from_slice(b"\nstream\n");
            out.extend_from_slice(data);
            out.extend_from_slice(b"\nendstream");
        }
        out.extend_from_slice(b"\nendobj\n\n");
        if out.len() > limit {
            return Err(large.into());
        }
    }
    rows[encrypt_id] = (1, out.len(), 0);
    writeln!(out, "{encrypt_id} 0 obj").unwrap();
    encode(security, &mut out)?;
    out.extend_from_slice(b"\nendobj\n\n");
    let mut entries = Vec::new();
    if let Value::Dict(fields) = &trailer {
        for (key, value) in fields {
            if matches!(key.as_ref(), b"Size" | b"Encrypt" | b"ID" | b"Prev" | b"XRefStm" | b"Type" | b"W" | b"Index" | b"Length" | b"Filter" | b"DecodeParms") { continue; }
            encode(&Value::Word([b"/".as_slice(), key].concat().into()), &mut entries)?;
            entries.push(b' ');
            encode(value, &mut entries)?;
            entries.push(b'\n');
        }
    }
    write!(entries, "\n/Encrypt {encrypt_id} 0 R\n/ID ").unwrap();
    encode(document_id, &mut entries)?;
    entries.push(b'\n');
    objects.tokens.reserve(out.len().saturating_mul(8).saturating_add(count.saturating_mul(512))).ok_or(super::WORKING_MEMORY_LIMIT)?;
    finish_classic(
        out,
        rows,
        &entries,
        trailer
            .get(b"Root")
            .and_then(Value::reference)
            .ok_or(invalid)?
            .0,
        false,
        limit,
        if linearized { Some(&mut encrypt) } else { None },
    )
}
