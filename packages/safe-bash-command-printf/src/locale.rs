pub struct NumericLocale {
    pub decimal: String,
    pub thousands: String,
    pub groups: [usize; 2],
}

impl Default for NumericLocale {
    fn default() -> Self {
        Self {
            decimal: ".".into(),
            thousands: String::new(),
            groups: [3, 3],
        }
    }
}

impl NumericLocale {
    pub fn group(&self, digits: String) -> String {
        if self.thousands.is_empty() {
            return digits;
        }
        let mut end = digits.len();
        let mut width = self.groups[0];
        let mut pieces = Vec::new();
        while end > width {
            pieces.push(&digits[end - width..end]);
            end -= width;
            width = self.groups[1];
        }
        pieces.push(&digits[..end]);
        pieces.reverse();
        pieces.join(&self.thousands)
    }

    pub fn localize(&self, text: String, grouped: bool) -> String {
        if grouped {
            let end = text.bytes().take_while(u8::is_ascii_digit).count();
            self.group(text[..end].into()) + &text[end..].replacen('.', &self.decimal, 1)
        } else {
            text.replacen('.', &self.decimal, 1)
        }
    }
}
