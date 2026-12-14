#!/usr/bin/env bash
# Validate the mixed-version review replay without relabeling applied SQL.
set -euo pipefail
cd "$(dirname "$0")/../.."

baseline=supabase/ci/migration-replay-baseline.sha256
reference=plans/sof-104/hosted-ledger-reference/SHA256SUMS
test -s "$baseline"
test -s "$reference"
sha256sum --check --strict --quiet "$baseline"
sha256sum --check --strict --quiet "$reference"

declare -A pinned=() reference_versions=() active_versions=()
while read -r _ path; do
  pinned["$path"]=1
done < "$baseline"
while read -r _ path; do
  name="${path##*/}"
  reference_versions["${name%%_*}"]=1
done < "$reference"

shopt -s nullglob
bad=0
for file in supabase/migrations/*.sql; do
  base="${file##*/}"
  version="${base%%_*}"
  if [[ -n "${active_versions[$version]+yes}" ]]; then
    echo "::error file=$file::Duplicate active migration version $version."
    bad=1
  fi
  active_versions["$version"]=1
  if [[ -n "${reference_versions[$version]+yes}" ]]; then
    echo "::error file=$file::Hosted ledger reference $version must stay outside active replay."
    bad=1
  elif [[ -n "${pinned[$file]+yes}" ]]; then
    continue
  elif [[ ! "$base" =~ ^[0-9]{14}_[a-z0-9_]+\.sql$ ]]; then
    echo "::error file=$file::New migrations must use a 14-digit timestamp and a lowercase slug."
    bad=1
  fi
done
exit "$bad"
