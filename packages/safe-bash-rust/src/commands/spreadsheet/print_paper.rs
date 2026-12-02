// Paper-size catalog adapted from LibreOffice filter/source/msfilter/util.cxx,
// spPaperSizeTable (MPL-2.0; see LICENSE.LibreOffice), completed and checked
// against https://learn.microsoft.com/en-us/windows/win32/intl/paper-sizes.
// This Source Code Form is subject to the Mozilla Public License, v. 2.0.
// https://mozilla.org/MPL/2.0/

const MM: f64 = 72. / 25.4;
const PAPERS: [[f64; 2]; 119] = [
    [0., 0.],               // 0: (undefined)
    [612., 792.],           // 1: Letter paper
    [612., 792.],           // 2: Letter small paper
    [792., 1224.],          // 3: Tabloid paper
    [1224., 792.],          // 4: Ledger paper
    [612., 1008.],          // 5: Legal paper
    [396., 612.],           // 6: Statement paper
    [522., 756.],           // 7: Executive paper
    [297. * MM, 420. * MM], // 8: A3 paper
    [210. * MM, 297. * MM], // 9: A4 paper
    [210. * MM, 297. * MM], // 10: A4 small paper
    [148. * MM, 210. * MM], // 11: A5 paper
    [257. * MM, 364. * MM], // 12: B4 (JIS) paper
    [182. * MM, 257. * MM], // 13: B5 (JIS) paper
    [612., 936.],           // 14: Folio paper
    [215. * MM, 275. * MM], // 15: Quarto paper
    [720., 1008.],          // 16: Standard paper
    [792., 1224.],          // 17: Standard paper
    [612., 792.],           // 18: Note paper
    [279., 639.],           // 19: #9 envelope
    [297., 684.],           // 20: #10 envelope
    [324., 747.],           // 21: #11 envelope
    [342., 792.],           // 22: #12 envelope
    [360., 828.],           // 23: #14 envelope
    [1224., 1584.],         // 24: C paper
    [1584., 2448.],         // 25: D paper
    [2448., 3168.],         // 26: E paper
    [110. * MM, 220. * MM], // 27: DL envelope
    [162. * MM, 229. * MM], // 28: C5 envelope
    [324. * MM, 458. * MM], // 29: C3 envelope
    [229. * MM, 324. * MM], // 30: C4 envelope
    [114. * MM, 162. * MM], // 31: C6 envelope
    [114. * MM, 229. * MM], // 32: C65 envelope
    [250. * MM, 353. * MM], // 33: B4 envelope
    [176. * MM, 250. * MM], // 34: B5 envelope
    [176. * MM, 125. * MM], // 35: B6 envelope
    [110. * MM, 230. * MM], // 36: Italy envelope
    [279., 540.],           // 37: Monarch envelope
    [261., 468.],           // 38: 6 3/4 envelope
    [1071., 792.],          // 39: US standard fanfold
    [612., 864.],           // 40: German standard fanfold
    [612., 936.],           // 41: German legal fanfold
    [250. * MM, 353. * MM], // 42: ISO B4
    [100. * MM, 148. * MM], // 43: Japanese postcard
    [648., 792.],           // 44: Standard paper
    [720., 792.],           // 45: Standard paper
    [1080., 792.],          // 46: Standard paper
    [220. * MM, 220. * MM], // 47: Invite envelope
    [0., 0.],               // 48: (undefined)
    [0., 0.],               // 49: (undefined)
    [684., 864.],           // 50: Letter extra paper
    [684., 1080.],          // 51: Legal extra paper
    [841.68, 1296.],        // 52: Tabloid extra paper
    [235. * MM, 322. * MM], // 53: A4 extra paper
    [612., 792.],           // 54: Letter transverse paper
    [210. * MM, 297. * MM], // 55: A4 transverse paper
    [684., 864.],           // 56: Letter extra transverse paper
    [227. * MM, 356. * MM], // 57: SuperA/SuperA/A4 paper
    [305. * MM, 487. * MM], // 58: SuperB/SuperB/A3 paper
    [612., 913.68],         // 59: Letter plus paper
    [210. * MM, 330. * MM], // 60: A4 plus paper
    [148. * MM, 210. * MM], // 61: A5 transverse paper
    [182. * MM, 257. * MM], // 62: JIS B5 transverse paper
    [322. * MM, 445. * MM], // 63: A3 extra paper
    [174. * MM, 235. * MM], // 64: A5 extra paper
    [201. * MM, 276. * MM], // 65: ISO B5 extra paper
    [420. * MM, 594. * MM], // 66: A2 paper
    [297. * MM, 420. * MM], // 67: A3 transverse paper
    [322. * MM, 445. * MM], // 68: A3 extra transverse paper
    [200. * MM, 148. * MM], // 69: Japanese double postcard
    [105. * MM, 148. * MM], // 70: A6 paper
    [240. * MM, 332. * MM], // 71: Japanese Envelope Kaku #2
    [216. * MM, 277. * MM], // 72: Japanese Envelope Kaku #3
    [120. * MM, 235. * MM], // 73: Japanese Envelope Chou #3
    [90. * MM, 205. * MM],  // 74: Japanese Envelope Chou #4
    [792., 612.],           // 75: Letter Rotated
    [420. * MM, 297. * MM], // 76: A3 Rotated
    [297. * MM, 210. * MM], // 77: A4 Rotated
    [210. * MM, 148. * MM], // 78: A5 Rotated
    [364. * MM, 257. * MM], // 79: B4 (JIS) Rotated
    [257. * MM, 182. * MM], // 80: B5 (JIS) Rotated
    [148. * MM, 100. * MM], // 81: Japanese Postcard Rotated
    [148. * MM, 200. * MM], // 82: Double Japanese Postcard Rotated
    [148. * MM, 105. * MM], // 83: A6 Rotated
    [332. * MM, 240. * MM], // 84: Japanese Envelope Kaku #2 Rotated
    [277. * MM, 216. * MM], // 85: Japanese Envelope Kaku #3 Rotated
    [235. * MM, 120. * MM], // 86: Japanese Envelope Chou #3 Rotated
    [205. * MM, 90. * MM],  // 87: Japanese Envelope Chou #4 Rotated
    [128. * MM, 182. * MM], // 88: B6 (JIS)
    [182. * MM, 128. * MM], // 89: B6 (JIS) Rotated
    [864., 792.],           // 90: 12x11
    [105. * MM, 235. * MM], // 91: Windows paper size
    [235. * MM, 105. * MM], // 92: Windows paper size
    [146. * MM, 215. * MM], // 93: Windows paper size
    [97. * MM, 151. * MM],  // 94: Windows paper size
    [97. * MM, 151. * MM],  // 95: Windows paper size
    [102. * MM, 165. * MM], // 96: Windows paper size
    [102. * MM, 176. * MM], // 97: Windows paper size
    [125. * MM, 176. * MM], // 98: Windows paper size
    [110. * MM, 208. * MM], // 99: Windows paper size
    [110. * MM, 220. * MM], // 100: Windows paper size
    [120. * MM, 230. * MM], // 101: Windows paper size
    [160. * MM, 230. * MM], // 102: Windows paper size
    [120. * MM, 309. * MM], // 103: Windows paper size
    [229. * MM, 324. * MM], // 104: Windows paper size
    [324. * MM, 458. * MM], // 105: Windows paper size
    [215. * MM, 146. * MM], // 106: Windows paper size
    [151. * MM, 97. * MM],  // 107: Windows paper size
    [151. * MM, 97. * MM],  // 108: Windows paper size
    [165. * MM, 102. * MM], // 109: Windows paper size
    [176. * MM, 102. * MM], // 110: Windows paper size
    [176. * MM, 125. * MM], // 111: Windows paper size
    [208. * MM, 110. * MM], // 112: Windows paper size
    [220. * MM, 110. * MM], // 113: Windows paper size
    [230. * MM, 120. * MM], // 114: Windows paper size
    [230. * MM, 160. * MM], // 115: Windows paper size
    [309. * MM, 120. * MM], // 116: Windows paper size
    [324. * MM, 229. * MM], // 117: Windows paper size
    [458. * MM, 324. * MM], // 118: Windows paper size
];

/// Resolve XLSX paper dimensions in points before applying orientation.
/// Explicit width and height override the paper ID, including custom printer IDs.
/// Missing/zero IDs leave the printer/locale default to the caller. Unsupported
/// IDs are errors, so a workbook cannot silently print on the wrong paper.
pub fn print_paper_size(
    paper_size: Option<&str>,
    width: Option<&str>,
    height: Option<&str>,
) -> Result<Option<[f64; 2]>, String> {
    match (width, height) {
        (Some(w), Some(h)) => return Ok(Some([measure(w)?, measure(h)?])),
        (None, None) => (),
        _ => {
            return Err(
                "Worksheet paper width and height must both be specified; choose a paper size"
                    .into(),
            );
        }
    }
    let Some(size) = paper_size else {
        return Ok(None);
    };
    let id = size
        .parse::<usize>()
        .map_err(|_| "Invalid worksheet paper size; choose a paper size")?;
    if id == 0 {
        return Ok(None);
    }
    let size = PAPERS
        .get(id)
        .filter(|size| size[0] > 0. && size[1] > 0.)
        .ok_or("Unsupported worksheet paper size; choose a paper size")?;
    Ok(Some(*size))
}

fn measure(value: &str) -> Result<f64, String> {
    for (unit, factor) in [
        ("mm", MM),
        ("cm", MM * 10.),
        ("in", 72.),
        ("pt", 1.),
        ("pc", 12.),
        ("pi", 12.),
    ] {
        if let Some(value) = value.strip_suffix(unit) {
            let points = value
                .parse::<f64>()
                .map_err(|_| "Invalid worksheet paper dimension; choose a paper size")?
                * factor;
            if points.is_finite() && points > 0. {
                return Ok(points);
            }
            break;
        }
    }
    Err("Invalid worksheet paper dimension; choose a paper size".into())
}
