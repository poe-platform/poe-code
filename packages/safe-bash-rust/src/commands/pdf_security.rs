// Standard security handler (ISO 32000-1, 7.6.3, algorithms 1–5).
use super::{Cursor, ObjectId, Objects, Value, uint};
use crate::commands::archive::md5_bytes;
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
};
#[path = "pdf_aes.rs"]
pub(super) mod pdf_aes;
#[path = "pdf_password_encodings.rs"]
pub(super) mod password_encodings;

#[derive(Clone, Copy, PartialEq)]
enum Cipher {
    Identity,
    Rc4,
    Aes128,
    Aes256,
}

const PAD: [u8; 32] = [
    0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
    0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
];
pub(in crate::commands::archive) const PASSWORD: &str = "Invalid PDF password";
pub(in crate::commands::archive) const UNSUPPORTED: &str = "unsupported PDF encryption";

pub(in super::super) struct Security {
    key: Vec<u8>,
    user_matched: bool,
    owner_matched: bool,
    user_password: Vec<u8>,
    revision: usize,
    version: usize,
    permissions: i32,
    plaintext: BTreeSet<ObjectId>,
    strings: Cipher,
    streams: Cipher,
    embedded: Cipher,
    metadata: bool,
    filters: BTreeMap<Vec<u8>, Cipher>,
}
fn rc4(key: &[u8], data: &mut [u8], round: u8) {
    let mut derived: Vec<u8> = key.iter().map(|byte| byte ^ round).collect();
    let mut cipher = safe_bash_checksum_engine::Rc4::new(&derived);
    derived.fill(0);
    cipher.transform(data);
}
impl Cipher {
    fn encrypt(self, key: &[u8], bytes: &[u8], limit: usize) -> Result<Vec<u8>, String> {
        if bytes.len() > limit { return Err("PDF output byte limit exceeded".into()); }
        match self {
            Self::Identity => Ok(bytes.to_vec()),
            Self::Rc4 => { let mut data = bytes.to_vec(); rc4(key, &mut data, 0); Ok(data) },
            Self::Aes128 | Self::Aes256 => pdf_aes::encrypt(key, bytes, limit),
        }
    }
    fn decrypt(self, key: &[u8], bytes: &mut Vec<u8>) {
        match self {
            Self::Identity => (),
            Self::Rc4 => rc4(key, bytes, 0),
            Self::Aes128 | Self::Aes256 => pdf_aes::decrypt(key, bytes),
        }
    }
}
impl Security {
    pub(super) fn legacy_encryption(user: &str, owner: &str, permissions: i32, revision: usize, id: &[u8]) -> (Self, Value<'static>) {
        let pad = |password: &str| {
            let mut bytes: Vec<u8> = password.encode_utf16().take(32).map(|unit| unit as u8).collect();
            bytes.extend_from_slice(&PAD[..32 - bytes.len()]);
            bytes
        };
        let length = if revision == 2 { 5 } else { 16 };
        let rounds = if revision == 2 { 1 } else { 20 };
        let permissions = permissions | if revision == 2 { 0xf00 } else { 0 };
        let mut owner_key = md5_bytes(&pad(owner));
        if revision >= 3 { for _ in 0..50 { owner_key = md5_bytes(&owner_key); } }
        let mut o = pad(user);
        for round in 0..rounds { rc4(&owner_key[..length], &mut o, round); }
        let mut hash = md5_bytes(&[pad(user).as_slice(), &o, &permissions.to_le_bytes(), id].concat());
        if revision >= 3 { for _ in 0..50 { hash = md5_bytes(&hash); } }
        let key = hash[..length].to_vec();
        let mut u = if revision == 2 { PAD.to_vec() } else { md5_bytes(&[PAD.as_slice(), id].concat()).to_vec() };
        for round in 0..rounds { rc4(&key, &mut u, round); }
        if revision >= 3 { u.extend_from_slice(&PAD[..16]); }
        let number = |n: i32| Value::Word(n.to_string().into_bytes().into());
        let mut dictionary = Value::Dict(vec![
            (b"Filter".as_slice().into(), Value::Word(b"/Standard".as_slice().into())),
            (b"V".as_slice().into(), number(if revision == 4 { 4 } else { revision as i32 - 1 })),
            (b"R".as_slice().into(), number(revision as i32)),
            (b"Length".as_slice().into(), number(length as i32 * 8)),
            (b"P".as_slice().into(), number(permissions)),
            (b"O".as_slice().into(), Value::String { bytes: o, hex: true }),
            (b"U".as_slice().into(), Value::String { bytes: u, hex: true }),
        ]);
        let mut security = Self { key, user_matched: true, owner_matched: false, user_password: user.as_bytes().to_vec(),
            revision, version: if revision == 4 { 4 } else { revision - 1 }, permissions, plaintext: BTreeSet::new(), strings: Cipher::Rc4,
            streams: Cipher::Rc4, embedded: Cipher::Rc4, metadata: true, filters: BTreeMap::new() };
        security.normalize_output(&mut dictionary);
        (security, dictionary)
    }
    pub(super) fn normalize_output(&mut self, dictionary: &mut Value<'_>) -> Option<()> {
        if self.version < 4 { return Some(()); }
        let method = if self.version >= 5 { Cipher::Aes256 } else { Cipher::Aes128 };
        self.strings = method;
        self.streams = method;
        self.embedded = method;
        let Value::Dict(fields) = dictionary else { return None; };
        fields.retain(|(key, _)| !matches!(key.as_ref(), b"CF" | b"StmF" | b"StrF" | b"EFF" | b"Length"));
        fields.push((b"Length".as_slice().into(), Value::Word((self.key.len() * 8).to_string().into_bytes().into())));
        fields.push((b"CF".as_slice().into(), Value::Dict(vec![(b"StdCF".as_slice().into(), Value::Dict(vec![
            (b"AuthEvent".as_slice().into(), Value::Word(b"/DocOpen".as_slice().into())),
            (b"CFM".as_slice().into(), Value::Word(if self.version >= 5 { b"/AESV3".as_slice() } else { b"/AESV2".as_slice() }.into())),
            (b"Length".as_slice().into(), Value::Word(self.key.len().to_string().into_bytes().into())),
        ]))])));
        for key in [b"StmF".as_slice(), b"StrF"] { fields.push((key.into(), Value::Word(b"/StdCF".as_slice().into()))); }
        Some(())
    }
    pub(super) fn encrypt_object(&self, id: ObjectId, value: &mut Value<'_>, stream: Option<&[u8]>, mut limit: usize) -> Result<Option<Vec<u8>>, String> {
        let kind = value.get(b"Type").and_then(Value::word);
        if stream.is_some() && (kind == Some(b"/XRef") || kind == Some(b"/Metadata") && !self.metadata) {
            return Ok(stream.map(<[u8]>::to_vec));
        }
        let method = if kind == Some(b"/EmbeddedFile") { self.embedded } else { self.streams };
        let key = self.object_key(id, self.strings);
        transform_strings(value, &mut |bytes| -> Result<(), String> {
            *bytes = self.strings.encrypt(&key, bytes, limit / 2)?;
            limit -= bytes.len() * 2;
            Ok(())
        })?;
        stream.map(|data| method.encrypt(&self.object_key(id, method), data, limit)).transpose()
    }
    pub(super) fn json_report(&self, version: u32) -> mcp_protocol_rust::json::Value {
        use mcp_protocol_rust::json::Value as J;
        let string = |s: &str| J::String(s.encode_utf16().collect());
        let object = |fields: Vec<(&str, J)>| J::Object(fields.into_iter().map(|(k,v)| (k.encode_utf16().collect(),v)).collect());
        let flag = |bit| self.permissions & bit != 0;
        let legacy = self.revision == 2;
        let assembly = flag(if legacy { 8 } else { 1024 });
        let forms = flag(if legacy { 32 } else { 256 });
        // qpdf normalizes Identity to RC4 only in its encrypted JSON report.
        let method = |cipher| match cipher {
            Cipher::Identity | Cipher::Rc4 => "RC4", Cipher::Aes128 => "AESv2", Cipher::Aes256 => "AESv3",
        };
        object(vec![
            ("capabilities", object(vec![
                ("accessibility", J::Bool(self.revision >= 5 || flag(if legacy { 16 } else { 512 }))),
                ("extract", J::Bool(flag(16))),
                (if version == 1 { "moddifyannotations" } else { "modifyannotations" }, J::Bool(flag(32))),
                ("modify", J::Bool(assembly && forms && flag(32) && flag(8))),
                ("modifyassembly", J::Bool(assembly)), ("modifyforms", J::Bool(forms)),
                ("modifyother", J::Bool(flag(8))), ("printhigh", J::Bool(flag(4) && (legacy || flag(2048)))),
                ("printlow", J::Bool(flag(4))),
            ])),
            ("encrypted", J::Bool(true)), ("ownerpasswordmatched", J::Bool(self.owner_matched)),
            ("parameters", object(vec![
                ("P", J::Number(self.permissions as f64)), ("R", J::Number(self.revision as f64)),
                ("V", J::Number(self.version as f64)), ("bits", J::Number((self.key.len() * 8) as f64)),
                ("filemethod", string(method(self.embedded))), ("key", J::Null),
                ("method", string(if method(self.streams) == method(self.strings) && method(self.streams) == method(self.embedded) { method(self.streams) } else { "mixed" })),
                ("streammethod", string(method(self.streams))), ("stringmethod", string(method(self.strings))),
            ])),
            ("recovereduserpassword", if self.revision < 5 && self.owner_matched && !self.user_matched { J::String(super::pdf_string::raw_json_units(&self.user_password)) } else { J::Null }),
            ("userpasswordmatched", J::Bool(self.user_matched)),
        ])
    }
    pub(in super::super) fn poppler_description(&self) -> String {
        let flag = |bit| if self.permissions & bit != 0 {"yes"} else {"no"};
        let alg = match self.revision { 2|3=>"RC4",4=>"AES",_=>"AES-256" };
        format!("yes (print:{} copy:{} change:{} addNotes:{} algorithm:{alg})",flag(4),flag(16),flag(8),flag(32))
    }
    pub(super) fn description(&self) -> String {
        let flag = |bit| self.permissions & bit != 0;
        let legacy = self.revision == 2;
        let assembly = flag(if legacy { 8 } else { 1024 });
        let forms = flag(if legacy { 32 } else { 256 });
        let mut out = String::new();
        if !self.user_matched && !self.owner_matched {
            out.push_str("Incorrect password supplied\n");
        }
        use std::fmt::Write;
        writeln!(out, "R = {}\nP = {}\nUser password = {}", self.revision, self.permissions, crate::vfs::bytes_to_stream_string(&self.user_password)).unwrap();
        if self.owner_matched { out.push_str("Supplied password is owner password\n"); }
        if self.user_matched { out.push_str("Supplied password is user password\n"); }
        for (name, allowed) in [
            ("extract for accessibility", self.revision >= 5 || flag(if legacy { 16 } else { 512 })),
            ("extract for any purpose", flag(16)),
            ("print low resolution", flag(4)),
            ("print high resolution", flag(4) && (legacy || flag(2048))),
            ("modify document assembly", assembly),
            ("modify forms", forms),
            ("modify annotations", flag(32)),
            ("modify other", flag(8)),
            ("modify anything", assembly && forms && flag(32) && flag(8)),
        ] {
            writeln!(out, "{name}: {}", if allowed { "allowed" } else { "not allowed" }).unwrap();
        }
        if self.version >= 4 {
            for (name, method) in [("stream", self.streams), ("string", self.strings), ("file", self.embedded)] {
                writeln!(out, "{name} encryption method: {}", match method {
                    Cipher::Identity => "none", Cipher::Rc4 => "RC4", Cipher::Aes128 => "AESv2", Cipher::Aes256 => "AESv3",
                }).unwrap();
            }
        }
        out
    }
    fn object_key(&self, id: ObjectId, method: Cipher) -> Vec<u8> {
        if method == Cipher::Aes256 {
            return self.key.clone();
        }
        let mut k = self.key.clone();
        k.extend_from_slice(&id.0.to_le_bytes()[..3]);
        k.extend_from_slice(&id.1.to_le_bytes()[..2]);
        if method == Cipher::Aes128 {
            k.extend_from_slice(b"sAlT");
        }
        md5_bytes(&k)[..(self.key.len() + 5).min(16)].to_vec()
    }
    fn excluded(&self, id: ObjectId, v: &Value<'_>) -> bool {
        self.plaintext.contains(&id)
            || match v.get(b"Type").and_then(Value::word) {
                Some(b"/XRef") => true,
                Some(b"/Metadata") => !self.metadata,
                _ => false,
            }
    }
    pub(super) fn strings(&self, id: ObjectId, v: &mut Value<'_>) {
        if self.excluded(id, v) {
            return;
        }
        let key = self.object_key(id, self.strings);
        let Ok(()) = transform_strings(v, &mut |bytes| {
            self.strings.decrypt(&key, bytes);
            Ok::<_, std::convert::Infallible>(())
        });
    }
}
pub(super) fn transform_strings<E>(
    v: &mut Value<'_>,
    transform: &mut impl FnMut(&mut Vec<u8>) -> Result<(), E>,
) -> Result<(), E> {
    let signature = [b"Type".as_slice(), b"FT"]
        .iter()
        .any(|k| v.get(k).and_then(Value::word) == Some(b"/Sig"))
        || matches!(v.get(b"ByteRange"), Some(Value::Array(_)))
            && v.get(b"Filter")
                .and_then(Value::word)
                .is_some_and(|w| w.starts_with(b"/"));
    match v {
        Value::String { bytes, hex } => {
            transform(bytes)?;
            *hex = true;
        }
        Value::Array(a) => {
            for x in a {
                transform_strings(x, transform)?
            }
        }
        Value::Dict(d) => {
            for (k, x) in d {
                if !signature || k.as_ref() != b"Contents" {
                    transform_strings(x, transform)?
                }
            }
        }
        _ => {}
    }
    Ok(())
}
impl<'a> Objects<'a> {
    pub(super) fn resolve_encryption(
        &mut self,
        v: Value<'a>,
        plain: &mut BTreeSet<ObjectId>,
        depth: usize,
    ) -> Option<Value<'a>> {
        if depth > 64 {
            return None;
        }
        self.tokens.consume(1)?;
        match v {
            Value::Ref(id) => {
                plain.insert(id);
                let (v, _) = self.object(id)?;
                self.resolve_encryption(v, plain, depth + 1)
            }
            Value::Dict(mut d) => {
                for (_, v) in &mut d {
                    *v = self.resolve_encryption(
                        std::mem::replace(v, Value::Word(b"null".into())),
                        plain,
                        depth + 1,
                    )?;
                }
                Some(Value::Dict(d))
            }
            Value::Array(a) => Some(Value::Array(
                a.into_iter()
                    .map(|v| self.resolve_encryption(v, plain, depth + 1))
                    .collect::<Option<_>>()?,
            )),
            v @ Value::String { .. } => {
                if let Value::String { bytes, .. } = &v {
                    self.remaining_bytes = self.remaining_bytes.checked_sub(bytes.len())?;
                }
                Some(v)
            }
            v => Some(v),
        }
    }
    pub(super) fn authenticate(
        &mut self,
        trailer: &Value<'a>,
        pw: &str,
    ) -> Result<(), &'static str> {
        let security = self.security_state(trailer, pw)?;
        if security.as_ref().is_some_and(|s| !s.user_matched && !s.owner_matched) {
            return Err(PASSWORD);
        }
        self.security = security;
        Ok(())
    }

    fn security_state(&mut self, trailer: &Value<'a>, pw: &str) -> Result<Option<Security>, &'static str> {
        self.authentication_attempts = 0;
        let Some(enc) = trailer.get(b"Encrypt") else {
            return Ok(None);
        };
        self.tokens.reserve(1048576usize.saturating_add(pw.len().saturating_mul(8))).ok_or(super::WORKING_MEMORY_LIMIT)?;
        let mut plain = BTreeSet::new();
        let dict = self
            .resolve_encryption(enc.clone(), &mut plain, 0)
            .ok_or(UNSUPPORTED)?;
        let num = |k: &[u8]| uint(dict.get(k)?.word()?);
        let v = num(b"V").ok_or(UNSUPPORTED)?;
        let r = num(b"R").ok_or(UNSUPPORTED)?;
        if dict.get(b"Filter").and_then(Value::word) != Some(b"/Standard")
            || !matches!((v, r), (1 | 2, 2 | 3) | (4, 4) | (5, 5 | 6))
        {
            return Err(UNSUPPORTED);
        }
        let mut filters = BTreeMap::new();
        if let Some(Value::Dict(entries)) = dict.get(b"CF") {
            for (name, params) in entries {
                let method = match params.get(b"CFM").and_then(Value::word) {
                    None | Some(b"/None") => Cipher::Identity,
                    Some(b"/AESV3") if v == 5 => Cipher::Aes256,
                    Some(b"/AESV2") if v == 4 => Cipher::Aes128,
                    Some(b"/V2") if v == 4 => Cipher::Rc4,
                    _ => return Err(UNSUPPORTED),
                };
                filters.insert(name.to_vec(), method);
            }
        }
        let named = |name: &[u8]| {
            dict.get(name)
                .and_then(Value::word)
                .and_then(|w| w.strip_prefix(b"/"))
        };
        let select = |name: Option<&[u8]>| {
            if v < 4 {
                Cipher::Rc4
            } else {
                name.and_then(|k| filters.get(k))
                    .copied()
                    .unwrap_or(Cipher::Identity)
            }
        };
        let strings = select(named(b"StrF"));
        let streams = select(named(b"StmF"));
        let embedded = select(named(b"EFF").or(named(b"StmF")));
        let metadata =
            v < 4 || dict.get(b"EncryptMetadata").and_then(Value::word) != Some(b"false");
        let p = std::str::from_utf8(dict.get(b"P").and_then(Value::word).ok_or(UNSUPPORTED)?)
            .ok()
            .and_then(|s| s.parse::<i64>().ok())
            .map(|bits| bits as i32)
            .ok_or(UNSUPPORTED)?;
        let mut user_matched = false;
        let mut owner_matched = false;
        let candidates = password_encodings::candidates(&crate::vfs::stream_string_to_bytes(pw));
        let candidate_count = candidates.len();
        let mut user_password = Vec::new();
        let key = if v == 5 {
            let (key, user, owner, supplied) = candidates.iter().find_map(|password| {
                self.authentication_attempts += 1;
                pdf_aes::file_key(&dict, password, r)
            }).unwrap_or_default();
            user_matched = user;
            owner_matched = owner;
            user_password = supplied;
            key
        } else {
            // V4 authenticates with a 128-bit file key, regardless of a
            // nonstandard shorter /Length declaration (ISO 32000-1, 7.6.3).
            let bits = if v == 4 { 128 } else { num(b"Length").unwrap_or(40) };
            if !(40..=128).contains(&bits) || bits % 8 != 0 {
                return Err(UNSUPPORTED);
            }
            let n = bits / 8;
            let string = |k: &[u8]| match dict.get(k)? {
                Value::String { bytes, .. } => bytes.get(..32),
                _ => None,
            };
            let owner = string(b"O").ok_or(UNSUPPORTED)?;
            let user = string(b"U").ok_or(UNSUPPORTED)?;
            let id = match trailer.get(b"ID") {
                Some(Value::Array(a)) => match a.first() {
                    Some(Value::String { bytes, .. }) => bytes.as_slice(),
                    _ => &[0; 16],
                },
                _ => &[0; 16],
            };
            let derive = |password: &[u8]| {
                let tail = if r == 4 && !metadata {
                    &[255; 4][..]
                } else {
                    &[]
                };
                let mut hash = md5_bytes(&[password, owner, &p.to_le_bytes(), id, tail].concat());
                if r >= 3 {
                    for _ in 0..50 {
                        hash = md5_bytes(&hash[..n]);
                    }
                }
                let key = &hash[..n];
                let mut check = if r == 2 {
                    PAD.to_vec()
                } else {
                    md5_bytes(&[PAD.as_slice(), id].concat()).to_vec()
                };
                for round in 0..if r == 2 { 1 } else { 20 } {
                    rc4(key, &mut check, round);
                }
                user.starts_with(&check).then(|| key.to_vec())
            };
            let mut matched_key = Vec::new();
            for password in candidates {
                self.authentication_attempts += 1;
                let mut padded = password[..password.len().min(32)].to_vec();
                padded.extend_from_slice(&PAD[..32 - padded.len()]);
                let user_key = derive(&padded);
                user_matched = user_key.is_some();
                let mut recovered = owner.to_vec();
                let owner_key = if !password.is_empty() || user_matched {
                    let mut hash = md5_bytes(&padded);
                    if r >= 3 {
                        for _ in 0..50 { hash = md5_bytes(&hash); }
                    }
                    for round in (0..if r == 2 { 1 } else { 20 }).rev() {
                        rc4(&hash[..n], &mut recovered, round);
                    }
                    derive(&recovered)
                } else { None };
                owner_matched = owner_key.is_some();
                if let Some(key) = user_key.or(owner_key) {
                    let bytes = if user_matched { &padded } else { &recovered };
                    let length = (0..bytes.len()).find(|&i| bytes[i..] == PAD[..bytes.len()-i]).unwrap_or(bytes.len());
                    user_password = bytes[..length].to_vec();
                    matched_key = key;
                    break;
                }
            }
            matched_key
        };
        if !user_matched && !owner_matched && candidate_count > 1 {
            // qpdf repeats the original attempt last so its error is reported.
            self.authentication_attempts += 1;
        }
        Ok(Some(Security {
            key,
            user_matched,
            owner_matched,
            user_password,
            revision: r,
            version: v,
            permissions: p,
            plaintext: plain,
            strings,
            streams,
            embedded,
            metadata,
            filters,
        }))
    }

    pub(super) fn raw_stream(
        &mut self,
        id: ObjectId,
        dict: &mut Value<'a>,
        cursor: Cursor<'a>,
    ) -> Option<Cow<'a, [u8]>> {
        let mut bytes = Cow::Borrowed(self.stream(dict, cursor)?);
        let Some(security) = &self.security else {
            return Some(bytes);
        };
        if security.plaintext.contains(&id) {
            return Some(bytes);
        }
        let ty = match dict.get(b"Type") {
            Some(v) => Some(self.filter_value(v.clone())?),
            None => None,
        };
        let security = self.security.as_ref()?;
        let ty = ty.as_ref().and_then(Value::word);
        if ty == Some(b"/XRef") || ty == Some(b"/Metadata") && !security.metadata {
            return Some(bytes);
        }
        let default = if ty == Some(b"/EmbeddedFile") {
            security.embedded
        } else {
            security.streams
        };
        let decrypt =
            |method: Cipher, data: &mut Cow<'a, [u8]>, objects: &mut Self| -> Option<()> {
                if method != Cipher::Identity {
                    let size = if matches!(method, Cipher::Aes128 | Cipher::Aes256) { data.len().checked_add(15)? / 16 * 16 } else { data.len() };
                    objects.tokens.reserve(size.saturating_mul(4).saturating_add(1024))?;
                    objects.remaining_bytes = objects.remaining_bytes.checked_sub(size)?;
                    method.decrypt(
                        &objects.security.as_ref()?.object_key(id, method),
                        data.to_mut(),
                    );
                }
                Some(())
            };
        let filter = match dict.get(b"Filter") {
            Some(v) => Some(self.filter_value(v.clone())?),
            None => None,
        };
        let array = matches!(filter, Some(Value::Array(_)));
        let mut filters = match filter {
            Some(Value::Array(a)) => a.into_iter().map(|v| self.filter_value(v)).collect::<Option<Vec<_>>>()?,
            Some(v) => vec![v],
            None => Vec::new(),
        };
        if let Some(index) = filters.iter().position(|v| v.word() == Some(b"/Crypt")) {
            let params = match dict.get(b"DecodeParms") {
                Some(v) => Some(self.filter_value(v.clone())?),
                None => None,
            };
            let typed = params.as_ref().is_some_and(|v| v.get(b"Type").and_then(Value::word) == Some(b"/CryptFilterDecodeParms"));
            let param = match &params {
                Some(Value::Array(a)) if array && a.len() == filters.len() => a.get(index),
                Some(v @ Value::Dict(_)) if typed => Some(v),
                _ => None,
            };
            let param = match param {
                Some(v) => Some(self.filter_value(v.clone())?),
                None => None,
            };
            let name = match param.as_ref().and_then(|v| v.get(b"Name")) {
                Some(v) => Some(self.filter_value(v.clone())?),
                None => None,
            };
            let security = self.security.as_ref()?;
            let method = if security.version < 4 { default } else {
                match name.as_ref().and_then(Value::word).and_then(|word| word.strip_prefix(b"/")) {
                    Some(name) => security.filters.get(name).copied().unwrap_or(if name == b"Identity" { Cipher::Identity } else { default }),
                    None if typed => Cipher::Identity,
                    None => default,
                }
            };
            // Encryption wraps the stored stream, independently of the position
            // of /Crypt in its decoding filter list.
            decrypt(method, &mut bytes, self)?;
            filters.remove(index);
            let Value::Dict(entries) = dict else { return None; };
            entries.retain(|(key, _)| !matches!(key.as_ref(), b"Filter" | b"DecodeParms"));
            if !filters.is_empty() {
                entries.push((b"Filter".into(), Value::Array(filters)));
                if let Some(mut params) = params {
                    if let Value::Array(values) = &mut params {
                        if index < values.len() { values.remove(index); }
                    }
                    entries.push((b"DecodeParms".into(), params));
                }
            }
        } else {
            decrypt(default, &mut bytes, self)?;
        }
        if dict.get(b"Length").is_some() {
            dict.set_stream_length(bytes.len())?;
        }
        Some(bytes)
    }
}
pub(in crate::commands::archive) fn qpdf_password_report(bytes: &[u8], password: &str, memory: super::Memory) -> Option<String> {
    let (mut objects, trailer) = super::unauthenticated_index(bytes, memory, &Default::default()).ok()?;
    let security = objects.security_state(&trailer, password).ok()??;
    Some(security.description())
}

#[cfg(test)]
#[path = "pdf_encryption_tests.rs"]
mod encryption_tests;
