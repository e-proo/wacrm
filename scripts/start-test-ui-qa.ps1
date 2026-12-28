# WACRM TEST-only UI QA. No automatic workers; do not modify .env.local.
param([int]$Port=3000)
$ErrorActionPreference='Stop'
if ($Port -lt 1 -or $Port -gt 65535) { throw 'Invalid port' }
if (-not (Test-Path 'package.json') -or -not (Test-Path 'scripts/dev-agent-task-config.mjs')) { throw 'Run from WACRM repo root' }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js not installed' }
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm not installed' }
Write-Host 'Git status (read-only):'
git status --short --branch
if ($LASTEXITCODE -ne 0) { throw 'git status failed' }
git rev-parse HEAD
if (-not (Test-Path 'node_modules/next/dist/bin/next')) { throw 'Install dependencies with npm ci from the reviewed branch before QA' }
$occupied=Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
if ($occupied) { throw "Port $Port is already in use. Stop your existing WACRM instance or choose -Port 3001; do not kill unrelated processes." }
# Process-level overrides only; Next env loader does not override existing process values.
$flags=@('WACRM_DEV_AGENT_TASK_WORKER','WACRM_DEV_BROADCAST_WORKER','WACRM_DEV_OPENWA_DEFERRED_WORKER','WACRM_DEV_OPENWA_INTAKE_WORKER')
$reviewFlags=@('WACRM_TEST_NORMAL_TASK_POLICY','WACRM_TEST_NORMAL_OWNER_REVIEW','WACRM_TEST_RECIPIENT_CONSENT_EDITOR')
$previous=@{}
try {
 foreach($flag in $flags){$previous[$flag]=[Environment]::GetEnvironmentVariable($flag,'Process');[Environment]::SetEnvironmentVariable($flag,'off','Process')}
 foreach($flag in $reviewFlags){$previous[$flag]=[Environment]::GetEnvironmentVariable($flag,'Process');[Environment]::SetEnvironmentVariable($flag,'false','Process')}
 node --input-type=module -e "import nextEnv from '@next/env';import {isTestSupabaseUrl} from './scripts/test-environment.mjs';nextEnv.loadEnvConfig(process.cwd(),true);if(!isTestSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.WACRM_TEST_SUPABASE_URLS)){console.error('Unrecognized TEST target; refusing UI QA');process.exit(1)} console.log('TEST target verified; all development workers explicitly OFF')"
 if($LASTEXITCODE -ne 0){throw 'TEST preflight failed'}
 Write-Host "Open http://localhost:$Port/agents and use responsive developer tools. No automatic dispatch."
 npm run dev:next -- --port $Port
 if($LASTEXITCODE -ne 0){throw 'Next.js exited with an error'}
} finally {
 foreach($flag in ($flags+$reviewFlags)){[Environment]::SetEnvironmentVariable($flag,$previous[$flag],'Process')}
}
