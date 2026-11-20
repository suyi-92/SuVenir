status is-interactive; or return
set -q SUTERM_TOKEN; and set -q SUTERM_GENERATION; or return
if set -q SUTERM_SHELL_GENERATION; and test "$SUTERM_SHELL_GENERATION" = "$SUTERM_GENERATION"; and test "$SUTERM_SHELL_PID" != "$fish_pid"
    return
end
set -gx SUTERM_SHELL_PID $fish_pid
set -gx SUTERM_SHELL_GENERATION $SUTERM_GENERATION
if set -q __suterm_owner_pid; and test "$__suterm_owner_pid" = "$fish_pid"
    if test "$__suterm_hook_generation" != "$SUTERM_GENERATION"
        set -g __suterm_sequence 0
    end
    set -g __suterm_hook_generation $SUTERM_GENERATION
    __suterm_emit ready "fish $version"
    return
end
set -g __suterm_owner_pid $fish_pid
set -g __suterm_hook_generation $SUTERM_GENERATION
set -g __suterm_sequence 0
function __suterm_emit
    set -g __suterm_sequence (math $__suterm_sequence + 1)
    set -l encoding "$SUTERM_METADATA_ENCODING"
    if test -z "$encoding"
        set encoding (locale charmap 2>/dev/null)
    end
    test -n "$encoding"; or set encoding UTF-8
    set -l body (printf '%s' "$argv[2]" | base64 | string join '')
    printf '\033]777;suterm;2;%s;%s;%s;%s;%s;%s\007' "$SUTERM_TOKEN" "$SUTERM_GENERATION" "$__suterm_sequence" "$argv[1]" "$encoding" "$body"
end
function __suterm_preexec --on-event fish_preexec
    __suterm_emit command "$argv[1]"
    printf '\033]133;C\007'
end
function __suterm_postexec --on-event fish_postexec
    set -l result $status
    __suterm_emit finished "$result"
    printf '\033]133;D;%s\007' "$result"
end
function __suterm_prompt --on-event fish_prompt
    __suterm_emit cwd "$PWD"
    __suterm_emit prompt ''
    printf '\033]133;A\007'
end
function __suterm_disable
    functions -e __suterm_preexec __suterm_postexec __suterm_prompt
    for name in __suterm_owner_pid SUTERM_TOKEN SUTERM_GENERATION SUTERM_SHELL_PID SUTERM_SHELL_GENERATION SUTERM_METADATA_ENCODING
        set -e $name
    end
end
__suterm_emit ready "fish $version"
