/* TO8D virtuel — interface (écran, clavier, son, disquettes, fichiers)
   Version 2026.12.07r */
(function () {
  'use strict';
  var VERSION = '2026.12.07r';
  var $ = function (id) { return document.getElementById(id); };
  function b64(s) { var bin = atob(s), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
  var DOS = window.DOSThomson;
  /* ROM : celle du site (rom-to8d.js) si elle est publiée, ou celle que le visiteur choisit sur son ordinateur.
     La ROM du visiteur reste dans son navigateur (stockage local) : rien n'est envoyé. */
  var ROM_SITE = (typeof TO8D_ROM !== 'undefined') ? b64(TO8D_ROM) : null, ROM_PERSO = null, ROM = null;
  var CLE_ROM = 'to8d-virtuel-rom';
  try { // (ancienne clé : celle des versions « TO8 virtuel »)
    var r0 = localStorage.getItem(CLE_ROM) || localStorage.getItem('to8-virtuel-rom'); if (r0) ROM_PERSO = b64(r0);
  } catch (e) { /* stockage indisponible */ }
  function romValide(u) { // 80 Ko, BASIC 512 au début
    return u.length === 81920 && String.fromCharCode.apply(null, u.subarray(1, 6)) === 'BASIC';
  }
  function majRom() {
    ROM = ROM_PERSO || ROM_SITE;
    $('btDemarrer').textContent = ROM ? 'Allumer le TO8D' : 'Choisir la ROM du TO8D…';
    $('romInfo').textContent = ROM_PERSO ? 'ROM : la vôtre (gardée par ce navigateur). Le son est activé en même temps.'
      : ROM_SITE ? 'Le son est activé en même temps.'
      : "Ce site ne fournit pas la ROM du TO8D. Choisissez votre fichier to8d.rom (81920 octets, par exemple celui de DCMOTO) : il reste sur votre ordinateur, ce navigateur le garde pour les prochaines visites.";
    $('lienRom').hidden = !ROM_SITE && !ROM_PERSO ? true : false;
    $('lienOublierRom').hidden = !ROM_PERSO;
  }

  /* ------------------------------------------------------------------ état */
  var machine = null, allume = false, generation = 0;
  var disque = null, nomDisque = '', disqueModifie = false;
  var face = 0;
  var rapide = false, turboEnCours = false, sonActif = true, mesure = { depuis: 0, images: 0, temps: 0 };

  /* ------------------------------------------------------------------ écran
     L'image du TO8D (672 x 432) est agrandie d'un facteur entier sans lissage, puis réduite avec
     lissage à la taille du canevas (4/3) : toutes les lettres identiques gardent le même dessin. */
  var canvas = $('ecran'), ctx = canvas.getContext('2d');
  var W = TO8D.WIDTH, H = TO8D.HEIGHT;
  var source = document.createElement('canvas'); source.width = W; source.height = H;
  var sctx = source.getContext('2d');
  var grand = document.createElement('canvas'), gctx = grand.getContext('2d');
  var image = sctx.createImageData(W, H), pixels = new Uint32Array(image.data.buffer);

  function ajusterTaille() {
    var r = window.devicePixelRatio || 1;
    var w = Math.max(1, Math.round(canvas.clientWidth * r)), h = Math.max(1, Math.round(canvas.clientHeight * r));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    var k = Math.max(1, Math.ceil(Math.max(w / W, h / H)));
    if (grand.width !== W * k || grand.height !== H * k) { grand.width = W * k; grand.height = H * k; }
  }
  function afficher() {
    ajusterTaille();
    sctx.putImageData(image, 0, 0);
    gctx.imageSmoothingEnabled = false;
    gctx.drawImage(source, 0, 0, grand.width, grand.height);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(grand, 0, 0, canvas.width, canvas.height);
    if (enreg) { ectx.imageSmoothingEnabled = true; ectx.imageSmoothingQuality = 'high'; ectx.drawImage(grand, 0, 0, 960, 720); }
  }
  function ecranNoir() { ajusterTaille(); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
  window.addEventListener('resize', function () { if (allume) afficher(); else ecranNoir(); });
  document.addEventListener('fullscreenchange', function () { setTimeout(function () { if (allume) afficher(); else ecranNoir(); }, 50); });

  /* ------------------------------------------------------------------ son
     Le TO8D produit le son avec un convertisseur 6 bits (PIA, E7CD). Les changements de niveau sont
     notés avec leur instant (en cycles) puis transformés en échantillons, une image (20 ms) à la fois. */
  var audio = null, sortie = null, prochain = 0, evenements = [], niveau = 0, debutImage = 0, filtreX = 0, filtreY = 0;
  function initSon() {
    if (audio) { if (audio.state === 'suspended') audio.resume(); return; }
    var AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    audio = new AC();
    sortie = audio.createGain(); sortie.connect(audio.destination);
  }
  function noterSon(cycle, v) { evenements.push(cycle, v); }
  function produireSon(fin) {
    var debut = debutImage; debutImage = fin;
    var ev = evenements; evenements = [];
    if (!audio || !sonActif || turboEnCours || audio.state !== 'running') { if (ev.length) niveau = ev[ev.length - 1]; return; }
    var taux = audio.sampleRate, n = Math.round(taux * (fin - debut) / 1e6);
    if (n <= 0) return;
    var buf = audio.createBuffer(1, n, taux), d = buf.getChannelData(0), j = 0, pas = (fin - debut) / n, t = debut;
    var silence = !ev.length && niveau === 0 && Math.abs(filtreY) < 1e-4;
    for (var i = 0; i < n; i++, t += pas) {
      while (j < ev.length && ev[j] <= t) { niveau = ev[j + 1]; j += 2; }
      var x = niveau / 63;
      filtreY = x - filtreX + 0.995 * filtreY; filtreX = x; // suppression de la composante continue
      d[i] = filtreY * 0.4;
    }
    if (silence) return;
    var src = audio.createBufferSource(); src.buffer = buf; src.connect(sortie);
    var now = audio.currentTime;
    if (prochain < now + 0.02 || prochain > now + 0.3) prochain = now + 0.08;
    src.start(prochain); prochain += n / taux;
  }

  /* ------------------------------------------------------------------ vidéo
     L'image (agrandie sans lissage puis ramenée en 960 x 720) et le son du TO8D sont enregistrés avec
     MediaRecorder : MP4 (H.264 + AAC) si le navigateur sait le faire, sinon WebM. */
  var enreg = null, ecran2 = document.createElement('canvas'); ecran2.width = 960; ecran2.height = 720;
  var ectx = ecran2.getContext('2d');
  function formatVideo() {
    var f = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', // MP4 H.264 + AAC : partout
             'video/mp4;codecs=avc1.640028,opus', 'video/mp4;codecs=avc1.42E01F,opus',          // MP4 H.264 + Opus
             'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
    for (var i = 0; i < f.length; i++) if (window.MediaRecorder && MediaRecorder.isTypeSupported(f[i])) return f[i];
    return '';
  }
  function demarrerVideo() {
    if (!allume) { message("Allumez d'abord le TO8D.", true); return; }
    var type = formatVideo();
    if (!window.MediaRecorder || !ecran2.captureStream) { message("Ce navigateur ne sait pas enregistrer de vidéo.", true); return; }
    initSon();
    ectx.fillStyle = '#000'; ectx.fillRect(0, 0, 960, 720); afficher();
    var flux = ecran2.captureStream(50);
    if (audio && sortie) { var dest = audio.createMediaStreamDestination(); sortie.connect(dest); flux.addTrack(dest.stream.getAudioTracks()[0]); }
    var morceaux = [], rec = new MediaRecorder(flux, type ? { mimeType: type, videoBitsPerSecond: 8000000 } : {});
    rec.ondataavailable = function (e) { if (e.data && e.data.size) morceaux.push(e.data); };
    rec.onstop = function () {
      var t = rec.mimeType || type || 'video/webm', ext = /mp4/.test(t) ? 'mp4' : 'webm';
      var b = new Blob(morceaux, { type: t.split(';')[0] }), a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = 'to8d-virtuel-' + new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-') + '.' + ext;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
      flux.getTracks().forEach(function (tr) { tr.stop(); });
      message('Vidéo enregistrée (' + ext.toUpperCase() + ', ' + Math.round(b.size / 1e5) / 10 + ' Mo).');
    };
    rec.start(1000);
    enreg = { rec: rec, debut: performance.now() };
    $('btVideo').textContent = "Arrêter l'enregistrement"; $('btVideo').setAttribute('aria-pressed', 'true');
    canvas.focus();
  }
  function arreterVideo() {
    if (!enreg) return;
    enreg.rec.stop(); enreg = null;
    $('btVideo').textContent = 'Enregistrer une vidéo'; $('btVideo').setAttribute('aria-pressed', 'false'); $('videoEtat').textContent = '';
    canvas.focus();
  }
  $('btVideo').addEventListener('click', function () { if (enreg) arreterVideo(); else demarrerVideo(); });
  setInterval(function () {
    if (!enreg) return;
    var s = Math.floor((performance.now() - enreg.debut) / 1000);
    $('videoEtat').textContent = '● enregistrement ' + Math.floor(s / 60) + ':' + ('0' + s % 60).slice(-2);
  }, 250);

  /* ------------------------------------------------------------------ machine */
  var voyantJusque = 0;
  function nouvelleMachine() {
    machine = new TO8D(ROM);
    machine.sound = noterSon;
    machine.diskTiming = !$('lecteurRapide').checked;
    machine.onDisk = function () { voyantJusque = performance.now() + 180; };
    machine.mouseConnect($('souris').checked);
    machine.lightPenConnect($('crayon').checked);
    if (cartouche) machine.insertCart(cartouche.data);
    if (disque) machine.insertDisk(disque);
    machine.disk = disque; // la machine et l'interface partagent la même image
    machine.k7 = cassette; // et la même cassette (avec sa position)
    machine.onTape = function () { voyantJusque = performance.now() + 180; };
    evenements = []; niveau = 0; debutImage = machine.cpu.cycles;
  }
  function allumer() {
    if (!ROM) { $('fichierRom').click(); return; }
    $('majuscules').checked = true;                // au démarrage, le TO8D est en majuscules
    initSon();
    nouvelleMachine();
    allume = true; generation++;
    $('allumage').hidden = true;
    $('btAllumer').textContent = 'Éteindre';
    canvas.focus();
    var g = generation, dernier = performance.now(), reste = 0;
    requestAnimationFrame(function boucle(t) {
      if (g !== generation) return;
      var dt = t - dernier; dernier = t;
      if (dt > 250) dt = 20;
      var turbo = rapide || (machine.pasteMode && machine.keys.length > 0) ||
                  ($('turboChargement').checked && performance.now() < voyantJusque);
      turboEnCours = turbo;
      var n = 0, debut = performance.now();
      if (turbo) {
        while (performance.now() - debut < 12) { machine.runFrame(); produireSon(machine.cpu.cycles); n++; }
        reste = 0; mesure.images += n; mesure.temps += dt;
      } else {
        reste += dt;
        while (reste >= 20 && n < 5) { machine.runFrame(); produireSon(machine.cpu.cycles); reste -= 20; n++; }
        if (n === 5) reste = 0;
      }
      if (n) { machine.render(pixels); afficher(); }
      etatManettes();
      if (t - mesure.depuis > 500) { // vitesse affichée sur le bouton (x 1 = temps réel)
        var f = turbo && mesure.temps ? Math.round(mesure.images * 20 / mesure.temps) : 1;
        $('btRapide').textContent = rapide ? 'Vitesse : rapide (×' + f + ')' : (f > 1 ? 'Vitesse : normale (turbo ×' + f + ')' : 'Vitesse : normale');
        mesure = { depuis: t, images: 0, temps: 0 };
      }
      if (machine.diskDirty) { machine.diskDirty = false; marquerModifie(); }
      $('voyant').classList.toggle('allume', performance.now() < voyantJusque);
      requestAnimationFrame(boucle);
    });
  }
  function eteindre() {
    arreterVideo();
    allume = false; generation++; machine = null;
    ecranNoir();
    $('allumage').hidden = false;
    $('btAllumer').textContent = 'Allumer';
    $('voyant').classList.remove('allume');
  }
  $('btDemarrer').addEventListener('click', function () { if (ROM) allumer(); else $('fichierRom').click(); });
  $('lienRom').addEventListener('click', function (e) { e.preventDefault(); $('fichierRom').click(); });
  $('lienOublierRom').addEventListener('click', function (e) {
    e.preventDefault(); ROM_PERSO = null; try { localStorage.removeItem(CLE_ROM); localStorage.removeItem('to8-virtuel-rom'); } catch (x) { /* rien */ } majRom();
  });
  $('fichierRom').addEventListener('change', function () {
    var f = this.files[0]; this.value = ''; if (!f) return;
    f.arrayBuffer().then(function (b) {
      var u = new Uint8Array(b);
      if (!romValide(u)) { $('romInfo').textContent = "Ce fichier n'est pas la ROM du TO8D (81920 octets, commençant par le BASIC 512)."; return; }
      ROM_PERSO = u;
      try { var s = ''; for (var i = 0; i < u.length; i += 32768) s += String.fromCharCode.apply(null, u.subarray(i, i + 32768)); localStorage.setItem(CLE_ROM, btoa(s)); }
      catch (x) { /* elle servira pour cette visite seulement */ }
      majRom(); allumer();
    });
  });
  majRom();
  $('btAllumer').addEventListener('click', function () { if (allume) eteindre(); else allumer(); });
  $('btInit').addEventListener('click', function () { if (allume) { machine.clearKeys(); machine.releaseAll(); machine.reset(); $('majuscules').checked = true; } canvas.focus(); });
  $('btRapide').addEventListener('click', function () {
    rapide = !rapide; this.textContent = rapide ? 'Vitesse : rapide' : 'Vitesse : normale';
    this.setAttribute('aria-pressed', rapide); canvas.focus();
  });
  $('btSon').addEventListener('click', function () {
    sonActif = !sonActif; this.textContent = sonActif ? 'Son : oui' : 'Son : non';
    this.setAttribute('aria-pressed', sonActif); initSon(); canvas.focus();
  });
  $('lecteurRapide').addEventListener('change', function () { if (machine) machine.diskTiming = !this.checked; });
  $('btPleinEcran').addEventListener('click', function () {
    var el = $('cadre');
    if (document.fullscreenElement) document.exitFullscreen(); else if (el.requestFullscreen) el.requestFullscreen();
    canvas.focus();
  });

  /* ------------------------------------------------------------------ clavier
     Les touches du PC donnent le caractère tapé (clavier français compris) ; les touches spéciales
     du TO8D sont reportées sur les touches équivalentes du PC. */
  var SPECIALES = {
    Enter: [0x0D], ArrowLeft: [0x08], ArrowRight: [0x09], ArrowDown: [0x0A], ArrowUp: [0x0B],
    Home: [0x1E], Insert: [0x1C], Delete: [0x1D], Backspace: [0x08, 0x1D],
    Escape: [0x03], Pause: [0x02], End: [0x02]
  };
  for (var fk = 1; fk <= 10; fk++) SPECIALES['F' + fk] = [0x8F + fk]; // touches de fonction : codes $90 à $99
  /* ------------------------------------------------------------------ manettes
     Manette jouée au clavier (pavé numérique, ou flèches + Espace/Maj) et manettes USB (API Gamepad).
     La première va dans la prise avant (manette 0) si la souris n'y est pas, sinon dans la prise arrière. */
  var JOY_TOUCHES = {
    pave: { Numpad8: 1, Numpad2: 2, Numpad4: 4, Numpad6: 8, Numpad7: 5, Numpad9: 9, Numpad1: 6, Numpad3: 10,
            Numpad0: 'a', Numpad5: 'a', NumpadDecimal: 'b', NumpadEnter: 'b' },
    fleches: { ArrowUp: 1, ArrowDown: 2, ArrowLeft: 4, ArrowRight: 8, Space: 'a', ShiftLeft: 'b', ShiftRight: 'b' }
  };
  var joyClavier = {}; // touches de manette enfoncées
  function joyTouche(e, bas) {
    var t = JOY_TOUCHES[$('manetteClavier').value];
    if (!t || !(e.code in t)) return false;
    if (bas) joyClavier[e.code] = t[e.code]; else delete joyClavier[e.code];
    e.preventDefault(); return true;
  }
  function etatManettes() {
    var etats = [], k = { dir: 0, a: false, b: false }, n = 0;
    for (var c in joyClavier) { var v = joyClavier[c]; if (v === 'a') k.a = true; else if (v === 'b') k.b = true; else k.dir |= v; n++; }
    if (n) etats.push(k);
    var pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (var i = 0; i < pads.length; i++) {
      var p = pads[i]; if (!p || !p.connected) continue;
      var bt = function (j) { return p.buttons[j] && p.buttons[j].pressed; };
      var x = p.axes[0] || 0, y = p.axes[1] || 0;
      etats.push({ dir: (y < -0.5 || bt(12) ? 1 : 0) | (y > 0.5 || bt(13) ? 2 : 0) | (x < -0.5 || bt(14) ? 4 : 0) | (x > 0.5 || bt(15) ? 8 : 0),
                   a: bt(0) || bt(2), b: bt(1) || bt(3) });
    }
    var prem = machine.mouse.on ? 1 : 0, vide = { dir: 0, a: false, b: false };
    var e0 = etats[0] || vide, e1 = etats[1] || vide;
    machine.setJoy(prem, e0.dir, e0.a, e0.b);
    machine.setJoy(1 - prem, e1.dir, e1.a, e1.b);
  }
  /* Touches mortes du PC (^ et ¨ du clavier français, ` ´ ~ d'autres claviers) : le navigateur annonce « Dead »,
     puis la lettre, composée ou non selon le système. On retient l'accent et on le pose sur la lettre suivante. */
  var morte = null;
  function accentMort(e) {
    var s = e.shiftKey, ag = e.getModifierState && e.getModifierState('AltGraph');
    switch (e.code) {
      case 'BracketLeft': return s ? '̈' : '̂';   // AZERTY : ^ et ¨
      case 'Digit7': return ag ? '̀' : null;           // AZERTY : AltGr + 7 = `
      case 'Quote': return s ? '̈' : '́';         // QWERTY international : ´ et ¨
      case 'Backquote': return s ? null : '̀';         // `
      case 'Digit6': return s ? '̂' : null;            // ^
      default: return null;
    }
  }
  var ESPACANT = { '̂': '^', '̈': '"', '̀': '`', '́': "'" };
  function composer(ch) { // lettre tapée après une touche morte
    var m = morte; morte = null;
    if (!m || ch.length !== 1) return ch;
    if (ch === ' ') return ESPACANT[m];
    var c = (ch + m).normalize('NFC');
    return c.length === 1 ? c : ch;
  }
  canvas.addEventListener('keydown', function (e) {
    if (!allume) return;
    if (joyTouche(e, true)) return;
    if (e.key === 'Dead') { morte = accentMort(e); e.preventDefault(); return; }
    if (e.repeat) { if (!e.ctrlKey || e.key.toUpperCase() !== 'V') e.preventDefault(); return; } // le TO8D répète lui-même
    var codes = null, altgr = e.getModifierState && e.getModifierState('AltGraph');
    if (e.key === 'Home' && e.shiftKey) codes = [0x0C];                       // RAZ : efface l'écran
    else if (SPECIALES[e.key]) codes = SPECIALES[e.key];
    else if (e.ctrlKey && !altgr && !e.altKey && e.key.length === 1) {
      var l = e.key.toUpperCase();
      if (l === 'V') return;                                                 // coller : géré plus bas
      if (l >= 'A' && l <= 'Z') codes = [l.charCodeAt(0) & 0x1F];            // CNT + lettre
    } else if (e.key === 'CapsLock') {                                       // CAPS LOCK du TO8D
      $('majuscules').checked = !$('majuscules').checked; e.preventDefault(); return;
    } else if (e.key.length === 1 && !(e.metaKey)) {
      var ch = composer(e.key);                                              // (lettre accentuée : telle que tapée sur le PC)
      if (/^[a-z]$/i.test(ch)) {                                             // lettre : la casse suit le TO8D,
        var haut = $('majuscules').checked ? !e.shiftKey : e.shiftKey;       // pas le verrouillage du PC
        ch = haut ? ch.toUpperCase() : ch.toLowerCase();
      }
      codes = TO8D.keyCodes(ch);
    }
    if (codes && codes.length) {
      e.preventDefault();
      machine.keyPress(e.code || e.key, codes);
    }
  });
  canvas.addEventListener('keyup', function (e) { if (allume && joyTouche(e, false)) return; if (machine) machine.keyRelease(e.code || e.key); });
  window.addEventListener('blur', function () { joyClavier = {}; if (machine) machine.releaseAll(); });
  $('manetteClavier').addEventListener('change', function () { joyClavier = {}; canvas.focus(); });
  document.addEventListener('paste', function (e) {
    if (!allume || document.activeElement !== canvas) return;
    var t = (e.clipboardData || window.clipboardData).getData('text');
    if (t) { e.preventDefault(); machine.typeUnicode(t, true); }
  });
  canvas.addEventListener('mousedown', function () { canvas.focus(); });
  canvas.addEventListener('focus', function () { $('clavierEtat').textContent = 'Le clavier est relié au TO8D.'; });
  canvas.addEventListener('blur', function () { machine.releaseAll(); $('clavierEtat').textContent = "Cliquez sur l'écran pour taper sur le TO8D."; });

  $('btColler').addEventListener('click', function () { $('dlgColler').showModal(); $('texteColler').focus(); });
  $('btCollerOk').addEventListener('click', function () {
    var t = $('texteColler').value;
    $('dlgColler').close();
    if (t && allume) machine.typeUnicode(t, true);
    canvas.focus();
  });
  $('btCollerAnnuler').addEventListener('click', function () { $('dlgColler').close(); canvas.focus(); });

  /* ------------------------------------------------------------------ souris
     La souris Thomson se branche sur la prise de la manette 0 ; le TO8D la détecte au démarrage.
     La position du pointeur sur l'écran devient la position visée par la souris du TO8D. */
  function pointTO8D(e) {
    var r = canvas.getBoundingClientRect();
    var x = ((e.clientX - r.left) / r.width * W - 16) / 2, y = ((e.clientY - r.top) / r.height * H - 16) / 2;
    return { x: Math.max(0, Math.min(319, Math.round(x))), y: Math.max(0, Math.min(199, Math.round(y))) };
  }
  var boutons = 0;
  /* Crayon optique : la pointe suit le pointeur (hors de l'image, elle ne voit rien), le bouton gauche
     ferme son interrupteur. */
  function crayon(e) {
    if (!allume || !$('crayon').checked) return;
    var r = canvas.getBoundingClientRect();
    var x = ((e.clientX - r.left) / r.width * W - 16) / 2, y = ((e.clientY - r.top) / r.height * H - 16) / 2;
    machine.lightPen(Math.floor(x), Math.floor(y), e.buttons & 1);
  }
  canvas.addEventListener('pointermove', function (e) {
    crayon(e);
    if (!allume || !$('souris').checked) return;
    var p = pointTO8D(e); machine.mouseTarget(p.x, p.y);
  });
  canvas.addEventListener('pointerdown', function (e) {
    crayon(e);
    if (!allume || !$('souris').checked) return;
    boutons = e.buttons; machine.mouseButtons(boutons & 1, boutons & 2);
    var p = pointTO8D(e); machine.mouseTarget(p.x, p.y);
  });
  canvas.addEventListener('pointerup', function (e) {
    crayon(e);
    if (!allume) return;
    boutons = e.buttons; machine.mouseButtons(boutons & 1, boutons & 2);
  });
  canvas.addEventListener('pointerleave', function () { if (allume) machine.lightPen(-1, -1, false); });
  canvas.addEventListener('contextmenu', function (e) { if ($('souris').checked || $('crayon').checked) e.preventDefault(); });
  $('crayon').addEventListener('change', function () {
    canvas.classList.toggle('avec-souris', $('souris').checked || this.checked);
    if (allume) machine.lightPenConnect(this.checked);
    canvas.focus();
  });
  $('souris').addEventListener('change', function () {
    canvas.classList.toggle('avec-souris', this.checked || $('crayon').checked);
    if (allume) {
      machine.mouseConnect(this.checked);
      message(this.checked ? 'Souris branchée : le TO8D la détecte au démarrage, cliquez sur « Réinitialiser ».'
                           : 'Souris débranchée : cliquez sur « Réinitialiser » pour que le TO8D en tienne compte.');
    }
    canvas.focus();
  });
  canvas.classList.toggle('avec-souris', $('souris').checked || $('crayon').checked);

  /* ------------------------------------------------------------------ disquettes */
  function telecharger(donnees, nom, type) {
    var url = URL.createObjectURL(new Blob([donnees], { type: type || 'application/octet-stream' }));
    var a = document.createElement('a'); a.href = url; a.download = nom;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }
  function message(t, erreur) {
    var m = $('message'); m.textContent = t; m.className = erreur ? 'erreur' : '';
    clearTimeout(message.t); message.t = setTimeout(function () { m.textContent = ''; }, 6000);
  }
  function marquerModifie() { disqueModifie = true; majDisque(); }
  function insererDisque(d, nom) {
    disque = d; nomDisque = nom; disqueModifie = false; face = 0;
    if (machine) { machine.insertDisk(disque); machine.disk = disque; }
    majDisque();
  }
  function ouvrirImage(fichier) {
    var r = new FileReader();
    r.onload = function () {
      var u = new Uint8Array(r.result), nom = fichier.name;
      try {
        if (/\.sap$/i.test(nom)) { u = DOS.sapToFd(u); nom = nom.replace(/\.sap$/i, '.fd'); }
        else if (u.length !== 327680 && u.length !== 655360) {
          if (u.length > 655360 || u.length % 256) throw new Error('Taille inattendue pour une image de disquette .fd (' + u.length + ' octets).');
          var c = new Uint8Array(u.length <= 327680 ? 327680 : 655360); c.fill(0xE5); c.set(u); u = c;
        }
        insererDisque(u, nom); message('Disquette « ' + nom + ' » dans le lecteur.');
      } catch (err) { message(err.message, true); }
    };
    r.readAsArrayBuffer(fichier);
  }
  $('btOuvrir').addEventListener('click', function () { $('fichierDisque').click(); });
  $('fichierDisque').addEventListener('change', function () { if (this.files[0]) ouvrirImage(this.files[0]); this.value = ''; canvas.focus(); });
  $('btNouvelle').addEventListener('click', function () {
    if (disque && disqueModifie && !confirm('La disquette actuelle a été modifiée et pas enregistrée. La remplacer quand même ?')) return;
    insererDisque(DOS.blank(1, 'TO8D'), 'disquette.fd'); disqueModifie = true; majDisque();
    message('Disquette vierge formatée dans le lecteur.'); canvas.focus();
  });
  $('btEjecter').addEventListener('click', function () {
    if (disque && disqueModifie && !confirm("La disquette a été modifiée et pas enregistrée. L'éjecter quand même ?")) return;
    disque = null; nomDisque = ''; disqueModifie = false;
    if (machine) machine.ejectDisk();
    majDisque(); canvas.focus();
  });
  $('btEnregistrer').addEventListener('click', function () {
    if (!disque) return;
    telecharger(disque, /\.fd$/i.test(nomDisque) ? nomDisque : (nomDisque || 'disquette') + '.fd');
    disqueModifie = false; majDisque(); canvas.focus();
  });
  window.addEventListener('beforeunload', function (e) { if (disque && disqueModifie) { e.preventDefault(); e.returnValue = ''; } });

  /* ------------------------------------------------------------------ fichiers de la disquette */
  var TYPES = ['BASIC', 'données', 'langage machine', 'source assembleur'];
  function majDisque() {
    $('nomDisque').textContent = disque ? nomDisque + (disqueModifie ? ' (modifiée)' : '') : 'aucune';
    ['btEjecter', 'btEnregistrer', 'btAjouter'].forEach(function (id) { $(id).disabled = !disque; });
    var faces = disque ? DOS.faces(disque) : 1;
    $('choixFace').hidden = faces < 2;
    var tb = $('listeFichiers'); tb.innerHTML = '';
    if (!disque) { $('placeLibre').textContent = ''; return; }
    var liste;
    try { liste = DOS.list(disque, face); } catch (e) { liste = []; }
    liste.forEach(function (f) {
      var tr = document.createElement('tr');
      var td = function (t) { var c = document.createElement('td'); c.textContent = t; tr.appendChild(c); return c; };
      td(f.nom); td(f.ext); td((TYPES[f.type] || f.type) + (f.ascii ? ' (texte)' : '')); td(f.taille + ' o').className = 'nombre';
      var act = td('');
      var b1 = document.createElement('button'); b1.textContent = 'Télécharger'; b1.type = 'button';
      b1.addEventListener('click', function () {
        var d = DOS.read(disque, face, f), nom = f.nom + (f.ext ? '.' + f.ext : '');
        if (f.ascii) telecharger(DOS.toText(d), nom, 'text/plain;charset=utf-8'); else telecharger(d, nom);
      });
      var b2 = document.createElement('button'); b2.textContent = 'Supprimer'; b2.type = 'button';
      b2.addEventListener('click', function () {
        if (!confirm('Supprimer ' + f.nom + '.' + f.ext + ' de la disquette ?')) return;
        DOS.remove(disque, face, f); marquerModifie();
      });
      act.appendChild(b1); act.appendChild(b2);
      tb.appendChild(tr);
    });
    if (!liste.length) { var tr = document.createElement('tr'), c = document.createElement('td'); c.colSpan = 5; c.textContent = 'Catalogue vide (ou disquette non formatée pour le DOS Thomson).'; tr.appendChild(c); tb.appendChild(tr); }
    $('placeLibre').textContent = Math.round(DOS.free(disque, face) / 1024) + ' Ko libres';
  }
  $('face').addEventListener('change', function () { face = +this.value; majDisque(); });
  $('btAjouter').addEventListener('click', function () { $('fichiersAjout').click(); });
  $('fichiersAjout').addEventListener('change', function () { ajouterFichiers(this.files); this.value = ''; });

  var TEXTE = { BAS: 0, TXT: 1, DAT: 1, ASM: 3, CSV: 1 };
  function ajouterFichiers(fichiers) {
    if (!disque) { message("Mettez d'abord une disquette dans le lecteur.", true); return; }
    Array.prototype.forEach.call(fichiers, function (fichier) {
      var r = new FileReader();
      r.onload = function () {
        var u = new Uint8Array(r.result), m = /^(.*?)(?:\.([^.]*))?$/.exec(fichier.name);
        var nom = (m[1] || 'FICHIER').toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 8) || 'FICHIER';
        var ext = (m[2] || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
        var texte = (ext in TEXTE) && u.indexOf(0) < 0, type = ext in TEXTE ? TEXTE[ext] : (ext === 'BIN' ? 2 : 1);
        try {
          if (texte) {
            var s = new TextDecoder('utf-8').decode(u);
            DOS.write(disque, face, nom, ext, type, true, DOS.fromText(s));
          } else DOS.write(disque, face, nom, ext, type, false, u);
          marquerModifie(); message(nom + (ext ? '.' + ext : '') + ' ajouté à la disquette' + (texte ? ' (texte)' : '') + '.');
        } catch (err) { message(err.message, true); }
      };
      r.readAsArrayBuffer(fichier);
    });
  }

  /* ------------------------------------------------------------------ état de la machine
     Fichier .to8d : l'état complet (JSON, tableaux d'octets en base 64), compressé en gzip si le navigateur sait le faire. */
  function versJSON(e) {
    return JSON.stringify(e, function (k, v) {
      if (v instanceof Uint8Array) { var s = '', i; for (i = 0; i < v.length; i += 32768) s += String.fromCharCode.apply(null, v.subarray(i, i + 32768)); return { u8: btoa(s) }; }
      return v;
    });
  }
  function depuisJSON(t) {
    return JSON.parse(t, function (k, v) {
      if (v && typeof v === 'object' && typeof v.u8 === 'string') { var s = atob(v.u8), u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }
      return v;
    });
  }
  function flux(donnees, transfo) { return new Response(new Blob([donnees]).stream().pipeThrough(transfo)).arrayBuffer(); }
  $('btEtatSauver').addEventListener('click', function () {
    if (!allume) { message("Allumez d'abord le TO8D.", true); return; }
    var t = versJSON(machine.saveState()), nom = 'etat-to8d-' + new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-') + '.to8d';
    if (window.CompressionStream) flux(t, new CompressionStream('gzip')).then(function (b) { telecharger(new Uint8Array(b), nom, 'application/octet-stream'); });
    else telecharger(new TextEncoder().encode(t), nom, 'application/octet-stream');
    message("État enregistré : « Reprendre un état… » remettra la machine exactement ici."); canvas.focus();
  });
  $('btEtatReprendre').addEventListener('click', function () { $('fichierEtat').click(); });
  $('fichierEtat').addEventListener('change', function () {
    var f = this.files[0]; this.value = ''; if (!f) return;
    f.arrayBuffer().then(function (b) {
      var u = new Uint8Array(b);
      if (u[0] === 0x1F && u[1] === 0x8B) return flux(u, new DecompressionStream('gzip')).then(function (d) { return new TextDecoder().decode(d); });
      return new TextDecoder().decode(u);
    }).then(function (t) {
      var e = depuisJSON(t);
      if (!allume) allumer();
      machine.loadState(e);
      evenements = []; niveau = 0; debutImage = machine.cpu.cycles; face = 0;
      disque = machine.disk; nomDisque = disque ? (nomDisque || 'disquette.fd') : ''; disqueModifie = false;
      cassette = machine.k7; nomK7 = cassette ? (nomK7 || 'cassette.k7') : '';
      cartouche = e.cartouche ? { data: new Uint8Array(e.cartouche), nom: cartouche ? cartouche.nom : 'cartouche.m7' } : null; majCart();
      $('souris').checked = machine.mouse.on; $('crayon').checked = machine.lp.on;
      majDisque(); majK7(); machine.render(pixels); afficher();
      message('État repris : « ' + f.name + ' ».'); canvas.focus();
    }).catch(function (err) { message(err.message || String(err), true); });
  });

  /* ------------------------------------------------------------------ cartouche
     Une cartouche se branche TO8D éteint : l'insérer ou la retirer rallume la machine. Le menu affiche alors
     son nom (touche 0, ou A pour démarrer aussi sur la disquette). */
  var cartouche = null;
  function majCart() {
    $('cartEtat').textContent = cartouche ? '« ' + cartouche.nom + ' » (' + (cartouche.data.length >> 10) + ' Ko)' : 'pas de cartouche';
    $('btCartRetirer').disabled = !cartouche;
  }
  function rallumer() { if (allume) { eteindre(); allumer(); } }
  $('btCartInserer').addEventListener('click', function () { $('fichierCart').click(); });
  $('fichierCart').addEventListener('change', function () {
    var f = this.files[0]; this.value = ''; if (!f) return;
    f.arrayBuffer().then(function (b) {
      var d = new Uint8Array(b);
      if (!d.length || d.length > 65536) { message('Une cartouche fait de 1 à 64 Ko (' + d.length + ' octets ici).', true); return; }
      cartouche = { data: d, nom: f.name }; majCart(); rallumer();
      message('Cartouche « ' + f.name + ' » insérée' + (allume ? ', TO8D rallumé.' : '.') + ' Au menu : touche 0.');
    });
  });
  $('btCartRetirer').addEventListener('click', function () { cartouche = null; majCart(); rallumer(); canvas.focus(); });

  /* ------------------------------------------------------------------ cassette
     L'image .k7 est la suite des octets de la bande. Sous BASIC : SAVE"CASS:NOM", LOAD"CASS:NOM". */
  var cassette = null, nomK7 = '';
  function majK7() {
    var k = cassette;
    $('k7Etat').textContent = k ? '« ' + nomK7 + ' » : ' + k.pos + ' / ' + k.taille + ' octets' + (k.modifiee ? ' (modifiée)' : '') : 'pas de cassette';
    $('btK7Rembobiner').disabled = $('btK7Ejecter').disabled = !k;
    $('btK7Enregistrer').disabled = !k || !k.taille;
  }
  function insererK7(d, nom) {
    var m0 = machine || { insertTape: TO8D.prototype.insertTape };
    m0.insertTape.call(m0, d); cassette = m0.k7; nomK7 = nom;
    if (machine) machine.k7 = cassette;
    majK7();
  }
  function ouvrirK7(fichier) {
    var r = new FileReader();
    r.onload = function () { insererK7(new Uint8Array(r.result), fichier.name); message('Cassette « ' + fichier.name + ' » dans le lecteur, rembobinée.'); };
    r.readAsArrayBuffer(fichier);
  }
  $('btK7Ouvrir').addEventListener('click', function () { $('fichierK7').click(); });
  $('fichierK7').addEventListener('change', function () { if (this.files[0]) ouvrirK7(this.files[0]); this.value = ''; canvas.focus(); });
  $('btK7Vierge').addEventListener('click', function () {
    if (cassette && cassette.modifiee && !confirm("La cassette a été modifiée et pas enregistrée. La remplacer quand même ?")) return;
    insererK7(null, 'cassette.k7'); message('Cassette vierge dans le lecteur.'); canvas.focus();
  });
  $('btK7Rembobiner').addEventListener('click', function () { if (cassette) cassette.pos = 0; majK7(); canvas.focus(); });
  $('btK7Ejecter').addEventListener('click', function () {
    if (cassette && cassette.modifiee && !confirm("La cassette a été modifiée et pas enregistrée. L'éjecter quand même ?")) return;
    cassette = null; if (machine) machine.k7 = null; majK7(); canvas.focus();
  });
  $('btK7Enregistrer').addEventListener('click', function () {
    if (!cassette) return;
    telecharger(cassette.data.slice(0, cassette.taille), /\.k7$/i.test(nomK7) ? nomK7 : nomK7 + '.k7', 'application/octet-stream');
    cassette.modifiee = false; majK7(); canvas.focus();
  });
  setInterval(function () { if (cassette) majK7(); }, 500);

  /* glisser-déposer : une image .fd/.sap va dans le lecteur, les autres fichiers sur la disquette */
  var cadre = $('cadre');
  ['dragenter', 'dragover'].forEach(function (ev) { cadre.addEventListener(ev, function (e) { e.preventDefault(); cadre.classList.add('depot'); }); });
  ['dragleave', 'drop'].forEach(function (ev) { cadre.addEventListener(ev, function () { cadre.classList.remove('depot'); }); });
  cadre.addEventListener('drop', function (e) {
    e.preventDefault();
    var fs = Array.prototype.slice.call(e.dataTransfer.files);
    var images = fs.filter(function (f) { return /\.(fd|sap)$/i.test(f.name); });
    var k7 = fs.filter(function (f) { return /\.k7$/i.test(f.name); });
    if (k7.length) ouvrirK7(k7[0]);
    var autres = fs.filter(function (f) { return !/\.(fd|sap|k7)$/i.test(f.name); });
    if (images.length) ouvrirImage(images[0]);
    if (autres.length) setTimeout(function () { ajouterFichiers(autres); }, images.length ? 300 : 0);
    canvas.focus();
  });

  $('version').textContent = VERSION;
  ecranNoir(); majDisque(); majK7(); majCart();
})();
