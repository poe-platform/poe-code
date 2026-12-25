# Node versus Bun across all frozen published workloads — interim

3497 validated results and 3 failures from 3500 attempted trials of 3500 planned; 175 of 175 workloads fully attempted. 174 have ten successful pairs. Cells with fewer than ten attempts are provisional; failed attempts remain explicit. Same frozen package artifacts, driver, fixture and command arguments: only the runtime executable changes. The new Node measurements remain separate from earlier cohorts.

Among the 174 workloads with ten successful pairs, Bun has the lower observed median paired peak-RSS ratio in 162, and the lower CPU ratio in 154. These counts use unrounded ratios and give every workload equal weight; they are not an overall speedup, significance test or guarantee. Workloads with incomplete successful pairs, including SVGO, are excluded from these selection counts. [Independent ratio and selection-count verification](runtime-pair-ratio-integrity.json).

Each cell: **kernel process peak RSS min–max MiB / median CPU seconds (valid trials)**. Paired ratios are Bun ÷ Node; below one means less measured resource use on Bun. The runtime order is shuffled within each pair.

| Capability | Node 26.15.0 | Bun 1.4.2 | Paired RSS ratio | Paired CPU ratio |
|---|---:|---:|---:|---:|
| alias | 80.8–85.1 / 0.1361 (10/10; 0 failed) | 52.7–55.9 / 0.0708 (10/10; 0 failed) | 0.652 (10/10 pairs) | 0.533 (10/10 pairs) |
| apply-patch | 80.5–82.5 / 0.1462 (10/10; 0 failed) | 53.5–56.8 / 0.0853 (10/10; 0 failed) | 0.687 (10/10 pairs) | 0.579 (10/10 pairs) |
| ast-grep | 127.2–141.6 / 0.3617 (10/10; 0 failed) | 132.1–144.9 / 0.3318 (10/10; 0 failed) | 1.000 (10/10 pairs) | 0.991 (10/10 pairs) |
| audio | 203.4–207.9 / 0.6912 (10/10; 0 failed) | 165.3–338.0 / 0.6128 (10/10; 0 failed) | 0.881 (10/10 pairs) | 0.904 (10/10 pairs) |
| awk | 97.0–100.2 / 0.1987 (10/10; 0 failed) | 66.1–70.7 / 0.1213 (10/10; 0 failed) | 0.709 (10/10 pairs) | 0.611 (10/10 pairs) |
| base32 | 88.0–91.3 / 0.1621 (10/10; 0 failed) | 65.7–70.3 / 0.0930 (10/10; 0 failed) | 0.766 (10/10 pairs) | 0.576 (10/10 pairs) |
| base64 | 88.7–90.9 / 0.1637 (10/10; 0 failed) | 66.8–70.5 / 0.0972 (10/10; 0 failed) | 0.773 (10/10 pairs) | 0.593 (10/10 pairs) |
| basenc | 88.4–90.6 / 0.1577 (10/10; 0 failed) | 65.9–71.2 / 0.0911 (10/10; 0 failed) | 0.778 (10/10 pairs) | 0.572 (10/10 pairs) |
| bc | 77.2–79.6 / 0.1058 (10/10; 0 failed) | 45.0–51.7 / 0.0662 (10/10; 0 failed) | 0.635 (10/10 pairs) | 0.625 (10/10 pairs) |
| bzip2 | 111.4–116.8 / 0.1971 (10/10; 0 failed) | 89.0–102.1 / 0.1615 (10/10; 0 failed) | 0.848 (10/10 pairs) | 0.792 (10/10 pairs) |
| cal | 89.2–94.6 / 0.1545 (10/10; 0 failed) | 54.6–59.4 / 0.0765 (10/10; 0 failed) | 0.650 (10/10 pairs) | 0.492 (10/10 pairs) |
| caller | 77.0–79.0 / 0.1016 (10/10; 0 failed) | 43.3–52.2 / 0.0603 (10/10; 0 failed) | 0.643 (10/10 pairs) | 0.583 (10/10 pairs) |
| cat | 87.3–89.2 / 0.1560 (10/10; 0 failed) | 47.8–54.4 / 0.0732 (10/10; 0 failed) | 0.609 (10/10 pairs) | 0.474 (10/10 pairs) |
| chmod | 83.9–87.2 / 0.1488 (10/10; 0 failed) | 50.0–56.2 / 0.0734 (10/10; 0 failed) | 0.631 (10/10 pairs) | 0.494 (10/10 pairs) |
| cmp | 84.3–86.5 / 0.1451 (10/10; 0 failed) | 48.6–54.6 / 0.0703 (10/10; 0 failed) | 0.621 (10/10 pairs) | 0.507 (10/10 pairs) |
| col | 100.1–104.2 / 0.2876 (10/10; 0 failed) | 83.7–93.6 / 0.2717 (10/10; 0 failed) | 0.891 (10/10 pairs) | 0.951 (10/10 pairs) |
| colrm | 84.9–87.0 / 0.1548 (10/10; 0 failed) | 48.9–54.1 / 0.0729 (10/10; 0 failed) | 0.614 (10/10 pairs) | 0.461 (10/10 pairs) |
| column | 85.1–87.4 / 0.1459 (10/10; 0 failed) | 52.0–55.3 / 0.0778 (10/10; 0 failed) | 0.633 (10/10 pairs) | 0.509 (10/10 pairs) |
| comm | 84.0–86.0 / 0.1534 (10/10; 0 failed) | 49.6–55.0 / 0.0739 (10/10; 0 failed) | 0.633 (10/10 pairs) | 0.472 (10/10 pairs) |
| cp | 86.1–88.8 / 0.1640 (10/10; 0 failed) | 54.5–60.0 / 0.0873 (10/10; 0 failed) | 0.658 (10/10 pairs) | 0.537 (10/10 pairs) |
| csplit | 91.0–94.4 / 0.1866 (10/10; 0 failed) | 65.7–68.1 / 0.1101 (10/10; 0 failed) | 0.720 (10/10 pairs) | 0.589 (10/10 pairs) |
| csvcut | 96.5–102.3 / 0.2375 (10/10; 0 failed) | 72.9–85.6 / 0.2082 (10/10; 0 failed) | 0.835 (10/10 pairs) | 0.896 (10/10 pairs) |
| csvgrep | 96.7–104.8 / 0.1926 (10/10; 0 failed) | 77.6–90.4 / 0.1577 (10/10; 0 failed) | 0.849 (10/10 pairs) | 0.821 (10/10 pairs) |
| csvkit | 227.4–235.6 / 3.8927 (10/10; 0 failed) | 183.3–193.0 / 2.7279 (10/10; 0 failed) | 0.815 (10/10 pairs) | 0.700 (10/10 pairs) |
| curl | 87.1–89.1 / 0.1637 (10/10; 0 failed) | 48.4–57.0 / 0.0821 (10/10; 0 failed) | 0.631 (10/10 pairs) | 0.516 (10/10 pairs) |
| date | 85.9–88.2 / 0.1510 (10/10; 0 failed) | 48.0–54.3 / 0.0699 (10/10; 0 failed) | 0.612 (10/10 pairs) | 0.460 (10/10 pairs) |
| dd | 79.5–81.4 / 0.1198 (10/10; 0 failed) | 54.7–58.0 / 0.0795 (10/10; 0 failed) | 0.704 (10/10 pairs) | 0.649 (10/10 pairs) |
| df | 80.4–82.3 / 0.1306 (10/10; 0 failed) | 49.4–55.4 / 0.0707 (10/10; 0 failed) | 0.667 (10/10 pairs) | 0.521 (10/10 pairs) |
| diff | 118.9–123.8 / 0.2430 (10/10; 0 failed) | 81.0–102.8 / 0.1891 (10/10; 0 failed) | 0.742 (10/10 pairs) | 0.761 (10/10 pairs) |
| diff3 | 119.2–194.9 / 0.2927 (10/10; 0 failed) | 98.7–108.5 / 0.3327 (10/10; 0 failed) | 0.862 (10/10 pairs) | 1.135 (10/10 pairs) |
| diffpdf | 217.3–236.3 / 0.6664 (10/10; 0 failed) | 182.5–204.9 / 0.8093 (10/10; 0 failed) | 0.854 (10/10 pairs) | 1.230 (10/10 pairs) |
| docx | 330.9–355.3 / 2.6299 (10/10; 0 failed) | 499.2–550.4 / 3.0977 (10/10; 0 failed) | 1.494 (10/10 pairs) | 1.180 (10/10 pairs) |
| dos2unix | 91.7–93.9 / 0.1725 (10/10; 0 failed) | 68.3–75.5 / 0.1310 (10/10; 0 failed) | 0.795 (10/10 pairs) | 0.741 (10/10 pairs) |
| dot | 91.6–96.9 / 0.1765 (10/10; 0 failed) | 75.0–81.4 / 0.1409 (10/10; 0 failed) | 0.819 (10/10 pairs) | 0.818 (10/10 pairs) |
| du | 87.0–88.8 / 0.1645 (10/10; 0 failed) | 58.2–61.0 / 0.0866 (10/10; 0 failed) | 0.679 (10/10 pairs) | 0.521 (10/10 pairs) |
| egrep | 93.8–96.6 / 0.1811 (10/10; 0 failed) | 64.3–67.1 / 0.1005 (10/10; 0 failed) | 0.695 (10/10 pairs) | 0.574 (10/10 pairs) |
| enable | 77.0–79.1 / 0.1093 (10/10; 0 failed) | 48.2–51.9 / 0.0606 (10/10; 0 failed) | 0.645 (10/10 pairs) | 0.551 (10/10 pairs) |
| env | 84.4–86.5 / 0.1439 (10/10; 0 failed) | 48.8–55.0 / 0.0682 (10/10; 0 failed) | 0.620 (10/10 pairs) | 0.464 (10/10 pairs) |
| envsubst | 76.3–79.1 / 0.1070 (10/10; 0 failed) | 44.2–50.8 / 0.0615 (10/10; 0 failed) | 0.626 (10/10 pairs) | 0.575 (10/10 pairs) |
| exiftool | 133.6–140.1 / 0.2531 (10/10; 0 failed) | 70.7–75.2 / 0.1138 (10/10; 0 failed) | 0.535 (10/10 pairs) | 0.433 (10/10 pairs) |
| expand | 86.7–91.9 / 0.1679 (10/10; 0 failed) | 63.4–65.6 / 0.0922 (10/10; 0 failed) | 0.719 (10/10 pairs) | 0.546 (10/10 pairs) |
| expr | 82.1–85.3 / 0.1438 (10/10; 0 failed) | 50.9–59.3 / 0.0748 (10/10; 0 failed) | 0.649 (10/10 pairs) | 0.500 (10/10 pairs) |
| factor | 83.8–86.8 / 0.1516 (10/10; 0 failed) | 46.9–53.6 / 0.0714 (10/10; 0 failed) | 0.611 (10/10 pairs) | 0.466 (10/10 pairs) |
| fd | 82.2–83.9 / 0.1482 (10/10; 0 failed) | 52.8–58.2 / 0.0841 (10/10; 0 failed) | 0.688 (10/10 pairs) | 0.572 (10/10 pairs) |
| ffmpeg | 306.7–337.6 / 1.2275 (10/10; 0 failed) | 154.6–175.7 / 0.6446 (10/10; 0 failed) | 0.508 (10/10 pairs) | 0.523 (10/10 pairs) |
| ffprobe | 240.1–296.9 / 0.8436 (10/10; 0 failed) | 114.7–124.1 / 0.2439 (10/10; 0 failed) | 0.446 (10/10 pairs) | 0.292 (10/10 pairs) |
| fgrep | 93.0–95.7 / 0.1858 (10/10; 0 failed) | 60.7–66.1 / 0.0988 (10/10; 0 failed) | 0.696 (10/10 pairs) | 0.542 (10/10 pairs) |
| file | 83.5–85.9 / 0.1449 (10/10; 0 failed) | 57.4–63.1 / 0.0837 (10/10; 0 failed) | 0.733 (10/10 pairs) | 0.578 (10/10 pairs) |
| find | 92.6–94.9 / 0.1912 (10/10; 0 failed) | 54.2–62.2 / 0.0932 (10/10; 0 failed) | 0.650 (10/10 pairs) | 0.501 (10/10 pairs) |
| fmt | 79.7–82.2 / 0.1351 (10/10; 0 failed) | 50.6–53.5 / 0.0734 (10/10; 0 failed) | 0.647 (10/10 pairs) | 0.540 (10/10 pairs) |
| fold | 85.7–91.4 / 0.1602 (10/10; 0 failed) | 61.7–64.6 / 0.0918 (10/10; 0 failed) | 0.717 (10/10 pairs) | 0.580 (10/10 pairs) |
| getconf | 77.1–80.0 / 0.1038 (10/10; 0 failed) | 44.4–51.0 / 0.0618 (10/10; 0 failed) | 0.633 (10/10 pairs) | 0.580 (10/10 pairs) |
| getopt | 84.1–86.7 / 0.1438 (10/10; 0 failed) | 46.9–54.0 / 0.0691 (10/10; 0 failed) | 0.616 (10/10 pairs) | 0.480 (10/10 pairs) |
| gh | 102.1–104.7 / 0.2206 (10/10; 0 failed) | 64.5–73.6 / 0.1185 (10/10; 0 failed) | 0.671 (10/10 pairs) | 0.543 (10/10 pairs) |
| git | 99.8–102.5 / 0.1665 (10/10; 0 failed) | 107.2–115.4 / 0.1431 (10/10; 0 failed) | 1.096 (10/10 pairs) | 0.849 (10/10 pairs) |
| gpg | 89.0–92.1 / 0.1672 (10/10; 0 failed) | 68.3–73.6 / 0.1269 (10/10; 0 failed) | 0.771 (10/10 pairs) | 0.756 (10/10 pairs) |
| grep | 92.0–95.7 / 0.1881 (10/10; 0 failed) | 59.6–66.5 / 0.1020 (10/10; 0 failed) | 0.692 (10/10 pairs) | 0.546 (10/10 pairs) |
| gzip | 93.0–95.5 / 0.1832 (10/10; 0 failed) | 70.9–76.6 / 0.1154 (10/10; 0 failed) | 0.796 (10/10 pairs) | 0.648 (10/10 pairs) |
| head | 87.3–89.6 / 0.1594 (10/10; 0 failed) | 49.8–56.6 / 0.0750 (10/10; 0 failed) | 0.620 (10/10 pairs) | 0.482 (10/10 pairs) |
| hexdump | 166.7–180.2 / 0.4593 (10/10; 0 failed) | 97.0–110.4 / 0.4035 (10/10; 0 failed) | 0.602 (10/10 pairs) | 0.892 (10/10 pairs) |
| hostname | 76.9–78.6 / 0.1075 (10/10; 0 failed) | 43.2–51.3 / 0.0630 (10/10; 0 failed) | 0.638 (10/10 pairs) | 0.580 (10/10 pairs) |
| html-to-markdown | 234.7–276.0 / 3.3048 (10/10; 0 failed) | 159.6–187.8 / 3.3963 (10/10; 0 failed) | 0.668 (10/10 pairs) | 1.061 (10/10 pairs) |
| htmlq | 197.8–243.3 / 1.3548 (10/10; 0 failed) | 157.3–187.7 / 1.9346 (10/10; 0 failed) | 0.762 (10/10 pairs) | 1.469 (10/10 pairs) |
| iconv | 93.2–98.4 / 0.1964 (10/10; 0 failed) | 68.0–72.2 / 0.1185 (10/10; 0 failed) | 0.740 (10/10 pairs) | 0.615 (10/10 pairs) |
| id | 76.9–79.5 / 0.1056 (10/10; 0 failed) | 44.5–51.0 / 0.0648 (10/10; 0 failed) | 0.641 (10/10 pairs) | 0.620 (10/10 pairs) |
| imagemagick | 395.7–451.6 / 4.6470 (10/10; 0 failed) | 416.6–478.7 / 3.3899 (10/10; 0 failed) | 1.093 (10/10 pairs) | 0.727 (10/10 pairs) |
| install | 86.7–88.3 / 0.1658 (10/10; 0 failed) | 51.3–59.1 / 0.0850 (10/10; 0 failed) | 0.656 (10/10 pairs) | 0.520 (10/10 pairs) |
| join | 83.7–85.7 / 0.1421 (10/10; 0 failed) | 48.8–55.0 / 0.0748 (10/10; 0 failed) | 0.638 (10/10 pairs) | 0.507 (10/10 pairs) |
| jpegtran | 101.8–104.4 / 0.2306 (10/10; 0 failed) | 107.1–110.9 / 0.3455 (10/10; 0 failed) | 1.045 (10/10 pairs) | 1.458 (10/10 pairs) |
| jq | 112.1–125.8 / 0.2471 (10/10; 0 failed) | 86.4–94.2 / 0.1719 (10/10; 0 failed) | 0.788 (10/10 pairs) | 0.691 (10/10 pairs) |
| less | 81.0–83.4 / 0.1380 (10/10; 0 failed) | 48.5–54.8 / 0.0700 (10/10; 0 failed) | 0.615 (10/10 pairs) | 0.515 (10/10 pairs) |
| llm | 91.5–94.2 / 0.1991 (10/10; 0 failed) | 64.6–72.4 / 0.1267 (10/10; 0 failed) | 0.768 (10/10 pairs) | 0.626 (10/10 pairs) |
| locale | 77.2–79.3 / 0.1042 (10/10; 0 failed) | 45.3–51.6 / 0.0620 (10/10; 0 failed) | 0.636 (10/10 pairs) | 0.595 (10/10 pairs) |
| ls | 88.8–91.0 / 0.1723 (10/10; 0 failed) | 55.3–61.1 / 0.0871 (10/10; 0 failed) | 0.655 (10/10 pairs) | 0.513 (10/10 pairs) |
| mcp | 205.5–235.6 / 0.9449 (10/10; 0 failed) | 129.6–137.5 / 0.7809 (10/10; 0 failed) | 0.587 (10/10 pairs) | 0.825 (10/10 pairs) |
| mcpfs | 92.0–100.6 / 0.2084 (10/10; 0 failed) | 70.1–74.6 / 0.1347 (10/10; 0 failed) | 0.738 (10/10 pairs) | 0.663 (10/10 pairs) |
| md5sum | 90.0–92.8 / 0.1657 (10/10; 0 failed) | 65.3–69.2 / 0.0978 (10/10; 0 failed) | 0.742 (10/10 pairs) | 0.591 (10/10 pairs) |
| mdq | 112.2–121.1 / 0.4237 (10/10; 0 failed) | 99.0–105.9 / 0.4498 (10/10; 0 failed) | 0.879 (10/10 pairs) | 1.058 (10/10 pairs) |
| media | 310.9–330.6 / 1.2172 (10/10; 0 failed) | 154.6–181.3 / 0.6158 (10/10; 0 failed) | 0.563 (10/10 pairs) | 0.515 (10/10 pairs) |
| mktemp | 84.3–86.5 / 0.1538 (10/10; 0 failed) | 47.8–55.4 / 0.0724 (10/10; 0 failed) | 0.625 (10/10 pairs) | 0.484 (10/10 pairs) |
| mmdc | 137.5–140.6 / 0.2554 (10/10; 0 failed) | 93.4–103.4 / 0.2001 (10/10; 0 failed) | 0.718 (10/10 pairs) | 0.783 (10/10 pairs) |
| more [file] | 81.0–83.5 / 0.1413 (10/10; 0 failed) | 49.4–55.3 / 0.0731 (10/10; 0 failed) | 0.653 (10/10 pairs) | 0.519 (10/10 pairs) |
| more [stdin] | 81.6–83.6 / 0.1339 (10/10; 0 failed) | 49.1–54.3 / 0.0706 (10/10; 0 failed) | 0.648 (10/10 pairs) | 0.512 (10/10 pairs) |
| neato | 93.2–98.6 / 0.1881 (10/10; 0 failed) | 73.5–80.1 / 0.1515 (10/10; 0 failed) | 0.807 (10/10 pairs) | 0.805 (10/10 pairs) |
| nl | 87.3–90.3 / 0.1635 (10/10; 0 failed) | 57.5–63.9 / 0.0938 (10/10; 0 failed) | 0.678 (10/10 pairs) | 0.561 (10/10 pairs) |
| nproc | 76.7–78.5 / 0.1067 (10/10; 0 failed) | 45.2–51.2 / 0.0596 (10/10; 0 failed) | 0.636 (10/10 pairs) | 0.565 (10/10 pairs) |
| numfmt | 82.1–84.3 / 0.1310 (10/10; 0 failed) | 52.2–59.9 / 0.0730 (10/10; 0 failed) | 0.717 (10/10 pairs) | 0.553 (10/10 pairs) |
| ocrmypdf | 82.8–84.8 / 0.1158 (10/10; 0 failed) | 52.7–60.6 / 0.0696 (10/10; 0 failed) | 0.692 (10/10 pairs) | 0.627 (10/10 pairs) |
| od | 82.1–84.5 / 0.1358 (10/10; 0 failed) | 61.8–64.1 / 0.0908 (10/10; 0 failed) | 0.755 (10/10 pairs) | 0.676 (10/10 pairs) |
| op | 90.5–99.3 / 0.1825 (10/10; 0 failed) | 65.8–74.9 / 0.1287 (10/10; 0 failed) | 0.740 (10/10 pairs) | 0.706 (10/10 pairs) |
| openssl | 94.9–97.7 / 0.1870 (10/10; 0 failed) | 77.5–86.5 / 0.1218 (10/10; 0 failed) | 0.828 (10/10 pairs) | 0.654 (10/10 pairs) |
| pandoc | 324.8–341.0 / 1.1552 (10/10; 0 failed) | 247.6–287.1 / 1.0288 (10/10; 0 failed) | 0.834 (10/10 pairs) | 0.890 (10/10 pairs) |
| paste | 83.9–86.2 / 0.1527 (10/10; 0 failed) | 48.4–55.2 / 0.0733 (10/10; 0 failed) | 0.625 (10/10 pairs) | 0.502 (10/10 pairs) |
| patch | 88.1–90.1 / 0.1755 (10/10; 0 failed) | 59.2–62.8 / 0.1041 (10/10; 0 failed) | 0.683 (10/10 pairs) | 0.605 (10/10 pairs) |
| pathchk | 77.7–79.5 / 0.1081 (10/10; 0 failed) | 49.1–52.5 / 0.0630 (10/10; 0 failed) | 0.655 (10/10 pairs) | 0.592 (10/10 pairs) |
| pdfimages | 170.1–175.2 / 0.4673 (10/10; 0 failed) | 184.8–202.8 / 0.5260 (10/10; 0 failed) | 1.134 (10/10 pairs) | 1.140 (10/10 pairs) |
| pdfinfo | 192.0–205.0 / 0.3995 (10/10; 0 failed) | 167.1–288.2 / 0.3757 (10/10; 0 failed) | 0.884 (10/10 pairs) | 0.969 (10/10 pairs) |
| pdfseparate | 159.5–162.1 / 0.2798 (10/10; 0 failed) | 149.5–162.3 / 0.3310 (10/10; 0 failed) | 0.964 (10/10 pairs) | 1.192 (10/10 pairs) |
| pdftk | 132.6–147.3 / 0.3046 (10/10; 0 failed) | 111.2–131.2 / 0.3529 (10/10; 0 failed) | 0.894 (10/10 pairs) | 1.140 (10/10 pairs) |
| pdftoppm | 220.7–254.6 / 0.9195 (10/10; 0 failed) | 282.8–300.7 / 1.3335 (10/10; 0 failed) | 1.249 (10/10 pairs) | 1.439 (10/10 pairs) |
| pdftotext | 204.6–223.9 / 1.1994 (10/10; 0 failed) | 285.9–314.0 / 1.7179 (10/10; 0 failed) | 1.359 (10/10 pairs) | 1.456 (10/10 pairs) |
| pdfunite | 160.6–165.6 / 0.2981 (10/10; 0 failed) | 130.8–155.4 / 0.3411 (10/10; 0 failed) | 0.923 (10/10 pairs) | 1.153 (10/10 pairs) |
| pptx | 226.6–260.5 / 4.6588 (10/10; 0 failed) | 232.8–256.4 / 4.8112 (10/10; 0 failed) | 0.997 (10/10 pairs) | 1.048 (10/10 pairs) |
| pr | 89.8–93.7 / 0.1851 (10/10; 0 failed) | 70.5–76.9 / 0.1386 (10/10; 0 failed) | 0.826 (10/10 pairs) | 0.767 (10/10 pairs) |
| printenv | 79.2–81.4 / 0.1241 (10/10; 0 failed) | 47.2–52.3 / 0.0646 (10/10; 0 failed) | 0.638 (10/10 pairs) | 0.522 (10/10 pairs) |
| printf | 90.8–93.2 / 0.1651 (10/10; 0 failed) | 66.9–72.9 / 0.0996 (10/10; 0 failed) | 0.783 (10/10 pairs) | 0.603 (10/10 pairs) |
| qpdf | 164.4–167.6 / 0.3004 (10/10; 0 failed) | 157.6–167.2 / 0.3407 (10/10; 0 failed) | 0.967 (10/10 pairs) | 1.134 (10/10 pairs) |
| qrencode | 218.3–239.8 / 0.4938 (10/10; 0 failed) | 89.3–96.7 / 0.1464 (10/10; 0 failed) | 0.397 (10/10 pairs) | 0.298 (10/10 pairs) |
| readlink | 84.7–86.5 / 0.1495 (10/10; 0 failed) | 47.9–54.3 / 0.0708 (10/10; 0 failed) | 0.576 (10/10 pairs) | 0.502 (10/10 pairs) |
| realpath | 84.2–87.0 / 0.1440 (10/10; 0 failed) | 49.5–54.8 / 0.0686 (10/10; 0 failed) | 0.626 (10/10 pairs) | 0.468 (10/10 pairs) |
| rev | 88.5–90.6 / 0.1673 (10/10; 0 failed) | 63.8–72.2 / 0.1029 (10/10; 0 failed) | 0.758 (10/10 pairs) | 0.619 (10/10 pairs) |
| rg | 89.6–94.8 / 0.1797 (10/10; 0 failed) | 65.0–68.7 / 0.1155 (10/10; 0 failed) | 0.740 (10/10 pairs) | 0.648 (10/10 pairs) |
| rgrep | 93.6–97.4 / 0.1909 (10/10; 0 failed) | 58.8–66.7 / 0.1013 (10/10; 0 failed) | 0.674 (10/10 pairs) | 0.549 (10/10 pairs) |
| rsvg-convert | 253.1–259.7 / 0.6009 (10/10; 0 failed) | 121.4–141.2 / 0.3204 (10/10; 0 failed) | 0.543 (10/10 pairs) | 0.556 (10/10 pairs) |
| safejs | 217.5–275.6 / 0.8202 (10/10; 0 failed) | 144.9–153.7 / 0.6539 (10/10; 0 failed) | 0.610 (10/10 pairs) | 0.800 (10/10 pairs) |
| sed | 96.2–103.9 / 0.2021 (10/10; 0 failed) | 63.1–69.2 / 0.1100 (10/10; 0 failed) | 0.667 (10/10 pairs) | 0.554 (10/10 pairs) |
| seq | 84.2–89.6 / 0.1558 (10/10; 0 failed) | 59.3–62.6 / 0.0808 (10/10; 0 failed) | 0.701 (10/10 pairs) | 0.518 (10/10 pairs) |
| sha1sum | 89.8–92.4 / 0.1680 (10/10; 0 failed) | 62.9–69.1 / 0.0966 (10/10; 0 failed) | 0.737 (10/10 pairs) | 0.604 (10/10 pairs) |
| sha256sum | 89.7–93.3 / 0.1680 (10/10; 0 failed) | 63.6–69.2 / 0.0975 (10/10; 0 failed) | 0.753 (10/10 pairs) | 0.589 (10/10 pairs) |
| sha512sum | 89.9–92.1 / 0.1758 (10/10; 0 failed) | 58.4–68.6 / 0.1016 (10/10; 0 failed) | 0.746 (10/10 pairs) | 0.578 (10/10 pairs) |
| shuf | 82.2–84.0 / 0.1425 (10/10; 0 failed) | 58.2–64.5 / 0.0792 (10/10; 0 failed) | 0.750 (10/10 pairs) | 0.576 (10/10 pairs) |
| sips | 282.4–345.4 / 4.2630 (10/10; 0 failed) | 267.8–355.6 / 4.3624 (10/10; 0 failed) | 1.117 (10/10 pairs) | 1.012 (10/10 pairs) |
| sleep | 79.4–81.8 / 0.1281 (10/10; 0 failed) | 47.2–51.8 / 0.0634 (10/10; 0 failed) | 0.630 (10/10 pairs) | 0.492 (10/10 pairs) |
| soffice | 410.0–475.8 / 2.8358 (10/10; 0 failed) | 452.2–534.4 / 3.3018 (10/10; 0 failed) | 1.154 (10/10 pairs) | 1.183 (10/10 pairs) |
| sort | 92.8–97.3 / 0.1877 (10/10; 0 failed) | 69.3–84.0 / 0.1201 (10/10; 0 failed) | 0.842 (10/10 pairs) | 0.623 (10/10 pairs) |
| sox | 261.8–275.4 / 0.9558 (10/10; 0 failed) | 106.5–119.6 / 0.3945 (10/10; 0 failed) | 0.431 (10/10 pairs) | 0.410 (10/10 pairs) |
| soxi | 80.5–82.9 / 0.1364 (10/10; 0 failed) | 46.7–55.6 / 0.0778 (10/10; 0 failed) | 0.662 (10/10 pairs) | 0.574 (10/10 pairs) |
| split | 85.3–88.4 / 0.1631 (10/10; 0 failed) | 57.9–59.4 / 0.0833 (10/10; 0 failed) | 0.679 (10/10 pairs) | 0.521 (10/10 pairs) |
| sponge | 80.1–82.2 / 0.1240 (10/10; 0 failed) | 48.6–55.2 / 0.0712 (10/10; 0 failed) | 0.677 (10/10 pairs) | 0.563 (10/10 pairs) |
| sqlite3 | 102.5–107.5 / 0.2636 (10/10; 0 failed) | 115.6–134.9 / 0.3322 (10/10; 0 failed) | 1.234 (10/10 pairs) | 1.289 (10/10 pairs) |
| ssconvert | 314.6–381.1 / 3.1249 (10/10; 0 failed) | 286.8–311.5 / 2.8042 (10/10; 0 failed) | 0.814 (10/10 pairs) | 0.910 (10/10 pairs) |
| ssh | 90.4–92.5 / 0.1518 (10/10; 0 failed) | 70.8–79.7 / 0.1075 (10/10; 0 failed) | 0.863 (10/10 pairs) | 0.716 (10/10 pairs) |
| stat | 86.2–87.8 / 0.1583 (10/10; 0 failed) | 51.4–59.0 / 0.0758 (10/10; 0 failed) | 0.653 (10/10 pairs) | 0.498 (10/10 pairs) |
| stdbuf | 90.3–92.9 / 0.1696 (10/10; 0 failed) | 65.9–68.7 / 0.0982 (10/10; 0 failed) | 0.731 (10/10 pairs) | 0.575 (10/10 pairs) |
| strings | 95.5–98.3 / 0.1966 (10/10; 0 failed) | 69.5–75.2 / 0.1268 (10/10; 0 failed) | 0.749 (10/10 pairs) | 0.643 (10/10 pairs) |
| svgo | 138.1–143.1 / 0.7444 (9/10; 1 failed) | 461.9–530.3 / 3.3352 (8/10; 2 failed) | 3.583 (8/10 pairs) | 4.518 (8/10 pairs) |
| tac | 88.4–93.2 / 0.1732 (10/10; 0 failed) | 61.9–71.1 / 0.0993 (10/10; 0 failed) | 0.744 (10/10 pairs) | 0.570 (10/10 pairs) |
| tail | 86.4–89.9 / 0.1545 (10/10; 0 failed) | 49.1–56.3 / 0.0748 (10/10; 0 failed) | 0.617 (10/10 pairs) | 0.510 (10/10 pairs) |
| tar | 92.0–94.3 / 0.1854 (10/10; 0 failed) | 58.3–62.5 / 0.1045 (10/10; 0 failed) | 0.656 (10/10 pairs) | 0.563 (10/10 pairs) |
| tesseract | 103.5–105.0 / 0.1581 (10/10; 0 failed) | 75.9–80.4 / 0.1191 (10/10; 0 failed) | 0.753 (10/10 pairs) | 0.743 (10/10 pairs) |
| timeout | 89.9–92.0 / 0.1638 (10/10; 0 failed) | 60.8–68.3 / 0.0953 (10/10; 0 failed) | 0.740 (10/10 pairs) | 0.578 (10/10 pairs) |
| touch | 84.0–86.2 / 0.1499 (10/10; 0 failed) | 48.9–56.1 / 0.0737 (10/10; 0 failed) | 0.637 (10/10 pairs) | 0.499 (10/10 pairs) |
| trash | 79.8–82.0 / 0.1271 (10/10; 0 failed) | 49.8–55.8 / 0.0646 (10/10; 0 failed) | 0.649 (10/10 pairs) | 0.518 (10/10 pairs) |
| tree | 87.5–90.6 / 0.1684 (10/10; 0 failed) | 54.8–60.2 / 0.0846 (10/10; 0 failed) | 0.657 (10/10 pairs) | 0.528 (10/10 pairs) |
| truncate | 86.1–88.9 / 0.1536 (10/10; 0 failed) | 60.2–66.5 / 0.0903 (10/10; 0 failed) | 0.743 (10/10 pairs) | 0.586 (10/10 pairs) |
| tsort | 83.6–86.2 / 0.1447 (10/10; 0 failed) | 48.3–54.5 / 0.0683 (10/10; 0 failed) | 0.617 (10/10 pairs) | 0.460 (10/10 pairs) |
| unalias | 77.0–79.6 / 0.1014 (10/10; 0 failed) | 44.6–51.1 / 0.0588 (10/10; 0 failed) | 0.643 (10/10 pairs) | 0.579 (10/10 pairs) |
| uname | 76.8–78.4 / 0.1068 (10/10; 0 failed) | 45.2–51.1 / 0.0603 (10/10; 0 failed) | 0.639 (10/10 pairs) | 0.565 (10/10 pairs) |
| unexpand | 86.0–90.1 / 0.1665 (10/10; 0 failed) | 61.2–65.0 / 0.0940 (10/10; 0 failed) | 0.721 (10/10 pairs) | 0.565 (10/10 pairs) |
| unix2dos | 90.3–93.1 / 0.1691 (10/10; 0 failed) | 65.8–75.7 / 0.1204 (10/10; 0 failed) | 0.785 (10/10 pairs) | 0.713 (10/10 pairs) |
| unrtf | 90.4–102.5 / 0.1807 (10/10; 0 failed) | 65.2–67.6 / 0.1027 (10/10; 0 failed) | 0.714 (10/10 pairs) | 0.570 (10/10 pairs) |
| unzip | 93.8–97.2 / 0.2104 (10/10; 0 failed) | 70.9–77.4 / 0.1242 (10/10; 0 failed) | 0.780 (10/10 pairs) | 0.589 (10/10 pairs) |
| versions | 92.5–94.5 / 0.1893 (10/10; 0 failed) | 50.9–59.1 / 0.0852 (10/10; 0 failed) | 0.595 (10/10 pairs) | 0.456 (10/10 pairs) |
| wc | 87.4–89.7 / 0.1582 (10/10; 0 failed) | 48.6–56.1 / 0.0745 (10/10; 0 failed) | 0.617 (10/10 pairs) | 0.483 (10/10 pairs) |
| wdiff | 77.3–80.0 / 0.1157 (10/10; 0 failed) | 49.0–54.1 / 0.0686 (10/10; 0 failed) | 0.662 (10/10 pairs) | 0.607 (10/10 pairs) |
| wget | 87.3–89.1 / 0.1589 (10/10; 0 failed) | 49.3–57.5 / 0.0830 (10/10; 0 failed) | 0.638 (10/10 pairs) | 0.512 (10/10 pairs) |
| which | 84.0–86.9 / 0.1459 (10/10; 0 failed) | 47.3–54.8 / 0.0709 (10/10; 0 failed) | 0.634 (10/10 pairs) | 0.491 (10/10 pairs) |
| whoami | 76.9–78.8 / 0.1027 (10/10; 0 failed) | 47.3–50.8 / 0.0596 (10/10; 0 failed) | 0.641 (10/10 pairs) | 0.579 (10/10 pairs) |
| wkhtmltopdf | 343.6–354.1 / 3.8972 (10/10; 0 failed) | 481.8–606.4 / 4.6534 (10/10; 0 failed) | 1.561 (10/10 pairs) | 1.254 (10/10 pairs) |
| xan | 96.8–112.5 / 0.2092 (10/10; 0 failed) | 71.1–75.6 / 0.1263 (10/10; 0 failed) | 0.670 (10/10 pairs) | 0.577 (10/10 pairs) |
| xmllint | 129.1–133.2 / 0.2537 (10/10; 0 failed) | 94.4–105.6 / 0.2188 (10/10; 0 failed) | 0.771 (10/10 pairs) | 0.860 (10/10 pairs) |
| xq | 182.3–206.0 / 0.9036 (10/10; 0 failed) | 160.8–179.9 / 1.1293 (10/10; 0 failed) | 0.856 (10/10 pairs) | 1.289 (10/10 pairs) |
| xxd | 82.1–84.6 / 0.1338 (10/10; 0 failed) | 64.6–68.5 / 0.0923 (10/10; 0 failed) | 0.814 (10/10 pairs) | 0.690 (10/10 pairs) |
| xz | 152.2–177.6 / 0.6556 (10/10; 0 failed) | 141.2–196.7 / 0.5875 (10/10; 0 failed) | 0.910 (10/10 pairs) | 0.893 (10/10 pairs) |
| yes | 77.5–79.7 / 0.1026 (10/10; 0 failed) | 45.5–51.6 / 0.0614 (10/10; 0 failed) | 0.645 (10/10 pairs) | 0.601 (10/10 pairs) |
| yq | 86.7–90.1 / 0.1796 (10/10; 0 failed) | 59.6–63.0 / 0.1206 (10/10; 0 failed) | 0.701 (10/10 pairs) | 0.711 (10/10 pairs) |
| zcmp | 89.5–91.7 / 0.1726 (10/10; 0 failed) | 63.6–71.6 / 0.1063 (10/10; 0 failed) | 0.764 (10/10 pairs) | 0.609 (10/10 pairs) |
| zdiff | 99.2–105.1 / 0.2350 (10/10; 0 failed) | 91.3–103.0 / 0.1786 (10/10; 0 failed) | 0.989 (10/10 pairs) | 0.751 (10/10 pairs) |
| zegrep | 97.1–102.0 / 0.2141 (10/10; 0 failed) | 69.4–78.5 / 0.1292 (10/10; 0 failed) | 0.768 (10/10 pairs) | 0.610 (10/10 pairs) |
| zfgrep | 97.6–101.0 / 0.2044 (10/10; 0 failed) | 70.3–77.0 / 0.1300 (10/10; 0 failed) | 0.751 (10/10 pairs) | 0.637 (10/10 pairs) |
| zgrep | 98.6–101.7 / 0.2032 (10/10; 0 failed) | 68.0–76.9 / 0.1303 (10/10; 0 failed) | 0.750 (10/10 pairs) | 0.633 (10/10 pairs) |
| zip | 100.7–106.6 / 0.2192 (10/10; 0 failed) | 81.6–87.9 / 0.1645 (10/10; 0 failed) | 0.821 (10/10 pairs) | 0.752 (10/10 pairs) |
| zless | 90.1–93.5 / 0.1750 (10/10; 0 failed) | 62.4–70.5 / 0.1024 (10/10; 0 failed) | 0.746 (10/10 pairs) | 0.609 (10/10 pairs) |
| zmore | 91.0–93.0 / 0.1793 (10/10; 0 failed) | 62.8–71.2 / 0.1035 (10/10; 0 failed) | 0.745 (10/10 pairs) | 0.605 (10/10 pairs) |
| zstd | 96.7–100.6 / 0.2246 (10/10; 0 failed) | 84.2–89.9 / 0.1511 (10/10; 0 failed) | 0.884 (10/10 pairs) | 0.674 (10/10 pairs) |

Failed trials are excluded from RSS/CPU ranges and paired ratios. Additional diagnostics never replace these original attempts.

- svgo / node: `runtime-pair-cold-08-node-svgo`. See its saved stderr and qualification record.
- svgo / bun: `runtime-pair-cold-04-bun-svgo`. See its saved stderr and qualification record.
- svgo / bun: `runtime-pair-cold-08-bun-svgo`. See its saved stderr and qualification record.

The observed Node and Bun SVGO failures report the Node guest active execution limit. Pinned SVGO 0.0.48 sets a 1000 ms active limit and 5000 ms deadline; Node guest 0.0.61 measures active segments using elapsed `performance.now()`, not OS process CPU. The failures occurred during high shared-host CPU pressure, which is correlation rather than proof of cause. Separate unchanged-work rechecks are recorded in svgo-limit-recheck-receipt.json; they do not erase the failure.

Published JavaScript packages can contain native or WASM kernels. This table compares deployment runtimes, not pure language implementations. Supplied service adapters measure only local work, excluding network/service/inference CPU. All outputs use the original complete driver assertions plus independent validators where available; PDF rasterization checks all pages.

The media adapter explicitly requests 16 kHz. The first additional oracle incorrectly assumed the core ffmpeg task’s 8 kHz; both unchanged engines pass a corrected check of every PCM byte and full WAV parameters. Those original two qualification failures remain preserved as harness errors, not engine failures.

Sources: runtime-pair-cold-receipt.json, runtime-pair-cases.json, runtime-pair-qualification-receipt.json and runtime-pair-media-oracle-correction.json. Every successful and failed run key is recorded in runtime-pair-summary.json.

Driver identity is frozen within this paired cohort. Sixteen core cases use a later driver than their earlier reference run: its only change adds MuPDF page capture, and none of those sixteen cases invokes MuPDF. The new Node/Bun pair uses identical bytes; older Node costs remain separate. The historical field `originalSourceSha256` means the driver frozen during pair preparation. [Exact old/new driver lineage](runtime-pair-driver-lineage.json) records both digests and the inspected change; no identical parse/compile cost is claimed between different script bytes.

Supporting evidence: [runtime-pair-cases.json](runtime-pair-cases.json) · [runtime-pair-cold-receipt.json](runtime-pair-cold-receipt.json) · [runtime-pair-media-oracle-correction.json](runtime-pair-media-oracle-correction.json) · [runtime-pair-qualification-receipt.json](runtime-pair-qualification-receipt.json) · [svgo-limit-recheck-receipt.json](svgo-limit-recheck-receipt.json).
