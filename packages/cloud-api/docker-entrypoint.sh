#!/usr/bin/env sh
# Frontguard Cloud API — container entrypoint.
#
# Responsibilities:
#   1. Fail closed if required secrets are missing/weak in production.
#   2. Forward container environment variables into /app/.dev.vars (mode 0600)
#      so `wrangler dev --local` exposes them to the Worker `env` binding.
#   3. Apply pending D1 migrations on every start, so that a new image also
#      updates an existing volume — failing closed (non-zero exit) on an error.
#   4. Trigger the scheduled work (monitors, runs that never finished) every
#      15 minutes, because `wrangler dev` does not run cron triggers.
#   5. Hand off to the CMD (`wrangler dev --local ...`).
set -eu

DATA_DIR="${DATA_DIR:-/data}"
PERSIST_DIR="${PERSIST_DIR:-$DATA_DIR/wrangler}"
DEV_VARS_FILE="${DEV_VARS_FILE:-/app/.dev.vars}"

mkdir -p "$PERSIST_DIR"

# Fail closed when production is active (default) and DASHBOARD_SESSION_SECRET
# is unset, too short, or matches a known weak placeholder.
RUNTIME_ENV="${ENVIRONMENT:-production}"
case "$RUNTIME_ENV" in
  production|development) ;;
  *)
    echo "[frontguard-api] ERROR: ENVIRONMENT must be production or development, not '$RUNTIME_ENV'. development takes every API key" >&2
    exit 1
    ;;
esac
SCHEDULE_SECONDS="${SCHEDULE_SECONDS:-900}"
case "$SCHEDULE_SECONDS" in
  *[!0-9]*|0*)
    echo "[frontguard-api] ERROR: SCHEDULE_SECONDS must be a whole number of seconds from 1 on, not '$SCHEDULE_SECONDS'" >&2
    exit 1
    ;;
esac
if [ "$RUNTIME_ENV" = "production" ]; then
  SECRET_LEN=$(printf '%s' "${DASHBOARD_SESSION_SECRET:-}" | wc -c | tr -d ' ')
  if [ -z "${DASHBOARD_SESSION_SECRET:-}" ] \
      || [ "$SECRET_LEN" -lt 32 ] \
      || [ "${DASHBOARD_SESSION_SECRET:-}" = "change-me-in-production" ]; then
    echo "[frontguard-api] ERROR: DASHBOARD_SESSION_SECRET must be set to a random value of at least 32 characters in production" >&2
    exit 1
  fi
fi

# Bridge container environment variables into `.dev.vars` so `wrangler dev --local`
# binds them to Worker `c.env`. Restrict file permissions to owner read/write only.
umask 077
: > "$DEV_VARS_FILE"
write_var() {
  var_name="$1"
  eval "var_val=\${$var_name:-}"
  if [ -n "$var_val" ]; then
    # Reject newlines inside secret values to prevent .dev.vars line injection.
    case "$var_val" in
      *"
"*)
        echo "[frontguard-api] ERROR: environment variable $var_name contains a newline" >&2
        exit 1
        ;;
      # Quotes keep "#" and spaces in the value, and cannot be escaped inside themselves.
      *\'*|*\\)
        echo "[frontguard-api] ERROR: environment variable $var_name contains a single quote or ends with a backslash, which .dev.vars cannot hold" >&2
        exit 1
        ;;
    esac
    printf "%s='%s'\n" "$var_name" "$var_val" >> "$DEV_VARS_FILE"
  fi
}

export ENVIRONMENT="$RUNTIME_ENV"
export PUBLIC_BASE_URL="${PUBLIC_BASE_URL:-http://localhost:8787}"
export API_BASE_URL="${API_BASE_URL:-http://localhost:8787}"

for key in \
  ENVIRONMENT \
  PUBLIC_BASE_URL \
  API_BASE_URL \
  GITHUB_CLIENT_ID \
  GITHUB_CLIENT_SECRET \
  DASHBOARD_SESSION_SECRET \
  GITHUB_APP_URL \
  FRONTGUARD_CALLBACK_SECRET \
  VERCEL_INTEGRATION_SECRET \
  DAYTONA_API_KEY \
  FRONTGUARD_MONITOR_FIXED_BASELINE \
  OPENAI_API_KEY \
  ANTHROPIC_API_KEY \
  FRONTGUARD_OPENAI_KEY \
  FRONTGUARD_ANTHROPIC_KEY \
  RESEND_API_KEY \
  ALERT_FROM_EMAIL \
  STRIPE_SECRET_KEY \
  STRIPE_WEBHOOK_SECRET \
  STRIPE_PRICE_PRO \
  STRIPE_PRICE_BUSINESS \
  BILLING_SUCCESS_URL \
  BILLING_CANCEL_URL \
  OTEL_EXPORTER_OTLP_ENDPOINT \
  OTEL_EXPORTER_OTLP_HEADERS; do
  write_var "$key"
done
chmod 0600 "$DEV_VARS_FILE"

echo "[frontguard-api] applying pending database migrations"
if ! node "${MIGRATE_SCRIPT:-dist/db/migrate-cli.js}" --local --persist-to "$PERSIST_DIR"; then
  echo "[frontguard-api] ERROR: D1 migration failed — refusing to start" >&2
  exit 1
fi

# The same schedule as the cron trigger in wrangler.toml. The path only answers
# requests to localhost, and only when all the work is done. Not with fetch, which gives up after five minutes.
(
  while sleep "$SCHEDULE_SECONDS"; do
    node -e "const failed = (why) => console.error('[frontguard-api] scheduled work failed:', why); require('node:http').get('http://localhost:8787/cdn-cgi/handler/scheduled', (r) => { r.resume(); if (r.statusCode >= 300) failed('HTTP ' + r.statusCode); }).on('error', (err) => failed(err.message || err.code))"
  done
) &

echo "[frontguard-api] starting: $*"
exec "$@"
