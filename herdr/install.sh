#!/usr/bin/env bash
# Installe le layout Herdr « projets » sans rien écraser.
#   ./install.sh            installe (refuse si un fichier du même nom existe déjà)
#   ./install.sh --zshrc    ajoute aussi le bloc herdr-projet à ~/.zshrc
set -euo pipefail

SRC="$(cd "$(dirname "$0")" && pwd)"
HOME_APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
BIN="$HOME/.local/bin"

[ -d "$HOME_APP" ] || { echo "Herdr n'a pas l'air installé ($HOME_APP absent). Lance l'app une fois d'abord."; exit 1; }
command -v python3 >/dev/null || { echo "python3 est requis."; exit 1; }

# 1. Rien ne doit déjà exister sous ces noms.
conflicts=()
for p in layouts/projets.json layouts/projets.svg themes/solarized-light.json \
         mods/projets mods/solarized-console mods/solarized-toast; do
  [ -e "$HOME_APP/$p" ] && conflicts+=("$HOME_APP/$p")
done
if [ ${#conflicts[@]} -gt 0 ]; then
  echo "Déjà présents (rien n'a été modifié) :"; printf '  %s\n' "${conflicts[@]}"
  echo "Renomme-les ou supprime-les, puis relance."; exit 1
fi

# 2. Copie.
mkdir -p "$HOME_APP/layouts" "$HOME_APP/themes" "$HOME_APP/mods" \
         "$HOME_APP/projects/bin" "$HOME_APP/projects/notes" "$HOME_APP/projects/inbox"
cp "$SRC/layouts/projets.json" "$SRC/layouts/projets.svg" "$HOME_APP/layouts/"
cp "$SRC/themes/solarized-light.json" "$HOME_APP/themes/"
cp -R "$SRC/mods/projets" "$SRC/mods/solarized-console" "$SRC/mods/solarized-toast" "$HOME_APP/mods/"
[ -e "$HOME_APP/projects/config.json" ] || cp "$SRC/projects/config.json" "$HOME_APP/projects/"
cp "$SRC/bin/herdr-projet" "$HOME_APP/projects/bin/" && chmod +x "$HOME_APP/projects/bin/herdr-projet"
mkdir -p "$BIN"
if [ -e "$BIN/herdr-projet" ] && [ ! -L "$BIN/herdr-projet" ]; then
  echo "! $BIN/herdr-projet existe déjà et n'est pas un lien : laissé tel quel."
else
  ln -sf "$HOME_APP/projects/bin/herdr-projet" "$BIN/herdr-projet"
fi

# 3. Raccourcis : ajoutés seulement s'ils sont libres ; ceux déjà pris sont listés.
python3 - "$HOME_APP/keys.json" "$SRC/keys-projets.json" <<'PY'
import json, sys, pathlib, shutil, time
target, extra = pathlib.Path(sys.argv[1]), json.loads(pathlib.Path(sys.argv[2]).read_text())
keys = json.loads(target.read_text()) if target.exists() else {}
if target.exists():
    shutil.copy(target, f"{target}.avant-projets-{int(time.time())}")
added, skipped = [], []
for section, binds in extra.items():
    current = keys.setdefault(section, {})
    for key, action in binds.items():
        if key in current and current[key] != action:
            skipped.append(f"{section} {key} (déjà : {current[key]})")
        elif key not in current:
            current[key] = action; added.append(f"{section} {key}")
target.write_text(json.dumps(keys, indent=2, ensure_ascii=False))
print("Raccourcis ajoutés :", ", ".join(added) or "aucun")
if skipped:
    print("Raccourcis NON ajoutés (déjà utilisés) :"); [print("  ", s) for s in skipped]
PY

# 4. .zshrc (optionnel).
if [ "${1:-}" = "--zshrc" ]; then
  if grep -q "# >>> herdr-projet" "$HOME/.zshrc" 2>/dev/null; then
    echo ".zshrc : bloc herdr-projet déjà présent."
  else
    cp "$HOME/.zshrc" "$HOME/.zshrc.avant-herdr-projet" 2>/dev/null || true
    { echo; cat "$SRC/zsh/herdr-projet.zsh"; } >> "$HOME/.zshrc"
    echo ".zshrc : bloc herdr-projet ajouté (sauvegarde : ~/.zshrc.avant-herdr-projet)."
  fi
fi

# 5. Vérification.
if command -v herdr-app >/dev/null; then
  for m in projets solarized-console solarized-toast; do herdr-app check "$HOME_APP/mods/$m" | tail -1; done
fi
cat <<EOF

Installé. Dans Herdr : cmd-shift-l (ou Réglages → Look) pour choisir le layout « projets ».
À faire une fois :
  - GitLab : glab auth login --hostname <ton hôte>   (hôte par défaut : projects/config.json)
  - Notion (optionnel) : jeton d'intégration interne dans $HOME_APP/projects/notion-token
  - Rattachement auto des MR après un push : ./install.sh --zshrc (ou copie zsh/herdr-projet.zsh)
EOF
