#!/usr/bin/env bash
# Report the worktrees of the tracked repositories, the sessions working in
# them, and the checkouts Gortex still has on record. Read-only except
# `clean` (git worktree prune).
#
#   status  full report (default)
#   check   same report; exit 1 when a worktree is missing on disk or left behind idle
#   clean   git worktree prune for this repository
#
# Works from any checkout of a tracked repository. Gortex data is optional:
# without a running daemon the git part is still reported.
set -uo pipefail

root=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "agent-workspace: not inside a git repository" >&2
  exit 2
}

usage() {
  cat >&2 <<'EOF'
usage: agent-workspace.sh [status|check|clean]

  status   report worktrees, processes and Gortex checkouts (default)
  check    same report; exit 1 when a worktree is missing or left behind idle
  clean    git worktree prune for this repository
EOF
}

sessions_in() {
  local dir=$1 n=0 p t
  for p in /proc/[0-9]*/cwd; do
    t=$(readlink "$p" 2>/dev/null) || continue
    case "$t" in "$dir"|"$dir"/*) n=$((n+1)) ;; esac
  done
  printf '%s' "$n"
}

git_worktrees() {
  git -C "$root" worktree list --porcelain | awk '
    /^worktree / { path = substr($0, 10); branch = "detached" }
    /^branch /   { branch = substr($0, 8); sub(/^refs\/heads\//, "", branch) }
    /^$/         { if (path != "") print path "\t" branch; path = "" }
    END          { if (path != "") print path "\t" branch }'
}

tracked_repos() {
  command -v gortex >/dev/null 2>&1 || return 0
  if command -v jq >/dev/null 2>&1; then
    gortex repos --json 2>/dev/null | jq -r '.[].path' 2>/dev/null
  else
    gortex repos 2>/dev/null | awk -F'│' '/^│/ && NF > 5 { gsub(/^ +| +$/, "", $(NF-1)); if ($(NF-1) ~ /^\//) print $(NF-1) }'
  fi
}

gortex_checkouts() {
  local repo out
  command -v gortex >/dev/null 2>&1 || return 0
  tracked_repos | while read -r repo; do
    [ -n "$repo" ] || continue
    if command -v jq >/dev/null 2>&1; then
      out=$(gortex repos families --index "$repo" --format json 2>/dev/null) || continue
      printf '%s' "$out" | jq -r --arg repo "$repo" '.families[].checkouts[] | [.admin_name, .effective_mode, .root_path, $repo] | @tsv' 2>/dev/null
    else
      gortex repos families --index "$repo" 2>/dev/null | awk -v repo="$repo" '/^  checkout / { split($3, m, "/"); print $2 "\t" m[1] "\t" $4 "\t" repo }'
    fi
  done
}

status() {
  local missing=0 path branch n name mode gpath repo seen=""
  local -a gortex_rows=()
  mapfile -t gortex_rows < <(gortex_checkouts)

  echo "repo: $root"
  echo "worktrees:"
  while IFS=$'\t' read -r path branch; do
    if [ ! -d "$path" ]; then
      printf '  [MISSING ON DISK] %s  (%s)\n' "$path" "$branch"
      missing=1
      continue
    fi
    n=$(sessions_in "$path")
    if [ "$n" -gt 0 ]; then
      printf '  [procs %s] %s  (%s)\n' "$n" "$path" "$branch"
    else
      printf '  [idle]     %s  (%s)\n' "$path" "$branch"
    fi
    seen="$seen$path"$'\n'
  done < <(git_worktrees)

  if [ "${#gortex_rows[@]}" -gt 0 ]; then
    echo "gortex checkouts:"
    for row in "${gortex_rows[@]}"; do
      IFS=$'\t' read -r name mode gpath repo <<< "$row"
      [ -n "$gpath" ] || continue
      if [ -e "$gpath" ]; then
        printf '  ok      %s  (%s, %s)\n' "$gpath" "$name" "$mode"
      else
        printf '  ORPHAN  %s  (%s, not on disk)\n' "$gpath" "$name"
      fi
    done
  else
    echo "gortex: no catalog answer (daemon busy or not running)"
  fi
  return "$missing"
}

case "${1:-status}" in
  status)
    status
    ;;
  check)
    idle=""
    first=1
    while IFS=$'\t' read -r p b; do
      if [ "$first" -eq 1 ]; then first=0; continue; fi
      [ -d "$p" ] || continue
      [ "$(sessions_in "$p")" -eq 0 ] && idle="$idle  $p  ($b)"$'\n'
    done < <(git_worktrees)
    if status && [ -z "$idle" ]; then
      echo "check: ok"
    else
      if [ -n "$idle" ]; then
        echo "check: worktrees without a session in them - remove them:" >&2
        printf '%s' "$idle" >&2
      fi
      echo "check: not clean (see above); $0 clean removes missing worktree records" >&2
      exit 1
    fi
    ;;
  clean)
    git -C "$root" worktree prune
    echo "pruned worktree records of $root"
    ;;
  *)
    usage
    exit 2
    ;;
esac
