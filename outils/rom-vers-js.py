#!/usr/bin/env python3
"""rom-vers-js.py — fabrique rom-to8d.js à partir du fichier to8d.rom (81920 octets).

Usage : python3 outils/rom-vers-js.py to8d.rom rom-to8d.js
"""
import base64, sys

if len(sys.argv) != 3:
    sys.exit(__doc__)
rom = open(sys.argv[1], 'rb').read()
if len(rom) != 81920 or rom[1:6] != b'BASIC':
    sys.exit("Ce fichier n'est pas la ROM du TO8D (81920 octets, commençant par le BASIC 512).")
with open(sys.argv[2], 'w', encoding='utf-8') as f:
    f.write('/* ROM du Thomson TO8D (80 Ko : BASIC 512, BASIC 1.0, menu et moniteur), encodée en base64 */\n')
    f.write('var TO8D_ROM = "' + base64.b64encode(rom).decode('ascii') + '";\n')
print('%s écrit (%d octets de ROM)' % (sys.argv[2], len(rom)))
