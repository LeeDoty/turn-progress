# Report a progress bar to the turn-progress mod. Windows PowerShell 5.1 or PowerShell 7.
#
#   . .\StatusBar.ps1
#   Set-StatusBar -Name 'resize images' -Total $files.Count
#   foreach ($f in $files) { ...; Set-StatusBar -Name 'resize images' -Step -Detail $f.Name }
#   Set-StatusBar -Name 'resize images' -State done -Detail "$($files.Count) resized"
#
# Each bar is one JSON file in $env:CLAUDE_STATUS_DIR (default
# ~\.claude\turn-progress\status), replaced atomically and written as UTF-8
# WITHOUT a byte-order mark (a BOM makes the file unreadable as JSON).
# Write errors are swallowed: a progress bar must never break the work.

$script:StatusBars = @{}

function Get-StatusBarDir {
    $d = "$env:CLAUDE_STATUS_DIR".Trim()
    if ($d -eq 'off') { return $null }
    if ($d) { return $d }
    return Join-Path $env:USERPROFILE '.claude\turn-progress\status'
}

function Get-StatusBarSlug([string]$Name) {
    $s = ($Name.Trim().ToLower() -replace '[^a-z0-9._-]+', '-') -replace '-{2,}', '-'
    $s = $s.Trim('-', '.')
    if ($s.Length -gt 80) { $s = $s.Substring(0, 80) }
    if (-not $s) { $s = 'progress' }
    return $s
}

function Set-StatusBar {
    param(
        [Parameter(Mandatory)][string]$Name,
        [int]$Total = -1,
        [double]$Done = -1,
        [switch]$Step,
        [string]$Detail,
        [ValidateSet('running', 'waiting', 'done', 'fail')][string]$State = 'running',
        [int]$ResetInSeconds = -1
    )
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $r = $script:StatusBars[$Name]
    if (-not $r -or ($Total -ge 0 -and $State -eq 'running' -and -not $Step -and $Done -lt 0)) {
        # first call for this name, or a fresh start with a new total
        $r = [ordered]@{ name = $Name; done = 0; total = [Math]::Max($Total, 0); detail = ''
                         state = 'running'; startedAt = $now; paceDone = 0; paceAt = $now; resetAt = $null }
        $script:StatusBars[$Name] = $r
    }
    if ($r.state -eq 'waiting' -and $State -eq 'running') {
        # resumed after a wait: restart the pace baseline so the ETA ignores the wait
        $r.paceDone = $r.done; $r.paceAt = $now; $r.resetAt = $null
    }
    if ($Total -ge 0) { $r.total = $Total }
    if ($Done -ge 0) { $r.done = $Done }
    if ($Step) { $r.done = $r.done + 1 }
    if ($PSBoundParameters.ContainsKey('Detail')) { $r.detail = $Detail }
    $r.state = $State
    if ($ResetInSeconds -ge 0) { $r.resetAt = $now + 1000 * $ResetInSeconds }
    $r.updatedAt = $now
    # under Claude Code, stamp the session: the bar then shows only in that session's box
    $sid = "$env:CLAUDE_CODE_SESSION_ID".Trim()
    if ($sid) { $r.session = $sid }

    $dir = Get-StatusBarDir
    if (-not $dir) { return }
    $tag = ($sid.ToLower() -replace '[^a-z0-9]', '')
    if ($tag.Length -gt 8) { $tag = $tag.Substring(0, 8) }
    $base = (Get-StatusBarSlug $Name) + $(if ($tag) { ".$tag" } else { '' }) + '.json'
    $file = Join-Path $dir $base
    $tmp = Join-Path $dir ".$base.$PID.tmp"
    try {
        [void][IO.Directory]::CreateDirectory($dir)
        [IO.File]::WriteAllText($tmp, ($r | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding $false))
        # [NullString]::Value, not $null: PowerShell passes $null to a .NET string as "", which Replace rejects
        if ([IO.File]::Exists($file)) { [IO.File]::Replace($tmp, $file, [NullString]::Value) } else { [IO.File]::Move($tmp, $file) }
    } catch {
        Remove-Item -LiteralPath $tmp -ErrorAction SilentlyContinue
    }
}
