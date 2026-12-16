use crate::Digest;

/// MD5-crypt and SHA-crypt state, resumable so Wasm callers can yield between batches.
pub struct CryptPassword {
    hash: Digest,
    digest: Vec<u8>,
    password: Vec<u8>,
    salt: Vec<u8>,
    iteration: usize,
    prefix: Vec<u8>,
    remaining: usize,
}

impl CryptPassword {
    pub fn new(mode: &str, password: &[u8], salt: &[u8]) -> Result<Self, String> {
        let algorithm = match mode {
            "1" | "apr1" | "aixmd5" => "md5",
            "5" => "sha256",
            "6" => "sha512",
            _ => return Err("unsupported password hash format".into()),
        };
        let hash = Digest::checksum(algorithm, 512).unwrap();
        let finish = |state: Digest| {
            let mut result = vec![0; hash.output_size];
            state.finish(&mut result);
            result
        };
        let mut alternate = hash.clone();
        alternate.update(password);
        alternate.update(salt);
        alternate.update(password);
        let alternate = finish(alternate);
        let mut initial = hash.clone();
        initial.update(password);
        if algorithm == "md5" && mode != "aixmd5" {
            initial.update(format!("${mode}$").as_bytes());
        }
        initial.update(salt);
        for chunk in password.chunks(alternate.len()) {
            initial.update(&alternate[..chunk.len()]);
        }
        let mut length = password.len();
        while length > 0 {
            initial.update(if algorithm == "md5" {
                if length & 1 != 0 {
                    &[0]
                } else {
                    &password[..1]
                }
            } else if length & 1 != 0 {
                &alternate
            } else {
                password
            });
            length >>= 1;
        }
        let digest = finish(initial);
        let (password, salt) = if algorithm == "md5" {
            (password.to_vec(), salt.to_vec())
        } else {
            // Feed repeated passwords incrementally instead of allocating password.len()² bytes.
            let mut p = hash.clone();
            for _ in 0..password.len() {
                p.update(password);
            }
            let p = finish(p);
            let mut s = hash.clone();
            for _ in 0..16 + usize::from(digest[0]) {
                s.update(salt);
            }
            let s = finish(s);
            (
                p.iter().copied().cycle().take(password.len()).collect(),
                s.iter().copied().cycle().take(salt.len()).collect(),
            )
        };
        Ok(Self {
            hash,
            digest,
            password,
            salt,
            iteration: 0,
            prefix: Vec::new(),
            remaining: 0,
        })
    }

    /// Parse OpenSSL's salt/round syntax and preserve its byte-oriented output.
    pub fn from_salt(
        mode: &str,
        password: &[u8],
        mut salt: &[u8],
        max_iterations: u32,
    ) -> Result<Self, String> {
        let (salt_limit, mut rounds) = match mode {
            "1" | "apr1" | "aixmd5" => (8, 1000),
            "5" | "6" => (16, 5000),
            _ => return Err("unsupported password hash format".into()),
        };
        let mut prefix = if mode == "aixmd5" { Vec::new() } else { format!("${mode}$").into_bytes() };
        if salt_limit == 16
            && let Some(rest) = salt.strip_prefix(b"rounds=")
        {
            let separator = rest
                .iter()
                .position(|&byte| byte == b'$')
                .ok_or("invalid crypt rounds")?;
            let value = &rest[..separator];
            let parsed = if value.is_empty() {
                0
            } else {
                let start = value
                    .iter()
                    .position(|byte| !byte.is_ascii_whitespace() && *byte != 0x0b)
                    .unwrap_or(value.len());
                let value = &value[start..];
                let (negative, digits) = if let Some(value) = value.strip_prefix(b"-") {
                    (true, value)
                } else {
                    (false, value.strip_prefix(b"+").unwrap_or(value))
                };
                if digits.is_empty() || !digits.iter().all(u8::is_ascii_digit) {
                    return Err("invalid crypt rounds".into());
                }
                match std::str::from_utf8(digits).unwrap().parse::<u64>() {
                    Ok(value) if negative => value.wrapping_neg(),
                    Ok(value) => value,
                    Err(_) => u64::MAX,
                }
            };
            rounds = parsed.clamp(1000, 999_999_999) as u32;
            prefix.extend_from_slice(format!("rounds={rounds}$").as_bytes());
            salt = &rest[separator + 1..];
        }
        if rounds > max_iterations {
            return Err("password hash exceeds maximum iterations".into());
        }
        let salt = &salt[..salt.len().min(salt_limit)];
        prefix.extend_from_slice(salt);
        prefix.push(b'$');
        let mut state = Self::new(mode, password, salt)?;
        state.prefix = prefix;
        state.remaining = rounds as usize;
        Ok(state)
    }

    pub fn advance(&mut self, maximum: usize) -> usize {
        let count = self.remaining.min(maximum);
        self.rounds(count);
        self.remaining -= count;
        self.remaining
    }

    pub fn formatted(&self) -> Vec<u8> {
        let mut output = self.prefix.clone();
        output.extend_from_slice(self.encoded().as_bytes());
        output
    }

    pub fn rounds(&mut self, count: usize) {
        for _ in 0..count {
            let mut hash = self.hash.clone();
            let odd = self.iteration & 1 != 0;
            hash.update(if odd { &self.password } else { &self.digest });
            if !self.iteration.is_multiple_of(3) {
                hash.update(&self.salt);
            }
            if !self.iteration.is_multiple_of(7) {
                hash.update(&self.password);
            }
            hash.update(if odd { &self.digest } else { &self.password });
            hash.finish(&mut self.digest);
            self.iteration += 1;
        }
    }

    pub fn encoded(&self) -> String {
        let groups: &[(usize, usize, usize, usize)] = match self.digest.len() {
            16 => &[
                (0, 6, 12, 4),
                (1, 7, 13, 4),
                (2, 8, 14, 4),
                (3, 9, 15, 4),
                (4, 10, 5, 4),
                (16, 16, 11, 2),
            ],
            32 => &[
                (0, 10, 20, 4),
                (21, 1, 11, 4),
                (12, 22, 2, 4),
                (3, 13, 23, 4),
                (24, 4, 14, 4),
                (15, 25, 5, 4),
                (6, 16, 26, 4),
                (27, 7, 17, 4),
                (18, 28, 8, 4),
                (9, 19, 29, 4),
                (32, 31, 30, 3),
            ],
            _ => &[
                (0, 21, 42, 4),
                (22, 43, 1, 4),
                (44, 2, 23, 4),
                (3, 24, 45, 4),
                (25, 46, 4, 4),
                (47, 5, 26, 4),
                (6, 27, 48, 4),
                (28, 49, 7, 4),
                (50, 8, 29, 4),
                (9, 30, 51, 4),
                (31, 52, 10, 4),
                (53, 11, 32, 4),
                (12, 33, 54, 4),
                (34, 55, 13, 4),
                (56, 14, 35, 4),
                (15, 36, 57, 4),
                (37, 58, 16, 4),
                (59, 17, 38, 4),
                (18, 39, 60, 4),
                (40, 61, 19, 4),
                (62, 20, 41, 4),
                (64, 64, 63, 2),
            ],
        };
        let mut output = String::new();
        for &(a, b, c, count) in groups {
            let mut word = 0u32;
            for index in [a, b, c] {
                word = word << 8 | u32::from(self.digest.get(index).copied().unwrap_or(0));
            }
            for _ in 0..count {
                output.push(
                    b"./0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
                        [(word & 63) as usize] as char,
                );
                word >>= 6;
            }
        }
        output
    }
}

impl Drop for CryptPassword {
    fn drop(&mut self) {
        for byte in self
            .password
            .iter_mut()
            .chain(&mut self.salt)
            .chain(&mut self.digest)
            .chain(&mut self.prefix)
        {
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}
