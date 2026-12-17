#!/usr/bin/env bash
# Gives a worktree its own ports (docs/workflow.md, section 5): writes a git-ignored .env with the
# first free slot N of 1 to 99, Vite on 5200+N and the Playwright preview on 5300+N.
# The main checkout keeps Vite's default port, 5173, and needs no .env.
set -euo pipefail

root="$(git rev-parse --show-toplevel)"
if [ -f "$root/.env" ]; then
  echo "$root/.env already exists:"
  cat "$root/.env"
  exit 0
fi

# Slots already taken by the other worktrees of this repository
taken=""
while IFS= read -r line; do
  case "$line" in
    worktree\ *)
      dir="${line#worktree }"
      if [ "$dir" != "$root" ] && [ -f "$dir/.env" ]; then
        slot="$(sed -n 's/^WORKTREE_SLOT=//p' "$dir/.env")"
        taken="$taken $slot"
      fi
      ;;
  esac
done < <(git worktree list --porcelain)

port_free() {
  ! (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null
}

for n in $(seq 1 99); do
  case " $taken " in *" $n "*) continue ;; esac
  if port_free $((5200 + n)) && port_free $((5300 + n)); then
    cat > "$root/.env" <<ENV
WORKTREE_SLOT=$n
VITE_PORT=$((5200 + n))
PREVIEW_PORT=$((5300 + n))
ENV
    echo "Wrote $root/.env: slot $n, Vite on $((5200 + n)), preview on $((5300 + n))"
    exit 0
  fi
done

echo "No free slot between 1 and 99" >&2
exit 1
