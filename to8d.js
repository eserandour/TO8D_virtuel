/* Thomson TO8D — émulation de la machine (TO8D virtuel)
   Processeur 6809E à 1 MHz, 512 Ko de RAM, ROM 80 Ko (BASIC 512 / BASIC 1.0 / moniteur),
   gate array (palette 4096 couleurs, modes vidéo, pages), 6846, PIA 6821, lecteur de disquette
   (opérations DKCO servies directement depuis l'image .FD), clavier (routine du moniteur interceptée). */
(function (root) {
'use strict';
var CPU = root.CPU6809 || (typeof require !== 'undefined' ? require('./cpu6809.js') : null);

var RAM_SIZE = 0x80000, ROM_BASE = 0x80000, EMPTY = 0x94000, CART_BASE = 0x96000, MEM_SIZE = 0xA6000; // cartouche : 64 Ko au plus
var CYCLES_PER_LINE = 64, LINES = 312, CYCLES_PER_FRAME = CYCLES_PER_LINE * LINES; // 19 968
var FIRST_LINE = 56; // première ligne de la zone utile (200 lignes)
var BW = 16, BH = 16; // bordures de l'image rendue (pixels doublés : 640 x 400 + bordure)

function TO8D(rom) {
  var self = this;
  this.mem = new Uint8Array(MEM_SIZE);
  this.mem.set(rom, ROM_BASE);
  this.kbTables();
  for (var i = EMPTY; i < MEM_SIZE; i++) this.mem[i] = 0xFF;
  this.slot = new Int32Array(8);     // base de chaque tranche de 8 Ko
  this.wslot = new Int32Array(8);    // base en écriture (-1 = pas d'écriture directe)
  this.cpu = new CPU(function (a) { return self.read(a); }, function (a, v) { self.write(a, v); });
  this.disk = null; this.diskDirty = false;
  this.keys = []; this.held = []; this.onDisk = null;
  this.palette = new Uint16Array(16);
  this.palRGB = new Uint32Array(16);
  this.unknownModes = {};
  this.sound = null; // fonction(cycle, niveau 0..63)
  this.diskTiming = true; // vitesse réelle du lecteur de disquette
  this.headTrack = 0;
  this.dac = 0;
  this.fb = new Uint32Array(TO8D.WIDTH * TO8D.HEIGHT);
  this.installTraps();
  this.hardReset();
}
var P = TO8D.prototype;

P.hardReset = function () {
  var m = this.mem; for (var i = 0; i < RAM_SIZE; i++) m[i] = (i & 0x80) ? 0xFF : 0x00;
  this.reset();
};

P.reset = function () {
  // 6846
  this.csr = 0; this.pcr = 0; this.ddrc = 0; this.prc = 0; this.tcr = 1;
  this.tlatch = 0xFFFF; this.tcount = 0xFFFF; this.tsub = 0; this.csrRead = false;
  // PIA système et PIA musique/jeux
  this.pia = [{ ddra: 0, ora: 0, cra: 0, ddrb: 0, orb: 0, crb: 0, fa: 0, fb: 0 }, { ddra: 0, ora: 0, cra: 0, ddrb: 0, orb: 0, crb: 0, fa: 0, fb: 0 }];
  this.mouseReset(); if (!this.joy) this.joyReset();
  this.lp = { on: !!(this.lp && this.lp.on), x: this.lp ? this.lp.x : -1, y: this.lp ? this.lp.y : -1,
              bouton: !!(this.lp && this.lp.bouton), compteur: 0, e6: 0, e7: 0, drapeau: false, vu: 0 };
  // gate array
  this.palIdx = 0; this.lgamod = 0; this.lsys2 = 0; this.ramReg = 0; this.cartReg = 0; this.sys1 = 0;
  this.romBank = 0; this.cartBank = 0; this.lpMode = false; this.kbdAckAt = 0; this.nextKeyAt = 0; this.keyDownUntil = 0; this.nextMouse = 0; this.lastDisk = -1e9; this.waitInput = 0; this.pasteMode = false;
  this.kb = { etat: 0, bits: null, i: 0, front: 0, t0: 0, legacy: 0 };
  this.updateMap();
  this.frameCycle = 0; this.rl = 0; this.rc = 0;
  this.cpu.irq = this.cpu.firq = false;
  this.cpu.reset();
};

/* ---------------- carte mémoire ---------------- */
P.updateMap = function () {
  var s = this.slot, w = this.wslot, base;
  // 0000-3FFF : espace cartouche
  if (this.cartReg & 0x20) {
    base = (this.cartReg & 31) * 0x4000;
    s[0] = base; s[1] = base + 0x2000;
    w[0] = (this.cartReg & 0x40) ? s[0] : -1; w[1] = (this.cartReg & 0x40) ? s[1] : -1;
  } else if (this.portC() & 0x04) {
    base = ROM_BASE + this.romBank * 0x4000; s[0] = base; s[1] = base + 0x2000; w[0] = w[1] = -1;
  } else if (this.cart) { // cartouche (P2 = 0) : 16 Ko par banque, choisie en écrivant en $0000-$0003
    base = CART_BASE + (this.cartBank % this.cartBanks) * 0x4000; s[0] = base; s[1] = base + 0x2000; w[0] = w[1] = -1;
  } else { s[0] = s[1] = EMPTY; w[0] = w[1] = -1; }
  // 4000-5FFF : page vidéo 0, forme (bit 0 du PRC à 1) ou couleur
  s[2] = w[2] = (this.portC() & 1) ? 0x0000 : 0x2000;
  // 6000-9FFF : RAM système (page 1)
  s[3] = w[3] = 0x4000 + 0x2000; s[4] = w[4] = 0x4000;
  // A000-DFFF : page de données
  var pg;
  if (this.sys1 & 0x10) pg = this.ramReg & 31;
  else {
    var v = this.pia[0].orb & 0xF8, t = { 0xF0: 2, 0xE8: 3, 0x18: 4, 0x58: 5, 0x98: 6, 0xD8: 7 };
    pg = (v in t) ? t[v] : (this.dataPage || 2);
  }
  this.dataPage = pg;
  s[5] = w[5] = pg * 0x4000 + 0x2000; s[6] = w[6] = pg * 0x4000;
  // E000-FFFF : moniteur (2 banques)
  s[7] = ROM_BASE + 0x10000 + ((this.portC() & 0x10) ? 0x2000 : 0); w[7] = -1;
  this.monBank = (this.portC() & 0x10) ? 1 : 0;
};

P.portC = function () { // sorties du port C du 6846 + entrées
  // bits 0, 2, 4, 5 : sorties câblées (page vidéo, ROM interne, banque moniteur, acquittement clavier)
  // bit 1 : interrupteur du crayon optique (1 = appuyé) ; bit 3 : la majuscule est déjà dans la trame clavier
  var inputs = 0xC8 | (this.lp && this.lp.on && this.lp.bouton ? 2 : 0);
  return (this.prc & 0x35) | (inputs & ~0x35);
};

P.read = function (a) {
  var sl = a >> 13;
  if (sl === 7 && (a & 0xFFC0) === 0xE7C0) return this.ioRead(a);
  return this.mem[this.slot[sl] + (a & 0x1FFF)];
};
P.write = function (a, v) {
  var sl = a >> 13;
  if (sl === 7) { if ((a & 0xFFC0) === 0xE7C0) this.ioWrite(a, v); return; }
  var w = this.wslot[sl];
  if (w >= 0) {
    var ph = w + (a & 0x1FFF);
    if (((ph >> 14) === ((this.lsys2 >> 6) & 3)) && this.mem[ph] !== v) this.catchUp(); // mémoire affichée
    this.mem[ph] = v; return;
  }
  if (sl < 2) { // commutation de banque ROM interne / cartouche
    if (!(this.cartReg & 0x20) && a < 0x2000) {
      if (this.portC() & 4) this.romBank = a & 3; else this.cartBank = a & 3;
      this.updateMap();
    }
  }
};

/* ---------------- entrées / sorties ---------------- */
P.ioRead = function (a) {
  switch (a) {
    case 0xE7C0: case 0xE7C4: this.csrRead = true; return this.csrValue();
    case 0xE7C1: return this.pcr;
    case 0xE7C2: return this.ddrc;
    case 0xE7C3: if (this.csrRead) { this.csr &= ~0x02; this.updateIrq(); } return this.portC();
    case 0xE7C5: return this.tcr;
    case 0xE7C6: if (this.csrRead) { this.csr &= ~1; this.csrRead = false; this.updateIrq(); } return (this.tcount >> 8) & 0xFF;
    case 0xE7C7: return this.tcount & 0xFF;
    case 0xE7C8: case 0xE7C9: case 0xE7CC: case 0xE7CD: {
      var p = this.pia[(a >> 2) & 1], b = a & 1;
      if (b) { if (!(p.crb & 4)) return p.ddrb; p.fb = 0; this.updateIrq(); return (p.orb & p.ddrb) | (this.piaInput(a) & ~p.ddrb); }
      if (!(p.cra & 4)) return p.ddra; p.fa = 0; this.updateIrq(); return (p.ora & p.ddra) | (this.piaInput(a) & ~p.ddra);
    }
    case 0xE7CA: case 0xE7CE: { var pa = this.pia[(a >> 2) & 1]; return (pa.cra & 0x3F) | pa.fa; }
    case 0xE7CB: case 0xE7CF: { var pb = this.pia[(a >> 2) & 1]; return (pb.crb & 0x3F) | pb.fb; }
    case 0xE7DA: { var e = this.palette[this.palIdx >> 1], r = (this.palIdx & 1) ? ((e >> 8) & 0x1F) : (e & 0xFF); this.palIdx = (this.palIdx + 1) & 31; return r; }
    case 0xE7DB: return this.palIdx;
    case 0xE7DC: return this.lgamod;
    case 0xE7DD: return this.lsys2;
    case 0xE7E4: return this.lpMode ? (this.lp.compteur >> 8) & 0xFF : this.lsys2 & 0xF0;
    case 0xE7E5: // poids faibles du compteur du crayon : relâche FIRQ et baisse le drapeau
      if (!this.lpMode) return this.ramReg;
      this.lp.drapeau = false; this.cpu.firq = false; return this.lp.compteur & 0xFF;
    case 0xE7E6: return this.lpMode ? this.lp.e6 : this.cartReg;
    case 0xE7E7: {
      var c = this.frameCycle, line = (c / CYCLES_PER_LINE) | 0, col = c % CYCLES_PER_LINE;
      var inFrame = line >= FIRST_LINE && line < FIRST_LINE + 200;
      var inLine = col >= 12 && col < 52; // INILN : fenêtre horizontale, sur toutes les lignes (manuel p. 116)
      return (inFrame ? 0x80 : 0) | this.lp.e7 | (inLine ? 0x20 : 0) | (this.lp.drapeau ? 2 : 0) | (this.lpMode ? 1 : 0);
    }
    default: return 0xFF;
  }
};
P.piaInput = function (a) {
  if (a === 0xE7C8) return (this.held.length || this.cpu.cycles < this.keyDownUntil) ? 0xFF : 0xFE; // bit 0 : KTEST
  var mo = this.mouse, j0 = this.joy[0], j1 = this.joy[1];
  if (a === 0xE7CC) { // PA0-3 : manette 0 (nord, sud, ouest, est ; 0 = contact) ou souris ; PA4-7 : manette 1
    var bas = mo.on ? ((mo.yb << 3) | (mo.xb << 2) | (mo.b2 ? 0 : 2) | (mo.b1 ? 0 : 1)) : (~j0.dir & 15);
    return ((~j1.dir & 15) << 4) | bas;
  }
  if (a === 0xE7CD) { // PB2 : bouton B manette 0 (ou XA), PB3 : bouton B manette 1, PB6 : bouton A manette 0
    var pb2 = mo.on ? mo.xa : (j0.b ? 0 : 1), pb6 = mo.on ? mo.ya : (j0.a ? 0 : 1); // (ou YA), PB7 : bouton A manette 1
    return (this.dac & 0x33) | (pb2 << 2) | ((j1.b ? 0 : 1) << 3) | (pb6 << 6) | ((j1.a ? 0 : 1) << 7);
  }
  return 0xFF;
};
P.csrValue = function () {
  var v = this.csr & 0x07, irq = ((v & 1) && (this.tcr & 0x40)) || ((v & 2) && (this.pcr & 1));
  return v | (irq ? 0x80 : 0);
};
/* ---------------- manettes ----------------
   Deux manettes Thomson (Manuel technique, p. 135-137) : contacts nord, sud, ouest, est sur le port A du PIA
   musique et jeux (PA0-3 manette 0, prise avant partagée avec la souris ; PA4-7 manette 1), boutons d'action
   A et B sur PB6/PB2 (manette 0) et PB7/PB3 (manette 1), actifs à 0, qui lèvent aussi CA2/CA1 et CB2/CB1.
   dir : bit 0 nord, bit 1 sud, bit 2 ouest, bit 3 est (1 = poussé). */
P.joyReset = function () { this.joy = [{ dir: 0, a: false, b: false }, { dir: 0, a: false, b: false }]; };
P.setJoy = function (n, dir, a, b) {
  var j = this.joy[n], p = this.pia[1];
  if (n === 0 && this.mouse.on) { j.dir = 0; j.a = j.b = false; return; }
  dir &= 15; if ((dir & 3) === 3) dir &= ~3; if ((dir & 12) === 12) dir &= ~12; // pas nord et sud à la fois
  var front = function (avant, apres, cr, haut, drapeau, ctrl2) { // haut : bit du front choisi dans cr
    if (avant === apres) return 0;
    var montant = !apres; // bouton relâché : la ligne remonte à 1
    if (ctrl2 && (cr & 0x20)) return 0; // CA2 / CB2 en sortie
    return ((cr & haut) !== 0) === montant ? drapeau : 0;
  };
  if (n === 0) { p.fa |= front(j.b, !!b, p.cra, 2, 0x80, false) | front(j.a, !!a, p.cra, 0x10, 0x40, true); }
  else { p.fb |= front(j.b, !!b, p.crb, 2, 0x80, false) | front(j.a, !!a, p.crb, 0x10, 0x40, true); }
  j.dir = dir; j.a = !!a; j.b = !!b;
  this.updateIrq();
};
P.piaIrq = function () { // PIA musique et jeux : CA1, CA2 (souris, boutons de la manette 0)
  var p = this.pia[1];
  return ((p.fa & 0x80) && (p.cra & 1)) || ((p.fa & 0x40) && (p.cra & 8) && !(p.cra & 0x20)) ||
         ((p.fb & 0x80) && (p.crb & 1)) || ((p.fb & 0x40) && (p.crb & 8) && !(p.crb & 0x20));
};
P.updateIrq = function () { this.cpu.irq = !!(this.csrValue() & 0x80) || !!this.piaIrq(); };

P.ioWrite = function (a, v) {
  switch (a) {
    case 0xE7C1: this.kbPcr(this.pcr, v); this.pcr = v; this.updateIrq(); break;
    case 0xE7C2: this.ddrc = v; this.updateMap(); break;
    case 0xE7C3:
      // front descendant du bit 5 : le microcontrôleur clavier (6804) répond par une impulsion sur CP1
      if (!(v & 0x20) && this.kb.etat === 1) this.kbEmettre(); else if ((this.prc & 0x20) && !(v & 0x20)) this.kbdAckAt = this.cpu.cycles + 150;
      if (!(this.prc & 0x20) && (v & 0x20) && this.kb.etat === 2) { this.kb.etat = 0; this.kb.front = 0; this.nextKeyAt = this.cpu.cycles + 8000;
        if (this.kb.colle) { this.kb.colle = false; this.waitInput = this.cpu.cycles || 1; } } // collage : attendre que le BASIC redemande une ligne
      this.prc = v; this.updateMap(); break;
    case 0xE7C5: this.tcr = v; if (v & 1) { this.tcount = this.tlatch; this.csr &= ~1; } this.updateIrq(); break;
    case 0xE7C6: this.tlatchMsb = v; break;
    case 0xE7C7:
      this.tlatch = ((this.tlatchMsb || 0) << 8) | v; this.tcount = this.tlatch; this.tsub = 0;
      this.csr &= ~1; this.updateIrq(); break;
    case 0xE7C8: case 0xE7C9: case 0xE7CC: case 0xE7CD: {
      var p = this.pia[(a >> 2) & 1];
      if (a & 1) { if (p.crb & 4) p.orb = v; else p.ddrb = v; }
      else { if (p.cra & 4) p.ora = v; else p.ddra = v; }
      if (a === 0xE7C9 && !(this.sys1 & 0x10)) this.updateMap();
      if (a === 0xE7CD && (p.crb & 4)) { this.dac = v & 0x3F; if (this.sound) this.sound(this.cpu.cycles, this.dac); }
      break;
    }
    case 0xE7CA: case 0xE7CE: this.pia[(a >> 2) & 1].cra = v; break;
    case 0xE7CB: case 0xE7CF: this.pia[(a >> 2) & 1].crb = v; break;
    case 0xE7DA: {
      this.catchUp();
      var i = this.palIdx >> 1, e = this.palette[i];
      if (this.palIdx & 1) e = (e & 0x00FF) | ((v & 0x1F) << 8); else e = (e & 0xFF00) | v;
      this.palette[i] = e; this.palIdx = (this.palIdx + 1) & 31; this.updatePal(i); break;
    }
    case 0xE7DB: this.palIdx = v & 31; break;
    case 0xE7DC:
      this.catchUp(); this.lgamod = v;
      if (!(v in MODES) && !this.unknownModes[v]) { this.unknownModes[v] = 1; if (root.console) console.warn('TO8D : mode vidéo inconnu', v.toString(16)); }
      break;
    case 0xE7DD: this.catchUp(); this.lsys2 = v; break;
    case 0xE7E4: this.lpMode = !!(v & 1); break;
    case 0xE7E5: this.ramReg = v; if (this.sys1 & 0x10) this.updateMap(); break;
    case 0xE7E6: this.cartReg = v; this.updateMap(); break;
    case 0xE7E7: this.sys1 = v; this.updateMap(); break;
  }
};

/* ---------------- palette ---------------- */
// intensités des 16 niveaux du circuit de palette EF9369 (non linéaires, identiques pour le rouge, le vert
// et le bleu), relevées sur des copies d'écran de DCMOTO 2026.01.14 (mire NIVEAUX.BAS, 16 aplats par composante)
var LEVEL = [0, 97, 122, 143, 158, 171, 184, 194, 204, 212, 219, 227, 235, 242, 250, 255];
P.updatePal = function (i) {
  var e = this.palette[i], r = LEVEL[e & 15], g = LEVEL[(e >> 4) & 15], b = LEVEL[(e >> 8) & 15];
  this.palRGB[i] = 0xFF000000 | (b << 16) | (g << 8) | r; // ABGR pour ImageData
};

/* ---------------- temporisateur 6846 ---------------- */
P.clock = function (n) {
  this.frameCycle += n;
  // balayage : l'image est dessinée au fil du faisceau (au plus tard à chaque fin de ligne, et juste avant
  // tout changement de palette, de mode, de cadre ou de la mémoire affichée : effets au milieu d'une ligne)
  if (this.frameCycle >= (this.rl + 1) * CYCLES_PER_LINE) this.catchUp();
  if (this.lpMode && this.lp.on && this.lp.x >= 0) this.lightPenTick();
  if (this.frameCycle >= CYCLES_PER_FRAME) { this.frameCycle -= CYCLES_PER_FRAME; this.rl = 0; this.rc = 0; this.lp.vu = 0; }
  if (this.kbdAckAt && this.cpu.cycles >= this.kbdAckAt) { this.kbdAckAt = 0; this.csr |= 2; this.updateIrq(); }
  if (this.kb.etat) this.kbLigne();
  if (this.held.length) this.repeatTick();
  if (this.keys.length) this.keyboardTick();
  if (this.mouse.on && this.cpu.cycles >= this.nextMouse) this.mouseTick();
  if (this.tcr & 1) return; // remis à zéro
  var div = (this.tcr & 4) ? 8 : 1;
  this.tsub += n;
  while (this.tsub >= div) {
    this.tsub -= div;
    if (this.tcount === 0) { this.tcount = this.tlatch; this.csr |= 1; this.updateIrq(); }
    else this.tcount--;
  }
};

/* ---------------- exécution ---------------- */
P.runCycles = function (n) {
  var cpu = this.cpu, end = cpu.cycles + n;
  while (cpu.cycles < end) this.clock(cpu.step());
};
P.runFrame = function () { this.runCycles(CYCLES_PER_FRAME); };

/* ---------------- clavier ----------------
   Les codes sont ceux que le moniteur range dans son tampon clavier (ASCII, 0x80-0x84 = é è ç à ù,
   0x16 = touche ACC, 0x08-0x0B = flèches, 0x0D = ENTRÉE, 0x02 = STOP, 0x03 = CNT C…).
   Un code est transmis (impulsion CP1 du 6804) seulement quand le tampon du moniteur est vide :
   on peut ainsi « taper » un long texte sans rien perdre, au rythme où le programme le lit. */
P.pressKey = function (code) { this.keys.push(code & 0xFF); };
/* Touches tenues (clavier réel) : comme le 6804 du TO8D (Manuel technique, p. 153), le code part à l'appui ;
   si la touche reste seule enfoncée, il est renvoyé après 0,8 s puis toutes les 70 ms, et le signal KTEST
   (bit 0 de $E7C8) reste actif tant qu'une touche est enfoncée : les jeux s'en servent pour les déplacements. */
P.keyPress = function (id, codes) {
  for (var i = 0; i < this.held.length; i++) if (this.held[i].id === id) return;
  this.pasteMode = false;
  for (var j = 0; j < codes.length; j++) this.keys.push(codes[j] & 0xFF);
  this.held.push({ id: id, codes: codes, next: this.cpu.cycles + 800000 });
};
P.keyRelease = function (id) {
  for (var i = 0; i < this.held.length; i++) if (this.held[i].id === id) { this.held.splice(i, 1); return; }
};
P.releaseAll = function () { this.held.length = 0; };
P.repeatTick = function () {
  var h = this.held[0], c = this.cpu.cycles;
  if (this.held.length !== 1) { for (var i = 0; i < this.held.length; i++) this.held[i].next = c + 800000; return; }
  if (c < h.next) return;
  h.next = c + 70000;
  if (!this.keys.length) for (var j = 0; j < h.codes.length; j++) this.keys.push(h.codes[j] & 0xFF); // pas d'accumulation
};
P.typeText = function (s) { for (var i = 0; i < s.length; i++) this.keys.push(s.charCodeAt(i) & 0xFF); };
P.clearKeys = function () { this.keys.length = 0; };
// Texte Unicode -> codes du clavier TO8D (é è ç à ù ont leur touche ; les autres accents passent par ACC)
var TOUCHE = { 'é': 0x80, 'è': 0x81, 'ç': 0x82, 'à': 0x83, 'ù': 0x84 };
var ACCENT = { '\u0300': 0x41, '\u0301': 0x42, '\u0302': 0x43, '\u0308': 0x48, '\u0327': 0x4B };
TO8D.keyCodes = function (ch) {
  if (ch === '\n' || ch === '\r') return [0x0D];
  if (TOUCHE[ch]) return [TOUCHE[ch]];
  if (ch === '°') return [0x16, 0x30];
  var c = ch.charCodeAt(0);
  if (c >= 0x20 && c < 0x7F) return [c];
  var d = ch.normalize('NFD');
  if (d.length === 2 && ACCENT[d[1]] && d.charCodeAt(0) < 0x80) return [0x16, ACCENT[d[1]], d.charCodeAt(0)];
  return [];
};
/* Collage : après chaque ENTRÉE, la suite attend que le BASIC soit revenu attendre une touche
   (sinon il lirait lui-même les caractères en surveillant la touche STOP pendant la commande). */
P.typeUnicode = function (s, collage) {
  if (collage) this.pasteMode = true;
  s = s.replace(/\r\n?/g, '\n');
  for (var i = 0; i < s.length; i++) { var k = TO8D.keyCodes(s[i]); for (var j = 0; j < k.length; j++) this.keys.push(k[j]); }
};
P.keyboardTick = function () { // appelé quand des touches attendent
  var c = this.cpu.cycles;
  if ((this.csr & 2) || c < this.nextKeyAt) return;
  if (this.pasteMode) { // texte collé : on ménage le BASIC (au clavier réel, les touches partent tout de suite)
    if (this.cpu.stall > 0 || c - this.lastDisk < 150000) return; // lecteur au travail : on attend
    if (this.waitInput) { if (c - this.waitInput < 3000000) return; this.waitInput = 0; } // au plus 3 s
    var vide = this.read(0x605E) === this.read(0x6067);
    if (!vide && c < this.nextKeyAt + 500000) return; // tampon plein : attendre (au plus 0,5 s)
  }
  if (this.kb.etat) return;
  // le code part comme le ferait le clavier (trame série) s'il correspond à une touche ; sinon (suites ACC
  // des accents), il est remis directement au moniteur
  var k = this.keys[0], trame = null;
  if (this.kb.legacy) this.kb.legacy--;
  else if (k === 0x16) this.kb.legacy = 2;
  else trame = this.kbTrame(k);
  if (trame) {
    this.kb.code = this.keys.shift();
    this.kb.etat = 1; this.kb.bits = trame; this.kb.t0 = c;
    this.kb.colle = this.pasteMode && k === 0x0D;
    if (!this.keys.length) this.pasteMode = false;
  }
  this.csr |= 2; this.keyDownUntil = c + 40000; this.updateIrq();
};
/* Liaison série clavier -> unité centrale (moniteur, $F08E) : le clavier signale une touche sur CP1 ; le
   moniteur répond en baissant PC5 ; le clavier envoie alors 9 impulsions sur CP1, courtes pour un 0,
   longues pour un 1 : CNT, MAJ, puis le numéro de la touche (7 bits, poids fort d'abord). Le moniteur mesure
   chaque impulsion en changeant le front actif de CP1 (bit 1 de $E7C1) et traduit le numéro par ses tables
   ($F24E sans MAJ, $F29E avec MAJ). Les programmes qui lisent le clavier eux-mêmes reçoivent ainsi la
   même chose que sur un vrai TO8D. */
P.kbTables = function () {
  this.kbCode = {};
  var t = [ROM_BASE + 0x12000 + 0xF24E - 0xE000, ROM_BASE + 0x12000 + 0xF29E - 0xE000];
  for (var maj = 1; maj >= 0; maj--) for (var i = 0; i < 80; i++) this.kbCode[this.mem[t[maj] + i]] = { maj: maj, n: i };
};
P.kbTrame = function (k) {
  var cnt = 0, e = this.kbCode[k];
  if (!e && k >= 1 && k <= 0x1A) { cnt = 1; e = this.kbCode[k + 0x60]; } // CNT + lettre
  if (!e) return null;
  var b = [cnt, e.maj];
  for (var i = 6; i >= 0; i--) b.push((e.n >> i) & 1);
  return b;
};
P.kbEmettre = function () { // PC5 vient de baisser : le clavier va envoyer ses 9 impulsions
  this.kb.etat = 2; this.kb.i = 0; this.kb.front = 0; this.kb.t2 = 0;
};
/* Le moniteur choisit le front de CP1 qu'il attend (bit 1 de $E7C1) : début d'impulsion, puis fin d'impulsion,
   dont il mesure l'écart. L'émulation cale chaque front sur ce choix (début 40 cycles plus tard, fin 4 cycles
   plus tard pour un 0, 70 pour un 1), ce qui donne au moniteur exactement les durées qu'il attend. */
P.kbPcr = function (avant, v) {
  if (this.kb.etat !== 2 || ((avant ^ v) & 2) === 0) return;
  var c = this.cpu.cycles;
  if (v & 2) { if (this.kb.i < 9) this.kb.front = c + 40; }
  else if (this.kb.i < 9) { this.kb.front = c + (this.kb.bits[this.kb.i] ? 70 : 4); this.kb.i++; }
};
P.kbLigne = function () {
  var c = this.cpu.cycles;
  if (this.kb.front && c >= this.kb.front) { this.kb.front = 0; this.csr |= 2; this.updateIrq(); }
  // étape 1 : le clavier redemande tant que le programme n'a pas répondu (le drapeau CP1 a pu être effacé
  // par une simple lecture du port C)
  if (this.kb.etat === 1 && !(this.csr & 2) && c - this.kb.t0 > 2000) { this.kb.t0 = c; this.csr |= 2; this.updateIrq(); }
  // si une émission reste en plan (étape 2), la touche repart
  if (this.kb.etat === 2) { if (!this.kb.t2) this.kb.t2 = c; else if (c - this.kb.t2 > 300000) { this.kb.etat = 0; this.kb.front = 0; this.kb.t2 = 0; this.keys.unshift(this.kb.code); } }
};

/* ---------------- crayon optique ----------------
   Le crayon voit le spot quand le faisceau passe sous lui sur un point lumineux : le gate array mémorise alors
   le compteur de trame (numéro du point : ligne x 320 + colonne, en $E7E4-$E7E5 quand le bit 0 de $E7E4 est à 1),
   lève le drapeau (bit 1 de $E7E7) et la ligne FIRQ, jusqu'à la lecture de $E7E5 (Manuel technique, p. 114-117
   et 129). La pointe couvre plusieurs lignes : le moniteur (GETL) compare deux mesures consécutives.
   Le compteur est mémorisé avec un retard de deux points, que le moniteur corrige. */
P.lightPen = function (x, y, bouton) { // position en points 320 x 200 (-1 : hors de l'écran)
  this.lp.x = (x >= 0 && x < 320 && y >= 0 && y < 200) ? x | 0 : -1; this.lp.y = y | 0; this.lp.bouton = !!bouton;
};
P.lightPenConnect = function (on) { this.lp.on = !!on; };
P.lightPenTick = function () {
  var lp = this.lp, fc = this.frameCycle, L = ((fc / CYCLES_PER_LINE) | 0) - FIRST_LINE, col = fc % CYCLES_PER_LINE;
  for (var d = 0; d < 3; d++) {
    var y = lp.y + d - 1; // la pointe couvre la ligne visée et ses deux voisines
    if (y < 0 || y > 199 || L !== y || col < 13 + (lp.x >> 3) || (lp.vu & (1 << d)) || lp.drapeau) continue;
    lp.vu |= 1 << d;
    this.catchUp();
    var px = this.fb[(BH + 2 * y) * TO8D.WIDTH + BW + 2 * lp.x];
    var lum = 0.3 * (px & 255) + 0.59 * ((px >> 8) & 255) + 0.11 * ((px >> 16) & 255);
    if (lum < 90) continue; // point trop sombre : le crayon ne voit rien
    // compteur en retard de 16 points (deux octets), comme le règle le moniteur par défaut
    lp.compteur = ((y * 40 + (lp.x >> 3) + 2) << 3) | (((lp.x & 7) + 6) & 7);
    lp.e6 = 0x40; lp.e7 = 0x40; lp.drapeau = true; this.cpu.firq = true;
  }
};

/* ---------------- souris ----------------
   Souris Thomson sur la prise de la manette 0 (Manuel technique, p. 135) : deux signaux en quadrature par axe,
   XA (PB2, ligne CA1) et XB (PA2), YA (PB6, ligne CA2) et YB (PA3) ; boutons sur PA0 (gauche) et PA1 (droit).
   Un pas de souris fait passer (A, B) par ses quatre états : 00, 10, 11, 01 dans un sens, à l'envers dans
   l'autre. Chaque front de A lève le drapeau CA1 ou CA2 du PIA s'il correspond au front choisi par le
   programme (montant pour le moniteur en interruption, descendant pour d'autres logiciels).
   Le moniteur compte les pas et tient la position en $60D8 (X) et $60D6 (Y). L'interface fixe une position
   cible (en points de l'écran) : la souris fait des pas jusqu'à ce que cette position soit atteinte. */
var PAS_RAPIDE = 80, PAS_LENT = 400; // cycles entre deux transitions, souris lue par scrutation
var QUAD = [[0, 0], [1, 0], [1, 1], [0, 1]]; // états (A, B) successifs pour un déplacement positif
P.mouseReset = function () {
  this.mouse = { on: !!(this.mouse && this.mouse.on), px: 0, py: 0, xa: 0, xb: 0, ya: 0, yb: 0,
                 b1: false, b2: false, tx: null, ty: null, next: 0 };
};
P.mouseConnect = function (on) { this.mouse.on = !!on; };
P.mouseButtons = function (gauche, droit) { this.mouse.b1 = !!gauche; this.mouse.b2 = !!droit; };
P.mouseTarget = function (x, y) { this.mouse.tx = x; this.mouse.ty = y; };
P.mousePosition = function () {
  var x = (this.read(0x60D8) << 8) | this.read(0x60D9), y = (this.read(0x60D6) << 8) | this.read(0x60D7);
  return { x: (x ^ 0x8000) - 0x8000, y: (y ^ 0x8000) - 0x8000 };
};
P.mouseAxis = function (axe, sens) { // une transition de quadrature sur un axe
  var mo = this.mouse, p = this.pia[1], x = axe === 0;
  var ph = ((x ? mo.px : mo.py) + sens + 4) & 3, avant = x ? mo.xa : mo.ya, q = QUAD[ph];
  if (x) { mo.px = ph; mo.xa = q[0]; mo.xb = q[1]; } else { mo.py = ph; mo.ya = q[0]; mo.yb = q[1]; }
  if (q[0] !== avant) {
    var montant = q[0] === 1;
    if (x) { if (((p.cra & 2) !== 0) === montant) p.fa |= 0x80; }
    else if (!(p.cra & 0x20) && (((p.cra & 0x10) !== 0) === montant)) p.fa |= 0x40;
  }
};
P.mouseTick = function () {
  var mo = this.mouse, c = this.cpu.cycles;
  this.nextMouse = c + 200;
  if (!mo.on || mo.tx === null || c < mo.next) return;
  var p = this.pia[1];
  var pos = this.mousePosition(), dx = mo.tx - pos.x, dy = mo.ty - pos.y;
  if (!dx && !dy) return;
  // une transition à la fois, et seulement quand le front précédent a été lu par le programme
  if (dx && !(p.fa & 0x80)) this.mouseAxis(0, dx > 0 ? 1 : -1);
  if (dy && !(p.fa & 0x40)) this.mouseAxis(1, dy > 0 ? 1 : -1);
  // Cadence des transitions. Sous interruption (moniteur), celui-ci accélère quand les pas se suivent de
  // près : loin de la cible, transitions rapprochées ; près, plus espacées pour ne pas la dépasser.
  // Lue par scrutation (programmes qui lisent la souris eux-mêmes, sans accélération) : le programme ne
  // regarde la souris que par moments, il faut donc lui présenter les pas plus vite.
  var loin = Math.max(Math.abs(dx), Math.abs(dy)) > 24;
  mo.next = c + ((p.cra & 1) ? (loin ? 300 : 900) : (loin ? PAS_RAPIDE : PAS_LENT));
  this.updateIrq();
};

/* ---------------- pièges ROM ---------------- */
P.installTraps = function () {
  var self = this, cpu = this.cpu;
  // DKCO (E004, banque 0 du moniteur) : opérations disque de bas niveau
  /* Lecteur de cassettes (K7CO, Manuel technique p. 206) : le moniteur lit ou écrit un octet à la fois ;
     l'image .k7 est la suite des octets de la bande (amorces, synchronisation, blocs du BASIC). */
  cpu.traps[0xFA59] = function (c) {
    if (self.monBank !== 0) return false;
    var op = self.read(0x6029), k = self.k7, ok = true, sta = op;
    if (!k) { ok = false; sta = 0x80; }
    else if (op === 0x01 || op === 0x04 || op === 0x10) { k.ecriture = op === 0x04; }
    else if (op === 0x02) { if (k.pos < k.taille) c.b = k.data[k.pos++]; else { ok = false; sta = 0x80; } }
    else if (op === 0x08) {
      if (k.pos >= k.data.length) { var n = new Uint8Array(Math.max(4096, k.data.length * 2)); n.set(k.data); k.data = n; }
      k.data[k.pos++] = c.b; if (k.pos > k.taille) k.taille = k.pos; k.modifiee = true;
    } else { ok = false; sta = 0x80; }
    self.write(0x602A, sta);
    c.cc = ok ? (c.cc & ~1) : (c.cc | 1);
    if (self.onTape) self.onTape(op);
    c.pc = c.pullS16(); return true;
  };
  cpu.traps[0xE004] = function (c) {
    if (self.monBank !== 0) return false;
    var opc = self.read(0x6048), drv = self.read(0x6049);
    if (drv === 4) return false; // disque mémoire : laisser le moniteur faire
    self.lastDisk = c.cycles;
    if (self.onDisk) self.onDisk(drv, opc);
    var trk = (self.read(0x604A) << 8) | self.read(0x604B), sec = self.read(0x604C);
    var buf = (self.read(0x604F) << 8) | self.read(0x6050), err = 0;
    if (!self.disk || drv > 1) err = 0x10; // lecteur absent
    else if (opc & 0x02) {
      var off = self.sectorOffset(drv, trk, sec);
      if (off < 0) err = 0x08;
      else for (var i = 0; i < 256; i++) self.write((buf + i) & 0xFFFF, self.disk[off + i]);
    } else if (opc & 0x08) {
      var o2 = self.sectorOffset(drv, trk, sec);
      if (o2 < 0) err = 0x08;
      else { for (var j = 0; j < 256; j++) self.disk[o2 + j] = self.read((buf + j) & 0xFFFF); self.diskDirty = true; }
    }
    self.write(0x604E, err);
    if (err) c.cc |= 1; else c.cc &= ~1;
    c.pc = c.pullS16();
    if (self.diskTiming) c.stall = self.diskDelay(opc, trk, sec);
    return true;
  };
  cpu.traps[0x2CD9] = function () { return self.inputReady(1); }; // BASIC 512 : JSR GETC de la saisie
  /* Date du menu : le TO8D n'a pas d'horloge ; il garde la date en $607C (jour), $607D (mois), $607E (année)
     et n'affiche que « jj-mm-aa » après une mise sous tension. On y met la date du PC, si personne n'en a
     donné une autre (DATE$ du BASIC 512) : le menu l'affiche, et les fichiers enregistrés sont datés. */
  var menuRom = function () { return self.romBank === 3 && !(self.cartReg & 0x20) && (self.portC() & 4); };
  cpu.traps[0x25BF] = function () {
    if (menuRom() && !self.read(0x607C) && !self.read(0x607D) && !self.read(0x607E)) {
      var d = new Date();
      self.write(0x607C, d.getDate()); self.write(0x607D, d.getMonth() + 1); self.write(0x607E, d.getFullYear() % 100);
    }
    return false;
  };
  cpu.traps[0x2616] = function (c) { // « jj-mm-aa » : on affiche plutôt la date connue
    if (!menuRom() || !self.read(0x607D)) return false;
    c.pc = 0x261B; return true;
  };
  cpu.traps[0x3118] = function () { return self.inputReady(2); }; // BASIC 1.0
  // réception d'un code clavier (IRQ CP1 -> banque 1 du moniteur, F08E)
  cpu.traps[0xF08E] = function (c) {
    if (self.monBank !== 1 || self.kb.etat) return false; // trame en cours : le vrai code du moniteur la lit
    c.dp = 0x60;
    c.y = (self.read(0x606C) << 8) | self.read(0x606D);
    var k = self.keys.length ? self.keys.shift() : 0;
    self.csr &= ~2; self.nextKeyAt = c.cycles + 8000;
    self.ioWrite(0xE7C3, self.prc | 0x20);
    self.ioWrite(0xE7C1, (self.pcr & ~2) | 1);
    self.updateIrq();
    if (!k) { c.pc = c.pullS16(); return true; }
    if (k === 0x0D && self.pasteMode) self.waitInput = c.cycles || 1;
    if (!self.keys.length) self.pasteMode = false;
    c.b = k & 0xFF;
    c.pc = 0xF14F; // STY <$6C ; BSR traitement ; RTS
    return true;
  };
};
/* Durée réelle d'un accès au lecteur 3"5 du TO8D : 300 tours/min (200 ms par tour = 200 000 cycles),
   16 secteurs par piste rangés avec l'entrelacement 7 du DOS Thomson, 6 ms par piste de déplacement
   de la tête et 15 ms de stabilisation. Sans cette attente, les chargements sont instantanés et
   les écrans affichés par un programme pendant ses chargements défilent trop vite. */
P.diskDelay = function (opc, trk, sec) {
  var REV = 200000, d = 0;
  if (opc & 0x01) { d = this.headTrack * 6000 + 15000; this.headTrack = 0; return d; } // retour piste 0
  if (!(opc & 0x0A)) return 2000;
  if (trk !== this.headTrack) { d += Math.abs(trk - this.headTrack) * 6000 + 15000; this.headTrack = trk; }
  var slot = ((sec - 1) * 7) % 16;
  var pos = ((this.cpu.cycles + d) % REV) * 16 / REV;          // secteur sous la tête
  d += (((slot - pos) % 16 + 16) % 16 + 1) * REV / 16;          // attente du secteur + lecture
  return Math.round(d);
};

P.inputReady = function (bank) { // le BASIC attend une touche (boucle de saisie)
  if (this.romBank === bank && !(this.cartReg & 0x20) && (this.portC() & 4) &&
      this.read(0x605E) === this.read(0x6067)) this.waitInput = 0; // et plus rien en attente dans le tampon
  return false;
};

P.sectorOffset = function (drv, trk, sec) {
  if (trk > 79 || sec < 1 || sec > 16) return -1;
  var off = ((drv * 80 + trk) * 16 + sec - 1) * 256;
  return off + 256 <= this.disk.length ? off : -1;
};
/* ---------------- sauvegarde de l'état ----------------
   Tout ce qui fait la machine à un instant : processeur, circuits, palette, 512 Ko de RAM, disquette et
   cassette (avec la position de la bande). Le résultat est un objet simple, que l'interface enregistre. */
var NON_SAUVES = { mem: 1, kbCode: 1, slot: 1, wslot: 1, cpu: 1, disk: 1, onDisk: 1, onTape: 1, sound: 1,
                   palette: 1, palRGB: 1, fb: 1, unknownModes: 1, keys: 1, held: 1, k7: 1 };
P.saveState = function () {
  var e = { format: 'TO8D virtuel', version: 1, machine: {}, cpu: {} }, k, v;
  for (k in this) { if (!this.hasOwnProperty(k) || NON_SAUVES[k]) continue; v = this[k];
    if (typeof v !== 'function') e.machine[k] = JSON.parse(JSON.stringify(v)); }
  for (k in this.cpu) { v = this.cpu[k]; if (this.cpu.hasOwnProperty(k) && (typeof v === 'number' || typeof v === 'boolean')) e.cpu[k] = v; }
  e.palette = Array.prototype.slice.call(this.palette);
  e.ram = this.mem.slice(0, RAM_SIZE);
  e.disk = this.disk ? new Uint8Array(this.disk) : null;
  e.cartouche = this.cart ? this.mem.slice(CART_BASE, CART_BASE + this.cartBanks * 0x4000) : null;
  e.k7 = this.k7 ? { data: this.k7.data.slice(0, this.k7.taille), taille: this.k7.taille, pos: this.k7.pos } : null;
  return e;
};
P.loadState = function (e) {
  if (!e || (e.format !== 'TO8D virtuel' && e.format !== 'TO8 virtuel')) throw new Error("Ce fichier n'est pas un état du TO8D virtuel.");
  var k;
  for (k in e.machine) this[k] = e.machine[k];
  for (k in e.cpu) this.cpu[k] = e.cpu[k];
  this.mem.set(e.ram, 0);
  if (e.cartouche) { var b = this.cartBank; this.insertCart(e.cartouche); this.cartBank = b; } else this.cart = false;
  for (var i = 0; i < 16; i++) { this.palette[i] = e.palette[i]; this.updatePal(i); }
  this.disk = e.disk ? new Uint8Array(e.disk) : null; this.diskDirty = false;
  this.k7 = e.k7 ? { data: new Uint8Array(e.k7.data), taille: e.k7.taille, pos: e.k7.pos, modifiee: false, ecriture: false } : null;
  this.keys.length = 0; this.held.length = 0;
  this.updateMap();
};
/* Cartouche (MEMO7 ou image .m7/.rom) : 16, 32 ou 64 Ko, lus dans l'espace $0000-$3FFF quand le bit P2 du
   6846 est à 0. Elle se branche machine éteinte : l'interface rallume le TO8D. */
P.insertCart = function (data) {
  var d = new Uint8Array(data), n = Math.max(1, Math.min(4, Math.ceil(d.length / 0x4000)));
  this.mem.fill(0xFF, CART_BASE, CART_BASE + 0x10000);
  this.mem.set(d.subarray(0, 0x10000), CART_BASE);
  this.cart = true; this.cartBanks = n; this.cartBank = 0; this.updateMap();
};
P.ejectCart = function () { this.cart = false; this.updateMap(); };
P.insertTape = function (data) { var d = new Uint8Array(data || 0); this.k7 = { data: d.length ? d : new Uint8Array(4096), taille: d.length, pos: 0, modifiee: false, ecriture: false }; };
P.ejectTape = function () { this.k7 = null; };
P.rewindTape = function () { if (this.k7) this.k7.pos = 0; };
P.tapeData = function () { return this.k7 ? this.k7.data.slice(0, this.k7.taille) : null; };
P.insertDisk = function (data) { this.disk = new Uint8Array(data); this.diskDirty = false; };
P.ejectDisk = function () { this.disk = null; this.diskDirty = false; };
/* Une image .fd de 327 680 octets contient une face (lecteur 0) ; de 655 360 octets, deux faces
   (lecteurs 0 et 1, comme le lecteur double face du TO8D). */

/* ---------------- vidéo ----------------
   Registre E7DC (Manuel technique des TO8, TO9, TO9+, p. 56 et 125) : 00 TO7/70, 21 bitmap 4, 41 bitmap 4 spécial,
   2A 80 colonnes, 7B bitmap 16, 24 page 1, 25 page 2, 26 surimpression, 3F triple surimpression.
   En mode TO7/70, la couleur est transcodée depuis la RAMB (bit S inversé : couleurs 0 à 7 « saturées »).
   Dans les autres modes, le TO8D envoie le bit P (pastel) à 0 : ce sont les registres 0 à 7 qui servent
   (le TO9, lui, utilise 8 à 15) : un programme BASIC 512 qui anime les registres 1 et 2 en surimpression
   le confirme. */
var MODES = { 0x00: 1, 0x21: 1, 0x41: 1, 0x2A: 1, 0x7B: 1, 0x24: 1, 0x25: 1, 0x26: 1, 0x3F: 1 };
P.render = function (out) { out.set(this.fb); }; // image telle que le balayage l'a laissée

/* Dessin au fil du faisceau. Une ligne dure 64 cycles : le cycle 11 est le bord gauche, les cycles 12 à 51
   les 40 octets de la ligne (un octet par cycle, 16 points de l'image rendue), le cycle 52 le bord droit ;
   8 lignes de cadre en haut et en bas. Ce qui est dessiné l'est avec l'état des registres à cet instant. */
P.catchUp = function () {
  var fc = this.frameCycle, tl, tc;
  if (fc >= CYCLES_PER_FRAME) { tl = LINES; tc = 0; } else { tl = (fc / CYCLES_PER_LINE) | 0; tc = fc % CYCLES_PER_LINE; }
  while (this.rl < tl) { this.drawSeg(this.rl, this.rc, CYCLES_PER_LINE); this.rl++; this.rc = 0; }
  if (this.rl < LINES && tc > this.rc) { this.drawSeg(this.rl, this.rc, tc); this.rc = tc; }
};
P.drawSeg = function (L, c0, c1) {
  var y = L - FIRST_LINE, W = TO8D.WIDTH;
  if (y < -8 || y >= 208) return;                       // hors de l'image rendue
  if (c0 < 11) c0 = 11; if (c1 > 53) c1 = 53;
  if (c0 >= c1) return;
  var out = this.fb, row = (BH + 2 * y) * W, border = this.palRGB[this.lsys2 & 15], c, o, i;
  for (c = c0; c < c1; c++) {
    o = row + (c - 11) * 16;
    if (y < 0 || y >= 200 || c === 11 || c === 52) { for (i = 0; i < 16; i++) out[o + i] = border; }
    else this.drawByte(y, c - 12, o);
    out.copyWithin(o + W, o, o + 16);                    // ligne doublée
  }
};
P.drawByte = function (y, x, o) {
  var pal = this.palRGB, mem = this.mem, out = this.fb, base = ((this.lsys2 >> 6) & 3) * 0x4000;
  var a = mem[base + y * 40 + x], b = mem[base + 0x2000 + y * 40 + x], i, px, n, c0, c1;
  switch (this.lgamod) {
    case 0x21: // bitmap 4 couleurs : RAMA = rouge (bit 0 de la couleur), RAMB = vert (bit 1)
      for (i = 7; i >= 0; i--) { px = pal[(((b >> i) & 1) << 1) | ((a >> i) & 1)]; out[o++] = px; out[o++] = px; }
      break;
    case 0x41: // bitmap 4 couleurs spécial : 4 points par octet, chaque paire de bits = R (bit fort) puis V
      for (i = 3; i >= 0; i--) { px = pal[((a >> (2 * i + 1)) & 1) | (((a >> (2 * i)) & 1) << 1)]; out[o++] = px; out[o++] = px; }
      for (i = 3; i >= 0; i--) { px = pal[((b >> (2 * i + 1)) & 1) | (((b >> (2 * i)) & 1) << 1)]; out[o++] = px; out[o++] = px; }
      break;
    case 0x2A: // 80 colonnes : la forme sort sur B et V à la fois (couleur 6), le fond en couleur 0
      for (i = 7; i >= 0; i--) out[o++] = pal[((a >> i) & 1) * 6];
      for (i = 7; i >= 0; i--) out[o++] = pal[((b >> i) & 1) * 6];
      break;
    case 0x7B: // bitmap 16 couleurs (160 x 200)
      px = pal[a >> 4]; out[o++] = px; out[o++] = px; out[o++] = px; out[o++] = px;
      px = pal[a & 15]; out[o++] = px; out[o++] = px; out[o++] = px; out[o++] = px;
      px = pal[b >> 4]; out[o++] = px; out[o++] = px; out[o++] = px; out[o++] = px;
      px = pal[b & 15]; out[o++] = px; out[o++] = px; out[o++] = px; out[o++] = px;
      break;
    case 0x24: // page 1
      for (i = 7; i >= 0; i--) { px = pal[(a >> i) & 1]; out[o++] = px; out[o++] = px; }
      break;
    case 0x25: // page 2
      for (i = 7; i >= 0; i--) { px = pal[((b >> i) & 1) ? 2 : 0]; out[o++] = px; out[o++] = px; }
      break;
    case 0x26: // superposition de 2 pages
      for (i = 7; i >= 0; i--) { px = pal[((a >> i) & 1) ? 1 : ((b >> i) & 1) ? 2 : 0]; out[o++] = px; out[o++] = px; }
      break;
    case 0x3F: // triple surimpression (160 x 200) : plans R, V, B, P par ordre de priorité
      for (i = 3; i >= 0; i--) {
        n = (a >> (4 + i)) & 1 ? 1 : (a >> i) & 1 ? 2 : (b >> (4 + i)) & 1 ? 4 : (b >> i) & 1 ? 8 : 0;
        px = pal[n]; out[o++] = px; out[o++] = px; out[o++] = px; out[o++] = px;
      }
      break;
    default: // TO7/70 : 40 colonnes, 2 couleurs par groupe de 8 points
      c0 = pal[((b & 7) | ((b >> 4) & 8)) ^ 8]; c1 = pal[((b >> 3) & 15) ^ 8];
      for (i = 7; i >= 0; i--) { px = ((a >> i) & 1) ? c1 : c0; out[o++] = px; out[o++] = px; }
  }
};

TO8D.WIDTH = 640 + 2 * BW; TO8D.HEIGHT = 400 + 2 * BH;
root.TO8D = TO8D;
if (typeof module !== 'undefined') module.exports = TO8D;
})(typeof window !== 'undefined' ? window : this);
