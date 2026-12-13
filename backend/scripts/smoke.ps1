$ErrorActionPreference = "Stop"
$base = "http://localhost:8080/api/v1"
$email = "smoke+$([guid]::NewGuid().ToString('N').Substring(0,8))@leknowde.test"
$password = "MineralSignal!2026"
$script:checks = 0

function Invoke-Api {
  param(
    [string]$Method,
    [string]$Path,
    $Body,
    [string]$Token
  )
  $headers = @{ Accept = "application/json" }
  if ($Token) { $headers["Authorization"] = "Bearer $Token" }
  $params = @{
    Method      = $Method
    Uri         = "$base$Path"
    Headers     = $headers
    TimeoutSec  = 120
  }
  if ($null -ne $Body) {
    $params["ContentType"] = "application/json"
    $params["Body"] = ($Body | ConvertTo-Json -Depth 12 -Compress)
  }
  Invoke-RestMethod @params
}

function Get-R([string]$Path, [string]$Token) { Invoke-Api -Method Get -Path $Path -Token $Token }
function Post([string]$Path, $Body, [string]$Token) { Invoke-Api -Method Post -Path $Path -Body $Body -Token $Token }
function Put([string]$Path, $Body, [string]$Token) { Invoke-Api -Method Put -Path $Path -Body $Body -Token $Token }
function Delete-R([string]$Path, [string]$Token) { Invoke-Api -Method Delete -Path $Path -Token $Token }

# Multipart upload. Invoke-RestMethod cannot send a file on Windows PowerShell
# 5.1, so this uses HttpClient and returns the status and raw body instead of
# throwing, which lets the caller assert 4xx responses.
function Send-File {
  param(
    [string]$Path,
    [hashtable]$Fields,
    [string]$Field,
    [string]$FilePath,
    [string]$Token
  )
  Add-Type -AssemblyName System.Net.Http
  $client = New-Object System.Net.Http.HttpClient
  try {
    $client.DefaultRequestHeaders.Authorization =
      New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", $Token)
    $multipart = New-Object System.Net.Http.MultipartFormDataContent
    foreach ($key in $Fields.Keys) {
      $multipart.Add((New-Object System.Net.Http.StringContent([string]$Fields[$key])), $key)
    }
    $bytes = [System.IO.File]::ReadAllBytes($FilePath)
    $fileContent = New-Object System.Net.Http.ByteArrayContent -ArgumentList @(,$bytes)
    $multipart.Add($fileContent, $Field, [System.IO.Path]::GetFileName($FilePath))
    $response = $client.PostAsync("$base$Path", $multipart).GetAwaiter().GetResult()
    $body = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
    return [pscustomobject]@{ Status = [int]$response.StatusCode; Body = $body }
  } finally {
    $client.Dispose()
  }
}

function Expect {
  param([bool]$Condition, [string]$Message)
  $script:checks++
  if (-not $Condition) { throw "ASSERTION FAILED: $Message" }
  Write-Host "   ok: $Message"
}

Write-Host "1. health"
$health = Get-R "/health"
Write-Host "   status=$($health.status) db=$($health.database.driver) ai=$($health.ai_service.status) parser=$($health.ai_service.detail.parser) llm=$($health.ai_service.detail.llm.configured)"
Expect ($health.status -eq "ok") "API status is ok"
Expect ($health.database.status -eq "ok") "database is reachable"
Expect ($health.ai_service.status -eq "ok") "AI service is reachable"

Write-Host "2. register"
$reg = Post "/auth/register" @{ email = $email; password = $password; name = "Smoke Tester" } $null
$token = $reg.token
Expect ([bool]$token) "registration returned a session token"
Write-Host "   user=$($reg.user.id) org=$($reg.organization_id)"

Write-Host "3. me + preferences"
$me = Get-R "/auth/me" $token
Expect ($me.user.email -eq $email) "session resolves to the registered account"
$prefs = Invoke-Api -Method Put -Path "/users/me/preferences" -Body @{ theme = "light"; default_workspace_id = "" } -Token $token
Expect ($prefs.theme -eq "light") "preferences can be updated"
$me = Get-R "/auth/me" $token
Expect ($me.preferences.theme -eq "light") "preferences are persisted"
$profile = Invoke-Api -Method Patch -Path "/users/me" -Body @{ name = "Smoke Tester"; avatar_url = "" } -Token $token
Expect ($profile.status -eq "updated") "profile update is accepted"

Write-Host "4. workspaces"
$wsList = Get-R "/workspaces" $token
$ws = $wsList.workspaces | Select-Object -First 1
if (-not $ws) { $ws = Post "/workspaces" @{ name = "Smoke Workspace"; description = "temporary smoke test" } $token }
Expect ([bool]$ws.id) "workspace is available"
Write-Host "   workspace=$($ws.id) $($ws.name)"

Write-Host "5. connect demo repo"
$demo = Post "/repositories/demo" @{ workspace_id = $ws.id } $token
$repo = $demo.repository
$job = $demo.job
Expect ($repo.is_demo -eq $true) "repository is labelled as demo"
Expect ([bool]$job.id) "index job was queued"
Write-Host "   repo=$($repo.id) job=$($job.id) status=$($job.status)"

Write-Host "6. wait for index"
$j = $null
for ($i = 0; $i -lt 120; $i++) {
  $j = Get-R "/jobs/$($job.id)" $token
  if ($j.status -in @("completed", "failed")) { break }
  Start-Sleep -Milliseconds 800
}
Write-Host "   job status=$($j.status) files=$($j.files_processed) symbols=$($j.symbols_found)"
if ($j.error) { Write-Host "   job error: $($j.error)" }
Expect ($j.status -eq "completed") "index job completed"
Expect ($j.files_processed -gt 0) "index job processed source files"
Expect ($j.symbols_found -gt 0) "index job extracted symbols"

Write-Host "7. overview"
$ov = Get-R "/repositories/$($repo.id)/overview" $token
$languageCount = 0
if ($ov.stats.languages) { $languageCount = @($ov.stats.languages.PSObject.Properties).Count }
Write-Host "   files=$($ov.stats.files) symbols=$($ov.stats.symbols) lines=$($ov.stats.lines) langs=$languageCount parser=$($ov.repository.parser_mode)"
Expect ($ov.stats.files -gt 0) "overview reports indexed files"
Expect ($ov.stats.symbols -gt 0) "overview reports indexed symbols"
Expect ($ov.graph.nodes -gt 0) "overview reports graph nodes"
Expect ($languageCount -gt 0) "overview reports languages"

Write-Host "8. tree"
$tree = Get-R "/repositories/$($repo.id)/tree" $token
Write-Host "   files=$($tree.count) roots=$($tree.tree.Count)"
Expect ($tree.count -gt 0) "tree lists indexed files"

Write-Host "9. file"
$file = Get-R "/repositories/$($repo.id)/file?path=server/src/auth/refresh.ts" $token
Write-Host "   path=$($file.file.path) lines=$($file.file.line_count) symbols=$($file.symbols.Count) deps=$($file.dependencies.Count)"
Expect ($file.file.path -eq "server/src/auth/refresh.ts") "file content is served for a known path"
Expect ($file.file.content.Length -gt 0) "file content is non-empty"

Write-Host "10. symbols + search"
$syms = Get-R "/repositories/$($repo.id)/symbols?limit=5" $token
Write-Host "   count=$($syms.count) sample=$(($syms.symbols | ForEach-Object { $_.name + ':' + $_.kind }) -join ', ')"
Expect ($syms.count -gt 0) "symbols endpoint returns records"
$search = Get-R "/repositories/$($repo.id)/search?q=refresh%20token" $token
Write-Host "   strategy=$($search.strategy) candidates=$($search.candidates) files=$($search.files.Count) evidence=$($search.evidence.Count)"
Expect ($search.strategy -ne $null -and $search.strategy -ne "") "search reports its retrieval strategy"
Expect ($search.evidence.Count -gt 0) "search returns evidence snippets"

Write-Host "11. graph + dependencies"
$graph = Get-R "/repositories/$($repo.id)/graph?view=architecture&limit=200" $token
Write-Host "   view=$($graph.view) nodes=$($graph.graph.nodes.Count) edges=$($graph.graph.edges.Count) truncated=$($graph.graph.truncated)"
Expect ($graph.graph.nodes.Count -gt 0) "architecture graph has nodes"
$deps = Get-R "/repositories/$($repo.id)/dependencies" $token
Write-Host "   modules=$($deps.modules.Count) cycles=$($deps.cycles.Count) unused=$($deps.unused_imports.Count)"
Expect ($null -ne $deps.summary) "dependency summary is present"

Write-Host "12. health report"
$hr = Get-R "/repositories/$($repo.id)/health" $token
Write-Host "   score=$($hr.summary.score) grade=$($hr.summary.grade) findings=$($hr.findings.Count) severity=$(($hr.summary.by_severity.PSObject.Properties | ForEach-Object { $_.Name + '=' + $_.Value }) -join ',')"
Expect ($hr.summary.score -ge 0 -and $hr.summary.score -le 100) "health score is in range"
Expect ($hr.summary.metrics.files -gt 0) "health metrics include files"
Expect ($hr.summary.limitations.Count -gt 0) "health report states its limitations"

Write-Host "13. onboarding"
$onb = Get-R "/repositories/$($repo.id)/onboarding" $token
Write-Host "   steps=$($onb.steps.Count) questions=$($onb.questions_to_ask_the_codebase.Count) key_files=$($onb.key_files.Count) hours=$($onb.estimated_hours)"
Expect ($onb.steps.Count -gt 0) "onboarding plan has steps"
Expect ($onb.facts.stats.files -gt 0) "onboarding facts include file counts"

Write-Host "14. digital twin"
$twin = Get-R "/repositories/$($repo.id)/twin?limit=300" $token
Write-Host "   nodes=$($twin.nodes) edges=$($twin.edges) kinds=$($twin.kinds.Count) rendered=$($twin.graph.nodes.Count)"
Expect ($twin.nodes -gt 0) "twin reports graph nodes"
Expect ($twin.kinds.Count -gt 0) "twin reports node kinds"
Expect ($twin.graph.nodes.Count -gt 0) "twin returns a renderable graph"

Write-Host "15. impact"
$imp = Post "/repositories/$($repo.id)/impact" @{ request = "Change how refresh token rotation detects reuse" } $token
$a = $imp.analysis
Write-Host "   seeds=$($a.seeds.Count) affected=$($a.affected_files.Count) risk=$($a.risk.score)/$($a.risk.level) tests=$($a.existing_tests.Count) narrative=$($a.ai_narrative_status)"
Expect ([bool]$imp.report.id) "impact report was saved"
Expect ($a.risk.score -ge 0) "impact risk score is present"
Expect ($a.risk.factors.Count -gt 0) "impact risk exposes its factors"
Expect ($a.affected_files.Count -gt 0) "impact analysis lists affected files"
Expect ($a.ai_narrative_status -notmatch "422") "impact narrative payload is accepted by the AI service"

Write-Host "16. document"
$doc = Post "/repositories/$($repo.id)/documents" @{ kind = "architecture" } $token
Write-Host "   doc=$($doc.document.id) title=$($doc.document.title) status=$($doc.document.status) model_generated=$($doc.generated_by_model) provider=$($doc.provider)"
Expect ([bool]$doc.document.id) "document was generated and stored"
Expect ($doc.document.content.Length -gt 100) "document has content"
Expect ($doc.document.status -eq "draft") "generated document starts as a draft"
$docList = Get-R "/repositories/$($repo.id)/documents" $token
Expect ($docList.documents.Count -gt 0) "document list returns the stored document"

Write-Host "17. readme + about"
$readme = Get-R "/repositories/$($repo.id)/readme" $token
Write-Host "   title=$($readme.title) chars=$($readme.markdown.Length) topics=$($readme.about.topics.Count) source=$($readme.about.source)"
Expect ($readme.markdown.Length -gt 200) "README draft has content"
Expect ($readme.about.topics.Count -gt 0) "About draft proposes topics"
Expect ($readme.about.topics.Count -le 20) "About topics respect GitHub's twenty-topic limit"
$savedAbout = Put "/repositories/$($repo.id)/about" @{ description = "Smoke-tested repository"; topics = @("testing", "smoke-test") } $token
Expect ($savedAbout.source -eq "saved") "About override is persisted"
$generatedAbout = Get-R "/repositories/$($repo.id)/about?source=generated" $token
Expect ($generatedAbout.source -eq "generated") "generated About stays available after a saved override"

Write-Host "18. chat"
$chat = Post "/repositories/$($repo.id)/chat" @{ question = "How does refresh token rotation work?" } $token
Write-Host "   completed=$($chat.completed) confidence=$($chat.confidence) evidence=$($chat.evidence.Count) notice=$($chat.notice)"
Expect ($chat.evidence.Count -gt 0) "chat returns retrieved evidence"
if ($chat.completed -eq $false) {
  Expect ([bool]$chat.notice) "chat without a provider explains why no answer was generated"
}
$conversations = Get-R "/repositories/$($repo.id)/conversations" $token
Expect ($conversations.conversations.Count -gt 0) "chat created a conversation record"

Write-Host "19. pull requests"
$prs = Get-R "/repositories/$($repo.id)/pull-requests" $token
Write-Host "   prs=$($prs.pull_requests.Count) demo=$($prs.demo) provider=$($prs.provider)"
Expect ($prs.pull_requests.Count -gt 0) "demo pull requests are available"
$prNumber = $prs.pull_requests[0].number
$prAnalysis = Post "/repositories/$($repo.id)/pull-requests/$prNumber/analyze?number=$prNumber" @{} $token
Write-Host "   pr=$prNumber files=$($prAnalysis.files.Count) affected=$($prAnalysis.impact.Count) risk=$($prAnalysis.risk.score)/$($prAnalysis.risk.level) missing_tests=$($prAnalysis.missing_tests.Count)"
Expect ($prAnalysis.risk.score -ge 0) "PR analysis returns a risk score"
Expect ($prAnalysis.review_recommendations.Count -gt 0) "PR analysis returns review recommendations"

Write-Host "20. dashboard"
$dash = Get-R "/dashboard" $token
Write-Host "   repos=$($dash.stats.repositories) ready=$($dash.stats.ready_repositories) files=$($dash.stats.files) findings=$($dash.stats.findings)"
Expect ($dash.stats.repositories -ge 1) "dashboard counts the repository"
Expect ($dash.recent_repositories.Count -ge 1) "dashboard lists recent repositories"

Write-Host "21. notifications + audit"
$notes = Get-R "/notifications" $token
Write-Host "   notifications=$($notes.notifications.Count) unread=$($notes.unread)"
Expect ($notes.notifications.Count -gt 0) "indexing produced a notification"
if ($notes.unread -gt 0) {
  $read = Post "/notifications/read" @{} $token
  Expect ($read.status -eq "updated") "notifications can be marked read"
}
$audit = Get-R "/audit-logs?limit=50" $token
Write-Host "   audit=$($audit.logs.Count)"
Expect ($audit.logs.Count -gt 0) "audit log records actions"

Write-Host "22. integrations"
$integrations = Get-R "/integrations" $token
Write-Host "   connected=$($integrations.integrations.Count) github_oauth=$($integrations.github_oauth_enabled)"
Expect ($null -ne $integrations.integrations) "integrations endpoint responds"

Write-Host "23. local source archive"
$archiveDir = Join-Path ([System.IO.Path]::GetTempPath()) ("lk-smoke-archive-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$snapRoot = Join-Path $archiveDir "smoke-snapshot-main"
New-Item -ItemType Directory -Force -Path (Join-Path $snapRoot "src") | Out-Null
Set-Content -LiteralPath (Join-Path $snapRoot "README.md") -Value "# Smoke snapshot"
Set-Content -LiteralPath (Join-Path $snapRoot "src\main.ts") -Value "export const ready = true;"
$archivePath = Join-Path $archiveDir "smoke-snapshot.zip"
Compress-Archive -Path $snapRoot -DestinationPath $archivePath -Force
$upload = Send-File -Path "/repositories/archive" -Fields @{ workspace_id = $ws.id; name = "Smoke Snapshot" } -Field "archive" -FilePath $archivePath -Token $token
Expect ($upload.Status -eq 201) "archive upload is accepted"
$uploadJson = $upload.Body | ConvertFrom-Json
Write-Host "   archive_files=$($uploadJson.archive.file_count) stripped=$($uploadJson.stripped_root) skipped=$($uploadJson.archive.skipped)"
Expect ($uploadJson.repository.provider -eq "archive") "uploaded repository is labelled as a snapshot"
Expect ($uploadJson.stripped_root -eq "smoke-snapshot-main") "archive upload strips the single enclosing folder"
Expect ($uploadJson.archive.file_count -eq 2) "archive stores only the text files"
$archiveRepoID = $uploadJson.repository.id
for ($i = 0; $i -lt 40; $i++) {
  $archiveJobs = Get-R "/repositories/$archiveRepoID/jobs" $token
  if ($archiveJobs.jobs.Count -gt 0 -and $archiveJobs.jobs[0].status -eq "completed") { break }
  Start-Sleep -Milliseconds 500
}
$archiveTree = Get-R "/repositories/$archiveRepoID/tree?branch=archive" $token
Expect ($archiveTree.count -eq 2) "archive files are indexed through the normal pipeline"
$badPath = Join-Path $archiveDir "not-an-archive.zip"
Set-Content -LiteralPath $badPath -Value "this is not an archive"
$bad = Send-File -Path "/repositories/archive" -Fields @{ workspace_id = $ws.id; name = "Bad Snapshot" } -Field "archive" -FilePath $badPath -Token $token
Expect ($bad.Status -eq 400 -and $bad.Body -like "*invalid_archive*") "a non-archive upload is rejected with 400"
$archiveDeleted = Delete-R "/repositories/$archiveRepoID" $token
Expect ($archiveDeleted.status -eq "deleted") "archive repository can be deleted"
Remove-Item -LiteralPath $archiveDir -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "24. cleanup"
$deleted = Delete-R "/repositories/$($repo.id)" $token
Expect ($deleted.status -eq "deleted") "smoke repository was deleted"
$stillThere = $false
try {
  Get-R "/repositories/$($repo.id)" $token | Out-Null
  $stillThere = $true
} catch {
  $stillThere = $false
}
Expect (-not $stillThere) "deleted repository is no longer readable"

Write-Host ""
Write-Host "SMOKE_OK checks=$script:checks repo=$($repo.id)"
