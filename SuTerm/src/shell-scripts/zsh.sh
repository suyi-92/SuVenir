[[ -o interactive && -n ${SUTERM_TOKEN-} && -n ${SUTERM_GENERATION-} ]] || return 0
[[ ${SUTERM_SHELL_GENERATION-} == "$SUTERM_GENERATION" && ${SUTERM_SHELL_PID-$$} != "$$" ]] && return 0
export SUTERM_SHELL_PID=$$ SUTERM_SHELL_GENERATION=$SUTERM_GENERATION
if [[ ${_suterm_owner_pid-} == "$$" ]]; then
  [[ ${_suterm_hook_generation-} == "$SUTERM_GENERATION" ]] || _suterm_sequence=0
  _suterm_hook_generation=$SUTERM_GENERATION
  _suterm_emit ready "zsh $ZSH_VERSION"
  return 0
fi
typeset -g _suterm_owner_pid=$$ _suterm_sequence=0 _suterm_pending=0 _suterm_hook_generation=$SUTERM_GENERATION
_suterm_emit() {
  local body encoding
  encoding=${SUTERM_METADATA_ENCODING:-$(locale charmap 2>/dev/null)}
  ((_suterm_sequence+=1))
  body=$(printf '%s' "$2" | base64 | tr -d '\r\n')
  printf '\033]777;suterm;2;%s;%s;%s;%s;%s;%s\007' "$SUTERM_TOKEN" "$SUTERM_GENERATION" "$_suterm_sequence" "$1" "${encoding:-UTF-8}" "$body"
}
_suterm_preexec() {
  _suterm_pending=1
  _suterm_emit command "$1"
  printf '\033]133;C\007'
}
_suterm_precmd() {
  local result=$?
  if (( _suterm_pending )); then
    _suterm_emit finished "$result"
    printf '\033]133;D;%s\007' "$result"
  fi
  _suterm_pending=0
  _suterm_emit cwd "$PWD"
  _suterm_emit prompt ''
  printf '\033]133;A\007'
  return "$result"
}
autoload -Uz add-zsh-hook
add-zsh-hook preexec _suterm_preexec
add-zsh-hook precmd _suterm_precmd
_suterm_disable() {
  add-zsh-hook -d preexec _suterm_preexec
  add-zsh-hook -d precmd _suterm_precmd
  unset _suterm_owner_pid SUTERM_TOKEN SUTERM_GENERATION SUTERM_SHELL_PID SUTERM_SHELL_GENERATION SUTERM_METADATA_ENCODING
}
_suterm_emit ready "zsh $ZSH_VERSION"
