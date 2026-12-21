#include <stdio.h>
#include <string.h>
int fc_list_main(int argc, char **argv);
int fc_match_main(int argc, char **argv);
int fc_scan_main(int argc, char **argv);
int fc_query_main(int argc, char **argv);
int fc_cache_main(int argc, char **argv);
int fc_pattern_main(int argc, char **argv);
int main(int argc, char **argv) {
    if (argc < 2) return 1;
    if (!strcmp(argv[1], "fc-list")) return fc_list_main(argc - 1, argv + 1);
    if (!strcmp(argv[1], "fc-match")) return fc_match_main(argc - 1, argv + 1);
    if (!strcmp(argv[1], "fc-scan")) return fc_scan_main(argc - 1, argv + 1);
    if (!strcmp(argv[1], "fc-query")) return fc_query_main(argc - 1, argv + 1);
    if (!strcmp(argv[1], "fc-cache")) return fc_cache_main(argc - 1, argv + 1);
    if (!strcmp(argv[1], "fc-pattern")) return fc_pattern_main(argc - 1, argv + 1);
    fputs("Unknown Fontconfig command\n", stderr);
    return 1;
}
