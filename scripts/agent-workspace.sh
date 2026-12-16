#!/usr/bin/env bash
# Report the worktrees of the tracked repositories, the sessions working in
# them, and the checkouts Gortex still has on record. Read-only except
# `clean` (git worktree prune) and `reset` (deletes the Gortex store).
#
#   status  full report (default)
#   check   same report; exit 1 when a registered worktree is missing on disk
#   clean   git worktree prune for this repository
#   reset   preview deleting the Gortex store and restarting the daemon;
#           runs only with --confirm and only when no other worktree or
#           checkout is in use (GORTEX_STORE and GORTEX_SERVICE override
#           the default store path and systemd unit)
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
usage: agent-workspace.sh [status|check|clean|reset [--confirm]]

  status   report worktrees, processes and Gortex checkouts (default)
  check    same report; exit 1 when a registered worktree is missing on disk
  clean    git worktree prune for this repository
  reset    delete the Gortex store and restart the daemon; needs --confirm
           and no other worktree or checkout in use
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

store_path() { printf '%s' "${GORTEX_STORE:-$HOME/.gortex/store/store.sqlite}"; }

service_name() { printf '%s' "${GORTEX_SERVICE:-com.zzet.gortex.service}"; }

busy_worktrees() {
  local path branch n
  while IFS=$'\t' read -r path branch; do
    [ "$path" = "$root" ] && continue
    [ -d "$path" ] || continue
    n=$(sessions_in "$path")
    [ "$n" -gt 0 ] && printf '  %s  (%s, %s processes)\n' "$path" "$branch" "$n"
  done < <(git_worktrees)
}

active_foreign_checkouts() {
  local name mode gpath repo n
  while IFS=$'\t' read -r name mode gpath repo; do
    [ "$name" = "@main" ] && continue
    [ -e "$gpath" ] || continue
    n=$(sessions_in "$gpath")
    [ "$n" -gt 0 ] && printf '  %s  (%s, %s, %s processes)\n' "$gpath" "$name" "$mode" "$n"
  done < <(gortex_checkouts)
}

reset_store() {
  local confirm=0 store svc busy foreign i=0
  [ "${1:-}" = "--confirm" ] && confirm=1
  store=$(store_path)
  svc=$(service_name)
  busy=$(busy_worktrees)
  foreign=$(active_foreign_checkouts)

  echo "store:   $store"
  [ -e "$store" ] && echo "size:    $(du -h "$store" 2>/dev/null | cut -f1)"
  echo "service: $svc"
  echo "worktrees of $root: $(git_worktrees | wc -l)"

  if [ -n "$busy" ]; then
    echo "refused: other worktrees are in use:" >&2
    printf '%s\n' "$busy" >&2
    return 1
  fi
  if [ -n "$foreign" ]; then
    echo "refused: other checkouts are still active:" >&2
    printf '%s\n' "$foreign" >&2
    return 1
  fi
  if [ "$confirm" -ne 1 ]; then
    echo "plan: stop $svc, delete $store{,-wal,-shm}, start $svc"
    echo "re-run with --confirm to execute"
    return 0
  fi
  command -v systemctl >/dev/null 2>&1 || {
    echo "refused: systemctl not available to restart $svc" >&2
    return 1
  }
  systemctl --user stop "$svc" 2>/dev/null
  rm -f "$store" "$store-wal" "$store-shm" "$store.lock"
  systemctl --user reset-failed "$svc" 2>/dev/null
  systemctl --user start "$svc"
  while [ "$i" -lt 60 ] && [ ! -e "$store" ]; do
    sleep 1
    i=$((i + 1))
  done
  if [ -e "$store" ]; then
    echo "reset done: daemon restarted, store recreated ($(du -h "$store" 2>/dev/null | cut -f1))"
    echo "the reindex runs in the background; verify with: $0 status"
  else
    echo "error: $svc did not recreate the store within 60s" >&2
    return 1
  fi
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
    if status; then
      echo "check: ok"
    else
      echo "check: a registered worktree is missing on disk - run: $0 clean" >&2
      exit 1
    fi
    ;;
  clean)
    git -C "$root" worktree prune
    echo "pruned worktree records of $root"
    ;;
  reset)
    shift
    reset_store "$@"
    ;;
  *)
    usage
    exit 2
    ;;
esac
