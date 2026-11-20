# Bash 4.4+ PS0 runs after Readline has accepted the complete command.
[[ $- == *i* && ${BASH_VERSINFO[0]} -ge 4 ]] || return 0
[[ ${BASH_VERSINFO[0]} -gt 4 || ${BASH_VERSINFO[1]} -ge 4 ]] || return 0
[[ ${SUTERM_TOKEN-} =~ ^[a-f0-9]{32}$ && ${SUTERM_GENERATION-} =~ ^[a-f0-9]{32}$ ]] || return 0
[[ ${SUTERM_SHELL_GENERATION-} == "$SUTERM_GENERATION" && ${SUTERM_SHELL_PID-$$} != "$$" ]] && return 0
export SUTERM_SHELL_PID=$$ SUTERM_SHELL_GENERATION=$SUTERM_GENERATION
if [[ ${_suterm_owner_pid-} == "$$" ]]; then
  if [[ ${_suterm_bash_hook_version-} == 2 && ${_suterm_hook_generation-} == "$SUTERM_GENERATION" ]]; then
    _suterm_apply_capture_mode
    ((_suterm_sequence+=1))
    _suterm_emit ready "bash $BASH_VERSION"
    return 0
  fi
  _suterm_replace_bash_hook() {
    local token=$SUTERM_TOKEN generation=$SUTERM_GENERATION capture=${SUTERM_CAPTURE_ALL-0} encoding=${SUTERM_METADATA_ENCODING-}
    _suterm_disable
    export SUTERM_TOKEN=$token SUTERM_GENERATION=$generation SUTERM_CAPTURE_ALL=$capture SUTERM_METADATA_ENCODING=$encoding
  }
  _suterm_replace_bash_hook
  unset -f _suterm_replace_bash_hook
  export SUTERM_SHELL_PID=$$ SUTERM_SHELL_GENERATION=$SUTERM_GENERATION
fi
_suterm_owner_pid=$$
_suterm_bash_hook_version=2
_suterm_hook_generation=$SUTERM_GENERATION
_suterm_sequence=0
_suterm_pending=0
_suterm_empty=
_suterm_last_history=0
_suterm_last_history_entry=
_suterm_capture_mode=0
_suterm_ps0_was_set=${PS0+x}
_suterm_previous_prompt_command=$(declare -p PROMPT_COMMAND 2>/dev/null)
_suterm_readline_prefix=
_suterm_restore_active_region=0
_suterm_prompt_end_marker='\[$(_suterm_prompt_end)\]'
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
  if [[ ${PS0-} == "$_suterm_ps0_prefix"* ]]; then
    PS0=${PS0#"$_suterm_ps0_prefix"}
    [[ -z $PS0 && -z $_suterm_ps0_was_set ]] && unset PS0
  fi
  _suterm_restore_history
  _suterm_restore_readline
  if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == "$_suterm_installed_prompt_command" ]]; then
    unset PROMPT_COMMAND
    if [[ -n $_suterm_previous_prompt_command ]]; then
      eval "${_suterm_previous_prompt_command/declare /declare -g }"
    fi
  elif [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a '* ]]; then
    local index
    for index in "${!PROMPT_COMMAND[@]}"; do
      case ${PROMPT_COMMAND[index]} in
        _suterm_prompt|_suterm_readline_prompt) unset "PROMPT_COMMAND[$index]" ;;
      esac
    done
  elif [[ ${PROMPT_COMMAND-} == '_suterm_prompt; '* ]]; then
    PROMPT_COMMAND=${PROMPT_COMMAND#'_suterm_prompt; '}
  elif [[ ${PROMPT_COMMAND-} == _suterm_prompt ]]; then
    unset PROMPT_COMMAND
  fi
  unset _suterm_owner_pid _suterm_bash_hook_version SUTERM_TOKEN SUTERM_GENERATION SUTERM_SHELL_PID SUTERM_SHELL_GENERATION SUTERM_CAPTURE_ALL SUTERM_METADATA_ENCODING
  return 0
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
_suterm_readline_click() {
  local LC_ALL=C column=$1
  [[ ${_suterm_owner_pid-} == "$$" && -o emacs && $READLINE_LINE != *[![:print:]]* && $column -le ${#READLINE_LINE} ]] || return 0
  READLINE_POINT=$column
}
_suterm_readline_bindings() {
  local settings=$1 bindings
  shift
  bindings=$'\n'"$(builtin bind -m emacs-standard "$@")"
  # With convert-meta on, Readline can print the same ESC-[ prefix as \M-[.
  # Normalize only the displayed key prefix, keeping the function or macro intact.
  if [[ $settings == *"convert-meta is set to \`on'"* ]]; then
    bindings=${bindings//$'\n"\\M-['/$'\n"\\e['}
  fi
  printf '%s\n' "${bindings:1}"
}
_suterm_install_readline() {
  local settings prefix key column binding
  settings=$(LC_ALL=C builtin bind -V 2>/dev/null) || return 0
  if [[ $settings == *"enable-active-region is set to \`on'"* ]]; then
    builtin bind 'set enable-active-region off' && _suterm_restore_active_region=1
  fi
  # PROMPT_COMMAND arrays are supported from Bash 5.1.
  (( BASH_VERSINFO[0] > 5 || BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1 )) || return 0
  prefix='\e[>suterm;'"$_suterm_hook_generation;"
  # Preserve existing bindings at this private branch or one of its prefixes.
  while IFS= read -r binding; do
    [[ $binding == \"*\":* ]] || continue
    binding=${binding#\"}
    key=${binding%%\":*}
    if [[ $prefix == "$key"* || $key == "$prefix"* ]]; then return 0; fi
  done < <(_suterm_readline_bindings "$settings" -p; _suterm_readline_bindings "$settings" -s; _suterm_readline_bindings "$settings" -X)
  _suterm_readline_prefix=$prefix
  # One private keystroke per column gives a single redraw. Readline's numeric
  # argument keys print transient "(arg: …)" prompts for each digit.
  for ((column=0; column<512; column++)); do
    key=$_suterm_readline_prefix$column~
    builtin bind -m emacs-standard -x "\"$key\":_suterm_readline_click $column" || return 0
  done
}
_suterm_restore_readline() {
  local settings bindings key column
  if [[ ${PS1-} == *"$_suterm_prompt_end_marker"* ]]; then
    PS1=${PS1//"$_suterm_prompt_end_marker"/}
  fi
  settings=$(LC_ALL=C builtin bind -V 2>/dev/null)
  if (( _suterm_restore_active_region )); then
    if [[ $settings == *"enable-active-region is set to \`off'"* ]]; then
      builtin bind 'set enable-active-region on'
    fi
  fi
  [[ -n $_suterm_readline_prefix ]] || return 0
  bindings=$'\n'"$(_suterm_readline_bindings "$settings" -X)"$'\n'
  for ((column=0; column<512; column++)); do
    key=$_suterm_readline_prefix$column~
    if [[ $bindings == *$'\n'"\"$key\": \"_suterm_readline_click $column\""$'\n'* ]]; then
      builtin bind -m emacs-standard -r "$key"
    fi
  done
}
_suterm_readline_prompt() {
  local result=$? settings bindings self_insert='^"([ -~]|\\["\\])": self-insert$' mapping
  _suterm_edit_sequence=
  [[ ${_suterm_owner_pid-} == "$$" && -o emacs && -n $PS1 ]] || return "$result"
  shopt -q promptvars || return "$result"
  settings=$(LC_ALL=C builtin bind -V 2>/dev/null) || return "$result"
  [[ $settings == *"enable-bracketed-paste is set to \`on'"* &&
     $settings == *"horizontal-scroll-mode is set to \`off'"* &&
     $settings == *"keymap is set to \`emacs'"* ]] || return "$result"
  bindings=$'\n'"$(_suterm_readline_bindings "$settings" -p)"$'\n'
  [[ $(LC_ALL=C grep -cE "$self_insert" <<< "$bindings") == 95 ]] || return "$result"
  for mapping in '"\C-?": backward-delete-char' '"\e[D": backward-char' '"\e[C": forward-char' '"\e[200~": bracketed-paste-begin'; do
    [[ $bindings == *$'\n'"$mapping"$'\n'* ]] || return "$result"
  done
  # All column bindings must still be ours and match their column exactly.
  bindings=$(_suterm_readline_bindings "$settings" -X)
  [[ $(grep -F "\"$_suterm_readline_prefix" <<< "$bindings" | grep -cE ';([0-9]{1,3})~": "_suterm_readline_click \1"$') == 512 ]] || return "$result"
  PS1=${PS1//"$_suterm_prompt_end_marker"/}$_suterm_prompt_end_marker
  ((_suterm_sequence+=1))
  _suterm_edit_sequence=$_suterm_sequence
  return "$result"
}
_suterm_prompt_end() {
  [[ -n $_suterm_edit_sequence && ${_suterm_owner_pid-} == "$$" ]] || return 0
  printf '\033]133;B\007'
  # "readline-column" in base64. The prompt phase contains no line contents.
  printf '\033]777;suterm;1;%s;%s;%s;edit;cmVhZGxpbmUtY29sdW1u\007' "$SUTERM_TOKEN" "$SUTERM_GENERATION" "$_suterm_edit_sequence"
}
# Capture status and pending state in the parent before any preexec work or old
# PS0. Reserve the previous finish, when needed, and the current command.
_suterm_ps0_prefix='${_suterm_empty:$((_suterm_preexec_status=$?,_suterm_preexec_pending=_suterm_pending,_suterm_sequence+=1+(_suterm_preexec_pending==1),_suterm_pending=1)):0}$(_suterm_preexec)'
PS0=$_suterm_ps0_prefix${PS0-}
_suterm_install_readline
if [[ -n $_suterm_readline_prefix ]] || [[ $_suterm_previous_prompt_command == 'declare -a '* ]]; then
  PROMPT_COMMAND=(_suterm_prompt "${PROMPT_COMMAND[@]}")
else
  PROMPT_COMMAND="_suterm_prompt${PROMPT_COMMAND:+; $PROMPT_COMMAND}"
fi
[[ -z $_suterm_readline_prefix ]] || PROMPT_COMMAND+=(_suterm_readline_prompt)
_suterm_installed_prompt_command=$(declare -p PROMPT_COMMAND)
_suterm_apply_capture_mode
((_suterm_sequence+=1))
_suterm_emit ready "bash $BASH_VERSION"
