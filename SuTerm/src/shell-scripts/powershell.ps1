if (!$env:SUTERM_TOKEN -or !$env:SUTERM_GENERATION) { return }
if ($env:SUTERM_SHELL_GENERATION -eq $env:SUTERM_GENERATION -and $env:SUTERM_SHELL_PID -and $env:SUTERM_SHELL_PID -ne [string]$PID) { return }
$env:SUTERM_SHELL_PID = [string]$PID
$env:SUTERM_SHELL_GENERATION = $env:SUTERM_GENERATION
function global:Write-SuTermEvent([string]$Kind, [string]$Text) {
    $global:SuTermSequence++
    $body = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($Text))
    [Console]::Write(([char]27) + "]777;suterm;1;" + $env:SUTERM_TOKEN + ";" + $env:SUTERM_GENERATION + ";" + $global:SuTermSequence + ";" + $Kind + ";" + $body + [char]7)
}
if ($global:SuTermOwnerPid -eq $PID) {
    if ($global:SuTermHookGeneration -ne $env:SUTERM_GENERATION) { $global:SuTermSequence = 0 }
    $global:SuTermHookGeneration = $env:SUTERM_GENERATION
    Write-SuTermEvent 'ready' ('powershell ' + $PSVersionTable.PSVersion)
    return
}
if (!(Get-Module PSReadLine)) { return }
$global:SuTermOwnerPid = $PID
$global:SuTermHookGeneration = $env:SUTERM_GENERATION
$global:SuTermSequence = 0
$global:SuTermPending = $false
$global:SuTermPreviousHistoryHandler = (Get-PSReadLineOption).AddToHistoryHandler
$global:SuTermPreviousPrompt = (Get-Command prompt -CommandType Function).ScriptBlock
Set-PSReadLineOption -AddToHistoryHandler {
    param([string]$Line)
    $global:SuTermNativeCommand = $false
    $parseTokens = $null
    $parseErrors = $null
    $ast = [Management.Automation.Language.Parser]::ParseInput($Line, [ref]$parseTokens, [ref]$parseErrors)
    $statement = $ast.EndBlock.Statements | Select-Object -Last 1
    if ($statement -is [Management.Automation.Language.PipelineAst]) {
        $lastCommand = $statement.PipelineElements | Select-Object -Last 1
        if ($lastCommand -is [Management.Automation.Language.CommandAst]) {
            $name = $lastCommand.GetCommandName()
            if ($name) {
                $resolved = Get-Command $name -ErrorAction SilentlyContinue
                if ($resolved.CommandType -eq 'Alias') { $resolved = $resolved.ResolvedCommand }
                $global:SuTermNativeCommand = $resolved.CommandType -eq 'Application'
            }
        }
    }
    $global:SuTermPending = $true
    Write-SuTermEvent 'command' $Line
    [Console]::Write(([char]27) + ']133;C' + [char]7)
    if ($global:SuTermPreviousHistoryHandler) { return $global:SuTermPreviousHistoryHandler.Invoke($Line) }
    return $true
}
function global:prompt {
    $success = $?
    $result = 0
    if (!$success) { $result = 1; if ($global:SuTermNativeCommand -and $null -ne $global:LASTEXITCODE) { $result = $global:LASTEXITCODE } }
    if ($global:SuTermPending) {
        Write-SuTermEvent 'finished' ([string]$result)
        [Console]::Write(([char]27) + ']133;D;' + $result + [char]7)
    }
    $global:SuTermPending = $false
    Write-SuTermEvent 'cwd' ($executionContext.SessionState.Path.CurrentLocation.Path)
    Write-SuTermEvent 'prompt' ''
    [Console]::Write(([char]27) + ']133;A' + [char]7)
    & $global:SuTermPreviousPrompt
}
function global:Disable-SuTermIntegration {
    Set-PSReadLineOption -AddToHistoryHandler $global:SuTermPreviousHistoryHandler
    Set-Item -Path Function:global:prompt -Value $global:SuTermPreviousPrompt
    Remove-Variable SuTermOwnerPid -Scope Global -ErrorAction SilentlyContinue
    Remove-Item Env:SUTERM_TOKEN,Env:SUTERM_GENERATION,Env:SUTERM_SHELL_PID,Env:SUTERM_SHELL_GENERATION -ErrorAction SilentlyContinue
}
Write-SuTermEvent 'ready' ('powershell ' + $PSVersionTable.PSVersion + ' PSReadLine')
