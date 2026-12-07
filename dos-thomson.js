/* DOS Thomson (disquettes 3"5 du TO8D, secteurs de 256 octets) — TO8D virtuel
   Lecture et écriture des fichiers d'une image .fd, disquette vierge, conversion .sap -> .fd.

   Organisation d'une face : 80 pistes de 16 secteurs de 256 octets. Le catalogue est sur la piste 20 :
   secteur 1 = nom de la disquette, secteur 2 = table d'allocation (FAT), secteurs 3 à 16 = catalogue
   (8 entrées de 32 octets par secteur). L'espace est découpé en 160 blocs de 8 secteurs (2 par piste).
   FAT : l'octet b+1 décrit le bloc b : FF libre, FE réservé, 00-9F bloc suivant, C1-C8 dernier bloc
   (avec 1 à 8 secteurs utilisés).
   Entrée du catalogue : nom (8), extension (3), type (0 BASIC, 1 données, 2 langage machine,
   3 source assembleur), drapeau (00 binaire, FF ASCII), premier bloc, octets utilisés dans le dernier
   secteur (2 octets). Premier octet 00 = fichier effacé, FF = entrée jamais utilisée.
   Un fichier n'utilise que 255 octets par secteur : le 256e octet de chaque secteur est ignoré. */
(function (root) {
'use strict';
var SECTOR = 256, UTILE = 255, FACE = 80 * 16 * SECTOR;
var DOS = {};

function off(face, track, sector) { return face * FACE + (track * 16 + sector - 1) * SECTOR; }

DOS.faces = function (disk) { return disk.length >= 2 * FACE ? 2 : 1; };

DOS.blank = function (faces, nom) {
  var d = new Uint8Array((faces || 1) * FACE);
  d.fill(0xE5);
  for (var f = 0; f < (faces || 1); f++) {
    var s1 = off(f, 20, 1); d.fill(0xFF, s1, s1 + SECTOR);
    nom = (nom || '').toUpperCase().slice(0, 8);
    for (var i = 0; i < 8; i++) d[s1 + i] = i < nom.length ? nom.charCodeAt(i) : 0x20;
    var fat = off(f, 20, 2); d.fill(0x00, fat, fat + SECTOR); d.fill(0xFF, fat + 1, fat + 161);
    d[fat + 41] = 0xFE; d[fat + 42] = 0xFE; // piste 20 réservée
    d.fill(0xFF, off(f, 20, 3), off(f, 20, 3) + 14 * SECTOR);
  }
  return d;
};

DOS.list = function (disk, face) {
  var out = [], fat = off(face, 20, 2);
  for (var s = 3; s <= 16; s++) for (var e = 0; e < 8; e++) {
    var o = off(face, 20, s) + e * 32, b0 = disk[o];
    if (b0 === 0x00 || b0 === 0xFF) continue;
    var nom = '', ext = '';
    for (var i = 0; i < 8; i++) nom += String.fromCharCode(disk[o + i]);
    for (i = 8; i < 11; i++) ext += String.fromCharCode(disk[o + i]);
    var f = { entree: o, nom: nom.replace(/ +$/, ''), ext: ext.replace(/ +$/, ''), type: disk[o + 11], ascii: disk[o + 12] === 0xFF,
              bloc: disk[o + 13], dernier: (disk[o + 14] << 8) | disk[o + 15] };
    f.taille = DOS.read(disk, face, f).length;
    out.push(f);
  }
  return out;
};

DOS.read = function (disk, face, f) {
  var fat = off(face, 20, 2), blk = f.bloc, parts = [], guard = 0;
  while (guard++ < 160) {
    if (blk >= 160) break;
    var nxt = disk[fat + blk + 1], t = blk >> 1, s0 = (blk & 1) * 8 + 1;
    if (nxt >= 0xC1 && nxt <= 0xC8) {
      var n = nxt - 0xC0;
      for (var k = 0; k < n; k++) {
        var o = off(face, t, s0 + k), len = (k === n - 1) ? Math.min(f.dernier, UTILE) : UTILE;
        parts.push(disk.subarray(o, o + len));
      }
      break;
    }
    for (k = 0; k < 8; k++) { o = off(face, t, s0 + k); parts.push(disk.subarray(o, o + UTILE)); }
    if (nxt >= 160) break;
    blk = nxt;
  }
  var total = 0; parts.forEach(function (p) { total += p.length; });
  var r = new Uint8Array(total), pos = 0; parts.forEach(function (p) { r.set(p, pos); pos += p.length; });
  return r;
};

DOS.remove = function (disk, face, f) {
  var fat = off(face, 20, 2), blk = f.bloc, guard = 0;
  while (blk < 160 && guard++ < 160) {
    var nxt = disk[fat + blk + 1];
    disk[fat + blk + 1] = 0xFF;
    if (nxt >= 0xC1 || nxt >= 160) break;
    blk = nxt;
  }
  disk[f.entree] = 0x00;
};

DOS.free = function (disk, face) {
  var fat = off(face, 20, 2), n = 0;
  for (var b = 0; b < 160; b++) if (disk[fat + b + 1] === 0xFF) n++;
  return n * 8 * SECTOR;
};

// Ajoute (ou remplace) un fichier. nom : 8 caractères, ext : 3, type 0-3, ascii : booléen.
DOS.write = function (disk, face, nom, ext, type, ascii, data) {
  nom = nom.toUpperCase().slice(0, 8); ext = ext.toUpperCase().slice(0, 3);
  DOS.list(disk, face).forEach(function (f) { if (f.nom === nom && f.ext === ext) DOS.remove(disk, face, f); });
  var fat = off(face, 20, 2), secteurs = Math.max(1, Math.ceil(data.length / UTILE)), blocs = Math.ceil(secteurs / 8);
  // entrée libre
  var entree = -1;
  for (var s = 3; s <= 16 && entree < 0; s++) for (var e = 0; e < 8; e++) {
    var o = off(face, 20, s) + e * 32; if (disk[o] === 0x00 || disk[o] === 0xFF) { entree = o; break; }
  }
  if (entree < 0) throw new Error('Le catalogue de la disquette est plein.');
  // blocs libres, au plus près de la piste 20 (comme le DOS)
  var libres = [];
  for (var b = 0; b < 160; b++) if (disk[fat + b + 1] === 0xFF) libres.push(b);
  libres.sort(function (x, y) { return Math.abs(x - 40.5) - Math.abs(y - 40.5); });
  if (libres.length < blocs) throw new Error('Pas assez de place sur la disquette.');
  var pris = libres.slice(0, blocs);
  for (var i = 0; i < blocs; i++) {
    var blk = pris[i], t = blk >> 1, s0 = (blk & 1) * 8 + 1;
    for (var k = 0; k < 8; k++) {
      var idx = i * 8 + k; if (idx >= secteurs) break;
      var so = off(face, t, s0 + k), part = data.subarray(idx * UTILE, (idx + 1) * UTILE);
      disk.fill(0x00, so, so + SECTOR); disk[so + UTILE] = 0xFF; disk.set(part, so);
    }
    disk[fat + blk + 1] = (i === blocs - 1) ? 0xC0 + (secteurs - i * 8) : pris[i + 1];
  }
  var dernier = data.length - (secteurs - 1) * UTILE;
  disk.fill(0x00, entree, entree + 32);
  for (i = 0; i < 8; i++) disk[entree + i] = i < nom.length ? nom.charCodeAt(i) : 0x20;
  for (i = 0; i < 3; i++) disk[entree + 8 + i] = i < ext.length ? ext.charCodeAt(i) : 0x20;
  disk[entree + 11] = type; disk[entree + 12] = ascii ? 0xFF : 0x00; disk[entree + 13] = pris[0];
  disk[entree + 14] = (dernier >> 8) & 0xFF; disk[entree + 15] = dernier & 0xFF;
};

/* Texte Thomson <-> texte Unicode. Les lettres accentuées s'écrivent 16 (ACC) + accent + lettre :
   41 grave, 42 aigu, 43 circonflexe, 48 tréma, 4B cédille ; 16 30 donne « ° ». Les lignes finissent par 0D 0A. */
var ACC = { 0x41: '̀', 0x42: '́', 0x43: '̂', 0x48: '̈', 0x4B: '̧' };
var ACC_INV = {}; Object.keys(ACC).forEach(function (k) { ACC_INV[ACC[k]] = +k; });
DOS.toText = function (bytes) {
  var s = '';
  for (var i = 0; i < bytes.length; i++) {
    var c = bytes[i];
    if (c === 0x16 && bytes[i + 1] === 0x30) { s += '°'; i += 1; continue; }
    if (c === 0x16 && i + 2 < bytes.length && ACC[bytes[i + 1]]) { s += (String.fromCharCode(bytes[i + 2]) + ACC[bytes[i + 1]]).normalize('NFC'); i += 2; }
    else if (c === 0x0D) { s += '\n'; if (bytes[i + 1] === 0x0A) i++; }
    else if (c === 0x0A) s += '\n';
    else if (c === 0x1A) break; // fin de fichier
    else s += String.fromCharCode(c);
  }
  return s;
};
DOS.fromText = function (s) {
  var out = [];
  s = s.replace(/\r\n?/g, '\n');
  for (var i = 0; i < s.length; i++) {
    var ch = s[i];
    if (ch === '\n') { out.push(0x0D, 0x0A); continue; }
    var c = ch.charCodeAt(0);
    if (c < 0x80) { out.push(c); continue; }
    if (ch === '°') { out.push(0x16, 0x30); continue; }
    var d = ch.normalize('NFD');
    if (d.length === 2 && ACC_INV[d[1]] && d.charCodeAt(0) < 0x80) { out.push(0x16, ACC_INV[d[1]], d.charCodeAt(0)); continue; }
    out.push(0x3F); // caractère sans équivalent : « ? »
  }
  return new Uint8Array(out);
};

/* Archive .sap (Alexandre Pukall) -> image .fd. En-tête de 66 octets, puis pour chaque secteur :
   format, protection, piste, secteur (4 octets), données « xor B3 », CRC (2 octets). */
DOS.sapToFd = function (sap) {
  if (sap.length < 66 || String.fromCharCode.apply(null, sap.subarray(1, 9)) !== 'SYSTEME ') throw new Error("Ce fichier n'est pas une archive SAP.");
  var taille = sap[0] === 2 ? 128 : 256;
  if (taille !== 256) throw new Error('Archive SAP de disquette 5"25 (secteurs de 128 octets) : non prise en charge par le TO8D.');
  var rec = 4 + taille + 2, n = Math.floor((sap.length - 66) / rec), pistes = 0;
  for (var i = 0; i < n; i++) pistes = Math.max(pistes, sap[66 + i * rec + 2] + 1);
  var fd = new Uint8Array(Math.max(80, pistes) * 16 * 256).fill(0xE5);
  for (i = 0; i < n; i++) {
    var o = 66 + i * rec, t = sap[o + 2], s = sap[o + 3];
    if (s < 1 || s > 16) continue;
    var dst = (t * 16 + s - 1) * 256;
    for (var k = 0; k < 256; k++) fd[dst + k] = sap[o + 4 + k] ^ 0xB3;
  }
  return fd.length > FACE ? fd.subarray(0, FACE) : fd;
};

root.DOSThomson = DOS;
if (typeof module !== 'undefined') module.exports = DOS;
})(typeof window !== 'undefined' ? window : this);
