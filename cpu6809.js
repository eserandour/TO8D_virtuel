/* Motorola 6809 — cœur d'émulation (TO8D virtuel)
   Interface : new CPU6809(read8, write8) ; reset() ; step() -> cycles
   Lignes : irq, firq, nmi (booléens, niveau) ; traps[pc] = fonction(cpu) -> true si traité */
(function (root) {
'use strict';

var CYC = [
 6,6,2,6,6,2,6,6,6,6,6,2,6,6,3,6,
 0,0,2,4,2,2,5,9,2,2,3,2,3,2,8,6,
 3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,
 4,4,4,4,5,5,5,5,2,5,3,6,20,11,2,19,
 2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,
 2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,
 6,6,6,6,6,6,6,6,6,6,6,6,6,6,3,6,
 7,7,7,7,7,7,7,7,7,7,7,7,7,7,4,7,
 2,2,2,4,2,2,2,2,2,2,2,2,4,7,3,3,
 4,4,4,6,4,4,4,4,4,4,4,4,6,7,5,5,
 4,4,4,6,4,4,4,4,4,4,4,4,6,7,5,5,
 5,5,5,7,5,5,5,5,5,5,5,5,7,8,6,6,
 2,2,2,4,2,2,2,2,2,2,2,2,3,3,3,3,
 4,4,4,6,4,4,4,4,4,4,4,4,5,5,5,5,
 4,4,4,6,4,4,4,4,4,4,4,4,5,5,5,5,
 5,5,5,7,5,5,5,5,5,5,5,5,6,6,6,6];

var CF=1, VF=2, ZF=4, NF=8, IF=16, HF=32, FF=64, EF=128;

function CPU6809(rd, wr) {
  this.rd = rd; this.wr = wr;
  this.a = 0; this.b = 0; this.x = 0; this.y = 0; this.u = 0; this.s = 0;
  this.pc = 0; this.dp = 0; this.cc = 0;
  this.irq = false; this.firq = false; this.nmi = false;
  this.nmiArmed = false; this.nmiPrev = false;
  this.waiting = 0; // 1 = CWAI, 2 = SYNC
  this.traps = {};
  this.cycles = 0; // compteur total
  this.stall = 0;  // cycles d'attente imposés (accès disquette)
  this.extra = 0;
}
var P = CPU6809.prototype;

P.reset = function () {
  this.cc = IF | FF; this.dp = 0; this.waiting = 0; this.nmiArmed = false;
  this.pc = (this.rd(0xFFFE) << 8) | this.rd(0xFFFF);
};
P.r16 = function (a) { return (this.rd(a & 0xFFFF) << 8) | this.rd((a + 1) & 0xFFFF); };
P.w16 = function (a, v) { this.wr(a & 0xFFFF, (v >> 8) & 0xFF); this.wr((a + 1) & 0xFFFF, v & 0xFF); };
P.f8 = function () { var v = this.rd(this.pc); this.pc = (this.pc + 1) & 0xFFFF; return v; };
P.f16 = function () { var v = this.r16(this.pc); this.pc = (this.pc + 2) & 0xFFFF; return v; };
P.getD = function () { return (this.a << 8) | this.b; };
P.setD = function (v) { this.a = (v >> 8) & 0xFF; this.b = v & 0xFF; };
P.pushS8 = function (v) { this.s = (this.s - 1) & 0xFFFF; this.wr(this.s, v & 0xFF); };
P.pushS16 = function (v) { this.pushS8(v); this.pushS8(v >> 8); };
P.pullS8 = function () { var v = this.rd(this.s); this.s = (this.s + 1) & 0xFFFF; return v; };
P.pullS16 = function () { var h = this.pullS8(); return (h << 8) | this.pullS8(); };
P.pushU8 = function (v) { this.u = (this.u - 1) & 0xFFFF; this.wr(this.u, v & 0xFF); };
P.pullU8 = function () { var v = this.rd(this.u); this.u = (this.u + 1) & 0xFFFF; return v; };

/* ---- registres indexés ---- */
P.getR = function (n) { switch (n) { case 0: return this.x; case 1: return this.y; case 2: return this.u; default: return this.s; } };
P.setR = function (n, v) { v &= 0xFFFF; switch (n) { case 0: this.x = v; break; case 1: this.y = v; break; case 2: this.u = v; break; default: this.s = v; } };

P.indexed = function () {
  var pb = this.f8(), r = (pb >> 5) & 3, ea, R;
  if (!(pb & 0x80)) { // décalage 5 bits
    var o = pb & 0x1F; if (o & 0x10) o -= 32;
    this.extra += 1; return (this.getR(r) + o) & 0xFFFF;
  }
  R = this.getR(r);
  switch (pb & 0x0F) {
    case 0x0: ea = R; this.setR(r, R + 1); this.extra += 2; break;
    case 0x1: ea = R; this.setR(r, R + 2); this.extra += 3; break;
    case 0x2: R = (R - 1) & 0xFFFF; this.setR(r, R); ea = R; this.extra += 2; break;
    case 0x3: R = (R - 2) & 0xFFFF; this.setR(r, R); ea = R; this.extra += 3; break;
    case 0x4: ea = R; break;
    case 0x5: ea = R + ((this.b ^ 0x80) - 0x80); this.extra += 1; break;
    case 0x6: ea = R + ((this.a ^ 0x80) - 0x80); this.extra += 1; break;
    case 0x8: ea = R + ((this.f8() ^ 0x80) - 0x80); this.extra += 1; break;
    case 0x9: ea = R + ((this.f16() ^ 0x8000) - 0x8000); this.extra += 4; break;
    case 0xB: ea = R + this.getD(); this.extra += 4; break;
    case 0xC: { var o8 = (this.f8() ^ 0x80) - 0x80; ea = this.pc + o8; this.extra += 1; break; }
    case 0xD: { var o16 = (this.f16() ^ 0x8000) - 0x8000; ea = this.pc + o16; this.extra += 5; break; }
    case 0xF: ea = this.f16(); this.extra += 2; break; // [n16] : 5 au total avec l'indirection
    default: ea = R; break; // modes illégaux
  }
  ea &= 0xFFFF;
  if (pb & 0x10) { ea = this.r16(ea); this.extra += 3; }
  return ea;
};

/* ---- ALU ---- */
P.nz8 = function (v) { this.cc &= ~(NF | ZF); if (v & 0x80) this.cc |= NF; if (!(v & 0xFF)) this.cc |= ZF; };
P.nz16 = function (v) { this.cc &= ~(NF | ZF); if (v & 0x8000) this.cc |= NF; if (!(v & 0xFFFF)) this.cc |= ZF; };
P.add8 = function (a, b, c) {
  var r = a + b + c;
  this.cc &= ~(HF | NF | ZF | VF | CF);
  if ((a ^ b ^ r) & 0x10) this.cc |= HF;
  if (r & 0x100) this.cc |= CF;
  if ((~(a ^ b) & (a ^ r)) & 0x80) this.cc |= VF;
  r &= 0xFF; if (r & 0x80) this.cc |= NF; if (!r) this.cc |= ZF; return r;
};
P.sub8 = function (a, b, c) {
  var r = a - b - c;
  this.cc &= ~(NF | ZF | VF | CF);
  if (r & 0x100) this.cc |= CF;
  if (((a ^ b) & (a ^ r)) & 0x80) this.cc |= VF;
  r &= 0xFF; if (r & 0x80) this.cc |= NF; if (!r) this.cc |= ZF; return r;
};
P.add16 = function (a, b) {
  var r = a + b;
  this.cc &= ~(NF | ZF | VF | CF);
  if (r & 0x10000) this.cc |= CF;
  if ((~(a ^ b) & (a ^ r)) & 0x8000) this.cc |= VF;
  r &= 0xFFFF; this.nz16(r); return r;
};
P.sub16 = function (a, b) {
  var r = a - b;
  this.cc &= ~(NF | ZF | VF | CF);
  if (r & 0x10000) this.cc |= CF;
  if (((a ^ b) & (a ^ r)) & 0x8000) this.cc |= VF;
  r &= 0xFFFF; this.nz16(r); return r;
};
P.logic = function (r) { this.cc &= ~VF; this.nz8(r); return r; };

// opérations unaires sur mémoire/registre (0x00-0x0F, 0x40.., 0x50.., 0x60.., 0x70..)
P.unary = function (op, v) {
  var r;
  switch (op) {
    case 0x0: r = (-v) & 0xFF; this.cc &= ~(NF | ZF | VF | CF); if (v === 0x80) this.cc |= VF; if (v) this.cc |= CF; this.nz8(r); return r; // NEG
    case 0x3: r = (~v) & 0xFF; this.cc &= ~VF; this.cc |= CF; this.nz8(r); return r; // COM
    case 0x4: this.cc = (this.cc & ~CF) | (v & 1); r = v >> 1; this.cc &= ~NF; if (!r) this.cc |= ZF; else this.cc &= ~ZF; return r; // LSR
    case 0x6: { var c = this.cc & CF; this.cc = (this.cc & ~CF) | (v & 1); r = (v >> 1) | (c << 7); this.nz8(r); return r; } // ROR
    case 0x7: this.cc = (this.cc & ~CF) | (v & 1); r = (v >> 1) | (v & 0x80); this.nz8(r); return r; // ASR
    case 0x8: r = (v << 1) & 0xFF; this.cc &= ~(CF | VF); if (v & 0x80) this.cc |= CF; if ((v ^ (v << 1)) & 0x80) this.cc |= VF; this.nz8(r); return r; // ASL
    case 0x9: { var c2 = this.cc & CF; r = ((v << 1) | c2) & 0xFF; this.cc &= ~(CF | VF); if (v & 0x80) this.cc |= CF; if ((v ^ (v << 1)) & 0x80) this.cc |= VF; this.nz8(r); return r; } // ROL
    case 0xA: r = (v - 1) & 0xFF; this.cc &= ~VF; if (v === 0x80) this.cc |= VF; this.nz8(r); return r; // DEC
    case 0xC: r = (v + 1) & 0xFF; this.cc &= ~VF; if (v === 0x7F) this.cc |= VF; this.nz8(r); return r; // INC
    case 0xD: this.cc &= ~VF; this.nz8(v); return -1; // TST
    case 0xF: this.cc &= ~(NF | VF | CF); this.cc |= ZF; return 0; // CLR
    default: return -1;
  }
};

P.regByCode = function (c) {
  switch (c) {
    case 0: return this.getD(); case 1: return this.x; case 2: return this.y; case 3: return this.u;
    case 4: return this.s; case 5: return this.pc; case 8: return this.a; case 9: return this.b;
    case 10: return this.cc; case 11: return this.dp; default: return 0xFFFF;
  }
};
P.setRegByCode = function (c, v) {
  switch (c) {
    case 0: this.setD(v & 0xFFFF); break; case 1: this.x = v & 0xFFFF; break; case 2: this.y = v & 0xFFFF; break;
    case 3: this.u = v & 0xFFFF; break; case 4: this.s = v & 0xFFFF; this.nmiArmed = true; break; case 5: this.pc = v & 0xFFFF; break;
    case 8: this.a = v & 0xFF; break; case 9: this.b = v & 0xFF; break; case 10: this.cc = v & 0xFF; break; case 11: this.dp = v & 0xFF; break;
  }
};

P.pushAll = function () { // état complet sur S (interruptions E=1)
  this.pushS16(this.pc); this.pushS16(this.u); this.pushS16(this.y); this.pushS16(this.x);
  this.pushS8(this.dp); this.pushS8(this.b); this.pushS8(this.a); this.pushS8(this.cc);
};

P.interrupts = function () {
  var nmiEdge = this.nmi && !this.nmiPrev; this.nmiPrev = this.nmi;
  if (nmiEdge && this.nmiArmed) {
    if (this.waiting !== 1) { this.cc |= EF; this.pushAll(); }
    this.waiting = 0; this.cc |= IF | FF; this.pc = this.r16(0xFFFC); return 19;
  }
  if (this.firq && !(this.cc & FF)) {
    if (this.waiting === 1) { /* état déjà empilé */ }
    else { this.cc &= ~EF; this.pushS16(this.pc); this.pushS8(this.cc); }
    this.waiting = 0; this.cc |= IF | FF; this.pc = this.r16(0xFFF6); return 10;
  }
  if (this.irq && !(this.cc & IF)) {
    if (this.waiting !== 1) { this.cc |= EF; this.pushAll(); }
    this.waiting = 0; this.cc |= IF; this.pc = this.r16(0xFFF8); return 19;
  }
  if (this.waiting === 2 && (this.irq || this.firq || this.nmi)) this.waiting = 0; // SYNC libéré
  return 0;
};

P.step = function () {
  if (this.stall > 0) { var w = this.stall < 64 ? this.stall : 64; this.stall -= w; this.cycles += w; return w; }
  var c = this.interrupts();
  if (c) { this.cycles += c; return c; }
  if (this.waiting) { this.cycles += 4; return 4; }
  var t = this.traps[this.pc];
  if (t && t(this)) { this.cycles += 10; return 10; }
  this.extra = 0;
  var op = this.f8(), cyc;
  if (op === 0x10) cyc = this.page2(this.f8());
  else if (op === 0x11) cyc = this.page3(this.f8());
  else cyc = this.exec(op);
  cyc += this.extra;
  this.cycles += cyc;
  return cyc;
};

P.branch = function (op) { // condition pour 0x20-0x2F
  var cc = this.cc, n = (cc >> 3) & 1, z = (cc >> 2) & 1, v = (cc >> 1) & 1, c = cc & 1;
  switch (op & 0xF) {
    case 0: return true; case 1: return false;
    case 2: return !(c | z); case 3: return !!(c | z);
    case 4: return !c; case 5: return !!c;
    case 6: return !z; case 7: return !!z;
    case 8: return !v; case 9: return !!v;
    case 10: return !n; case 11: return !!n;
    case 12: return !(n ^ v); case 13: return !!(n ^ v);
    case 14: return !(z | (n ^ v)); default: return !!(z | (n ^ v));
  }
};

P.ea = function (mode) { // mode : 1 direct, 2 indexé, 3 étendu
  if (mode === 1) return (this.dp << 8) | this.f8();
  if (mode === 2) return this.indexed();
  return this.f16();
};

P.exec = function (op) {
  var cyc = CYC[op], ea, v, r, hi = op >> 4, lo = op & 0xF;
  // ---- unaires mémoire 0x00, 0x60, 0x70 ; registres 0x40, 0x50
  if (hi === 0x0 || hi === 0x6 || hi === 0x7) {
    if (lo === 0xE) { this.pc = this.ea(hi === 0 ? 1 : hi === 6 ? 2 : 3); return cyc; } // JMP
    ea = this.ea(hi === 0 ? 1 : hi === 6 ? 2 : 3);
    if (lo === 0xF) { this.wr(ea, 0); this.unary(0xF, 0); return cyc; }
    v = this.rd(ea); r = this.unary(lo, v);
    if (r >= 0) this.wr(ea, r);
    return cyc;
  }
  if (hi === 0x4) { r = this.unary(lo, this.a); if (r >= 0) this.a = r; return cyc; }
  if (hi === 0x5) { r = this.unary(lo, this.b); if (r >= 0) this.b = r; return cyc; }
  if (hi === 0x2) { // branches courtes
    v = this.f8(); if (this.branch(op)) this.pc = (this.pc + ((v ^ 0x80) - 0x80)) & 0xFFFF; return cyc;
  }
  if (hi >= 0x8) return this.accOp(op, cyc);
  switch (op) {
    case 0x12: return cyc; // NOP
    case 0x13: this.waiting = 2; return cyc; // SYNC
    case 0x16: v = this.f16(); this.pc = (this.pc + v) & 0xFFFF; return cyc; // LBRA
    case 0x17: v = this.f16(); this.pushS16(this.pc); this.pc = (this.pc + v) & 0xFFFF; return cyc; // LBSR
    case 0x19: { // DAA
      var a = this.a, cf = 0, lsn = a & 0xF, msn = a >> 4;
      if ((this.cc & HF) || lsn > 9) cf |= 0x06;
      if ((this.cc & CF) || msn > 9 || (msn > 8 && lsn > 9)) cf |= 0x60;
      r = a + cf; this.cc &= ~(NF | ZF | VF); if (r & 0x100) this.cc |= CF;
      this.a = r & 0xFF; this.nz8(this.a); return cyc;
    }
    case 0x1A: this.cc |= this.f8(); return cyc; // ORCC
    case 0x1C: this.cc &= this.f8(); return cyc; // ANDCC
    case 0x1D: this.a = (this.b & 0x80) ? 0xFF : 0; this.nz16(this.getD()); this.cc &= ~VF; return cyc; // SEX
    case 0x1E: { // EXG
      v = this.f8(); var r1 = v >> 4, r2 = v & 0xF, x1 = this.regByCode(r1), x2 = this.regByCode(r2);
      if ((r1 & 8) && !(r2 & 8)) x1 |= 0xFF00; if ((r2 & 8) && !(r1 & 8)) x2 |= 0xFF00;
      this.setRegByCode(r1, x2); this.setRegByCode(r2, x1); return cyc;
    }
    case 0x1F: { // TFR
      v = this.f8(); var s1 = v >> 4, d1 = v & 0xF, val = this.regByCode(s1);
      if ((s1 & 8) && !(d1 & 8)) val |= 0xFF00;
      this.setRegByCode(d1, val); return cyc;
    }
    case 0x30: this.x = this.indexed(); if (this.x) this.cc &= ~ZF; else this.cc |= ZF; return cyc; // LEAX
    case 0x31: this.y = this.indexed(); if (this.y) this.cc &= ~ZF; else this.cc |= ZF; return cyc; // LEAY
    case 0x32: this.s = this.indexed(); this.nmiArmed = true; return cyc; // LEAS
    case 0x33: this.u = this.indexed(); return cyc; // LEAU
    case 0x34: case 0x36: { // PSHS / PSHU
      var m = this.f8(), su = op === 0x34, push8 = su ? this.pushS8 : this.pushU8, n = 0;
      if (m & 0x80) { push8.call(this, this.pc); push8.call(this, this.pc >> 8); n += 2; }
      if (m & 0x40) { var o = su ? this.u : this.s; push8.call(this, o); push8.call(this, o >> 8); n += 2; }
      if (m & 0x20) { push8.call(this, this.y); push8.call(this, this.y >> 8); n += 2; }
      if (m & 0x10) { push8.call(this, this.x); push8.call(this, this.x >> 8); n += 2; }
      if (m & 0x08) { push8.call(this, this.dp); n++; }
      if (m & 0x04) { push8.call(this, this.b); n++; }
      if (m & 0x02) { push8.call(this, this.a); n++; }
      if (m & 0x01) { push8.call(this, this.cc); n++; }
      return cyc + n;
    }
    case 0x35: case 0x37: { // PULS / PULU
      var m2 = this.f8(), su2 = op === 0x35, pull8 = su2 ? this.pullS8 : this.pullU8, k = 0, h;
      if (m2 & 0x01) { this.cc = pull8.call(this); k++; }
      if (m2 & 0x02) { this.a = pull8.call(this); k++; }
      if (m2 & 0x04) { this.b = pull8.call(this); k++; }
      if (m2 & 0x08) { this.dp = pull8.call(this); k++; }
      if (m2 & 0x10) { h = pull8.call(this); this.x = (h << 8) | pull8.call(this); k += 2; }
      if (m2 & 0x20) { h = pull8.call(this); this.y = (h << 8) | pull8.call(this); k += 2; }
      if (m2 & 0x40) { h = pull8.call(this); h = (h << 8) | pull8.call(this); if (su2) this.u = h; else { this.s = h; this.nmiArmed = true; } k += 2; }
      if (m2 & 0x80) { h = pull8.call(this); this.pc = (h << 8) | pull8.call(this); k += 2; }
      return cyc + k;
    }
    case 0x39: this.pc = this.pullS16(); return cyc; // RTS
    case 0x3A: this.x = (this.x + this.b) & 0xFFFF; return cyc; // ABX
    case 0x3B: // RTI
      this.cc = this.pullS8();
      if (this.cc & EF) {
        this.a = this.pullS8(); this.b = this.pullS8(); this.dp = this.pullS8();
        this.x = this.pullS16(); this.y = this.pullS16(); this.u = this.pullS16(); cyc += 9;
      }
      this.pc = this.pullS16(); return cyc;
    case 0x3C: this.cc &= this.f8(); this.cc |= EF; this.pushAll(); this.waiting = 1; return cyc; // CWAI
    case 0x3D: r = this.a * this.b; this.setD(r); this.cc &= ~(ZF | CF); if (!r) this.cc |= ZF; if (r & 0x80) this.cc |= CF; return cyc; // MUL
    case 0x3F: this.cc |= EF; this.pushAll(); this.cc |= IF | FF; this.pc = this.r16(0xFFFA); return cyc; // SWI
    default: return cyc; // illégal
  }
};

P.accOp = function (op, cyc) {
  var hi = op >> 4, lo = op & 0xF, isB = hi >= 0xC, mode = hi & 3, ea = 0, v, r;
  // mode : 0 immédiat, 1 direct, 2 indexé, 3 étendu
  var wide = (lo === 0x3 || lo === 0xC || lo === 0xE);
  if (lo === 0xD && !isB) { // BSR / JSR
    if (mode === 0) { v = this.f8(); this.pushS16(this.pc); this.pc = (this.pc + ((v ^ 0x80) - 0x80)) & 0xFFFF; return cyc; }
    ea = this.ea(mode); this.pushS16(this.pc); this.pc = ea; return cyc;
  }
  if (lo === 0x7 || (lo === 0xF) || (isB && lo === 0xD)) { // stores
    if (mode === 0) return cyc; // illégal
    ea = this.ea(mode);
    if (lo === 0x7) { v = isB ? this.b : this.a; this.wr(ea, v); this.logic(v); return cyc; }
    if (lo === 0xD) { v = this.getD(); this.w16(ea, v); this.cc &= ~VF; this.nz16(v); return cyc; } // STD
    v = isB ? this.u : this.x; this.w16(ea, v); this.cc &= ~VF; this.nz16(v); return cyc; // STU / STX
  }
  if (mode === 0) { v = wide ? this.f16() : this.f8(); }
  else { ea = this.ea(mode); v = wide ? this.r16(ea) : this.rd(ea); }
  var acc = isB ? this.b : this.a;
  switch (lo) {
    case 0x0: r = this.sub8(acc, v, 0); break; // SUB
    case 0x1: this.sub8(acc, v, 0); return cyc; // CMP
    case 0x2: r = this.sub8(acc, v, this.cc & CF); break; // SBC
    case 0x3: if (isB) this.setD(this.add16(this.getD(), v)); else this.setD(this.sub16(this.getD(), v)); return cyc; // ADDD/SUBD
    case 0x4: r = this.logic(acc & v); break; // AND
    case 0x5: this.logic(acc & v); return cyc; // BIT
    case 0x6: r = this.logic(v); break; // LD
    case 0x8: r = this.logic(acc ^ v); break; // EOR
    case 0x9: r = this.add8(acc, v, this.cc & CF); break; // ADC
    case 0xA: r = this.logic(acc | v); break; // OR
    case 0xB: r = this.add8(acc, v, 0); break; // ADD
    case 0xC: if (isB) { this.setD(v); this.cc &= ~VF; this.nz16(v); } else this.sub16(this.x, v); return cyc; // LDD / CMPX
    case 0xE: if (isB) this.u = v; else this.x = v; this.cc &= ~VF; this.nz16(v); return cyc; // LDU / LDX
    default: return cyc;
  }
  if (isB) this.b = r; else this.a = r;
  return cyc;
};

P.page2 = function (op) {
  var hi = op >> 4, lo = op & 0xF, mode = hi & 3, ea, v;
  if (hi === 0x2) { // LBcc
    v = this.f16();
    if (this.branch(op)) { this.pc = (this.pc + v) & 0xFFFF; return 6; }
    return 5;
  }
  if (op === 0x3F) { this.cc |= EF; this.pushAll(); this.pc = this.r16(0xFFF4); return 20; } // SWI2
  var cycTab = [5, 7, 7, 8], cycLd = [4, 6, 6, 7];
  if (hi >= 0x8) {
    var isS = hi >= 0xC;
    if (lo === 0x3 && !isS) { v = mode === 0 ? this.f16() : this.r16(this.ea(mode)); this.sub16(this.getD(), v); return cycTab[mode]; } // CMPD
    if (lo === 0xC && !isS) { v = mode === 0 ? this.f16() : this.r16(this.ea(mode)); this.sub16(this.y, v); return cycTab[mode]; } // CMPY
    if (lo === 0xE) { // LDY / LDS
      v = mode === 0 ? this.f16() : this.r16(this.ea(mode));
      if (isS) { this.s = v; this.nmiArmed = true; } else this.y = v;
      this.cc &= ~VF; this.nz16(v); return cycLd[mode];
    }
    if (lo === 0xF && mode) { // STY / STS
      ea = this.ea(mode); v = isS ? this.s : this.y; this.w16(ea, v); this.cc &= ~VF; this.nz16(v); return cycLd[mode];
    }
  }
  return 2;
};

P.page3 = function (op) {
  var hi = op >> 4, lo = op & 0xF, mode = hi & 3, v;
  if (op === 0x3F) { this.cc |= EF; this.pushAll(); this.pc = this.r16(0xFFF2); return 20; } // SWI3
  var cycTab = [5, 7, 7, 8];
  if (hi >= 0x8 && hi < 0xC && (lo === 0x3 || lo === 0xC)) {
    v = mode === 0 ? this.f16() : this.r16(this.ea(mode));
    this.sub16(lo === 0x3 ? this.u : this.s, v); return cycTab[mode];
  }
  return 2;
};

root.CPU6809 = CPU6809;
if (typeof module !== 'undefined') module.exports = CPU6809;
})(typeof window !== 'undefined' ? window : this);
