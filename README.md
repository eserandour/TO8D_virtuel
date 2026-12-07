# TO8D virtuel — version 2026.12.07r

Un Thomson TO8D dans le navigateur, écrit en JavaScript, sans bibliothèque ni serveur : on ouvre
`index.html` (en ligne ou directement depuis le disque) et on allume la machine.

## Ce qu'on peut faire

- **Utiliser le TO8D comme la vraie machine** : menu de démarrage, BASIC 512, BASIC 1.0, réglages,
  exploitation de fichiers. Le clavier du PC est relié au TO8D (clavier français compris, é è ç à ù et
  les autres accents par la touche ACC).
- **Coller un programme** : <kbd>Ctrl</kbd>+<kbd>V</kbd> sur l'écran, ou le bouton « Coller du texte… ».
  Le texte est tapé ligne par ligne, au rythme où le BASIC le lit (rien n'est perdu, même pour un long
  programme) ; la machine passe en vitesse rapide pendant la frappe.
- **Disquettes** : ouvrir une image `.fd` (une ou deux faces) ou une archive `.sap`, créer une disquette
  vierge formatée, éjecter, enregistrer l'image sur le PC. On peut aussi glisser une image sur l'écran.
- **Fichiers de la disquette** : liste du catalogue, téléchargement d'un fichier, suppression, ajout de
  fichiers du PC. Un fichier texte (`.BAS`, `.TXT`, `.ASM`, `.DAT`, `.CSV`) est converti en ASCII Thomson,
  accents compris : sous BASIC 512, `LOAD"NOM"` puis `RUN`. Dans l'autre sens, un programme enregistré
  avec `SAVE"NOM",A` se télécharge en texte UTF-8.
- **Son** : le convertisseur 6 bits du TO8D (PLAY, BEEP, sons des programmes) est restitué par le navigateur.
- **Cassettes** : ouvrir une cassette `.k7`, cassette vierge, rembobiner, éjecter, enregistrer sur le PC.
  Sous BASIC : `SAVE"CASS:NOM"`, `LOAD"CASS:NOM"`. La position de la bande est affichée.
- **Crayon optique** (case « Crayon optique ») : la pointe suit le pointeur, le bouton gauche ferme
  l'interrupteur ; il ne voit que les points lumineux, comme le vrai. Le menu l'utilise quand la souris n'est
  pas branchée. Sous BASIC : `INPEN X,Y`, `PTRIG`.
- **Cartouches** : « Insérer une cartouche (.m7)… » (16 à 64 Ko, banques choisies en écrivant en $0000-$0003) ;
  le TO8D est rallumé et le menu affiche le nom de la cartouche (touche 0, ou A).
- **Manettes** : les deux manettes Thomson. Au clavier (liste « Manette au clavier » : pavé numérique, ou
  flèches + Espace pour le bouton A et Maj pour le bouton B) et avec des manettes USB, reconnues d'elles-mêmes.
  La première manette va dans la prise avant (manette 0), ou dans la prise arrière (manette 1) si la souris
  occupe la prise avant. Sous BASIC : `STICK(n)`, `STRIG(n)`.
- **Sauver l'état / Reprendre un état** : toute la machine (processeur, circuits, mémoire, disquette,
  cassette) dans un fichier `.to8d` (les fichiers `.to8` des versions précédentes se reprennent aussi), pour reprendre plus tard exactement au même instant.
- **Vidéo** : « Enregistrer une vidéo » filme l'écran (960 x 720, 4/3, 50 images par seconde) avec le son,
  jusqu'à « Arrêter l'enregistrement » ; le fichier est téléchargé en MP4 (H.264), ou en WebM si le navigateur
  ne sait pas faire de MP4. Le son enregistré est celui qu'on entend : avec « Son : non » ou en vitesse rapide,
  la vidéo est muette.
- **Vitesse** : normale (1 MHz, 50 images par seconde) ou rapide, avec le facteur d'accélération affiché ;
  « Turbo pendant les chargements » accélère seulement quand le lecteur travaille ; lecteur de disquette à la
  vitesse réelle (par défaut) ou rapide.
- **Affichage** : 4/3 comme sur un moniteur, plein écran ; image dessinée au fil du faisceau, au cycle près
  (couleurs, mode, cadre ou mémoire changés au milieu d'une ligne).
- **Majuscules** : le TO8D démarre en majuscules, comme la vraie machine (case « MAJ », touche Verr. Maj.).
- **Date** : le menu affiche la date du jour (prise sur l'ordinateur), et les fichiers enregistrés sont datés.
- **Souris** : une souris Thomson branchée sur la prise de la manette 0 (case « Souris », cochée par défaut).
  Le TO8D la détecte au démarrage ; elle suit le pointeur sur l'écran, avec ses deux boutons
  (sous BASIC 512 : `INPEN X,Y` et `PTRIG`).

## Clavier

| PC | TO8D |
|---|---|
| Lettres, chiffres, ponctuation, é è ç à ù | comme sur le PC |
| ê, ë, ï, ô… | touche ACC, automatiquement |
| Entrée, flèches | ENTRÉE, flèches |
| Inser, Suppr, Retour arrière | INS, EFF, flèche gauche puis EFF |
| Origine, Maj + Origine | curseur en haut à gauche, RAZ |
| Échap ou Ctrl + C | CNT C (interrompt le programme) |
| Fin ou Pause | STOP (pause) |
| Ctrl + lettre | CNT + lettre |
| F1 à F10 | touches de fonction (codes $90 à $99) |
| Ctrl + V | tape le presse-papiers sur le TO8D |
| ^ et ¨ (touches mortes du PC) | posés sur la lettre suivante : ê, ë, ï, ô… |
| Verr. Maj. | CAPS LOCK du TO8D (actif au démarrage ; Maj + lettre donne la minuscule) |

Une touche tenue se répète comme sur le TO8D : après 0,8 s, puis toutes les 70 ms (la répétition du
navigateur est ignorée) ; le signal KTEST reste actif tant qu'elle est enfoncée.

## Fichiers

| Fichier | Rôle |
|---|---|
| `index.html` | la page |
| `to8d-virtuel.js` | l'interface : écran, clavier, manettes, son, disquettes, cassettes, fichiers, état |
| `to8d.js` | la machine : mémoire paginée, gate array (palette, modes vidéo, balayage au cycle près), 6846, PIA, clavier (liaison série du 6804), souris, manettes, lecteurs de disquette et de cassette, sauvegarde de l'état |
| `.htaccess` | réglage du cache du navigateur (serveur Apache) |
| `cpu6809.js` | le processeur Motorola 6809 (jeu d'instructions complet, cycles) |
| `dos-thomson.js` | le DOS Thomson : catalogue, lecture et écriture de fichiers, disquette vierge, `.sap` vers `.fd` |
| `rom-to8d.js` | la ROM du TO8D (BASIC 512, BASIC 1.0, menu, moniteur), en base64 ; facultatif (voir « Publier sans la ROM ») |
| `outils/rom-vers-js.py` | fabrique `rom-to8d.js` à partir de `to8d.rom` |
| `outils/NIVEAUX.BAS` | mire BASIC des 16 niveaux de la palette, pour comparer les couleurs avec un autre émulateur ou une vraie machine |

## Notes techniques

- La ROM est exécutée telle quelle. Deux routines du moniteur sont remplacées par du JavaScript : l'accès
  au lecteur de disquette (DKCO) et celui au lecteur de cassette (K7CO), servis directement depuis l'image.
- Clavier : le microcontrôleur 6804 est émulé au niveau de sa liaison série. Il signale une touche sur CP1 ;
  le moniteur répond en baissant PC5 ; le clavier envoie 9 impulsions (CNT, MAJ, numéro de la touche sur
  7 bits), courtes pour un 0, longues pour un 1, que le moniteur mesure et traduit avec ses tables. Les
  programmes qui lisent le clavier eux-mêmes reçoivent donc ce que leur enverrait un vrai TO8D. Seules les
  suites ACC des accents (ê, ë, ô…) sont remises directement au moniteur.
- Affichage : une ligne dure 64 cycles (40 octets affichés, un par cycle). L'image est dessinée au fil du
  faisceau, et rattrapée juste avant toute écriture dans la palette, le mode, le cadre ou la mémoire
  affichée : les effets obtenus en changeant les couleurs au milieu d'une ligne sont rendus.
- Le lecteur 3"5 est simulé à sa vitesse réelle (300 tours/min, entrelacement 7, déplacement de la tête) :
  les écrans affichés pendant les chargements restent visibles le temps prévu par les programmes.
- Les couleurs de la palette (16 niveaux par composante) sont celles de DCMOTO 2026.01.14, relevées sur ses copies d'écran.
- L'image est calculée par l'émulateur et seulement affichée par le canevas : aucune relecture de pixels,
  ce qui fonctionne avec les protections anti-pistage des navigateurs et en fichier local.
- Modes vidéo : 40 colonnes (TO7/70, celui du BASIC, vérifié au pixel près sur DCMOTO), bitmap 4 et
  bitmap 4 spécial, 80 colonnes, bitmap 16, pages 1 et 2, surimpression et triple surimpression, codés d'après
  le *Manuel technique des TO8, TO9, TO9+* (registre E7DC, organisation des RAMA et RAMB).
- La souris est émulée au niveau des signaux : deux paires de signaux en quadrature (XA, XB, YA, YB) sur le
  PIA « musique et jeux », une interruption par front montant de XA ou YA, comptée par le moniteur.
- Manettes : contacts nord, sud, ouest, est sur le port A du PIA « musique et jeux », boutons A et B sur PB6/PB7
  et PB2/PB3, avec les interruptions CA1, CA2, CB1, CB2 (Manuel technique, p. 135-137).
- Crayon optique : quand le faisceau passe sous la pointe sur un point lumineux, le gate array mémorise le
  compteur de trame ($E7E4-$E7E5, bit 0 de $E7E4 à 1), lève le drapeau de $E7E7 et la ligne FIRQ, relâchée par
  la lecture de $E7E5 ; l'interrupteur est le bit 1 du port C du 6846 (Manuel technique, p. 114-117 et 129).
- Cartouche : lue en $0000-$3FFF quand le bit P2 du 6846 est à 0 ; le moniteur la reconnaît à son en-tête
  (nom terminé par $04, somme de contrôle en $1A, adresse de lancement en $1E).
- Pas encore pris en charge : imprimante.

## Origine

Écrit en décembre 2026. Référence : l'émulateur DCMOTO de Daniel Coulom (https://dcmoto.pages-perso.free.fr).
La ROM du TO8D est celle de Thomson, fournie avec DCMOTO.

## Publier sans la ROM

La ROM du TO8D (moniteur Thomson, BASIC de Microsoft) est protégée par le droit d'auteur. Pour publier
l'émulateur sans elle, il suffit de **ne pas mettre `rom-to8d.js` sur le serveur**. La page demande alors au
visiteur son propre fichier `to8d.rom` (81920 octets, celui de DCMOTO par exemple). Le fichier reste sur son
ordinateur : le navigateur le garde (stockage local) pour les visites suivantes, rien n'est envoyé au
serveur. Même quand le site fournit la ROM, le lien « Utiliser ma propre ROM… » de l'écran d'allumage
permet d'en prendre une autre, et « oublier ma ROM » revient à celle du site.

Pour fabriquer `rom-to8d.js` à partir de `to8d.rom` :

    python3 outils/rom-vers-js.py to8d.rom rom-to8d.js

## Mise en ligne et cache du navigateur

Les scripts sont appelés avec le numéro de version dans leur adresse (`to8d.js?v=2026.12.07r`) : à chaque
nouvelle version, le navigateur les recharge au lieu de garder les anciens. Quand on change de version,
il faut donc changer ce numéro **partout à la fois** : dans `to8d-virtuel.js` (`VERSION`), dans les cinq
balises `<script>` de `index.html` et dans le titre de ce fichier. Par exemple :

    sed -i 's/2026\.12\.07i/2026.12.07r/g' index.html to8d-virtuel.js README.md

Le fichier `.htaccess` (serveur Apache) demande au navigateur de revérifier la page `index.html` à chaque
visite, et lui permet de garder les scripts en cache, puisque leur adresse change avec la version.
Pour vider le cache d'une page déjà ouverte : Ctrl+F5 (ou Ctrl+Maj+R ; Cmd+Maj+R sur Mac).
