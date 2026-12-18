#!/usr/bin/env bash
# Read-only: run from the actual WACRM checkout before expanding the ACL changes.
set -eu
git rev-parse --show-toplevel
git branch --show-current
git rev-parse HEAD
git status --short
printf '\n--- All tracked references (classify read/write/RPC/fixture/role) ---\n'
git grep -n -I -E 'ai_runtime_policies|ai_agent_tasks|ai_agent_runs|ai_agent_task_targets|ai_outreach_contact_controls|set_agent_task_worker_enabled|set_ai_agent_task_test_cutover_mode' -- src scripts supabase .github || [ "$?" -eq 1 ]
printf '\n--- Explicit writer APIs / raw SQL / dynamic clients ---\n'
git grep -n -I -E 'create_ai_agent_task|create_agent_execution|create_agent_run|pause_agent_task|resume_agent_task|admin_close_agent_task|claim_agent_run|claim_next_agent_task|set_agent_task_worker_enabled|set_ai_agent_task_test_cutover_mode' -- src scripts supabase .github || [ "$?" -eq 1 ]
