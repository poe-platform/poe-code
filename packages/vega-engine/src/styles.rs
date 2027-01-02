//! Presentation defaults. Authored Vega config and encodings take precedence.

pub const GALLERY_INK_CSS: &str = include_str!("../assets/GalleryInk-Regular.css");
pub const GALLERY_INK_TTF: &[u8] = include_bytes!("../assets/GalleryInk-Regular.ttf");

/// The first four faces preserve the shared rasterizer's regular/bold/italic order.
pub fn font_faces() -> Result<Vec<svg_renderer_rust::font::Font<'static>>, String> {
    [
        include_bytes!("../assets/LiberationSans-Regular.ttf").as_slice(),
        include_bytes!("../assets/LiberationSans-Bold.ttf").as_slice(),
        include_bytes!("../assets/LiberationSans-Italic.ttf").as_slice(),
        include_bytes!("../assets/LiberationSans-BoldItalic.ttf").as_slice(),
        GALLERY_INK_TTF,
    ]
    .into_iter()
    .map(|bytes| svg_renderer_rust::font::Font::new(bytes).map_err(str::to_owned))
    .collect()
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Style {
    pub background: Option<&'static str>,
    pub font: &'static str,
    pub ink: &'static str,
    pub muted: &'static str,
    pub border: &'static str,
    pub accent: &'static str,
    pub handwritten: bool,
    pub native: bool,
}

impl Style {
    pub fn new(name: &str) -> Result<Self, String> {
        if !matches!(
            name,
            "default"
                | "native"
                | "light"
                | "dark"
                | "forest"
                | "neutral"
                | "base"
                | "handwritten"
                | "sketch"
        ) {
            return Err(format!("Unknown Vega style: {name}"));
        }
        let native = matches!(name, "default" | "native");
        let handwritten = matches!(name, "handwritten" | "sketch");
        let dark = name == "dark";
        Ok(Self {
            background: if native {
                None
            } else {
                Some(if handwritten {
                    "#fffdf7"
                } else if dark {
                    "#0b1120"
                } else {
                    "white"
                })
            },
            font: if native {
                "sans-serif"
            } else if handwritten {
                "Gallery Ink, Chalkboard SE, Bradley Hand, Segoe Print, Comic Sans MS, cursive"
            } else {
                "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
            },
            ink: if native {
                "#000"
            } else if handwritten {
                "#20232b"
            } else if dark {
                "#f8fafc"
            } else {
                "#0f172a"
            },
            muted: if native {
                "#888"
            } else if handwritten {
                "#20232b"
            } else if dark {
                "#94a3b8"
            } else {
                "#475569"
            },
            border: if native {
                "#ddd"
            } else if handwritten {
                "#d8d3c8"
            } else if dark {
                "#334155"
            } else {
                "#cbd5e1"
            },
            accent: if native {
                "#4c78a8"
            } else if handwritten {
                "#e2edff"
            } else if dark {
                "#60a5fa"
            } else if name == "forest" {
                "#15803d"
            } else if name == "neutral" {
                "#475569"
            } else {
                "#2563eb"
            },
            handwritten,
            native,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_defaults_match_vega() {
        let style = Style::new("default").unwrap();
        assert_eq!(style.background, None);
        assert_eq!(style.font, "sans-serif");
        assert_eq!(style.accent, "#4c78a8");
        assert_eq!(style, Style::new("native").unwrap());
    }

    #[test]
    fn palettes_match_existing_diagrams() {
        for (name, background, ink, accent) in [
            ("light", "white", "#0f172a", "#2563eb"),
            ("dark", "#0b1120", "#f8fafc", "#60a5fa"),
            ("forest", "white", "#0f172a", "#15803d"),
            ("neutral", "white", "#0f172a", "#475569"),
            ("base", "white", "#0f172a", "#2563eb"),
            ("handwritten", "#fffdf7", "#20232b", "#e2edff"),
            ("sketch", "#fffdf7", "#20232b", "#e2edff"),
        ] {
            let style = Style::new(name).unwrap();
            assert_eq!(style.background, Some(background));
            assert_eq!(style.ink, ink);
            assert_eq!(style.accent, accent);
        }
    }

    #[test]
    fn handwriting_uses_the_original_portable_font() {
        let style = Style::new("handwritten").unwrap();
        assert!(style.font.starts_with("Gallery Ink,"));
        assert_eq!(style, Style::new("sketch").unwrap());
        assert!(GALLERY_INK_CSS.contains("data:font/woff2;base64,d09GMg"));
        assert_eq!(&GALLERY_INK_TTF[..4], &[0, 1, 0, 0]);
        assert!(Style::new("missing").is_err());
    }

    #[test]
    fn portable_faces_include_handwriting_and_unicode_fallback() {
        let fonts = font_faces().unwrap();
        assert_eq!(fonts.len(), 5);
        assert_ne!(fonts[4].glyph_index('A' as u32), 0);
        assert_ne!(fonts[0].glyph_index('•' as u32), 0);
        assert_ne!(fonts[0].glyph_index('·' as u32), 0);
    }
}
