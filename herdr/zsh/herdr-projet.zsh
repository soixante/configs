# >>> herdr-projet : rattache la MR d'une branche poussée au projet Herdr >>>
# Actif seulement dans les terminaux Herdr. Après un `git push` (ou gp, ggp…)
# ou un `glab mr create` réussi, la branche est suivie par le projet ; sa MR
# s'y rattache dès qu'elle existe (sidebar Projets, toutes les 2 min).
if [[ -n $HC_TERMINAL_ID ]] && (( $+commands[herdr-projet] )); then
  git() {
    command git "$@"
    local rc=$?
    (( rc == 0 )) && [[ $1 == push ]] && { herdr-projet push &>/dev/null &! }
    return $rc
  }
  glab() {
    command glab "$@"
    local rc=$?
    (( rc == 0 )) && [[ $1 == mr && $2 == (create|new) ]] && { herdr-projet push &>/dev/null &! }
    return $rc
  }
fi
alias hp="herdr-projet"
# <<< herdr-projet <<<
