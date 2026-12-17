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

function Get-Raw {
  param([string]$Path, [string]$Token)
  $headers = @{}
  if ($Token) { $headers["Authorization"] = "Bearer $Token" }
  $response = Invoke-WebRequest -Method Get -Uri "$base$Path" -Headers $headers -UseBasicParsing -TimeoutSec 60
  if ($response.Content -is [byte[]]) {
    return [System.Text.Encoding]::UTF8.GetString($response.Content)
  }
  return [string]$response.Content
}

function Invoke-ApiExpectError {
  param([string]$Method, [string]$Path, $Body, [string]$Token)
  try {
    Invoke-Api -Method $Method -Path $Path -Body $Body -Token $Token | Out-Null
    return 0
  } catch {
    if ($_.Exception.Response) {
      return [int]$_.Exception.Response.StatusCode
    }
    return -1
  }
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

Write-Host "24. hybrid retrieval metadata + scoped chat contract"
$search = Get-R "/repositories/$($repo.id)/search?q=refresh%20token" $token
Write-Host "   embedding_mode=$($search.embedding_mode) fusion=$($search.fusion) budget=$($search.budget.max_candidate_chunks) model=$($search.vector_model)"
Expect ([bool]$search.embedding_mode) "search reports its embedding mode (lexical or neural)"
Expect ($search.fusion -eq "rrf") "search fuses signals with reciprocal-rank fusion"
Expect ($search.budget.max_candidate_chunks -eq 900) "search reports its default candidate budget"
$chatRepo = Post "/repositories/$($repo.id)/chat" @{ question = "How does refresh token rotation work?"; scope = @{ kind = "repo" }; budget = 300 } $token
Write-Host "   repo scope: mode=$($chatRepo.mode) confidence=$($chatRepo.confidence) evidence=$($chatRepo.evidence.Count) contract_passed=$($chatRepo.contract.passed) embedding=$($chatRepo.embedding_mode)"
Expect ($chatRepo.evidence.Count -gt 0) "repo-scoped chat returns retrieved evidence"
Expect ($chatRepo.scope.kind -eq "repo") "chat echoes the whole-project scope"
Expect ($chatRepo.budget.max_candidate_chunks -eq 300) "chat honours the requested candidate budget"
Expect ($chatRepo.budget.candidate_chunks -le 300) "chat never exceeds the candidate budget"
Expect ($chatRepo.contract.required_citation -eq $true) "answer-quality contract is reported as requiring citations"
Expect ($chatRepo.what_i_read.files.Count -gt 0) "chat reports which files were read"
Expect ([bool]$chatRepo.embedding_mode) "chat reports the embedding mode used"
Expect ([bool]$chatRepo.plan.intent -and [bool]$chatRepo.plan.answer_shape) "chat returns a deterministic question plan"
Expect ($chatRepo.repository_profile.full_name -eq $repo.full_name) "chat includes an indexed repository profile"
Expect ([bool]$chatRepo.capabilities.llm -and [bool]$chatRepo.capabilities.embeddings) "chat states its model and embedding capabilities honestly"
Expect ($chatRepo.followups.Count -ge 1) "chat suggests follow-up questions"
if ($chatRepo.mode -eq "generated") {
  Expect ($chatRepo.contract.passed -eq $true) "a generated answer is only returned when the contract passes"
} else {
  Expect ($chatRepo.withheld_generated -eq $true -or [bool]$chatRepo.notice) "an ungrounded or ungenerated answer is explained, not fabricated"
}

$chatFile = Post "/repositories/$($repo.id)/chat" @{ question = "How does refresh token rotation work?"; scope = @{ kind = "file"; file_path = "server/src/auth/refresh.ts" } } $token
Write-Host "   file scope: mode=$($chatFile.mode) scope=$($chatFile.scope.label) evidence=$($chatFile.evidence.Count)"
Expect ($chatFile.scope.kind -eq "file") "chat echoes the file scope"
Expect ($chatFile.evidence.Count -gt 0) "file-scoped chat finds evidence"
$leaked = @($chatFile.evidence | Where-Object { $_.file_path -ne "server/src/auth/refresh.ts" })
Expect ($leaked.Count -eq 0) "file scope never returns evidence from another file"

$chatModule = Post "/repositories/$($repo.id)/chat" @{ question = "How are tokens validated and rotated?"; scope = @{ kind = "module"; module = "server/src/auth" } } $token
Write-Host "   module scope: scope=$($chatModule.scope.label) evidence=$($chatModule.evidence.Count)"
Expect ($chatModule.scope.kind -eq "module") "chat echoes the module scope"
Expect ($chatModule.evidence.Count -gt 0) "module-scoped chat finds evidence"
$outside = @($chatModule.evidence | Where-Object { $_.file_path -notlike "server/src/auth/*" })
Expect ($outside.Count -eq 0) "module scope never returns evidence outside the prefix"

$chatMissing = Post "/repositories/$($repo.id)/chat" @{ question = "Where is the missing file implemented?"; scope = @{ kind = "file"; file_path = "does/not/exist.ts" } } $token
Write-Host "   missing file scope: mode=$($chatMissing.mode) confidence=$($chatMissing.confidence) evidence=$($chatMissing.evidence.Count) scope_notice=$($chatMissing.scope.notice)"
Expect ($chatMissing.evidence.Count -eq 0) "a scope matching nothing returns no evidence instead of widening"
Expect ($chatMissing.confidence -eq "insufficient") "a scope matching nothing is marked insufficient evidence"
Expect ($chatMissing.contract.passed -eq $false) "the answer contract fails when nothing was retrieved"
Expect ([bool]$chatMissing.scope.notice) "a scope matching nothing explains itself"

$chatContract = Post "/repositories/$($repo.id)/chat" @{ question = "Which handler serves this route?"; scope = @{ kind = "contract"; method = "GET"; route = "/definitely/not/a/route" } } $token
Write-Host "   contract scope miss: kind=$($chatContract.scope.kind) evidence=$($chatContract.evidence.Count) confidence=$($chatContract.confidence)"
Expect ($chatContract.scope.kind -eq "contract") "chat echoes the contract scope"
Expect ($chatContract.evidence.Count -eq 0) "an unknown API contract scope matches nothing"
Expect ($chatContract.confidence -eq "insufficient") "an unknown API contract scope is reported as insufficient evidence"

$badScopeStatus = Invoke-ApiExpectError -Method Post -Path "/repositories/$($repo.id)/chat" -Body @{ question = "Escape scope?"; scope = @{ kind = "file"; file_path = "../escape" } } -Token $token
Expect ($badScopeStatus -eq 400) "a traversal scope is rejected with 400"
$badContractStatus = Invoke-ApiExpectError -Method Post -Path "/repositories/$($repo.id)/chat" -Body @{ question = "Contract?"; scope = @{ kind = "contract"; method = "GET" } } -Token $token
Expect ($badContractStatus -eq 400) "a contract scope without a route is rejected with 400"

Write-Host "24b. assistant preferences and repository metadata planning"
$prefsDefault = Get-R "/users/me/assistant-preferences" $token
Expect ($prefsDefault.preferences.detail -eq "balanced" -and $prefsDefault.preferences.style -eq "technical") "assistant preferences default to balanced and technical"
$prefsSaved = Put "/users/me/assistant-preferences" @{ detail = "thorough"; style = "mentor"; focus = "security onboarding" } $token
Expect ($prefsSaved.preferences.detail -eq "thorough" -and $prefsSaved.preferences.style -eq "mentor") "assistant preferences are normalised and stored"
$prefsLoaded = Get-R "/users/me/assistant-preferences" $token
Expect ($prefsLoaded.preferences.focus -eq "security onboarding") "assistant preferences persist the focus field"
$badPrefs = Invoke-ApiExpectError -Method Put -Path "/users/me/assistant-preferences" -Body @{ detail = "balanced"; style = "technical"; focus = ("x" * 401) } -Token $token
Expect ($badPrefs -eq 400) "overlong assistant focus is rejected"
$chatAbout = Post "/repositories/$($repo.id)/chat" @{ question = "What is this repository about?" } $token
Write-Host "   metadata intent=$($chatAbout.plan.intent) style=$($chatAbout.personalization.style) files=$($chatAbout.repository_profile.file_count) followups=$($chatAbout.followups.Count)"
Expect ($chatAbout.plan.intent -eq "repository_metadata") "repository overview questions are planned as repository_metadata"
Expect ($chatAbout.personalization.detail -eq "thorough" -and $chatAbout.personalization.style -eq "mentor") "chat applies saved personalisation to the plan"
Expect ($chatAbout.repository_profile.file_count -gt 0) "chat profile reports indexed file counts"
Expect ($chatAbout.capabilities.cannot_do.Count -gt 0) "chat states what it cannot do (no live GitHub metrics)"
$chatFollow = Post "/repositories/$($repo.id)/chat" @{ question = "Where is the login handler?"; conversation_id = $chatAbout.conversation_id } $token
Expect ([bool]$chatFollow.plan.intent -and -not [string]::IsNullOrEmpty($chatFollow.conversation_id)) "follow-up chat keeps the conversation context"
Expect ($chatFollow.personalization.focus -eq "security onboarding") "saved focus is carried into follow-up answers"

Write-Host "25. monorepo path scope, SBOM, licences, pattern scan and imported advisories"
$monoDir = Join-Path ([System.IO.Path]::GetTempPath()) ("lk-smoke-mono-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
$monoRoot = Join-Path $monoDir "mono-main"
$webDir = Join-Path $monoRoot "packages\web"
$webSrc = Join-Path $webDir "src"
$apiDir = Join-Path $monoRoot "packages\api\src"
New-Item -ItemType Directory -Force -Path $webSrc | Out-Null
New-Item -ItemType Directory -Force -Path $apiDir | Out-Null
Set-Content -LiteralPath (Join-Path $monoRoot "README.md") -Value "# Mono smoke snapshot"
Set-Content -LiteralPath (Join-Path $apiDir "index.ts") -Value "export const api = 1;"
$fakeCredential = "9fK2mQ7xL4pR8sT1vW6yZ3"
$mainTs = @(
  'export function handle(input: string) {',
  "  const password = `"$fakeCredential`";",
  '  eval(input);',
  '  return password.length;',
  '}'
) -join "`n"
Set-Content -LiteralPath (Join-Path $webSrc "main.ts") -Value $mainTs
$lock = @(
  '{',
  '  "name": "web",',
  '  "lockfileVersion": 3,',
  '  "packages": {',
  '    "": { "name": "web" },',
  '    "node_modules/left-pad": { "version": "1.3.0", "license": "MIT" },',
  '    "node_modules/gpl-only": { "version": "2.0.0", "license": "GPL-3.0-only" },',
  '    "node_modules/unknown-pkg": { "version": "0.1.0" }',
  '  }',
  '}'
) -join "`n"
Set-Content -LiteralPath (Join-Path $webDir "package-lock.json") -Value $lock
$monoArchive = Join-Path $monoDir "mono.zip"
Compress-Archive -Path $monoRoot -DestinationPath $monoArchive -Force
$monoUpload = Send-File -Path "/repositories/archive" -Fields @{ workspace_id = $ws.id; name = "Smoke Mono"; path_scope = "packages/web" } -Field "archive" -FilePath $monoArchive -Token $token
Expect ($monoUpload.Status -eq 201) "scoped archive upload is accepted"
$monoJson = $monoUpload.Body | ConvertFrom-Json
$monoID = $monoJson.repository.id
Write-Host "   repo=$monoID scope=$($monoJson.repository.path_scope) files=$($monoJson.archive.file_count)"
Expect ($monoJson.repository.path_scope -eq "packages/web") "uploaded repository stores its path scope"
Expect ($monoJson.repository.full_name -like "*:: packages/web") "scoped repository full name shows the logical scope"
Expect ($monoJson.archive.file_count -ge 2) "archive stores the snapshot files for scoped indexing"
$monoJobs = $null
for ($i = 0; $i -lt 60; $i++) {
  $monoJobs = Get-R "/repositories/$monoID/jobs" $token
  if ($monoJobs.jobs.Count -gt 0 -and $monoJobs.jobs[0].status -in @("completed", "failed")) { break }
  Start-Sleep -Milliseconds 500
}
Expect ($monoJobs.jobs[0].status -eq "completed") "scoped archive index completed"
$monoTree = Get-R "/repositories/$monoID/tree?branch=archive" $token
Write-Host "   scoped tree files=$($monoTree.count) processed=$($monoJobs.jobs[0].files_processed)"
Expect ($monoTree.count -eq 2) "only files under the path scope are indexed"
$monoFile = Get-R "/repositories/$monoID/file?path=src/main.ts&branch=archive" $token
Expect ($monoFile.file.path -eq "src/main.ts") "indexed paths are stored relative to the path scope"
$outsideStatus = Invoke-ApiExpectError -Method Get -Path "/repositories/$monoID/file?path=packages/web/src/main.ts&branch=archive" -Body $null -Token $token
Expect ($outsideStatus -eq 404) "prefixed archive paths are not indexed under the scoped repository"

$monoLic = Get-R "/repositories/$monoID/licenses?branch=archive" $token
Write-Host "   licences: deps=$($monoLic.dependency_count) unknown=$($monoLic.unknown_license) manifests=$($monoLic.manifest_files -join ',')"
Expect ($monoLic.dependency_count -eq 3) "licence inventory parses the scoped lockfile"
Expect ($monoLic.unknown_license -eq 1) "missing licence declaration is reported as UNKNOWN"
$mitEntry = $monoLic.licenses | Where-Object { $_.license -eq "MIT" }
$gplEntry = $monoLic.licenses | Where-Object { $_.license -eq "GPL-3.0-only" }
$unknownEntry = $monoLic.licenses | Where-Object { $_.license -eq "UNKNOWN" }
Expect ($mitEntry.count -eq 1 -and $gplEntry.count -eq 1 -and $unknownEntry.count -eq 1) "licence counts reflect only manifest declarations"
Expect ($monoLic.manifest_files -contains "package-lock.json") "manifest file is listed in the inventory"
Expect ($monoLic.manifest_reports.Count -ge 1) "licence inventory includes per-manifest parser diagnostics"
$pkgReport = $monoLic.manifest_reports | Where-Object { $_.path -eq "package-lock.json" }
Expect ($pkgReport.status -eq "parsed" -and $pkgReport.dependencies -eq 3) "manifest report records parsed dependency counts"

$sbomRaw = Get-Raw "/repositories/$monoID/sbom?format=json&branch=archive" $token
$sbom = $sbomRaw | ConvertFrom-Json
Write-Host "   sbom json: format=$($sbom.bomFormat) spec=$($sbom.specVersion) components=$($sbom.components.Count)"
Expect ($sbom.bomFormat -eq "CycloneDX" -and $sbom.specVersion -eq "1.5") "SBOM JSON is CycloneDX 1.5"
Expect ($sbom.components.Count -eq 3) "SBOM JSON lists every parsed dependency"
$sbomPropertyNames = @($sbom.properties | ForEach-Object { $_.name })
Expect ($sbomPropertyNames -contains "leknowde:manifest_reports") "SBOM carries manifest parser diagnostics as properties"
$sbomXml = Get-Raw "/repositories/$monoID/sbom?format=xml&branch=archive" $token
Expect ($sbomXml -like '*<specVersion>1.5</specVersion>*') "SBOM XML declares CycloneDX 1.5"
Expect ($sbomXml -like "*<bom*") "SBOM XML contains a bom element"
$demoSbomStatus = Invoke-ApiExpectError -Method Get -Path "/repositories/$($repo.id)/sbom?format=json" -Body $null -Token $token
Expect ($demoSbomStatus -eq 404) "SBOM returns 404 when no supported manifest is indexed"

$monoRiskRaw = Get-Raw "/repositories/$monoID/risk?branch=archive" $token
$monoRisk = $monoRiskRaw | ConvertFrom-Json
Write-Host "   risk: method=$($monoRisk.method) findings=$($monoRisk.counts.total) files=$($monoRisk.files_scanned)"
Expect ($monoRisk.method -eq "pattern-based scan + imported-advisory match") "risk report is labelled pattern-based"
Expect ($monoRisk.notice -like "Pattern-based scan*") "risk report states it is not full SAST"
Expect ($monoRisk.findings.Count -gt 0) "risk scan reports at least one finding"
$dangerous = @($monoRisk.findings | Where-Object { $_.kind -eq "risk_dangerous_construct" })
Expect ($dangerous.Count -ge 1) "risk scan detects dangerous constructs deterministically"
Expect ($monoRiskRaw -notlike "*$fakeCredential*") "secret literals are redacted from risk findings"
Expect ($monoRisk.limitations.Count -gt 0) "risk report states its limitations"
$monoHealth = Get-R "/repositories/$monoID/health?branch=archive" $token
$healthRiskKinds = @($monoHealth.findings | Where-Object { $_.kind -in @("risk_secret", "risk_dangerous_construct", "vulnerable_dependency") })
Expect ($healthRiskKinds.Count -gt 0) "health report integrates deterministic risk findings"

$advisoriesImport = Post "/workspaces/$($ws.id)/advisories/import" @{ advisories = @(@{ advisory_id = "SMOKE-ADV-1"; ecosystem = "npm"; package_name = "left-pad"; summary = "Smoke test advisory record"; severity = "high"; affected_versions = "<1.4.0"; fixed_version = "1.4.0" }) } $token
Write-Host "   advisories imported=$($advisoriesImport.imported)"
Expect ($advisoriesImport.imported -eq 1) "operator advisory import stores the record"
$advisoryList = Get-R "/workspaces/$($ws.id)/advisories" $token
Expect ($advisoryList.count -ge 1) "advisory list returns imported records"
$importedAdv = $advisoryList.advisories | Where-Object { $_.advisory_id -eq "SMOKE-ADV-1" }
Expect ($null -ne $importedAdv -and [bool]$importedAdv.imported_at) "imported advisory keeps its import timestamp"
$advisoryExport = Get-Raw "/workspaces/$($ws.id)/advisories/export" $token
Expect ($advisoryExport -like "*SMOKE-ADV-1*") "advisory export includes the imported record"
$monoRisk2 = Get-R "/repositories/$monoID/risk?branch=archive" $token
$advMatches = @($monoRisk2.findings | Where-Object { $_.kind -eq "vulnerable_dependency" })
Write-Host "   advisory matches=$($monoRisk2.advisory_matches) vulnerable_dependency_findings=$($advMatches.Count)"
Expect ($monoRisk2.advisory_matches -ge 1) "imported advisories are matched against parsed lockfiles"
Expect ($advMatches.Count -ge 1) "matched advisory becomes a finding with provenance"
Expect ($advMatches[0].description -like "*not a live registry query*") "advisory finding states it is not a live registry query"

$riskSarifRaw = Get-Raw "/repositories/$monoID/risk/export?format=sarif&branch=archive" $token
$riskSarif = $riskSarifRaw | ConvertFrom-Json
Expect ($riskSarif.version -eq "2.1.0") "risk SARIF export is SARIF 2.1.0"
Expect ($riskSarif.runs[0].properties.not_full_sast -eq $true) "risk SARIF export is labelled not full SAST"
Expect ($riskSarif.runs[0].properties.method -eq "pattern-based scan + imported-advisory match") "risk SARIF export keeps the pattern-based method label"
Expect ($riskSarif.runs[0].results.Count -gt 0) "risk SARIF export carries findings"
Expect ($riskSarifRaw -notlike "*$fakeCredential*") "risk SARIF export never contains the secret literal"
$riskCIRaw = Get-Raw "/repositories/$monoID/risk/export?format=json&branch=archive" $token
$riskCI = $riskCIRaw | ConvertFrom-Json
Expect ($riskCI.schema -eq "leknowde.risk-export.v1" -and $riskCI.not_full_sast -eq $true) "risk CI JSON export is labelled and schema-versioned"
Expect ($riskCI.findings.Count -gt 0) "risk CI JSON export carries findings"
Expect ($riskCIRaw -notlike "*$fakeCredential*") "risk CI JSON export redacts secrets"

$policy = Post "/repositories/$monoID/policies" @{ name = "Smoke licence policy"; description = "Licence allow/deny smoke test"; config = @{ fail_on = "none"; min_health = 0; max_cycles = -1; max_findings = @{}; max_module_fanout = 0; forbidden_dependencies = @(); require_doc_current = $false; min_bus_factor = 0; ignore_paths = @(); license_allow = @("MIT"); license_deny = @("GPL-*") } } $token
$runResp = Post "/repositories/$monoID/policies/$($policy.policy.id)/run?branch=archive" @{} $token
$violations = @($runResp.run.result.violations)
$denied = @($violations | Where-Object { $_.code -eq "license_denied" })
$notAllowed = @($violations | Where-Object { $_.code -eq "license_not_allowed" })
Write-Host "   licence policy violations: denied=$($denied.Count) not_allowed=$($notAllowed.Count)"
Expect ($denied.Count -eq 1) "licence deny pattern produces license_denied"
Expect ($notAllowed.Count -eq 1) "licence allow list flags UNKNOWN as license_not_allowed"
$badPolicyStatus = Invoke-ApiExpectError -Method Post -Path "/repositories/$monoID/policies" -Body @{ name = "Bad licence patterns"; config = @{ license_deny = @(("A" * 101)) } } -Token $token
Expect ($badPolicyStatus -eq 400) "overlong licence pattern is rejected"

$runSarifRaw = Get-Raw "/repositories/$monoID/policies/$($policy.policy.id)/runs/$($runResp.run.id)/export?format=sarif" $token
$runSarif = $runSarifRaw | ConvertFrom-Json
Expect ($runSarif.version -eq "2.1.0") "stored policy run exports as SARIF 2.1.0"
Expect ($runSarif.runs[0].properties.passed -eq $false) "guardrail SARIF export reports the stored verdict"
Expect ($runSarif.runs[0].results.Count -eq $violations.Count) "guardrail SARIF results match stored violations"
$runCIRaw = Get-Raw "/repositories/$monoID/policies/$($policy.policy.id)/runs/$($runResp.run.id)/export?format=json" $token
$runCI = $runCIRaw | ConvertFrom-Json
Expect ($runCI.schema -eq "leknowde.guardrail-run.v1" -and $runCI.source -eq "stored-policy-run") "stored policy run exports CI JSON with provenance"
Expect ($runCI.policy_id -eq $policy.policy.id -and $runCI.run_id -eq $runResp.run.id) "guardrail CI JSON names policy and run"
$adhocCI = Post "/repositories/$monoID/check?format=json&branch=archive" @{ config = @{ fail_on = "none"; license_allow = @("MIT"); license_deny = @("GPL-*") } } $token
Expect ($adhocCI.schema -eq "leknowde.guardrail-run.v1" -and $adhocCI.source -eq "ad-hoc-check") "ad-hoc check exports CI JSON"
Expect ($adhocCI.verdict -ne "") "ad-hoc check export carries a verdict"

$advHistory = Get-R "/workspaces/$($ws.id)/advisories/history" $token
Expect ($advHistory.count -ge 1 -and $advHistory.history[0].action -eq "import") "advisory history records the import operation"
$advFormat = Get-R "/workspaces/$($ws.id)/advisories/format" $token
Expect ($advFormat.max_records -eq 500 -and ($advFormat.required_fields -contains "affected_versions")) "advisory format endpoint documents accepted records"
$advReplaced = Put "/workspaces/$($ws.id)/advisories" @{ advisories = @(@{ advisory_id = "SMOKE-ADV-2"; ecosystem = "npm"; package_name = "left-pad"; affected_versions = "=1.3.0"; severity = "medium" }) } $token
Expect ($advReplaced.replaced -eq 1) "advisory replace swaps the full imported set"
$advAfterReplace = Get-R "/workspaces/$($ws.id)/advisories" $token
Expect ($advAfterReplace.count -eq 1 -and $advAfterReplace.advisories[0].advisory_id -eq "SMOKE-ADV-2") "replace stores only the supplied set"
$advDeleted = Delete-R "/workspaces/$($ws.id)/advisories/SMOKE-ADV-2" $token
Expect ($advDeleted.advisory_id -eq "SMOKE-ADV-2") "advisory delete removes one record by advisory id"
$advAfterDelete = Get-R "/workspaces/$($ws.id)/advisories" $token
Expect ($advAfterDelete.count -eq 0) "deleted advisory is no longer listed"
$advCleared = Put "/workspaces/$($ws.id)/advisories" @{ advisories = @() } $token
Expect ($advCleared.replaced -eq 0) "advisory replace with an empty array clears the set"
$advHistory2 = Get-R "/workspaces/$($ws.id)/advisories/history" $token
$advActions = @($advHistory2.history | ForEach-Object { $_.action })
Expect (($advActions -contains "replace") -and ($advActions -contains "delete")) "advisory history records replace and delete operations"

$badMoveStatus = Invoke-ApiExpectError -Method Post -Path "/repositories/$monoID/scope" -Body @{ path_scope = "../escape" } -Token $token
Expect ($badMoveStatus -eq 400) "scope update rejects traversal with 400"
$move = Post "/repositories/$monoID/scope" @{ path_scope = "packages/api" } $token
Write-Host "   rescope: scope=$($move.repository.path_scope) job=$($move.job.status)"
Expect ($move.repository.path_scope -eq "packages/api") "scope update stores the new prefix"
Expect ($move.repository.status -eq "pending") "scope update queues a fresh index"
$moveJob = $null
for ($i = 0; $i -lt 60; $i++) {
  $moveJob = Get-R "/jobs/$($move.job.id)" $token
  if ($moveJob.status -in @("completed", "failed")) { break }
  Start-Sleep -Milliseconds 500
}
Expect ($moveJob.status -eq "completed") "re-scoped index completed"
$movedTree = Get-R "/repositories/$monoID/tree?branch=archive" $token
Expect ($movedTree.count -eq 1) "re-scoped repository indexes only files under the new prefix"
$movedFile = Get-R "/repositories/$monoID/file?path=src/index.ts&branch=archive" $token
Expect ($movedFile.file.path -eq "src/index.ts") "re-scoped paths are relative to the new prefix"
$staleStatus = Invoke-ApiExpectError -Method Get -Path "/repositories/$monoID/file?path=src/main.ts&branch=archive" -Body $null -Token $token
Expect ($staleStatus -eq 404) "stale paths outside the new scope are pruned"

Delete-R "/repositories/$monoID" $token | Out-Null
Remove-Item -LiteralPath $monoDir -Recurse -Force -ErrorAction SilentlyContinue

Write-Host "26. cleanup"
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
