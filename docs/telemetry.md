# Telemetry & Privacy

Usage events are **off by default**, and we do not receive any. There is no default collector: the CLI sends
an event only after you opt in **and** set `FRONTGUARD_TELEMETRY_ENDPOINT` to a collector of your own.

The event holds no project URL, path, screenshot, config, secret or persistent user identifier. As with any HTTP
request, the server that receives it can see the source IP.

## What an event holds

With both set, each instrumented command (`run`, `init`, `doctor`, `monitor`, `plugin install`) sends at most one small event with **only** these fields:

| Field | Example | Why |
|-------|---------|-----|
| `command` | `run` | Which command was used |
| `version` | `0.3.0` | Frontguard version |
| `routes` | `12` | Number of routes tested (count only) |
| `regressions` | `2` | Number of regressions found (count only) |
| `aiProvider` | `openai` / `anthropic` / `gemini` / `none` | Which AI backend, if any |
| `antiFlake` | `true` | Whether anti-flake rendering was on |
| `ci` | `github-actions` | Coarse CI environment label |
| `durationMs` | `4200` | Execution time |
| `errorType` | `TimeoutError` | Error class name (no message) on failure |
| `ts` | `1748000000000` | Timestamp |

## What an event never holds

- ❌ URLs or hostnames being tested
- ❌ File paths or directory names
- ❌ Config file contents
- ❌ Screenshots or image data
- ❌ API keys or any secrets
- ❌ Your identity, IP-derived location, or any persistent identifier in the event payload
- ❌ Error messages (only the error class name)

## How to opt in

Name your collector, and turn the events on with the environment variable or the config field:

```bash
export FRONTGUARD_TELEMETRY_ENDPOINT=https://my-collector.example.com/events
export FRONTGUARD_TELEMETRY=1
```

```ts
export default {
  // ...
  telemetry: true,
};
```

## How to disable it

It is already off without an opt-in or without an endpoint. Any **one** of these
also turns it off:

```bash
# Per-invocation flag
npx -p @frontguard/cli frontguard run --no-telemetry

# Environment variable
export FRONTGUARD_TELEMETRY=0

# Cross-tool standard (respected automatically)
export DO_NOT_TRACK=1
```

Or in `frontguard.config.ts`:

```ts
export default {
  // ...
  telemetry: false,
};
```

## Runtime behavior

- **Bounded** — when enabled, the CLI waits for the request for at most 1.5 seconds.
- **Fails silently** — network errors are swallowed and do not change the command result.
- **No payload on opt-out** — when it is off, or no endpoint is set, no network call is made.

## The collector

Any HTTP endpoint that accepts a JSON POST with the fields above will do. How long events are kept is up to whoever runs it.

## OpenTelemetry traces

These traces are separate from the usage events above. The CLI posts them only when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Unset means no export and no network call. `FRONTGUARD_TELEMETRY` does not turn them on.

The exporter is a small `fetch` of OTLP/HTTP JSON. It does not use the `@opentelemetry/*` SDK. `packages/cloud-api/src/otel/index.ts` is a separate hand-rolled metrics exporter for the cloud API. Do not set `OTEL_EXPORTER_OTLP_ENDPOINT` on a production cloud deploy from the CLI change. Traces do not decide pass or fail. pixelmatch still does.

Spans are `frontguard.capture` and `frontguard.compare`, plus `frontguard.baseline_write` when baselines are written, `frontguard.analyze` when a model describes changes, and `frontguard.fix` when it suggests fixes. The first three carry `frontguard.shots`, a count of screenshots. The two model spans carry counts of calls, errors, skipped calls and tokens. The payload has no URL, path, DOM, prompt, screenshot, or error message. The service name is `frontguard-cli`.

The POST goes to `<endpoint>/v1/traces`, or to the endpoint itself when it already ends in `/v1/traces`. Optional headers come from `OTEL_EXPORTER_OTLP_HEADERS` as comma-separated `key=value` pairs. The CLI waits at most 1.5 seconds, does not follow redirects, and ignores export failures.
