if ($env.SUTERM_TOKEN? | is-empty) or ($env.SUTERM_GENERATION? | is-empty) { return }
if ($env.SUTERM_SHELL_GENERATION? | default '') == $env.SUTERM_GENERATION and ($env.SUTERM_SHELL_PID? | default $nu.pid | into int) != $nu.pid { return }
$env.SUTERM_SHELL_PID = $nu.pid
$env.SUTERM_SHELL_GENERATION = $env.SUTERM_GENERATION
def --env __suterm_emit [kind: string, text: string] {
    $env.__SUTERM_SEQUENCE = (($env.__SUTERM_SEQUENCE? | default 0) + 1)
    let body = ($text | encode base64)
    print -n $"(char -i 27)]777;suterm;1;($env.SUTERM_TOKEN);($env.SUTERM_GENERATION);($env.__SUTERM_SEQUENCE);($kind);($body)(char -i 7)"
}
if ($env.__SUTERM_OWNER_PID? | default 0) != $nu.pid {
    $env.__SUTERM_OWNER_PID = $nu.pid
    $env.__SUTERM_SEQUENCE = 0
    $env.__SUTERM_PENDING = false
    let old_preexec = ($env.config.hooks.pre_execution? | default [])
    let old_prompt = ($env.config.hooks.pre_prompt? | default [])
    $env.__SUTERM_OLD_PREEXEC = $old_preexec
    $env.__SUTERM_OLD_PROMPT = $old_prompt
    $env.config.hooks.pre_execution = ($old_preexec | append {||
        $env.__SUTERM_PENDING = true
        __suterm_emit command (commandline)
        print -n $"(char -i 27)]133;C(char -i 7)"
    })
    $env.config.hooks.pre_prompt = ([{||
        let result = ($env.LAST_EXIT_CODE? | default 0)
        if ($env.__SUTERM_PENDING? | default false) {
            __suterm_emit finished ($result | into string)
            print -n $"(char -i 27)]133;D;($result)(char -i 7)"
        }
        $env.__SUTERM_PENDING = false
        __suterm_emit cwd $env.PWD
        __suterm_emit prompt ''
        print -n $"(char -i 27)]133;A(char -i 7)"
    }] | append $old_prompt)
} else {
    if ($env.__SUTERM_HOOK_GENERATION? | default '') != $env.SUTERM_GENERATION { $env.__SUTERM_SEQUENCE = 0 }
}
$env.__SUTERM_HOOK_GENERATION = $env.SUTERM_GENERATION
def --env __suterm_disable [] {
    $env.config.hooks.pre_execution = $env.__SUTERM_OLD_PREEXEC
    $env.config.hooks.pre_prompt = $env.__SUTERM_OLD_PROMPT
    hide-env -i __SUTERM_OWNER_PID SUTERM_TOKEN SUTERM_GENERATION SUTERM_SHELL_PID SUTERM_SHELL_GENERATION
}
__suterm_emit ready $"nushell (version | get version)"
