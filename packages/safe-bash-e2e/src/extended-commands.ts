import * as sb from "@poe-platform/safe-bash";
import { astGrepCommands } from "@poe-platform/safe-bash/commands/ast-grep";
import { csvcutCommands } from "@poe-platform/safe-bash/commands/csvcut";
import { csvgrepCommands } from "@poe-platform/safe-bash/commands/csvgrep";
import { csvkitCommands } from "@poe-platform/safe-bash/commands/csvkit";
import { diff3Commands } from "@poe-platform/safe-bash/commands/diff3";
import { exiftoolCommands } from "@poe-platform/safe-bash/commands/exiftool";
import { htmlqCommands } from "@poe-platform/safe-bash/commands/htmlq";
import { imagemagickCommands } from "@poe-platform/safe-bash/commands/imagemagick";
import { mmdcCommands } from "@poe-platform/safe-bash/commands/mmdc";
import { pdfimagesCommands } from "@poe-platform/safe-bash/commands/pdfimages";
import { pdfinfoCommands } from "@poe-platform/safe-bash/commands/pdfinfo";
import { pdftkCommands } from "@poe-platform/safe-bash/commands/pdftk";
import { pdftoppmCommands } from "@poe-platform/safe-bash/commands/pdftoppm";
import { pdftotextCommands } from "@poe-platform/safe-bash/commands/pdftotext";
import { qpdfCommands } from "@poe-platform/safe-bash/commands/qpdf";
import { sipsCommands } from "@poe-platform/safe-bash/commands/sips";
import { unrtfCommands } from "@poe-platform/safe-bash/commands/unrtf";
import { pdfAstWkhtmltopdfCommands } from "@poe-platform/safe-bash/commands/wkhtmltopdf";
import { ffmpegCommands } from "@poe-platform/safe-bash/commands/ffmpeg";
import { sofficeCommands } from "@poe-platform/safe-bash/commands/soffice";
import { xanCommands } from "@poe-platform/safe-bash/commands/xan";
import { createXzCommands } from "@poe-platform/safe-bash/commands/xz";
import { soxCommands } from "@poe-platform/safe-bash/commands/sox";
import { soxiCommands } from "@poe-platform/safe-bash/commands/soxi";
import { qrencodeCommands } from "@poe-platform/safe-bash/commands/qrencode";
import { installCommands } from "@poe-platform/safe-bash/install";

export function register(shell: sb.Shell): void {
  shell
    .use(sb.bcCommands({ replace: true }))
    .use(sb.calCommands({ replace: true }))
    .use(sb.ddCommands({ replace: true }))
    .use(sb.dfCommands({ replace: true }))
    .use(sb.envsubstCommands({ replace: true }))
    .use(sb.fdCommands({ replace: true }))
    .use(sb.getconfCommands({ replace: true }))
    .use(sb.hostnameCommands({ replace: true }))
    .use(sb.idCommands({ replace: true }))
    .use(sb.lessCommands({ replace: true }))
    .use(sb.moreCommands({ replace: true }))
    .use(sb.localeCommands({ replace: true }))
    .use(sb.nprocCommands({ replace: true }))
    .use(sb.pathchkCommands({ replace: true }))
    .use(sb.spongeCommands({ replace: true }))
    .use(sb.sqlite3Commands({ replace: true }))
    .use(sb.unameCommands({ replace: true }))
    .use(sb.whoamiCommands({ replace: true }))
    .use(sb.yesCommands({ replace: true }))
    .use(sb.yqCommands({ replace: true }))
    .use(astGrepCommands({ replace: true }))
    .use(csvcutCommands({ replace: true }))
    .use(csvgrepCommands({ replace: true }))
    .use(csvkitCommands({ replace: true, locale: { profile: "C", timezone: "UTC", formatNumber: (val, _prof, _fmt, grouping) => { const n = Number(val); const fixed = Number.isFinite(n) ? n.toFixed(3) : String(val); if (!grouping) return fixed; const [intPart, decPart] = fixed.split("."); const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ","); return decPart !== undefined ? grouped + "." + decPart : grouped; } } }))
    .use(diff3Commands({ replace: true }))
    .use(sb.wdiffCommands({ replace: true }))
    .use(sb.diffpdfCommands({ replace: true }))
    .use(sb.svgoCommands({ replace: true }))
    .use(sb.rsvgConvertCommands({ replace: true }))
    .use(sb.dotCommands({ replace: true }))
    .use(sb.neatoCommands({ replace: true }))
    .use(soxCommands({ replace: true }))
    .use(soxiCommands({ replace: true }))
    .use(qrencodeCommands({ replace: true }))
    .use(htmlqCommands({ replace: true }))
    .use(installCommands({ replace: true }))
    .use(sb.bzip2Commands({ replace: true }))
    .use(sb.sha512sumCommands({ replace: true }))
    .use(imagemagickCommands({ replace: true }))
    .use(sipsCommands({ replace: true }))
    .use(pdfimagesCommands({ replace: true }))
    .use(pdftoppmCommands({ replace: true }))
    .use(unrtfCommands({ replace: true }))
    .use(exiftoolCommands({ replace: true }))
    .use(mmdcCommands({ replace: true }))
    .use(pdfAstWkhtmltopdfCommands({ replace: true }))
    .use(pdfinfoCommands({ replace: true }))
    .use(pdftotextCommands({ replace: true }))
    .use(pdftkCommands({ replace: true }))
    .use(sb.pdfseparateCommands({ replace: true }))
    .use(sb.pdfuniteCommands({ replace: true }))
    .use(qpdfCommands({ replace: true }))
    .use(xanCommands({ replace: true }))
    .use(sofficeCommands({ replace: true }))
    .use(ffmpegCommands({ replace: true }))
    .use({
      name: "xz-commands",
      setup(host) {
        for (const xzCmd of createXzCommands()) {
          host.commands.register(xzCmd, { replace: true });
        }
      },
    });
}
