# Herdr — layout « projets »

Un layout pour [Herdr](https://herdr.dev) orienté **projets** plutôt que conversations :
chaque projet regroupe ses agents et terminaux, ses merge requests GitLab et pull requests GitHub (avec l'état
des tests et de la fusion), un ticket Notion suivi automatiquement, des liens et un carnet
de notes. Thème Solarized clair, police Geist.

![aperçu](layouts/projets.svg)

## Installation

```sh
git clone git@github.com:soixante/configs.git && cd configs/herdr
./install.sh            # n'écrase rien ; refuse si un fichier du même nom existe déjà
./install.sh --zshrc    # idem + rattachement automatique des MR après un `git push`
./install.sh --jauges   # idem + jauges d'utilisation Claude (colonnes fines à droite)
```

Les options se combinent (`./install.sh --zshrc --jauges`).

**Jauges `--jauges`** : deux barres verticales Claude, fenêtre de 5 h (orange) et semaine (violet).
Elles sont alimentées par la barre d'état de Claude Code. Dans `~/.claude/settings.json`,
  `"statusLine": { "type": "command", "command": "/usr/bin/python3 -B /Users/<toi>/.config/herdr-app/mods/agent-usage-hud/capture_claude.py" }`
  (chemin complet ; `install.sh --jauges` affiche la ligne exacte). Cela remplace ta barre d'état Claude par
  « model · folder · 5h % · 7d % ». La mesure se met à jour quand une session Claude tourne.

Puis dans Herdr : `cmd-shift-l` (ou Réglages → Look) → **projets**.

Le script copie dans `~/.config/herdr-app/` : le layout, le thème `solarized-light`,
les mods `projets`, `solarized-console` et `solarized-toast`, la commande `herdr-projet`
(liée dans `~/.local/bin`). Il ajoute les raccourcis à `keys.json` **seulement s'ils sont
libres** (sauvegarde `keys.json.avant-projets-<date>`) et liste ceux qu'il a laissés.

À faire une fois :
- **GitHub** (optionnel) : `brew install gh && gh auth login`. Sans `gh`, les PR des dépôts
  publics sont quand même suivies (toutes les 10 min, limite anonyme de GitHub).
- **GitLab** : `glab auth login --hostname gitlab.cube.clubic.com` (hôte par défaut réglable
  dans `~/.config/herdr-app/projects/config.json` → `gitlab_host`).
- **Notion** (optionnel) : crée une intégration interne, partage-lui la base de tickets
  (••• → Connexions), colle son jeton dans `~/.config/herdr-app/projects/notion-token`
  (`chmod 600`).

## Utilisation

| Raccourci | Action |
|---|---|
| `⌘G` | aller à un projet (nom, tag, MR, ticket…) ou le créer |
| `⌘T` | nouveau terminal (dans `dossier_terminaux` si réglé) |
| `⌘⇧N` | nouveau projet « Feature » : nom, branche `feat/…` (confirmation si elle existe déjà en local), ticket Notion facultatif |
| `⌘⇧B` | nouveau projet « Bug fix / TMA » : même formulaire, branche `fix/…`, tag `#tma` (`tags_fix` / `tags_feature` dans `projects/config.json`) |
| `⌘⇧P` | nouveau projet « Personal » : même formulaire, sans branche proposée, tag `#perso` (`tags_perso`). Remplace la palette de commandes de Herdr dans ce layout : remets-la ailleurs dans `keys.json` (ex. `"cmd-shift-k": "app.palette"` dans `global`) |
| `⌘⇧G` | déplacer l'onglet actif vers un projet, sans couper ses agents |
| `⌘E` | tags du projet, et leur couleur |
| `⌘I` | afficher / masquer la fiche projet |
| `⌘K` | dernier message de « NEEDS YOU » : ouvre l'agent concerné et le marque comme lu |
| `⌘1` | focus sur la liste (`⌘T` / `⌘N` pour naviguer, Entrée pour ouvrir) |
| `⌘⇧T` | renommer le projet |

- **Un projet = un espace Herdr** : changer de projet n'affiche que ses onglets.
- **Branches du projet** : toute MR / PR ouverte depuis l'une d'elles, dans n'importe quel dépôt,
  rejoint le projet et quitte les projets qui l'avaient seulement devinée. Une branche
  n'appartient qu'à un projet. Pour les rattacher : formulaire de création, fiche (champ
  « + branch » et suggestions « Seen here » en un clic), ou `hp branch add` dans un terminal. Préfixes proposés : `projects/config.json` → `prefixe_branche` (`feat/`) et `prefixe_fix` (`fix/`).
- Colonne de gauche : projets (filtre par tags, badges GitLab / Notion), puis
  **NEEDS YOU** : une pile, le plus récent en haut (demandes des agents et tâches terminées). Un message
  est lu quand ⌘K le dépile, quand tu cliques dessus ou sur ×, quand tu es dans le terminal de l'agent,
  quand l'agent repart ou reçoit sa réponse, ou quand son terminal est fermé.
- Fiche de droite : agents et conversations (reprise d'une conversation enregistrée en un
  clic, déplacement vers un autre projet), MR avec tests et statut de fusion, ticket Notion,
  liens (ouverts dans Firefox), notes.
  Les artifacts claude.ai publiés par un agent du projet, et les maquettes locales
  (.html, .svg, .pdf, images hors dépôt git) qu'il a créées et citées, s'ajoutent seuls aux liens.
- Dossier des nouveaux terminaux : `projects/config.json` → `dossier_terminaux` (ex. `"~/Clubic"`).
  Vaut pour `⌘T`, le menu +, le premier terminal d'un nouveau projet et un projet rouvert.
  Vide : `dossier_par_defaut` pour un nouveau projet, sinon le comportement de Herdr.
- Fenêtre en portrait (largeur < 0,9 × hauteur) : la fiche passe en bas, sur toute la largeur
  de la fenêtre (la colonne de gauche raccourcit), et s'affiche sur deux colonnes. Retour
  automatique au-delà de 1,1.
- Archiver : bouton de la fiche (ferme les terminaux, garde la fiche). Fermer le dernier
  terminal n'archive pas : le projet reste listé « No terminal ».

### Depuis un terminal : `herdr-projet` (alias `hp` avec `--zshrc`)

```sh
hp tags                 # tags du projet de ce terminal
hp tag front urgent     # ajoute des tags      hp untag urgent
hp mr <url>             # rattache une MR      hp mr reset   # oublie et retrouve les MR      hp notion <url>   hp link <url> [titre]
hp note "texte"         # ajoute une note datée au carnet
hp push                 # suit la branche courante : sa MR se rattache dès qu'elle existe

hp branch               # branches du projet
hp branch add           # rattache la branche git courante (ou : hp branch add <nom>)
hp branch rm <nom>      # la détache

hp notion               # ticket Notion du projet : titre, colonne, lien
hp notion status        # colonnes possibles (→ = actuelle)
hp notion status recette          # déplace le ticket (quelques lettres suffisent)
hp notion set priorité important  # autre propriété de type statut / sélection
hp notion comment "MR prête"      # commentaire (capacité « Insert comments »)
hp notion open          # ouvre le ticket dans le navigateur
```

Avec `--zshrc`, `git push` et `glab mr create` lancent `hp push` tout seuls dans les
terminaux Herdr.

### Changement de serveur GitLab

Quand un dépôt change de serveur, déclare-le dans `projects/config.json` (dépôt par dépôt,
les autres restent suivis sur l'ancien serveur) :

```json
"depots_migres": {
  "gitlab.ancien.fr/groupe/depot": "gitlab.nouveau.fr/groupe/depot"
}
```

Ses anciennes MR sont retirées de tous les projets et ne reviennent plus ; les branches des
projets sont cherchées sur tous les serveurs où `glab` est connecté (`glab auth login
--hostname gitlab.nouveau.fr`). Pour repartir de zéro sur un projet : bouton **Reset** du bloc
MR de la fiche, ou `hp mr reset`.

## Données

Tout reste local, dans `~/.config/herdr-app/projects/` : `projets.json` (projets, tags,
MR, tickets, liens), `notes/`, `config.json`, `notion-token`. Rien de tout ça n'est
dans ce dépôt.

Désinstaller : supprimer `layouts/projets.*`, `mods/projets`, `mods/solarized-console`,
`mods/solarized-toast`, `mods/new-menu-projets`, `mods/agent-usage-hud` (si `--jauges`), `projects/`, le lien `~/.local/bin/herdr-projet`, et le bloc
`herdr-projet` du `.zshrc`.
