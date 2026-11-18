# Bash 4.4+ PS0 runs after Readline has accepted the complete command.
[[ $- == *i* && ${BASH_VERSINFO[0]} -ge 4 ]] || return 0
[[ ${BASH_VERSINFO[0]} -gt 4 || ${BASH_VERSINFO[1]} -ge 4 ]] || return 0
[[ -n ${SUTERM_TOKEN-} && -n ${SUTERM_GENERATION-} ]] || return 0
[[ ${SUTERM_SHELL_GENERATION-} == "$SUTERM_GENERATION" && ${SUTERM_SHELL_PID-$$} != "$$" ]] && return 0
export SUTERM_SHELL_PID=$$ SUTERM_SHELL_GENERATION=$SUTERM_GENERATION
if [[ ${_suterm_owner_pid-} == "$$" ]]; then
  [[ ${_suterm_hook_generation-} == "$SUTERM_GENERATION" ]] || _suterm_sequence=0
  _suterm_hook_generation=$SUTERM_GENERATION
  _suterm_apply_capture_mode
  ((_suterm_sequence+=1))
  _suterm_emit ready "bash $BASH_VERSION"
  return 0
fi
_suterm_owner_pid=$$
_suterm_hook_generation=$SUTERM_GENERATION
_suterm_sequence=0
_suterm_pending=0
_suterm_empty=
_suterm_last_history=0
_suterm_last_history_entry=
_suterm_capture_mode=0
_suterm_previous_ps0=${PS0-}
_suterm_previous_prompt_command=$(declare -p PROMPT_COMMAND 2>/dev/null)
_suterm_restore_history() {
  (( _suterm_capture_mode )) || return 0
  HISTCONTROL=$_suterm_previous_histcontrol
  HISTIGNORE=$_suterm_previous_histignore
  (( _suterm_histsize_changed )) && HISTSIZE=$_suterm_previous_histsize
  (( _suterm_history_was_enabled )) || set +o history
  eval "$_suterm_previous_history_options"
  _suterm_capture_mode=0
}
_suterm_apply_capture_mode() {
  if [[ ${SUTERM_CAPTURE_ALL-0} == 1 ]]; then
    if (( ! _suterm_capture_mode )); then
      _suterm_previous_histcontrol=${HISTCONTROL-}
      _suterm_previous_histignore=${HISTIGNORE-}
      _suterm_previous_histsize=${HISTSIZE-}
      _suterm_histsize_changed=0
      _suterm_previous_history_options=$(shopt -p cmdhist lithist)
      _suterm_history_was_enabled=0
      [[ -o history ]] && _suterm_history_was_enabled=1
    fi
    _suterm_capture_mode=1
    HISTCONTROL=
    HISTIGNORE=
    if [[ ${HISTSIZE+x} && ( -z $HISTSIZE || $HISTSIZE == 0 ) ]]; then
      HISTSIZE=10000
      _suterm_histsize_changed=1
    fi
    set -o history
    shopt -s cmdhist lithist
  else
    _suterm_restore_history
  fi
}
_suterm_disable() {
  PS0=$_suterm_previous_ps0
  _suterm_restore_history
  if [[ -n $_suterm_previous_prompt_command ]]; then
    eval "${_suterm_previous_prompt_command/declare /declare -g }"
  else
    unset PROMPT_COMMAND
  fi
  unset _suterm_owner_pid SUTERM_TOKEN SUTERM_GENERATION SUTERM_SHELL_PID SUTERM_SHELL_GENERATION SUTERM_CAPTURE_ALL SUTERM_METADATA_ENCODING
}
_suterm_emit() {
  local kind=$1 text=$2 body encoding
  encoding=${SUTERM_METADATA_ENCODING:-$(locale charmap 2>/dev/null)}
  body=$(printf '%s' "$text" | base64 | tr -d '\r\n')
  printf '\033]777;suterm;2;%s;%s;%s;%s;%s;%s\007' "$SUTERM_TOKEN" "$SUTERM_GENERATION" "$_suterm_sequence" "$kind" "${encoding:-UTF-8}" "$body"
}
_suterm_preexec() {
  local entry number command
  if (( _suterm_preexec_pending == 1 )); then
    ((_suterm_sequence-=1))
    _suterm_emit finished "$_suterm_preexec_status"
    printf '\033]133;D;%s\007' "$_suterm_preexec_status"
    ((_suterm_sequence+=1))
  fi
  entry=$(HISTTIMEFORMAT= builtin history 1)
  if [[ $entry =~ ^[[:space:]]*([0-9]+)[[:space:]]+(.*)$ ]]; then
    number=${BASH_REMATCH[1]}
    command=${entry#*${number}}
    command=${command#  }
    if [[ $entry != "$_suterm_last_history_entry" ]]; then
      _suterm_emit command "$command"
    else
      _suterm_emit command-unavailable 'Command text excluded by shell history policy'
    fi
  else
    _suterm_emit command-unavailable 'Shell command history is disabled or unavailable'
  fi
  printf '\033]133;C\007'
}
_suterm_prompt() {
  local result=$? entry
  if (( _suterm_capture_mode )); then
    [[ -n $HISTCONTROL ]] && _suterm_previous_histcontrol=$HISTCONTROL
    [[ -n $HISTIGNORE ]] && _suterm_previous_histignore=$HISTIGNORE
    _suterm_apply_capture_mode
  fi
  if (( _suterm_pending )); then
    ((_suterm_sequence+=1))
    _suterm_emit finished "$result"
    printf '\033]133;D;%s\007' "$result"
  fi
  _suterm_pending=0
  entry=$(HISTTIMEFORMAT= builtin history 1)
  _suterm_last_history_entry=$entry
  [[ $entry =~ ^[[:space:]]*([0-9]+) ]] && _suterm_last_history=${BASH_REMATCH[1]}
  ((_suterm_sequence+=1))
  _suterm_emit cwd "$PWD"
  ((_suterm_sequence+=1))
  _suterm_emit prompt ''
  printf '\033]133;A\007'
  return "$result"
}
# Capture status and pending state in the parent before any preexec work or old
# PS0. Reserve the previous finish, when needed, and the current command.
PS0='${_suterm_empty:$((_suterm_preexec_status=$?,_suterm_preexec_pending=_suterm_pending,_suterm_sequence+=1+(_suterm_preexec_pending==1),_suterm_pending=1)):0}$(_suterm_preexec)'"${PS0-}"
if declare -p PROMPT_COMMAND 2>/dev/null | grep -q 'declare -a'; then
  PROMPT_COMMAND=(_suterm_prompt "${PROMPT_COMMAND[@]}")
else
  PROMPT_COMMAND="_suterm_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
fi
_suterm_apply_capture_mode
((_suterm_sequence+=1))
_suterm_emit ready "bash $BASH_VERSION"
