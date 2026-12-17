#!/usr/bin/env bash
# Create the GitHub project "Winter Driving MVP" with Phase and Size fields, add the MVP issues
# listed in scripts/mvp-issues.json and set their Phase and Size (docs/workflow.md, section 3).
#
# Run once, by the owner, from the repository root:
#   gh auth refresh -s project        # the gh token needs the "project" scope
#   scripts/create-github-project.sh
#
# Needs gh 2.40 or later and jq. Safe to re-run: it reuses the project and fields if they exist,
# and adding an issue that is already in the project is a no-op.
set -euo pipefail

OWNER="tartieret"
REPO="tartieret/winter-driving"
TITLE="Winter Driving MVP"
MANIFEST="$(dirname "$0")/mvp-issues.json"
PHASES="Setup,Physics,Client,Drills,Coaching,Validation,Ship,Later"
SIZES="S,M,L"

command -v jq >/dev/null || { echo "jq is required" >&2; exit 1; }

number=$(gh project list --owner "$OWNER" --format json --limit 100 \
  | jq -r --arg t "$TITLE" '.projects[] | select(.title == $t) | .number' | head -n1)
if [[ -z "$number" ]]; then
  number=$(gh project create --owner "$OWNER" --title "$TITLE" --format json | jq -r '.number')
  echo "Created project #$number"
else
  echo "Using existing project #$number"
fi
gh project link "$number" --owner "$OWNER" --repo "$REPO" >/dev/null 2>&1 || true

project_id=$(gh project view "$number" --owner "$OWNER" --format json | jq -r '.id')

fields() { gh project field-list "$number" --owner "$OWNER" --format json --limit 100; }
ensure_field() {
  local name="$1" options="$2"
  if ! fields | jq -e --arg n "$name" '.fields[] | select(.name == $n)' >/dev/null; then
    gh project field-create "$number" --owner "$OWNER" --name "$name" \
      --data-type SINGLE_SELECT --single-select-options "$options" >/dev/null
    echo "Created field $name"
  fi
}
ensure_field Phase "$PHASES"
ensure_field Size "$SIZES"

all_fields=$(fields)
field_id() { jq -r --arg n "$1" '.fields[] | select(.name == $n) | .id' <<<"$all_fields"; }
option_id() {
  jq -r --arg n "$1" --arg o "$2" \
    '.fields[] | select(.name == $n) | .options[] | select(.name == $o) | .id' <<<"$all_fields"
}
phase_field=$(field_id Phase)
size_field=$(field_id Size)

jq -c '.[]' "$MANIFEST" | while read -r issue; do
  n=$(jq -r '.number' <<<"$issue")
  phase=$(jq -r '.phase' <<<"$issue")
  size=$(jq -r '.size' <<<"$issue")
  item=$(gh project item-add "$number" --owner "$OWNER" \
    --url "https://github.com/$REPO/issues/$n" --format json | jq -r '.id')
  gh project item-edit --project-id "$project_id" --id "$item" \
    --field-id "$phase_field" --single-select-option-id "$(option_id Phase "$phase")" >/dev/null
  gh project item-edit --project-id "$project_id" --id "$item" \
    --field-id "$size_field" --single-select-option-id "$(option_id Size "$size")" >/dev/null
  echo "#$n  $phase  $size"
done

echo "Done: https://github.com/users/$OWNER/projects/$number"
echo "Set the Status of the Setup issues to Todo in the project view; the lead moves items after that."
