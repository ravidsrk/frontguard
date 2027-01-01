#!/usr/bin/env bash
set -euo pipefail

write_github_output() {
  local key="$1"
  local value="$2"
  local delim
  delim="ghadelim_$(openssl rand -hex 8)"
  {
    printf '%s<<%s\n' "$key" "$delim"
    printf '%s\n' "$value"
    printf '%s\n' "$delim"
  } >> "$GITHUB_OUTPUT"
}

# Ends before the comparison, and says so to the steps that come after. The CLI compares nothing then
# either: it only says it in the comment of an earlier run on the pull request.
refuse() {
  if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
    if FRONTGUARD_REFUSED="$2" frontguard run >/dev/null 2>&1; then :; fi
  fi
  if [ -n "${GITHUB_OUTPUT:-}" ]; then write_github_output status "error"; fi
  echo "$2" >&2
  exit "$1"
}

IN_URL="${IN_URL:-}"
IN_PREVIEW_URL="${IN_PREVIEW_URL:-}"
IN_ROUTES="${IN_ROUTES:-}"
IN_VIEWPORTS="${IN_VIEWPORTS:-}"
IN_BROWSERS="${IN_BROWSERS:-}"
# Not every space: `375 1440` would become one very wide screen.
without_list_spaces() { sed -E 's/ *, */,/g; s/^ +//; s/ +$//' <<< "$1"; }
IN_VIEWPORTS="$(without_list_spaces "$IN_VIEWPORTS")"
IN_BROWSERS="$(without_list_spaces "$IN_BROWSERS")"
IN_THRESHOLD="${IN_THRESHOLD:-}"
IN_CONFIG="${IN_CONFIG:-}"
IN_UPDATE_BASELINES="${IN_UPDATE_BASELINES:-}"

if [ -n "$IN_VIEWPORTS" ] && ! echo "$IN_VIEWPORTS" | grep -Eq '^[0-9]+(,[0-9]+)*$'; then
  refuse 1 "Invalid viewports input: $IN_VIEWPORTS"
fi
if [ -n "$IN_BROWSERS" ] && ! echo "$IN_BROWSERS" | grep -Eq '^(chromium|firefox|webkit)(,(chromium|firefox|webkit))*$'; then
  refuse 1 "Invalid browsers input: $IN_BROWSERS"
fi
if [ -n "$IN_THRESHOLD" ] && ! echo "$IN_THRESHOLD" | grep -Eq '^([0-9]+\.?[0-9]*|\.[0-9]+)$'; then
  refuse 1 "Invalid threshold input: $IN_THRESHOLD"
fi

# pull_request and pull_request_target do not write baselines unless
# allow-baseline-writes is the string "true". That override is a human
# opt-in, not an agent default. merge_group never writes, even when the
# override is set. push and workflow_dispatch may write when
# update-baselines is true. --confirm-baselines is passed only then.
BASELINE_EVENT="${IN_EVENT_NAME:-}"
BASELINE_OVERRIDE="${IN_ALLOW_BASELINE_WRITES:-}"
WRITE_BASELINES=0
if [ "${IN_UPDATE_BASELINES:-}" = "true" ]; then
  case "$BASELINE_EVENT" in
    merge_group)
      refuse 2 "Refusing update-baselines on merge_group. Queue runs never write baselines, even if allow-baseline-writes is true. No baselines were written and nothing was pushed."
      ;;
    pull_request|pull_request_target)
      if [ "$BASELINE_OVERRIDE" = "true" ]; then
        WRITE_BASELINES=1
      else
        refuse 2 "Refusing update-baselines on ${BASELINE_EVENT}. Set allow-baseline-writes to the string true to opt in. The override is a human opt-in, not an agent default. No baselines were written and nothing was pushed."
      fi
      ;;
    *)
      WRITE_BASELINES=1
      ;;
  esac
fi

CMD=(frontguard run)
# An address that the hosting service set is that of the app, so stories keep their own.
if [ -n "$IN_URL" ]; then CMD+=(--url "$IN_URL")
elif [ -n "$IN_PREVIEW_URL" ]; then CMD+=(--preview-url "$IN_PREVIEW_URL"); fi
if [ -n "$IN_ROUTES" ]; then CMD+=(--routes "$IN_ROUTES"); fi
if [ -n "$IN_VIEWPORTS" ]; then CMD+=(--viewports "$IN_VIEWPORTS"); fi
if [ -n "$IN_BROWSERS" ]; then CMD+=(--browsers "$IN_BROWSERS"); fi
if [ -n "$IN_THRESHOLD" ]; then CMD+=(--threshold "$IN_THRESHOLD"); fi
if [ -n "$IN_CONFIG" ]; then CMD+=(--config "$IN_CONFIG"); fi
if [ "$WRITE_BASELINES" -eq 1 ]; then
  CMD+=(--update-baselines --confirm-baselines)
  # The comment and the report are written before the push at the end of this script.
  export FRONTGUARD_PUSHES_BASELINES=1
fi
if [ "$BASELINE_EVENT" = "merge_group" ]; then CMD+=(--all-routes); fi
# What the queue compares with. It checks every page, also when the config has onlyChanged.
MERGE_BASE="${IN_MERGE_GROUP_BASE_SHA:-}"
case "$MERGE_BASE" in
  ""|-*|*[[:space:]]*) ;;
  *) export FRONTGUARD_DIFF_BASE="$MERGE_BASE" ;;
esac
CMD+=(--output json)

# Unique files so parallel Action tests do not clobber one shared /tmp path.
RESULT_JSON="/tmp/frontguard-result.json.$$"
cleanup_run_files() {
  rm -f "$RESULT_JSON"
}
trap cleanup_run_files EXIT

# Everything else that it prints goes to the log at once, so a long run shows how far it is.
set +e
"${CMD[@]}" > "$RESULT_JSON"
RUN_EXIT=$?
set -e

RUN_FAILED=0
TOTAL=""
REGRESSIONS=""
NEW_PAGES=""
ERRORS=""
REPORT_PATH=""

if [ ! -s "$RESULT_JSON" ]; then
  RUN_FAILED=1
  printf '{}' > "$RESULT_JSON"
elif ! jq -e '(.summary.total | type) == "number" and (.summary.regressions | type) == "number" and (.summary.newPages | type) == "number" and (.summary.errors | type) == "number" and (.config.outputDir | type) == "string" and (.config.outputDir | length) > 0' "$RESULT_JSON" >/dev/null 2>&1; then
  RUN_FAILED=1
else
  TOTAL=$(jq -r '.summary.total' "$RESULT_JSON")
  REGRESSIONS=$(jq -r '.summary.regressions' "$RESULT_JSON")
  NEW_PAGES=$(jq -r '.summary.newPages' "$RESULT_JSON")
  ERRORS=$(jq -r '.summary.errors' "$RESULT_JSON")
  REPORT_PATH=$(jq -r '.config.outputDir' "$RESULT_JSON")

  WORKSPACE_ROOT=$(node -e 'const fs=require("node:fs"),p=require("node:path");console.log(fs.realpathSync(p.resolve(process.argv[1])))' "${GITHUB_WORKSPACE:-$PWD}")
  if [ -e "$REPORT_PATH" ]; then
    REPORT_ROOT=$(node -e 'const fs=require("node:fs"),p=require("node:path");console.log(fs.realpathSync(p.resolve(process.argv[1])))' "$REPORT_PATH")
  else
    REPORT_ROOT=$(node -e 'const fs=require("node:fs"),p=require("node:path");let cur=p.resolve(process.argv[1]);const tail=[];while(!fs.existsSync(cur)){const parent=p.dirname(cur);if(parent===cur)break;tail.unshift(p.basename(cur));cur=parent;}console.log(p.join(fs.realpathSync(cur),...tail))' "$REPORT_PATH")
  fi
  case "$REPORT_ROOT" in
    "$WORKSPACE_ROOT"|"$WORKSPACE_ROOT"/*) ;;
    *)
      echo "Refusing to upload report directory outside GITHUB_WORKSPACE: $REPORT_PATH" >&2
      RUN_FAILED=1
      ;;
  esac
fi

# GitHub allows 1 MB of outputs per job, counted in UTF-16. A result close to that
# is cut to its summary. The whole one goes into the report, which is uploaded.
if [ "$RUN_FAILED" -eq 0 ] && [ "$(wc -m < "$RESULT_JSON")" -gt 400000 ]; then
  if [ -d "$REPORT_PATH" ]; then cp "$RESULT_JSON" "$REPORT_PATH/report.json"; fi
  write_github_output result "$(jq '{summary, config, truncated: true}' "$RESULT_JSON")"
  echo "The JSON result is too large for a step output, so it holds only the summary. The whole result is report.json in the report." >&2
else
  write_github_output result "$(cat "$RESULT_JSON")"
fi

if [ "$RUN_FAILED" -eq 1 ]; then
  write_github_output status "error"
  write_github_output regressions ""
  if [ "$RUN_EXIT" -eq 0 ] && [ "$WRITE_BASELINES" -eq 1 ]; then
    refuse 2 "Frontguard updated baselines locally but did not publish them. The log of the job says why. Nothing was saved for later runs."
  fi
  echo "Frontguard run failed (exit=$RUN_EXIT) or produced unsafe/non-parseable JSON" >&2
  exit 2
fi

write_github_output regressions "$REGRESSIONS"
if [ -d "$REPORT_PATH" ] && [ -n "$(ls -A "$REPORT_PATH" 2>/dev/null)" ]; then
  write_github_output report-path "$REPORT_PATH"
else
  write_github_output report-path ""
fi

if [ "$RUN_EXIT" -eq 2 ] || [ "$ERRORS" -gt 0 ] || [ "$TOTAL" -eq 0 ]; then
  write_github_output status "error"
  echo "Frontguard comparison could not complete (exit=$RUN_EXIT, errors=$ERRORS, total=$TOTAL)" >&2
  exit 2
fi

if [ "$REGRESSIONS" -gt 0 ] || { [ "$IN_UPDATE_BASELINES" != "true" ] && [ "$NEW_PAGES" -gt 0 ]; }; then
  write_github_output status "fail"
  if [ "$BASELINE_EVENT" = "merge_group" ] && [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    {
      echo "### Frontguard merge queue"
      echo
      echo "Queued comparison has no pull request number, so this result is in the job summary instead of a PR comment."
      echo
      echo "- regressions: ${REGRESSIONS}"
      echo "- new pages: ${NEW_PAGES}"
      echo "- report: ${REPORT_PATH}"
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 1
fi

if [ "$RUN_EXIT" -eq 1 ] && [ "$(jq -r '.perfBudgetFailed // false' "$RESULT_JSON")" = "true" ]; then
  write_github_output status "fail"
  echo "A page is over its performance budget" >&2
  exit 1
fi

if [ "$RUN_EXIT" -ne 0 ]; then
  write_github_output status "error"
  echo "Frontguard exited unexpectedly with code $RUN_EXIT" >&2
  exit 2
fi

if [ "$WRITE_BASELINES" -eq 1 ]; then
  if ! git push origin frontguard-baselines; then
    refuse 2 "Frontguard updated baselines locally but could not publish frontguard-baselines. The log of the job says why. Nothing was saved for later runs."
  fi
fi

write_github_output status "pass"
