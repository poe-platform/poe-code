import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash 5.2 menu bytes in C and C.UTF-8; no reference process in tests.
const cases = [
  {
    "source": "COLUMNS='0'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='20'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   7) gg\n2) bb\t   8) hh\n3) ccc\t   9) iii\n4) dddd\t  10) jj\n5) ee\t  11) kk\n6) f\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='35'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   5) ee     9) iii\n2) bb\t   6) f\t    10) jj\n3) ccc\t   7) gg    11) kk\n4) dddd\t   8) hh    12) ll\n#? "
  },
  {
    "source": "COLUMNS='40'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   4) dddd   7) gg    10) jj\n2) bb\t   5) ee     8) hh    11) kk\n3) ccc\t   6) f\t     9) iii   12) ll\n#? "
  },
  {
    "source": "COLUMNS='80'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='-1'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='abc'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='  +35junk'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   5) ee     9) iii\n2) bb\t   6) f\t    10) jj\n3) ccc\t   7) gg    11) kk\n4) dddd\t   8) hh    12) ll\n#? "
  },
  {
    "source": "COLUMNS='4294967331'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C",
    "stderr": "1) a\t   5) ee     9) iii\n2) bb\t   6) f\t    10) jj\n3) ccc\t   7) gg    11) kk\n4) dddd\t   8) hh    12) ll\n#? "
  },
  {
    "source": "COLUMNS=35; select x in é λ 中文 😀 é x y z q r s t; do break; done",
    "locale": "C",
    "stderr": "1) é     4) 😀    7) y  10) r\n2) λ     5) é    8) z  11) s\n3) 中文     6) x   9) q  12) t\n#? "
  },
  {
    "source": "COLUMNS=80; select x in é λ 中文 😀 é x y z q r s t; do break; done",
    "locale": "C",
    "stderr": "1) é     3) 中文    5) é    7) y   9) q  11) s\n2) λ     4) 😀    6) x   8) z  10) r  12) t\n#? "
  },
  {
    "source": "COLUMNS=35; select x in 'a\tb' 'c\nd' 'e' f g h i j k l m n; do break; done",
    "locale": "C",
    "stderr": "1) a\tb\t  5) g\t   9) k\n2) c\nd\t  6) h\t  10) l\n3) e\t  7) i\t  11) m\n4) f\t  8) j\t  12) n\n#? "
  },
  {
    "source": "COLUMNS=80; select x in 'a\tb' 'c\nd' 'e' f g h i j k l m n; do break; done",
    "locale": "C",
    "stderr": "1) a\tb\t  3) e\t   5) g\t    7) i     9) k    11) m\n2) c\nd\t  4) f\t   6) h\t    8) j    10) l    12) n\n#? "
  },
  {
    "source": "COLUMNS=35; select x in a bb ccc dddd ee f gg hh iii jj kk ll mm nn ooo ppp qqq rr s t; do break; done",
    "locale": "C",
    "stderr": "1) a\t   8) hh    15) ooo\n2) bb\t   9) iii   16) ppp\n3) ccc\t  10) jj    17) qqq\n4) dddd\t  11) kk    18) rr\n5) ee\t  12) ll    19) s\n6) f\t  13) mm    20) t\n7) gg\t  14) nn\n#? "
  },
  {
    "source": "COLUMNS=80; select x in a bb ccc dddd ee f gg hh iii jj kk ll mm nn ooo ppp qqq rr s t; do break; done",
    "locale": "C",
    "stderr": "1) a\t   4) dddd   7) gg    10) jj\t13) mm\t  16) ppp   19) s\n2) bb\t   5) ee     8) hh    11) kk\t14) nn\t  17) qqq   20) t\n3) ccc\t   6) f\t     9) iii   12) ll\t15) ooo\t  18) rr\n#? "
  },
  {
    "source": "COLUMNS=35; select x in '👩‍💻' '①' 'Ａ' 'ᄀ' '🇵🇱' 'é' 'λ' '中文' '😀' 'é' x y; do break; done",
    "locale": "C",
    "stderr": "1) 👩‍💻     4) ᄀ    7) λ   10) é\n2) ①     5) 🇵🇱    8) 中文   11) x\n3) Ａ     6) é    9) 😀   12) y\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '👩‍💻' '①' 'Ａ' 'ᄀ' '🇵🇱' 'é' 'λ' '中文' '😀' 'é' x y; do break; done",
    "locale": "C",
    "stderr": "1) 👩‍💻     3) Ａ    5) 🇵🇱    7) λ    9) 😀   11) x\n2) ①     4) ᄀ    6) é    8) 中文   10) é   12) y\n#? "
  },
  {
    "source": "COLUMNS='0'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='20'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   7) gg\n2) bb\t   8) hh\n3) ccc\t   9) iii\n4) dddd\t  10) jj\n5) ee\t  11) kk\n6) f\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='35'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   5) ee     9) iii\n2) bb\t   6) f\t    10) jj\n3) ccc\t   7) gg    11) kk\n4) dddd\t   8) hh    12) ll\n#? "
  },
  {
    "source": "COLUMNS='40'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   4) dddd   7) gg    10) jj\n2) bb\t   5) ee     8) hh    11) kk\n3) ccc\t   6) f\t     9) iii   12) ll\n#? "
  },
  {
    "source": "COLUMNS='80'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='-1'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='abc'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   3) ccc    5) ee     7) gg\t 9) iii\t  11) kk\n2) bb\t   4) dddd   6) f      8) hh\t10) jj\t  12) ll\n#? "
  },
  {
    "source": "COLUMNS='  +35junk'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   5) ee     9) iii\n2) bb\t   6) f\t    10) jj\n3) ccc\t   7) gg    11) kk\n4) dddd\t   8) hh    12) ll\n#? "
  },
  {
    "source": "COLUMNS='4294967331'; select x in a bb ccc dddd ee f gg hh iii jj kk ll; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   5) ee     9) iii\n2) bb\t   6) f\t    10) jj\n3) ccc\t   7) gg    11) kk\n4) dddd\t   8) hh    12) ll\n#? "
  },
  {
    "source": "COLUMNS=35; select x in é λ 中文 😀 é x y z q r s t; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) é\t   5) é\t     9) q\n2) λ\t   6) x\t    10) r\n3) 中文\t   7) y\t    11) s\n4) 😀\t   8) z\t    12) t\n#? "
  },
  {
    "source": "COLUMNS=80; select x in é λ 中文 😀 é x y z q r s t; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) é\t   3) 中文   5) é      7) y\t 9) q\t  11) s\n2) λ\t   4) 😀     6) x      8) z\t10) r\t  12) t\n#? "
  },
  {
    "source": "COLUMNS=35; select x in 'a\tb' 'c\nd' 'e' f g h i j k l m n; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\tb\t  5) g\t   9) k\n2) c\nd\t  6) h\t  10) l\n3) e\t  7) i\t  11) m\n4) f\t  8) j\t  12) n\n#? "
  },
  {
    "source": "COLUMNS=80; select x in 'a\tb' 'c\nd' 'e' f g h i j k l m n; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\tb\t  3) e\t   5) g\t    7) i     9) k    11) m\n2) c\nd\t  4) f\t   6) h\t    8) j    10) l    12) n\n#? "
  },
  {
    "source": "COLUMNS=35; select x in a bb ccc dddd ee f gg hh iii jj kk ll mm nn ooo ppp qqq rr s t; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   8) hh    15) ooo\n2) bb\t   9) iii   16) ppp\n3) ccc\t  10) jj    17) qqq\n4) dddd\t  11) kk    18) rr\n5) ee\t  12) ll    19) s\n6) f\t  13) mm    20) t\n7) gg\t  14) nn\n#? "
  },
  {
    "source": "COLUMNS=80; select x in a bb ccc dddd ee f gg hh iii jj kk ll mm nn ooo ppp qqq rr s t; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) a\t   4) dddd   7) gg    10) jj\t13) mm\t  16) ppp   19) s\n2) bb\t   5) ee     8) hh    11) kk\t14) nn\t  17) qqq   20) t\n3) ccc\t   6) f\t     9) iii   12) ll\t15) ooo\t  18) rr\n#? "
  },
  {
    "source": "COLUMNS=35; select x in '👩‍💻' '①' 'Ａ' 'ᄀ' '🇵🇱' 'é' 'λ' '中文' '😀' 'é' x y; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) 👩‍💻\t   5) 🇵🇱     9) 😀\n2) ①\t   6) é\t    10) é\n3) Ａ\t   7) λ\t    11) x\n4) ᄀ\t   8) 中文  12) y\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '👩‍💻' '①' 'Ａ' 'ᄀ' '🇵🇱' 'é' 'λ' '中文' '😀' 'é' x y; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) 👩‍💻\t   3) Ａ     5) 🇵🇱     7) λ\t 9) 😀\t  11) x\n2) ①\t   4) ᄀ     6) é      8) 中文\t10) é\t  12) y\n#? "
  },
  {
    "source": "COLUMNS=30; select x in '­' '؜' 'ᅠ' 'ᇿ' '​' '🌡' '🏳' '🛋' '🜀' '͸' '􏿿' '�'; do break; done",
    "locale": "C",
    "stderr": "1) ­    4) ᇿ   7) 🏳  10) ͸\n2) ؜    5) ​   8) 🛋  11) 􏿿\n3) ᅠ    6) 🌡   9) 🜀  12) �\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '­' '؜' 'ᅠ' 'ᇿ' '​' '🌡' '🏳' '🛋' '🜀' '͸' '􏿿' '�'; do break; done",
    "locale": "C",
    "stderr": " 1) ­\n 2) ؜\n 3) ᅠ\n 4) ᇿ\n 5) ​\n 6) 🌡\n 7) 🏳\n 8) 🛋\n 9) 🜀\n10) ͸\n11) 􏿿\n12) �\n#? "
  },
  {
    "source": "COLUMNS=30; select x in '­' '؜' 'ᅠ' 'ᇿ' '​' '🌡' '🏳' '🛋' '🜀' '͸' '􏿿' '�'; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) ­\t   5) ​\t     9) 🜀\n2) ؜\t   6) 🌡\t    10) ͸\n3) ᅠ\t   7) 🏳\t    11) 􏿿\n4) ᇿ\t   8) 🛋\t    12) �\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '­' '؜' 'ᅠ' 'ᇿ' '​' '🌡' '🏳' '🛋' '🜀' '͸' '􏿿' '�'; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) ­\t   3) ᅠ\t     5) ​       7) 🏳\t 9) 🜀\t  11) 􏿿\n2) ؜\t   4) ᇿ\t     6) 🌡      8) 🛋\t10) ͸\t  12) �\n#? "
  },
  {
    "source": "COLUMNS=30; select x in '' '' '' '⁠' '️' '⃝' '҈' 'ा' 'ா' '𑂽' '🇦' '𠀀'; do break; done",
    "locale": "C",
    "stderr": "1)     4) ⁠    7) ҈   10) 𑂽\n2)      5) ️    8) ा   11) 🇦\n3)      6) ⃝    9) ா   12) 𠀀\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '' '' '' '⁠' '️' '⃝' '҈' 'ा' 'ா' '𑂽' '🇦' '𠀀'; do break; done",
    "locale": "C",
    "stderr": "1)     3)     5) ️    7) ҈    9) ா   11) 🇦\n2)      4) ⁠    6) ⃝    8) ा   10) 𑂽   12) 𠀀\n#? "
  },
  {
    "source": "COLUMNS=30; select x in '' '' '' '⁠' '️' '⃝' '҈' 'ा' 'ா' '𑂽' '🇦' '𠀀'; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) \t 5) ️\t 9) ா\n2) \t 6) ⃝\t10) 𑂽\n3) \t 7) ҈\t11) 🇦\n4) ⁠\t 8) ा\t12) 𠀀\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '' '' '' '⁠' '️' '⃝' '҈' 'ा' 'ா' '𑂽' '🇦' '𠀀'; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) \t 3) \t 5) ️\t 7) ҈\t 9) ா\t11) 🇦\n2) \t 4) ⁠\t 6) ⃝\t 8) ा\t10) 𑂽\t12) 𠀀\n#? "
  },
  {
    "source": "COLUMNS=30; select x in '؀' '܏' '࣢' 'ᅟ' 'ᅠ' ' ' ' ' '￹' '𛲠' '𝅳' '󠀁' '󠄀'; do break; done",
    "locale": "C",
    "stderr": "1) ؀    4) ᅟ   7)    10) 𝅳\n2) ܏    5) ᅠ   8) ￹  11) 󠀁\n3) ࣢    6)     9) 𛲠  12) 󠄀\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '؀' '܏' '࣢' 'ᅟ' 'ᅠ' ' ' ' ' '￹' '𛲠' '𝅳' '󠀁' '󠄀'; do break; done",
    "locale": "C",
    "stderr": " 1) ؀\n 2) ܏\n 3) ࣢\n 4) ᅟ\n 5) ᅠ\n 6)  \n 7)  \n 8) ￹\n 9) 𛲠\n10) 𝅳\n11) 󠀁\n12) 󠄀\n#? "
  },
  {
    "source": "COLUMNS=30; select x in '؀' '܏' '࣢' 'ᅟ' 'ᅠ' ' ' ' ' '￹' '𛲠' '𝅳' '󠀁' '󠄀'; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) ؀\t  5) ᅠ\t   9) 𛲠\n2) ܏\t  6)    10) 𝅳\n3) ࣢\t  7)    11) 󠀁\n4) ᅟ\t  8) ￹\t  12) 󠄀\n#? "
  },
  {
    "source": "COLUMNS=80; select x in '؀' '܏' '࣢' 'ᅟ' 'ᅠ' ' ' ' ' '￹' '𛲠' '𝅳' '󠀁' '󠄀'; do break; done",
    "locale": "C.UTF-8",
    "stderr": "1) ؀\t  3) ࣢\t   5) ᅠ\t    7)     9) 𛲠     11) 󠀁\n2) ܏\t  4) ᅟ\t   6)     8) ￹\t    10) 𝅳     12) 󠄀\n#? "
  },
  {
    "source": "COLUMNS=30; select x in $'\\377' red blue four five six seven eight nine ten; do break; done",
    "locale": "C",
    "stderr": [49, 41, 32, 255, 9, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'\\370\\210\\200\\200\\200' red blue four five six seven eight nine ten; do break; done",
    "locale": "C",
    "stderr": [49, 41, 32, 248, 136, 128, 128, 128, 9, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'\\375\\277\\277\\277\\277\\277' red blue four five six seven eight nine ten; do break; done",
    "locale": "C",
    "stderr": [49, 41, 32, 253, 191, 191, 191, 191, 191, 9, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'a\\177\\377' red blue four five six seven eight nine ten; do break; done",
    "locale": "C",
    "stderr": [49, 41, 32, 97, 127, 255, 9, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'\\377' red blue four five six seven eight nine ten; do break; done",
    "locale": "C.UTF-8",
    "stderr": [49, 41, 32, 255, 9, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'\\370\\210\\200\\200\\200' red blue four five six seven eight nine ten; do break; done",
    "locale": "C.UTF-8",
    "stderr": [49, 41, 32, 248, 136, 128, 128, 128, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'\\375\\277\\277\\277\\277\\277' red blue four five six seven eight nine ten; do break; done",
    "locale": "C.UTF-8",
    "stderr": [49, 41, 32, 253, 191, 191, 191, 191, 191, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  },
  {
    "source": "COLUMNS=30; select x in $'a\\177\\377' red blue four five six seven eight nine ten; do break; done",
    "locale": "C.UTF-8",
    "stderr": [49, 41, 32, 97, 127, 255, 9, 32, 32, 32, 32, 54, 41, 32, 115, 105, 120, 10, 50, 41, 32, 114, 101, 100, 9, 32, 32, 32, 32, 55, 41, 32, 115, 101, 118, 101, 110, 10, 51, 41, 32, 98, 108, 117, 101, 9, 32, 32, 32, 32, 56, 41, 32, 101, 105, 103, 104, 116, 10, 52, 41, 32, 102, 111, 117, 114, 9, 32, 32, 32, 32, 57, 41, 32, 110, 105, 110, 101, 10, 53, 41, 32, 102, 105, 118, 101, 9, 32, 32, 32, 49, 48, 41, 32, 116, 101, 110, 10, 35, 63, 32]
  }
];
for (const entry of cases) test('select menu layout survives every checkpoint: ' + entry.locale + ' / ' + entry.source, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const restore of [false, true]) {
      let execution = new DurableExecution(entry.source, { fs, commands, stdin: '2\n', env: { LC_ALL: entry.locale, COLUMNS: '80' } });
      for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        if (restore) execution = DurableExecution.restore(entry.source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
      if (typeof entry.stderr === 'string') assert.equal(new TextDecoder().decode(execution.result.stderr), entry.stderr);
      else assert.deepEqual([...execution.result.stderr], entry.stderr);
    }
  } finally { await fs.destroy(); }
});
