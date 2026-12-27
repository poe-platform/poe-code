import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createPrintfCommand } from 'safe-bash-command-printf';
import { CommandRegistry, DurableExecution } from './index.js';

// Recorded Bash results; unit tests do not invoke a reference shell.
const cases = [
  {
    "name": "group redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do { printf 'body:%s\n' \"$x\"; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:1:0\n",
    "stderr": "handler:1:0\nbody:0\n"
  },
  {
    "name": "group redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do { printf 'body:%s\n' \"$x\"; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:2:0\n",
    "stderr": "handler:1:0\nbody:0\nhandler:2:0\nbody:0\n"
  },
  {
    "name": "group multiple redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do { printf first; printf second; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:1:0\n",
    "stderr": "handler:1:0\n"
  },
  {
    "name": "group multiple redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do { printf first; printf second; } >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:2:0\n",
    "stderr": "handler:1:0\nhandler:2:0\n"
  },
  {
    "name": "if redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do if ((x++)); then printf branch; fi >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:1:1:1\n",
    "stderr": "handler:1:0\n"
  },
  {
    "name": "if redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do if ((x++)); then printf branch; fi >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:2:2\n",
    "stderr": "handler:1:0\nhandler:2:1\n"
  },
  {
    "name": "case redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$((x++))\" in *) printf 'body:%s\n' \"$x\";; esac >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:1:1\n",
    "stderr": "handler:1:1\nbody:1\n"
  },
  {
    "name": "case redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$((x++))\" in *) printf 'body:%s\n' \"$x\";; esac >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:2:2\n",
    "stderr": "handler:1:1\nbody:1\nhandler:2:2\nbody:2\n"
  },
  {
    "name": "case subject break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) printf 'body:%s\n' \"$x\";; esac; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nbody:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "case subject continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) printf 'body:%s\n' \"$x\";; esac; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nbody:0\nhandler:2:0\nbody:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "case pattern break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case 7 in \"$(kill -USR1 $$; printf 7)\") printf 'body:%s\n' \"$x\";; esac; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nbody:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "case pattern continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case 7 in \"$(kill -USR1 $$; printf 7)\") printf 'body:%s\n' \"$x\";; esac; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nbody:0\nhandler:2:0\nbody:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "eval argument break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do eval \"$(kill -USR1 $$; printf 'printf body')\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "eval argument continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do eval \"$(kill -USR1 $$; printf 'printf body')\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nhandler:2:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "source input break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do source /dev/stdin <<< \"$(kill -USR1 $$; printf 'printf body')\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "source input continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do source /dev/stdin <<< \"$(kill -USR1 $$; printf 'printf body')\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nhandler:2:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "while redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do while ((x++<1)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:1\nafter:2:2\nfinal:0:2:2\n",
    "stderr": "handler:1:0\nhandler:2:1\n"
  },
  {
    "name": "while redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do while ((x++<1)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:2\nafter:2:3\nfinal:0:2:3\n",
    "stderr": "handler:1:0\nhandler:2:2\n"
  },
  {
    "name": "until redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do until ((x++>=1)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:1\nafter:2:2\nfinal:0:2:2\n",
    "stderr": "handler:1:0\nhandler:2:1\n"
  },
  {
    "name": "until redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do until ((x++>=1)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:2\nafter:2:3\nfinal:0:2:3\n",
    "stderr": "handler:1:0\nhandler:2:2\n"
  },
  {
    "name": "if condition break",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do if [[ \"$(kill -USR1 $$; printf 7)\" = 7 ]]; then printf body; fi; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "if condition continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do if [[ \"$(kill -USR1 $$; printf 7)\" = 7 ]]; then printf body; fi; printf 'after:%s:%s\n' \"$i\" \"$x\"; done; printf 'final:%s:%s:%s\n' \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nhandler:2:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "case empty redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$((x++))\" in *) ;; esac >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nfinal:0:1:1\n",
    "stderr": ""
  },
  {
    "name": "case empty redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$((x++))\" in *) ;; esac >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nhandler:2:2\nfinal:0:2:2\n",
    "stderr": ""
  },
  {
    "name": "case unmatched redirect break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$((x++))\" in 9) printf BAD;; esac >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nfinal:0:1:1\n",
    "stderr": ""
  },
  {
    "name": "case unmatched redirect continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$((x++))\" in 9) printf BAD;; esac >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nhandler:2:2\nfinal:0:2:2\n",
    "stderr": ""
  },
  {
    "name": "case empty fallthrough break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) ;& 8) printf \"body:%s\\n\" \"$x\";; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nbody:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "case empty fallthrough continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) ;& 8) printf \"body:%s\\n\" \"$x\";; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nbody:0\nhandler:2:0\nbody:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "case pattern effects break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in \"$((x++))\") printf BAD;; 7) printf \"body:%s\\n\" \"$x\";; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1\nfinal:0:1:1\n",
    "stderr": ""
  },
  {
    "name": "case pattern effects continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in \"$((x++))\") printf BAD;; 7) printf \"body:%s\\n\" \"$x\";; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1\nhandler:2:2\nbody:2\nfinal:0:2:2\n",
    "stderr": ""
  },
  {
    "name": "case retest effects break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) ;;& \"$((x++))\") printf BAD;; 7) printf \"body:%s\\n\" \"$x\";; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1\nfinal:0:1:1\n",
    "stderr": ""
  },
  {
    "name": "case retest effects continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) ;;& \"$((x++))\") printf BAD;; 7) printf \"body:%s\\n\" \"$x\";; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:1\nbody:1\nhandler:2:2\nbody:2\nfinal:0:2:2\n",
    "stderr": ""
  },
  {
    "name": "case multiple body break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) printf first; printf second;; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:0:1:0\n",
    "stderr": ""
  },
  {
    "name": "case multiple body continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) printf first; printf second;; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nhandler:2:0\nfinal:0:2:0\n",
    "stderr": ""
  },
  {
    "name": "group here string break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do { read x; } <<< \"$(kill -USR1 $$; printf 7)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:0:1:7\n",
    "stderr": ""
  },
  {
    "name": "group here string continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do { read x; } <<< \"$(kill -USR1 $$; printf 7)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nhandler:2:7\nfinal:0:2:7\n",
    "stderr": ""
  },
  {
    "name": "group nested loop break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do { for x in 7 8; do printf \"body:%s\\n\" \"$x\"; done; } >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:7\nafter:2:7\nfinal:0:2:7\n",
    "stderr": "handler:1:0\nhandler:2:7\n"
  },
  {
    "name": "group nested loop continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do { for x in 7 8; do printf \"body:%s\\n\" \"$x\"; done; } >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:8\nafter:2:8\nfinal:0:2:8\n",
    "stderr": "handler:1:0\nbody:8\nhandler:2:8\nbody:8\n"
  },
  {
    "name": "if multiple condition break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do if ((x++)); ((x++)); then printf body; fi >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:1:0\n",
    "stderr": "handler:1:0\n"
  },
  {
    "name": "if multiple condition continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do if ((x++)); ((x++)); then printf body; fi >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "final:0:2:0\n",
    "stderr": "handler:1:0\nhandler:2:0\n"
  },
  {
    "name": "while multiple condition break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do while ((x++)); ((x<2)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:0\nafter:2:0\nfinal:0:2:0\n",
    "stderr": "handler:1:0\nhandler:2:0\n"
  },
  {
    "name": "while multiple condition continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do while ((x++)); ((x<2)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:2\nafter:2:3\nfinal:0:2:3\n",
    "stderr": "handler:1:0\nbodyhandler:2:2\n"
  },
  {
    "name": "until multiple condition break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do until ((x++)); ((x>=2)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:0\nafter:2:0\nfinal:0:2:0\n",
    "stderr": "handler:1:0\nhandler:2:0\n"
  },
  {
    "name": "until multiple condition continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do until ((x++)); ((x>=2)); do printf body; done >&\"$(kill -USR1 $$; printf 2)\"; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "after:1:0\nafter:2:0\nfinal:0:2:0\n",
    "stderr": "handler:1:0\nhandler:2:0\n"
  },
  {
    "name": "case subscript condition break",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; break' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) ((x++));; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nfinal:1:1:1\n",
    "stderr": ""
  },
  {
    "name": "case subscript condition continue",
    "source": "x=0; trap 'printf \"handler:%s:%s\\n\" \"$i\" \"$x\"; continue' USR1; for i in 1 2; do case \"$(kill -USR1 $$; printf 7)\" in 7) ((x++));; esac; printf \"after:%s:%s\\n\" \"$i\" \"$x\"; done; printf \"final:%s:%s:%s\\n\" \"$?\" \"$i\" \"$x\"",
    "status": 0,
    "stdout": "handler:1:0\nhandler:2:1\nfinal:0:2:2\n",
    "stderr": ""
  }
];

for (const fixture of cases) for (const restore of [false, true]) test(`compound trap transfers: ${fixture.name}, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([createPrintfCommand()]);
  let execution = new DurableExecution(fixture.source, { fs, commands, env: { LC_ALL: 'C' } });
  try {
    if (!restore) await execution.run();
    else for (let count = 0; count < 1000 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(fixture.source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, fixture.status);
    assert.equal(new TextDecoder().decode(execution.result.stdout), fixture.stdout);
    assert.equal(new TextDecoder().decode(execution.result.stderr), fixture.stderr);
  } finally { await fs.destroy(); }
});

for (const compound of ['group', 'if', 'case'] as const) for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP', 'abort'] as const) test(`admitted ${compound} transfer survives recovery: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('2')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const body = compound === 'group' ? '{ record body "$x"; }' : compound === 'if' ? 'if ((x++)); then record bad; fi' : 'case "$((x++))" in *) record body "$x";; esac';
  const source = `x=0; trap 'record signal "$?" "$x"; break' USR1; trap 'record host "$i" "$x"' USR2; for i in 1 2; do ${body} >&"$(kill -USR1 $$; value)"; record after; done; record final "$?" "$i" "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 300; count++) {
      const event = await execution.step();
      if (event.kind === 'trap-leave' && event.signal === 'USR1') { reached = true; break; }
    }
    const initial = [['signal', '0', compound === 'case' ? '1' : '0']];
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, initial);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    const owner = saved.frames.findIndex((frame: { loopFlow?: unknown }) => frame.loopFlow !== undefined);
    assert.ok(owner > 0); assert.equal(saved.frames[owner - 1].kind, compound);
    assert.equal(saved.frames[owner - 1].phase, compound === 'if' ? 'condition' : 'body');
    assert.equal(saved.frames[owner].loopFlow.breaks, 1); assert.equal(saved.frames[owner].loopFlow.admitted, true);
    const invalid = JSON.parse(snapshot); invalid.frames[owner - 1].phase = 'enter';
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    execution = DurableExecution.restore(source, snapshot, { fs, commands, signal: controller.signal });
    if (action === 'abort') {
      const reason = new Error('compound transfer cancelled'); controller.abort(reason);
      await assert.rejects(execution.run(), error => error === reason);
      assert.deepEqual(rows, initial); assert.equal(effects, 1);
      execution = DurableExecution.restore(source, snapshot, { fs, commands });
    } else if (action === 'host') execution.deliverSignal('USR2');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    const completed = [...action === 'host' ? [['host', '1', compound === 'case' ? '1' : '0']] : [],
      ...compound === 'if' ? [] : [['body', compound === 'case' ? '1' : '0']], ['final', compound === 'if' ? '1' : '0', '1', compound === 'group' ? '0' : '1']];
    assert.deepEqual(rows, [...initial, ...action === 'KILL' || action === 'TERM' ? [] : completed]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

for (const action of ['resume', 'host', 'TERM', 'KILL', 'STOP'] as const) test(`case header retains deferred shell signals through pattern evaluation: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = []; let effects = 0;
  const commands = new CommandRegistry([
    { name: 'value', async execute(context) { effects++; await context.stdout.write(new TextEncoder().encode('7')); return { exitCode: 0 }; } },
    { name: 'record', execute(context) { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `x=0; trap 'record signal "$x"; break' USR1; for i in 1 2; do case "$(kill -USR1 $$; value)" in "$((x++))") record bad;; 7) record body "$x";; esac; done; record final "$x"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    let reached = false;
    for (let count = 0; count < 200; count++) {
      if ((await execution.step()).kind === 'before-case-pattern') { reached = true; break; }
    }
    assert.ok(reached); assert.equal(effects, 1); assert.deepEqual(rows, []);
    const snapshot = execution.snapshot(), saved = JSON.parse(snapshot);
    assert.deepEqual(saved.signals, ['USR1']); assert.deepEqual(saved.shellSignals, ['USR1']);
    const owner = saved.frames.findIndex((frame: { deferredSignals?: string[] }) => frame.deferredSignals?.includes('USR1'));
    assert.ok(owner >= 0); assert.equal(saved.frames[owner + 1].kind, 'case');
    for (const deferredSignals of [[], null, 'USR1', ['USR1', 'USR1'], ['EXIT']]) {
      const invalid = JSON.parse(snapshot); invalid.frames[owner].deferredSignals = deferredSignals;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands }), /Invalid durable shell snapshot/);
    }
    execution = DurableExecution.restore(source, snapshot, { fs, commands });
    if (action === 'host') execution.deliverSignal('USR1');
    else if (action !== 'resume') execution.deliverSignal(action);
    if (action === 'STOP') {
      assert.equal((await execution.step()).kind, 'signal');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands }); execution.deliverSignal('CONT');
    }
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, directoryChecks: execution.directoryChecks, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.equal(execution.result.exitCode, action === 'KILL' ? 137 : action === 'TERM' ? 143 : 0);
    assert.deepEqual(rows, action === 'KILL' || action === 'TERM' ? [] : action === 'host' ? [['signal', '0'], ['final', '0']] : [['signal', '1'], ['body', '1'], ['final', '1']]);
    assert.equal(new TextDecoder().decode(execution.result.stderr), '');
  } finally { await fs.destroy(); }
});

