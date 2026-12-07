use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use terminal_png_rust::{photo_metadata, png};

struct Measured;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
#[global_allocator]
static ALLOCATOR: Measured = Measured;
unsafe impl GlobalAlloc for Measured {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let pointer = unsafe { System.alloc(layout) };
        if !pointer.is_null() {
            let live = LIVE.fetch_add(layout.size(), Relaxed) + layout.size();
            PEAK.fetch_max(live, Relaxed);
        }
        pointer
    }
    unsafe fn realloc(&self, pointer: *mut u8, layout: Layout, size: usize) -> *mut u8 {
        let result = unsafe { System.realloc(pointer, layout, size) };
        if !result.is_null() {
            if size >= layout.size() {
                let live = LIVE.fetch_add(size - layout.size(), Relaxed) + size - layout.size();
                PEAK.fetch_max(live, Relaxed);
            } else {
                LIVE.fetch_sub(layout.size() - size, Relaxed);
            }
        }
        result
    }
    unsafe fn dealloc(&self, pointer: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Relaxed);
        unsafe { System.dealloc(pointer, layout) };
    }
}

fn jpeg(standard: &str, extended: Option<&str>) -> Vec<u8> {
    let mut output = b"\xff\xd8".to_vec();
    let mut append = |data: &[u8]| {
        output.extend(b"\xff\xe1");
        output.extend(((data.len() + 2) as u16).to_be_bytes());
        output.extend(data);
    };
    let guid = extended.map(|text| {
        safe_bash_checksum_engine::md5_bytes(text.as_bytes())
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<String>()
    });
    let mut primary = b"http://ns.adobe.com/xap/1.0/\0".to_vec();
    primary.extend(
        standard
            .replace("GUID", guid.as_deref().unwrap_or(""))
            .as_bytes(),
    );
    append(&primary);
    if let Some(text) = extended {
        for (i, part) in text.as_bytes().chunks(60000).enumerate() {
            let mut data = b"http://ns.adobe.com/xmp/extension/\0".to_vec();
            data.extend(guid.as_ref().unwrap().as_bytes());
            data.extend((text.len() as u32).to_be_bytes());
            data.extend(((i * 60000) as u32).to_be_bytes());
            data.extend(part);
            append(&data);
        }
    }
    output.extend(b"\xff\xd9");
    output
}

#[test]
fn namespace_storage_scales_with_packet_size() {
    let uri = format!("urn:{}", "n".repeat(32768));
    let attributes = (0..240)
        .map(|i| format!(" p:a{i}=\"value\""))
        .collect::<String>();
    let ordinary = format!("<m xmlns:p=\"{uri}\"{attributes}/>");
    let stub = "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:n=\"http://ns.adobe.com/xmp/note/\"><r:Description r:about=\"\" n:HasExtendedXMP=\"GUID\"/></r:RDF>";
    let properties = (0..2000)
        .map(|i| format!("<p:v{i}>value</p:v{i}>"))
        .collect::<String>();
    let extended = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:p=\"{uri}\"><r:Description r:about=\"\">{properties}</r:Description></r:RDF>"
    );
    let descriptions = (0..256)
        .map(|i| format!("<r:Description r:about=\"photo-{i}\" p:title=\"value\"/>"))
        .collect::<String>();
    let repeated = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:p=\"{uri}\">{descriptions}</r:RDF>"
    );
    let full_attributes = (0..255)
        .map(|i| format!(" p:a{i}=\"value\""))
        .collect::<String>();
    let full_standard = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:n=\"http://ns.adobe.com/xmp/note/\" xmlns:p=\"urn:standard\"><r:Description r:about=\"\" n:HasExtendedXMP=\"GUID\"/><r:Description r:about=\"other\"{full_attributes}/></r:RDF>"
    );
    let full_extended = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:p=\"urn:extension\"><r:Description r:about=\"\"{full_attributes}/></r:RDF>"
    );
    let long_base = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xml:base=\"https://photos.example/{}\"><r:Description r:about=\"photo\"/></r:RDF>",
        "/".repeat(200_000)
    );
    let label = "n".repeat(32768);
    let node_standard = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:n=\"http://ns.adobe.com/xmp/note/\" xmlns:p=\"urn:custom\"><r:Description r:nodeID=\"{label}\" n:HasExtendedXMP=\"GUID\" p:title=\"original\"/></r:RDF>"
    );
    let references = format!("<p:link r:nodeID=\"{label}\"/>").repeat(24);
    let node_extended = format!(
        "<r:RDF xmlns:r=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\" xmlns:p=\"urn:custom\"><r:Description r:nodeID=\"{label}\" p:title=\"extended\">{references}</r:Description></r:RDF>"
    );
    let cases = [
        jpeg(&ordinary, None),
        jpeg(stub, Some(&extended)),
        jpeg(stub, Some(&repeated)),
        jpeg(&full_standard, Some(&full_extended)),
        jpeg(stub, Some(&long_base)),
        jpeg(&node_standard, Some(&node_extended)),
    ];
    let mut measurements = Vec::new();
    for (i, source) in cases.iter().enumerate() {
        let base = LIVE.load(Relaxed);
        PEAK.store(base, Relaxed);
        let started = std::time::Instant::now();
        let result = photo_metadata::read(source, 1024 * 1024);
        let peak = PEAK.load(Relaxed).saturating_sub(base);
        eprintln!(
            "case={i} input={} peak={peak} elapsed={:?} result={:?}",
            source.len(),
            started.elapsed(),
            result.as_ref().map(Vec::len)
        );
        measurements.push((result, peak));
    }
    for (result, peak) in measurements {
        let metadata = result.expect("valid namespace-heavy metadata must remain supported");
        assert!(
            peak < 4 * 1024 * 1024,
            "metadata expansion used {peak} bytes"
        );
        let image = png::encode(1, 1, &[1, 2, 3, 255]).unwrap();
        let output = photo_metadata::write(image, &metadata, true, false, 2 * 1024 * 1024).unwrap();
        assert!(photo_metadata::read(&output, 1024 * 1024).is_ok());
    }
}
