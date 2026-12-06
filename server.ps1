param(
    [int]$Port = 8765,
    [switch]$NoBrowser,
    [int]$MaxRequests = 0
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$DataDir = Join-Path $RootDir 'data'
$BackupDir = Join-Path $DataDir 'backups'
$DataFile = Join-Path $DataDir 'croustille-data.json'
$AuthFile = Join-Path $DataDir 'croustille-auth.json'

if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
if (-not (Test-Path $BackupDir)) { New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null }

function Write-Utf8File([string]$Path, [string]$Text) {
    $tmp = "$Path.tmp"
    [System.IO.File]::WriteAllText($tmp, $Text, [System.Text.UTF8Encoding]::new($false))
    Move-Item -Path $tmp -Destination $Path -Force
}

if (-not (Test-Path $DataFile)) {
    $today = (Get-Date).ToString('yyyy-MM-dd')
    $initial = @{
        version = 1
        cafeName = 'Croustille'
        currency = 'INR'
        openingBalances = @{
            cash = 0
            bank = 0
            asOfDate = $today
        }
        transactions = @()
        updatedAt = (Get-Date).ToString('o')
    } | ConvertTo-Json -Depth 10
    Write-Utf8File -Path $DataFile -Text $initial
}

if (-not (Test-Path $AuthFile)) {
    $initAuth = @{
        version = 1
        users = @(
            @{
                id                 = 'usr_admin_manukt11'
                username           = 'manukt11@gmail.com'
                displayName        = 'manukt11@gmail.com'
                role               = 'admin'
                status             = 'approved'
                needsPasswordSetup = $true
                note               = 'Primary Admin'
                salt               = ''
                passwordHash       = ''
                createdAt          = (Get-Date).ToString('o')
            }
        )
        sessions = @()
    } | ConvertTo-Json -Depth 10
    Write-Utf8File -Path $AuthFile -Text $initAuth
}

function Load-AuthState {
    $raw = [System.IO.File]::ReadAllText($AuthFile, [System.Text.Encoding]::UTF8)
    $obj = $raw | ConvertFrom-Json
    $users = @()
    if ($null -ne $obj.users) { $users = @($obj.users) }
    $sessions = @()
    if ($null -ne $obj.sessions) { $sessions = @($obj.sessions) }
    return [pscustomobject]@{
        version  = 1
        users    = [System.Collections.ArrayList]::new($users)
        sessions = [System.Collections.ArrayList]::new($sessions)
    }
}

function Save-AuthState($authState) {
    $out = @{
        version  = 1
        users    = @($authState.users)
        sessions = @($authState.sessions)
    } | ConvertTo-Json -Depth 10
    Write-Utf8File -Path $AuthFile -Text $out
}

function New-RandomHex([int]$ByteCount = 16) {
    $bytes = New-Object byte[] $ByteCount
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($bytes)
    $rng.Dispose()
    return ([System.BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
}

function Get-PasswordHash([string]$Salt, [string]$Password) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes("${Salt}:${Password}")
        $hash = $sha.ComputeHash($bytes)
        return ([System.BitConverter]::ToString($hash)).Replace('-', '').ToLowerInvariant()
    }
    finally {
        $sha.Dispose()
    }
}

function Get-SessionUser($authState, [string]$Token) {
    if ([string]::IsNullOrWhiteSpace($Token)) { return $null }
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $session = $authState.sessions | Where-Object { $_.token -eq $Token -and $_.expiresAt -gt $now } | Select-Object -First 1
    if ($null -eq $session) { return $null }
    $user = $authState.users | Where-Object { $_.id -eq $session.userId -and $_.status -eq 'approved' } | Select-Object -First 1
    return $user
}

function Get-SafeUser($u) {
    if ($null -eq $u) { return $null }
    return @{
        id                 = $u.id
        username           = $u.username
        displayName        = $u.displayName
        role               = $u.role
        status             = $u.status
        needsPasswordSetup = [bool]$u.needsPasswordSetup
        note               = $u.note
        createdAt          = $u.createdAt
    }
}

function Get-MimeType([string]$Path) {
    switch ([System.IO.Path]::GetExtension($Path).ToLowerInvariant()) {
        '.html' { return 'text/html; charset=utf-8' }
        '.css'  { return 'text/css; charset=utf-8' }
        '.js'   { return 'application/javascript; charset=utf-8' }
        '.json' { return 'application/json; charset=utf-8' }
        '.webmanifest' { return 'application/manifest+json; charset=utf-8' }
        '.svg'  { return 'image/svg+xml' }
        '.png'  { return 'image/png' }
        '.ico'  { return 'image/x-icon' }
        default { return 'application/octet-stream' }
    }
}

function Send-HttpResponse(
    [System.Net.Sockets.NetworkStream]$Stream,
    [int]$StatusCode,
    [string]$StatusText,
    [string]$ContentType,
    [byte[]]$BodyBytes
) {
    $header = "HTTP/1.1 $StatusCode $StatusText`r`n" +
              "Content-Type: $ContentType`r`n" +
              "Content-Length: $($BodyBytes.Length)`r`n" +
              "Cache-Control: no-store`r`n" +
              "Connection: close`r`n`r`n"
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if ($BodyBytes.Length -gt 0) {
        $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
    }
    $Stream.Flush()
}

function Send-JsonResponse(
    [System.Net.Sockets.NetworkStream]$Stream,
    [int]$StatusCode,
    [string]$StatusText,
    $Payload
) {
    $jsonText = if ($Payload -is [string]) { $Payload } else { $Payload | ConvertTo-Json -Depth 10 }
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($jsonText)
    Send-HttpResponse -Stream $Stream -StatusCode $StatusCode -StatusText $StatusText -ContentType 'application/json; charset=utf-8' -BodyBytes $bytes
}

function Read-HttpRequest([System.Net.Sockets.NetworkStream]$Stream) {
    $buffer = New-Object byte[] 8192
    $ms = New-Object System.IO.MemoryStream
    $headerEnd = -1
    $contentLength = 0

    while ($true) {
        $read = $Stream.Read($buffer, 0, $buffer.Length)
        if ($read -le 0) { break }
        $ms.Write($buffer, 0, $read)
        $bytes = $ms.ToArray()
        if ($headerEnd -lt 0) {
            $rawSoFar = [System.Text.Encoding]::ASCII.GetString($bytes)
            $idx = $rawSoFar.IndexOf("`r`n`r`n")
            if ($idx -ge 0) {
                $headerEnd = $idx + 4
                foreach ($line in ($rawSoFar.Substring(0, $idx) -split "`r`n")) {
                    if ($line -match '^(?i)Content-Length:\s*(\d+)') {
                        $contentLength = [int]$matches[1]
                    }
                }
            }
        }
        if ($headerEnd -ge 0 -and ($ms.Length -ge ($headerEnd + $contentLength))) {
            break
        }
    }

    if ($headerEnd -lt 0) { return $null }
    $allBytes = $ms.ToArray()
    $headerText = [System.Text.Encoding]::ASCII.GetString($allBytes, 0, $headerEnd - 4)
    $lines = $headerText -split "`r`n"
    $requestParts = $lines[0] -split ' '
    $method = $requestParts[0].ToUpperInvariant()
    $rawPath = if ($requestParts.Length -gt 1) { $requestParts[1] } else { '/' }
    $path = ($rawPath -split '\?')[0]

    $headers = @{}
    for ($i = 1; $i -lt $lines.Length; $i++) {
        $colon = $lines[$i].IndexOf(':')
        if ($colon -gt 0) {
            $hName = $lines[$i].Substring(0, $colon).Trim().ToLowerInvariant()
            $hVal = $lines[$i].Substring($colon + 1).Trim()
            $headers[$hName] = $hVal
        }
    }

    $bodyText = ''
    if ($contentLength -gt 0 -and $allBytes.Length -ge ($headerEnd + $contentLength)) {
        $bodyText = [System.Text.Encoding]::UTF8.GetString($allBytes, $headerEnd, $contentLength)
    }

    return @{
        Method  = $method
        Path    = $path
        Headers = $headers
        Body    = $bodyText
    }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
$listener.Start()

$url = "http://127.0.0.1:$Port/"
Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  Croustille Accounting Server" -ForegroundColor Cyan
Write-Host "  URL : $url" -ForegroundColor Green
Write-Host "  Data: $DataFile" -ForegroundColor Yellow
Write-Host "  Press Ctrl+C to stop the server." -ForegroundColor DarkGray
Write-Host "==========================================" -ForegroundColor Cyan

if (-not $NoBrowser) {
    try {
        Start-Process $url -ErrorAction Stop
    }
    catch {
        Write-Warning "Could not open a browser automatically. Open $url in your browser."
    }
}

try {
    $handled = 0
    while ($true) {
        if ($MaxRequests -gt 0 -and $handled -ge $MaxRequests) { break }
        if (-not $listener.Pending()) {
            Start-Sleep -Milliseconds 40
            continue
        }
        $client = $listener.AcceptTcpClient()
        $handled++
        try {
            $client.ReceiveTimeout = 5000
            $client.SendTimeout = 5000
            $stream = $client.GetStream()
            $req = Read-HttpRequest -Stream $stream
            if ($null -eq $req) { continue }

            $reqPath = $req.Path
            $token = $req.Headers['x-auth-token']

            if ($req.Method -eq 'GET' -and $reqPath -eq '/api/health') {
                Send-JsonResponse $stream 200 'OK' @{ ok = $true }
            }
            elseif ($req.Method -eq 'GET' -and $reqPath -eq '/api/auth/status') {
                $auth = Load-AuthState
                $readyAdmins = @($auth.users | Where-Object { $_.role -eq 'admin' -and -not [bool]$_.needsPasswordSetup -and -not [string]::IsNullOrEmpty($_.passwordHash) })
                $hasAdmin = $readyAdmins.Count -gt 0
                $preset = $auth.users | Where-Object { $_.role -eq 'admin' } | Select-Object -First 1
                $user = Get-SessionUser $auth $token
                Send-JsonResponse $stream 200 'OK' @{
                    hasAdmin    = $hasAdmin
                    presetAdmin = if ($null -ne $preset) { @{ username = $preset.username; displayName = $preset.displayName } } else { @{ username = 'manukt11@gmail.com'; displayName = 'manukt11@gmail.com' } }
                    user        = Get-SafeUser $user
                }
            }
            elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/setup-admin') {
                $auth = Load-AuthState
                $readyAdmins = @($auth.users | Where-Object { $_.role -eq 'admin' -and -not [bool]$_.needsPasswordSetup -and -not [string]::IsNullOrEmpty($_.passwordHash) })
                if ($readyAdmins.Count -gt 0) {
                    Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Admin account is already set up.' }
                    continue
                }
                $body = $req.Body | ConvertFrom-Json
                $username = ([string]$body.username).Trim().ToLowerInvariant()
                $displayName = ([string]$body.displayName).Trim()
                $password = [string]$body.password
                if ([string]::IsNullOrWhiteSpace($username) -or $password.Length -lt 4) {
                    Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Email / Username is required and password must be at least 4 characters.' }
                    continue
                }
                if ([string]::IsNullOrWhiteSpace($displayName)) { $displayName = $username }

                $salt = New-RandomHex 16
                $pwHash = Get-PasswordHash $salt $password
                $existing = $auth.users | Where-Object { $_.username -eq $username } | Select-Object -First 1
                if ($null -ne $existing) {
                    $existing.displayName = $displayName
                    $existing.role = 'admin'
                    $existing.status = 'approved'
                    $existing.needsPasswordSetup = $false
                    $existing.salt = $salt
                    $existing.passwordHash = $pwHash
                    $userObj = $existing
                }
                else {
                    # Replace unconfigured placeholder admin if user chose a different email/username
                    $auth.users = [System.Collections.ArrayList]::new(@($auth.users | Where-Object { -not [bool]$_.needsPasswordSetup }))
                    $userObj = [pscustomobject]@{
                        id                 = "usr_$(New-RandomHex 8)"
                        username           = $username
                        displayName        = $displayName
                        role               = 'admin'
                        status             = 'approved'
                        needsPasswordSetup = $false
                        note               = 'Primary Admin'
                        salt               = $salt
                        passwordHash       = $pwHash
                        createdAt          = (Get-Date).ToString('o')
                    }
                    $null = $auth.users.Add($userObj)
                }

                $newToken = New-RandomHex 24
                $expires = [DateTimeOffset]::UtcNow.AddDays(7).ToUnixTimeSeconds()
                $null = $auth.sessions.Add([pscustomobject]@{
                    token     = $newToken
                    userId    = $userObj.id
                    expiresAt = $expires
                })
                Save-AuthState $auth
                Send-JsonResponse $stream 200 'OK' @{ ok = $true; token = $newToken; user = Get-SafeUser $userObj }
            }
            elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/login') {
                $auth = Load-AuthState
                $body = $req.Body | ConvertFrom-Json
                $username = ([string]$body.username).Trim().ToLowerInvariant()
                $password = [string]$body.password

                $user = $auth.users | Where-Object { $_.username -eq $username } | Select-Object -First 1
                if ($null -eq $user) {
                    Send-JsonResponse $stream 401 'Unauthorized' @{ error = 'Invalid email/username or password.' }
                    continue
                }
                if ([bool]$user.needsPasswordSetup -or [string]::IsNullOrEmpty($user.passwordHash)) {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Password is not set up yet for this account.' }
                    continue
                }
                $hash = Get-PasswordHash $user.salt $password
                if ($hash -ne $user.passwordHash) {
                    Send-JsonResponse $stream 401 'Unauthorized' @{ error = 'Invalid email/username or password.' }
                    continue
                }
                if ($user.status -eq 'pending') {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Your account is waiting for Admin approval before you can log in.' }
                    continue
                }
                if ($user.status -ne 'approved') {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Your login access was denied or revoked by Admin.' }
                    continue
                }

                $newToken = New-RandomHex 24
                $expires = [DateTimeOffset]::UtcNow.AddDays(7).ToUnixTimeSeconds()
                $null = $auth.sessions.Add([pscustomobject]@{
                    token     = $newToken
                    userId    = $user.id
                    expiresAt = $expires
                })
                Save-AuthState $auth
                Send-JsonResponse $stream 200 'OK' @{ ok = $true; token = $newToken; user = Get-SafeUser $user }
            }
            elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/request-access') {
                $auth = Load-AuthState
                $readyAdmins = @($auth.users | Where-Object { $_.role -eq 'admin' -and -not [bool]$_.needsPasswordSetup -and -not [string]::IsNullOrEmpty($_.passwordHash) })
                if ($readyAdmins.Count -eq 0) {
                    Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Admin must set a password first.' }
                    continue
                }
                $body = $req.Body | ConvertFrom-Json
                $username = ([string]$body.username).Trim().ToLowerInvariant()
                $displayName = ([string]$body.displayName).Trim()
                $password = [string]$body.password
                $note = ([string]$body.note).Trim()

                if ([string]::IsNullOrWhiteSpace($username) -or $username.Length -lt 2) {
                    Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Please choose an email or username (at least 2 characters).' }
                    continue
                }
                if ($password.Length -lt 4) {
                    Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Password must be at least 4 characters.' }
                    continue
                }
                $existing = $auth.users | Where-Object { $_.username -eq $username } | Select-Object -First 1
                if ($null -ne $existing) {
                    Send-JsonResponse $stream 409 'Conflict' @{ error = 'That email/username is already registered.' }
                    continue
                }
                if ([string]::IsNullOrWhiteSpace($displayName)) { $displayName = $username }

                $salt = New-RandomHex 16
                $userObj = [pscustomobject]@{
                    id                 = "usr_$(New-RandomHex 8)"
                    username           = $username
                    displayName        = $displayName
                    role               = 'viewer'
                    status             = 'pending'
                    needsPasswordSetup = $false
                    note               = $note
                    salt               = $salt
                    passwordHash       = Get-PasswordHash $salt $password
                    createdAt          = (Get-Date).ToString('o')
                }
                $null = $auth.users.Add($userObj)
                Save-AuthState $auth
                Send-JsonResponse $stream 200 'OK' @{
                    ok      = $true
                    message = 'Access request submitted. Please ask Admin to approve your account so you can log in.'
                }
            }
            elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/logout') {
                if (-not [string]::IsNullOrWhiteSpace($token)) {
                    $auth = Load-AuthState
                    $kept = @($auth.sessions | Where-Object { $_.token -ne $token })
                    $auth.sessions = [System.Collections.ArrayList]::new($kept)
                    Save-AuthState $auth
                }
                Send-JsonResponse $stream 200 'OK' @{ ok = $true }
            }
            elseif ($reqPath -like '/api/auth/users*') {
                $auth = Load-AuthState
                $actor = Get-SessionUser $auth $token
                if ($null -eq $actor) {
                    Send-JsonResponse $stream 401 'Unauthorized' @{ error = 'Login required.' }
                    continue
                }
                if ($actor.role -ne 'admin') {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Only Admin can manage users.' }
                    continue
                }

                if ($req.Method -eq 'GET' -and $reqPath -eq '/api/auth/users') {
                    $safeList = @($auth.users | ForEach-Object { Get-SafeUser $_ })
                    Send-JsonResponse $stream 200 'OK' @{ users = $safeList }
                }
                elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/users/approve') {
                    $body = $req.Body | ConvertFrom-Json
                    $target = $auth.users | Where-Object { $_.id -eq $body.userId } | Select-Object -First 1
                    if ($null -eq $target) {
                        Send-JsonResponse $stream 404 'Not Found' @{ error = 'User not found.' }
                        continue
                    }
                    $target.status = 'approved'
                    Save-AuthState $auth
                    Send-JsonResponse $stream 200 'OK' @{ ok = $true }
                }
                elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/users/reject') {
                    $body = $req.Body | ConvertFrom-Json
                    $target = $auth.users | Where-Object { $_.id -eq $body.userId } | Select-Object -First 1
                    if ($null -eq $target) {
                        Send-JsonResponse $stream 404 'Not Found' @{ error = 'User not found.' }
                        continue
                    }
                    if ($target.id -eq $actor.id) {
                        Send-JsonResponse $stream 400 'Bad Request' @{ error = 'You cannot revoke your own active Admin account.' }
                        continue
                    }
                    $target.status = 'rejected'
                    $kept = @($auth.sessions | Where-Object { $_.userId -ne $target.id })
                    $auth.sessions = [System.Collections.ArrayList]::new($kept)
                    Save-AuthState $auth
                    Send-JsonResponse $stream 200 'OK' @{ ok = $true }
                }
                elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/users/set-role') {
                    $body = $req.Body | ConvertFrom-Json
                    $target = $auth.users | Where-Object { $_.id -eq $body.userId } | Select-Object -First 1
                    $newRole = if ([string]$body.role -eq 'admin') { 'admin' } else { 'viewer' }
                    if ($null -eq $target) {
                        Send-JsonResponse $stream 404 'Not Found' @{ error = 'User not found.' }
                        continue
                    }
                    if ($target.id -eq $actor.id -and $newRole -ne 'admin') {
                        Send-JsonResponse $stream 400 'Bad Request' @{ error = 'You cannot demote your own active Admin account.' }
                        continue
                    }
                    $target.role = $newRole
                    $target.status = 'approved'
                    Save-AuthState $auth
                    Send-JsonResponse $stream 200 'OK' @{ ok = $true }
                }
                elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/users/delete') {
                    $body = $req.Body | ConvertFrom-Json
                    $target = $auth.users | Where-Object { $_.id -eq $body.userId } | Select-Object -First 1
                    if ($null -eq $target -or $target.id -eq $actor.id) {
                        Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Cannot delete your own active Admin account.' }
                        continue
                    }
                    $auth.users = [System.Collections.ArrayList]::new(@($auth.users | Where-Object { $_.id -ne $target.id }))
                    $auth.sessions = [System.Collections.ArrayList]::new(@($auth.sessions | Where-Object { $_.userId -ne $target.id }))
                    Save-AuthState $auth
                    Send-JsonResponse $stream 200 'OK' @{ ok = $true }
                }
                elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/users/create') {
                    $body = $req.Body | ConvertFrom-Json
                    $username = ([string]$body.username).Trim().ToLowerInvariant()
                    $displayName = ([string]$body.displayName).Trim()
                    $password = [string]$body.password
                    $note = ([string]$body.note).Trim()
                    $role = if ([string]$body.role -eq 'admin') { 'admin' } else { 'viewer' }

                    if ([string]::IsNullOrWhiteSpace($username) -or $password.Length -lt 4) {
                        Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Email/Username required and password must be at least 4 characters.' }
                        continue
                    }
                    $existing = $auth.users | Where-Object { $_.username -eq $username } | Select-Object -First 1
                    if ($null -ne $existing) {
                        Send-JsonResponse $stream 409 'Conflict' @{ error = 'Email/Username already exists.' }
                        continue
                    }
                    if ([string]::IsNullOrWhiteSpace($displayName)) { $displayName = $username }

                    $salt = New-RandomHex 16
                    $userObj = [pscustomobject]@{
                        id                 = "usr_$(New-RandomHex 8)"
                        username           = $username
                        displayName        = $displayName
                        role               = $role
                        status             = 'approved'
                        needsPasswordSetup = $false
                        note               = $note
                        salt               = $salt
                        passwordHash       = Get-PasswordHash $salt $password
                        createdAt          = (Get-Date).ToString('o')
                    }
                    $null = $auth.users.Add($userObj)
                    Save-AuthState $auth
                    Send-JsonResponse $stream 200 'OK' @{ ok = $true; user = Get-SafeUser $userObj }
                }
                elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/auth/users/reset-password') {
                    $body = $req.Body | ConvertFrom-Json
                    $target = $auth.users | Where-Object { $_.id -eq $body.userId } | Select-Object -First 1
                    $newPw = [string]$body.newPassword
                    if ($null -eq $target -or $newPw.Length -lt 4) {
                        Send-JsonResponse $stream 400 'Bad Request' @{ error = 'User not found or password shorter than 4 characters.' }
                        continue
                    }
                    $salt = New-RandomHex 16
                    $target.salt = $salt
                    $target.passwordHash = Get-PasswordHash $salt $newPw
                    $target.needsPasswordSetup = $false
                    Save-AuthState $auth
                    Send-JsonResponse $stream 200 'OK' @{ ok = $true }
                }
                else {
                    Send-JsonResponse $stream 404 'Not Found' @{ error = 'Unknown user management endpoint.' }
                }
            }
            elseif ($req.Method -eq 'GET' -and $reqPath -eq '/api/data') {
                $auth = Load-AuthState
                $actor = Get-SessionUser $auth $token
                if ($null -eq $actor) {
                    Send-JsonResponse $stream 401 'Unauthorized' @{ error = 'Login required.' }
                    continue
                }
                $json = [System.IO.File]::ReadAllText($DataFile, [System.Text.Encoding]::UTF8)
                Send-JsonResponse $stream 200 'OK' $json
            }
            elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/data') {
                $auth = Load-AuthState
                $actor = Get-SessionUser $auth $token
                if ($null -eq $actor) {
                    Send-JsonResponse $stream 401 'Unauthorized' @{ error = 'Login required.' }
                    continue
                }
                if ($actor.role -ne 'admin') {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Only Admin can add or edit entries.' }
                    continue
                }
                try {
                    $null = $req.Body | ConvertFrom-Json
                } catch {
                    Send-JsonResponse $stream 400 'Bad Request' @{ error = 'Invalid JSON payload' }
                    continue
                }
                Write-Utf8File -Path $DataFile -Text $req.Body

                $dailyBackup = Join-Path $BackupDir ("croustille-" + (Get-Date).ToString('yyyy-MM-dd') + ".json")
                if (-not (Test-Path $dailyBackup)) {
                    Copy-Item -Path $DataFile -Destination $dailyBackup -Force
                }
                Send-JsonResponse $stream 200 'OK' @{ ok = $true }
            }
            elseif ($req.Method -eq 'POST' -and $reqPath -eq '/api/backup') {
                $auth = Load-AuthState
                $actor = Get-SessionUser $auth $token
                if ($null -eq $actor) {
                    Send-JsonResponse $stream 401 'Unauthorized' @{ error = 'Login required.' }
                    continue
                }
                if ($actor.role -ne 'admin') {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Only Admin can create backups.' }
                    continue
                }
                $stamp = (Get-Date).ToString('yyyy-MM-dd_HH-mm-ss')
                $manualBackup = Join-Path $BackupDir ("croustille-manual-$stamp.json")
                Copy-Item -Path $DataFile -Destination $manualBackup -Force
                Send-JsonResponse $stream 200 'OK' @{ ok = $true; file = $manualBackup }
            }
            elseif ($req.Method -eq 'GET') {
                $relPath = if ($reqPath -eq '/') { 'index.html' } else { $reqPath.TrimStart('/').Replace('/', '\') }
                $fullPath = [System.IO.Path]::GetFullPath((Join-Path $RootDir $relPath))
                $rootFull = [System.IO.Path]::GetFullPath($RootDir)

                if (-not $fullPath.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                    Send-JsonResponse $stream 403 'Forbidden' @{ error = 'Forbidden' }
                    continue
                }
                if (Test-Path $fullPath -PathType Leaf) {
                    $fileBytes = [System.IO.File]::ReadAllBytes($fullPath)
                    $mime = Get-MimeType -Path $fullPath
                    Send-HttpResponse $stream 200 'OK' $mime $fileBytes
                } else {
                    Send-JsonResponse $stream 404 'Not Found' @{ error = 'Not found' }
                }
            }
            else {
                Send-JsonResponse $stream 405 'Method Not Allowed' @{ error = 'Method not allowed' }
            }
        }
        catch {
            Write-Warning "Request error: $_"
        }
        finally {
            $client.Close()
        }
    }
}
finally {
    $listener.Stop()
}
