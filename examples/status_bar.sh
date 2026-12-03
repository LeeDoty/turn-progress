# Report a progress bar to the turn-progress mod. bash, macOS or Linux or Git Bash.
#
#   source status_bar.sh
#   status_bar "sync photos" running 0 120
#   for f in *.jpg; do upload "$f"; n=$((n+1)); status_bar "sync photos" running "$n" 120 "$f"; done
#   status_bar "sync photos" done "$n" 120 "120 uploaded"
#
# Usage: status_bar NAME STATE DONE TOTAL [DETAIL] [RESET_IN_SECONDS]
#   STATE is running, waiting, done or fail.
# One bar per shell: the start time is taken from the first call.
# Each bar is one JSON file in $CLAUDE_STATUS_DIR (default
# ~/.claude/turn-progress/status), replaced atomically by mv.

_sb_ms() { echo $(( $(date +%s) * 1000 )); }
_sb_json() { local s=${1//\\/\\\\}; s=${s//\"/\\\"}; s=${s//$'\t'/ }; s=${s//$'\n'/ }; printf '"%s"' "$s"; }

status_bar() {
  local name=$1 state=$2 done=${3:-0} total=${4:-0} detail=${5:-} reset_in=${6:-}
  local dir=${CLAUDE_STATUS_DIR:-$HOME/.claude/turn-progress/status}
  [ "$dir" = off ] && return 0
  local now; now=$(_sb_ms)
  : "${_SB_STARTED:=$now}"
  local slug
  slug=$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9._-]+/-/g; s/-{2,}/-/g; s/^[-.]+//; s/[-.]+$//' | cut -c1-80)
  [ -n "$slug" ] || slug=progress
  # under Claude Code, stamp the session: the bar then shows only in that session's box
  local sid=${CLAUDE_CODE_SESSION_ID:-} tag sess=''
  tag=$(printf '%s' "$sid" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9' | cut -c1-8)
  [ -n "$tag" ] && slug="$slug.$tag"
  [ -n "$sid" ] && sess=",\"session\":$(_sb_json "$sid")"
  local reset=null
  [ -n "$reset_in" ] && reset=$(( now + reset_in * 1000 ))
  mkdir -p "$dir" 2>/dev/null || return 0
  local tmp="$dir/.$slug.json.$$.tmp"
  printf '{"name":%s,"state":"%s","done":%s,"total":%s,"detail":%s,"startedAt":%s,"updatedAt":%s,"paceDone":0,"paceAt":%s,"resetAt":%s%s}' \
    "$(_sb_json "$name")" "$state" "$done" "$total" "$(_sb_json "$detail")" \
    "$_SB_STARTED" "$now" "$_SB_STARTED" "$reset" "$sess" > "$tmp" 2>/dev/null \
    && mv -f "$tmp" "$dir/$slug.json" 2>/dev/null || rm -f "$tmp" 2>/dev/null
  return 0
}
