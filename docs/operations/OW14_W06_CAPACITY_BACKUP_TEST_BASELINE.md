# OW14-W06 — TEST VPS capacity, encrypted backup and restore baseline

**Scope:** P0/plan and read-only operator collection. Next workstream after W05's historical ACK backlog disposition; W05 live acceptance remains open. Tracking: [SOF-53](https://linear.app/eproo/issue/SOF-53). No Production modification or OpenWA profile deletion/relink.

## 1. Known configuration versus measurements

| Item | Known evidence | Not yet verified |
| --- | --- | --- |
| Host | Owner-reported Hostinger VPS: 4 vCPU, 12 GB RAM, 100 GB storage | RAM pressure, CPU throttling, filesystem used/free, swap, IOPS, provider backups |
| WACRM | CloudPanel reverse proxy to TEST Docker app, `127.0.0.1:3100:3000`, `restart: unless-stopped`, 45-second graceful stop, `local` logs 10 MB × 5 | App resident RSS/peak, restart times, session connection concurrency, CDN/TLS baseline |
| Scheduler | `deploy/hostinger/compose.test-workers.yaml`: separate node:20-alpine TEST scheduler, 192 MiB limit, 30s stop grace, Docker restart | Actual runtime pulse attribution and CPU/memory/timeouts under multi-task load |
| OpenWA | Owner reports separate existing Docker container, connected active WhatsApp session | Exact image digest/version, engine/browser resident memory, session auth volume mounts, durable profile backup, worker/page count, log rotation |
| Database/storage | Supabase TEST with WACRM data and signed webhooks | Vendor managed backup coverage/recovery policy, media bucket versions, encryption/restore proof |

**Do not infer** session capacity or guaranteed RTO/RPO from the VPS plan alone. No more sessions should be admitted based solely on 12 GB RAM.

## 2. Safe measurements for the operator (no secrets)

From VPS SSH (read-only; keep full output private if names are sensitive):

```bash
free -h
df -h
uptime
docker stats --no-stream
docker system df
docker ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
```

Do not paste complete `docker inspect` or `docker compose config` outputs in public support channels because environment variables and auth mounts may appear. To discover OpenWA persistent storage safely, review container mount **names/types/destinations only** with a local filtered inspection and keep host source paths private. Record measurements at idle, one-task send, concurrent permitted task burst and media transfer; use time, peak RSS, CPU %, restart count, disk delta, media temp growth and queue latency. Avoid running a synthetic send outside the approved TEST cohort.

## 3. Backup boundary and ownership

1. Preserve the existing running OpenWA gateway and **its persistent linked-device session profiles**. Never use `docker compose down -v`, destructive `docker volume prune`, manual deletion of WhatsApp profile, or a second gateway process against the same session volume.
2. Identify container image digest, engine version, browser/profile compatibility and volume paths before any backup/upgrade. Plan a consistent snapshot with the gateway safely quiesced, short tested maintenance window, encrypted offline/off-VPS copy, retention policy and access controls. If no consistent snapshot is possible, document a session re-QR recovery route rather than falsely promising transparent restore.
3. Treat Supabase Database, Auth, Storage, WACRM configuration/secrets and OpenWA encrypted state as **different recovery domains**. Provider-managed backups do not necessarily include custom host volumes or all object storage. Never print tokens, encrypted key material or profiles in logs/Linear/GitHub.
4. Propose RTO/RPO **targets only after operator approval**; record measured backup, offline restore, session reconnect and data integrity in a completely isolated TEST environment. Restore must never connect two engine instances to the same WhatsApp number simultaneously.
5. Keep Meta Cloud API as default; no automatic provider failover or blind replay of pending WhatsApp sends after a crash. Require reconciliation and tenant isolation checks after restore.

## 4. Acceptance and gating

- Evidence pack: timestamped 3-point host metrics (idle, 1 allowed task, permitted burst), deployment/image digests (hashes only), disk/volume inventory, per-session browser RSS, concurrency budget and headroom proposal.
- Backup manifest: what was backed up, encryption method, object retention, secure owner/backup owner, key custody, consistency point, off-VPS copy, restore compatibility.
- Restore drill: isolated TEST target, profile compatibility, DB integrity, WACRM login, scheduler health, OpenWA session readiness or documented QR, signed webhook idempotency, no blind resend. Record actual RTO and RPO.
- **Not yet completed:** real VPS metrics, encrypted backups, restore drill, measured RTO/RPO or production GO decision. Keep SOF-53 In Progress and OW-14 production NO-GO pending verification.

## 5. Repeatable host capacity snapshots

New read-only Node 20+ script: scripts/hostinger-capacity-baseline.mjs. From the VPS WACRM directory run:

    node scripts/hostinger-capacity-baseline.mjs

The output contains aggregate container CPU/memory grouped as WACRM / OpenWA / scheduler / other, CPU/RAM/root disk metrics and *counts* of OpenWA persistent mounts, plus an image hash prefix. It deliberately never outputs secret environment variables, volume source paths, WhatsApp profiles, phone numbers, container names or credentials; it does not start/stop containers, send messages, create backups or edit data.

Run a baseline at idle first; only schedule a one-task snapshot and bounded multi-target/media load during a separately approved TEST send window. A single point-in-time reading is **not** peak resource headroom, session capacity, backup validation or measured RTO/RPO. An unrecognized gateway name is counted as OTHER, so validate classification locally. If Docker access fails the script reports unavailable, never 'all healthy'.

Tests: node --test scripts/hostinger-capacity-baseline.test.mjs. These check read-only command allowlist, Docker unit handling and no output of secrets, container identities, or mount paths.

## 6. Actual VPS read-only snapshot and pause decision — 2026-11-20

The owner ran \`node scripts/hostinger-capacity-baseline.mjs\` on the TEST VPS and supplied the read-only JSON output. Measurement timestamp: **2026-11-20T01:05:14.301Z**. This supersedes the older owner-reported 12 GB RAM / 100 GB disk plan estimate, but does not establish peak capacity.

| Metric | Observed |
| --- | ---: |
| Logical CPUs | 4 |
| RAM total / available | 15,992 / 10,943 MiB |
| Load 1m | 0.74 |
| Root filesystem total / available | 192.7 / 163 GiB |
| WACRM role | 1 container; 12.49% CPU; 67.9 MiB |
| Scheduler role | 1 container; 0.23% CPU; 11.7 MiB |
| OpenWA-classified role | 2 containers; 4.53% CPU; 1,247.2 MiB |
| OTHER role | 1 container; 0.18% CPU; 435.7 MiB |
| OpenWA aggregate persistent mount count | 2, inspection complete |
| OpenWA image hash prefixes | sha256:86ab1d9f8526; sha256:1f5038b54f06 |

The role classifier is name/image-heuristic based; the 2 OpenWA containers are not guaranteed to represent 2 independently recoverable sessions, nor do 2 mounts prove durable/consistent session backups. No private host mount paths, credentials, QR, container names or message identifiers were provided.

**Owner decision:** pause VPS experimentation and continue WACRM engineering + non-live tests on local Windows until the system is sufficiently prepared. **No remote service was stopped, updated, backed up or restored during this documentation work.** OpenWA live session preservation and single-worker ownership remain mandatory when future testing resumes.

**Complete return-to-VPS operations guide:** [HOSTINGER_TEST_VPS_OPERATIONS_AND_RELEASE_RUNBOOK.md](../deploy/HOSTINGER_TEST_VPS_OPERATIONS_AND_RELEASE_RUNBOOK.md). It covers current topology, source/Compose/worker file contract, Windows local workflow, read-only SSH re-entry, reviewed Git fetch, image backup/tag, app build/recreate, TEST worker pause/resume, conditional app-only rollback, OpenWA isolation, secret ownership, gaps and release checklist.

**Evidence level:** real one-time host snapshot received and documented; backup consistency, off-VPS encrypted copies, isolated restore, measured RTO/RPO, peak session density and production readiness all remain **PENDING**. Keep SOF-53 **In Progress**.

## 7. Owner pause decision after capacity baseline — 2026-11-20

**W06 P1 paused / deferred** by owner while preparing the more comprehensive backup/DR design. The single observed Hostinger TEST snapshot in section 6 is preserved as evidence; encrypted off-VPS backups, session persistence proof, isolated restore, peak-load tests and measured RTO/RPO are still pending. No W06 Definition of Done closure or Production readiness is claimed.

Local Windows development and preparation shift to **OW14-W07 / SOF-54** using [14_OW14_W07_PROVIDER_CHOICE_CONSENT_AND_SUPPORT_IMPLEMENTATION_PLAN.md](../../plans/WhatsApp%20Multi-Provider%20OpenWA%20Integration/14_OW14_W07_PROVIDER_CHOICE_CONSENT_AND_SUPPORT_IMPLEMENTATION_PLAN.md). W06 returns before W09 production GO; VPS remote changes remain paused until separately authorized. Preserve any existing OpenWA session volumes and operator audit data; never claim the VPS scheduler stopped without direct SSH verification.

## 2026-12-13 — SOF-114 disposable database recovery drill
[Restore drill](../../plans/sof-114/RESTORE_DRILL.md) adds a synthetic PostgreSQL custom dump/restore and control-plane regression in CI; new exact-head verification pending. This is not a real VPS/Supabase backup, independent cluster restore, session recovery, encrypted offsite copy or measured operational RTO/RPO. W06 remains paused pending operator approval and real evidence.

## 2026-12-13 — synthetic restore CI acceptance
Exact a128f36 all three CI SUCCESS (49144763146/49144763204/49144763140). Integrated job 151177716062 confirms custom dump/restore, ownership/ACL parity, held Run replay denial, restored A/B/D, source unchanged and clean reset; independent A/B/D and full integrated regression PASS. [Evidence and next gate](../../plans/sof-114/RESTORE_DRILL.md). Synthetic-only evidence artifact 16689091930, SHA256 6a1aaf221f9de87bfeaf90e80db70a54f462cbd947efc22732cf701dbb17b9aa, expires 2026-12-20 18:10:47 UTC. Pinned TEST read-only at 18:16 UTC ledger185/tail255, flags paused, zero leases, one held Run, A/C absent, gate false. Actual hosted backup/recovery and runtime-owner isolation, compatible app, held disposition and independent W07/C/retention approvals remain required. No deployment, no active migrations, no hosted write or merge.
