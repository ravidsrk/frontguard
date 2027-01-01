# Agent platform

Checked on 24 December 2026 against official documentation, npm and PyPI. "Inferred" marks our own judgement.

## Decision

**Frontguard uses no agent framework.** It keeps one small transport, `packages/cli/src/diff/ai-provider.ts`, and it
offers its own data to other people's agents through an MCP server.

Reasons:

1. **There is no agent loop to run.** Each AI step is one request with images in and one schema-checked object out:
   classify a change, propose a CSS patch, or judge a page. The program decides the order, not the model.
2. **People bring their own key** for OpenAI, Anthropic, Gemini or a local server. Four of the eight platforms below
   favour one vendor or run only one.
3. **It installs in CI on every run.** The transport adds no dependency. The smallest framework adds 39 MB and the
   largest 385 MB.
4. **AI is optional.** Pixels decide pass or fail. Without a key, everything else works.

Look at this again if a step needs the model to choose its own tools over several turns, such as a fixer that edits
source files and re-renders until the page matches. The first choice would then be the **Vercel AI SDK 7**: Apache-2.0,
direct keys for many providers, no native binary, approval before a tool runs. Second is the OpenAI Agents SDK.

## Platforms compared

| Platform | Version | Fit here (inferred) | Models | Hosting | Durable execution | Human approval | Tracing | Cost beyond tokens | Lock-in (inferred) |
|---|---|---|---|---|---|---|---|---|---|
| Claude Agent SDK | 0.3.358, before 1.0 | Poor: 385 MB, one vendor | Claude | You run it | Transcripts on disk | Permissions and hooks | OpenTelemetry | None found | High |
| Claude Managed Agents | Beta | Poor: hosted, needs its own account | Claude | Anthropic runs it | Sessions on the server | Permission policies | Console viewer | $0.08 per session hour | Very high |
| OpenAI Agents SDK | 0.25.0, before 1.0 | Fair if a loop is needed | OpenAI first, others by adapter | You run it | State you can save; no engine found | `needsApproval` | On by default and sent to OpenAI | None found | Medium |
| Google ADK | 2.7.0 | Poor: 140 MB, 211 packages | Gemini first | You run it | Not listed for TypeScript | Experimental in TypeScript | OpenTelemetry | None found | Medium to high |
| Vercel AI SDK | 7.1.20 | Best if a loop is needed; 39 MB | Many, with your keys | Anywhere Node runs | `WorkflowAgent` | `toolApproval` | OpenTelemetry, opt-in | None | Low |
| LangGraph | 1.8.2 | Fair: built for long workflows we do not have | Many, through LangChain | You run it, or LangSmith | Postgres or SQLite checkpoints | `interrupt()` | LangSmith | LangSmith from $39 per seat | Medium |
| Mastra | 1.91.0 | Poor: 111 MB, full application framework | Many | You run it, or their platform | Workflows; agents in beta | Yes | OpenTelemetry | Platform $0 to $250 a month | Medium |
| Microsoft Agent Framework | 1.29.0 | None: no TypeScript | Many | You run it, or Foundry | Checkpoints | Yes | OpenTelemetry | Not checked | Does not apply |

| Protocol | State | Used here |
|---|---|---|
| MCP | 2026-07-28 | **Yes.** `@frontguard/mcp` serves it, and still serves clients that speak 2025-11-25 or older |
| A2A | 1.0.1 | No. No other agent talks to Frontguard as an agent |
| AG-UI | 1.0 | No. There is no chat or agent screen |

Sources: [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview),
[Managed Agents](https://platform.claude.com/docs/en/managed-agents/overview),
[OpenAI Agents SDK](https://openai.github.io/openai-agents-js/), [Google ADK](https://adk.dev/),
[Vercel AI SDK](https://ai-sdk.dev/docs/agents/durability),
[LangGraph](https://docs.langchain.com/oss/javascript/langgraph/persistence), [Mastra](https://mastra.ai/pricing),
[Microsoft Agent Framework](https://learn.microsoft.com/en-us/agent-framework/overview/),
[MCP](https://modelcontextprotocol.io/specification/2026-07-28/changelog),
[A2A](https://github.com/a2aproject/A2A/blob/main/CHANGELOG.md), [AG-UI](https://docs.ag-ui.com/spec/1.0/changelog).

## Models

| Provider | Default | Effort sent | Price per million tokens, in / out | Why |
|---|---|---|---|---|
| OpenAI | `gpt-6-luna` | medium | $0.10 / $0.50 | Current, no shutdown listed |
| Anthropic | `claude-sonnet-5-5` | high | $2 / $10 | See below |
| Gemini | `gemini-3.5-flash-lite` | minimal | $0.30 / $2.50 | Stable, no shutdown listed |

`claude-sonnet-5-6` costs the same and is newer, and the transport is ready for it. The default has **not** moved,
because no provider key was available to compare the two, and a model may only change when the eval shows it is at least
as good. To compare and decide:

```bash
FRONTGUARD_ANTHROPIC_KEY=... npm run eval:ai --workspace=packages/cli -- --provider anthropic --compare claude-sonnet-5-6
```

It prints accuracy, regressions found, failed calls, time and tokens for both, and exits 1 if the new model is worse. If
it exits 0, change `DEFAULT_AI_MODELS` in `ai-provider.ts`.

## How each safeguard is met

| Need | AI steps in the CLI and plugin | MCP server |
|---|---|---|
| Typed tools, least privilege | The model gets no tools | Typed inputs and outputs. Read-only until `FRONTGUARD_MCP_WRITES=1` is set |
| Structured output | Schema sent to the provider, then checked again. An answer that fails its schema is thrown away and asked for again | Output schema on every tool |
| Visible progress | One line per change with a running count | One short answer per call |
| Streaming | Not used: an answer is one small object, of no use until it is complete | Same |
| Cancel | Ctrl+C stops the run. Nothing has been changed at that point | The client cancels |
| Approval before risky actions | A patch is only shown. Baselines change only through `update-baselines --confirm-baselines` | Approval tools need an explicit "reviewed" flag, and never touch baselines in git |
| Undo | Every baseline update is a commit on the `frontguard-baselines` branch, so an earlier set can be brought back | Approvals are kept in the run history |
| Prompt injection | Page text is fenced and marked as data. The verdict cannot change pass or fail | Text from pages is marked untrusted |
| Timeouts and retries | 120 s per attempt, two retries, only for errors a retry can fix | 30 s per request |
| Step and cost limits | `ai.maxCalls`, 50 a run by default; 8,192 output tokens a call | At most 200 rows an answer |
| Tracing | `aiUsage` in the report: tokens, time, attempts and result of each call. `FRONTGUARD_DEBUG_AI=1` writes requests to disk without images | Errors on stderr |
| Works without AI | Pixel, structure, text and accessibility checks | The local report |

## Evaluation

`npm run eval:ai` runs a set of synthetic pages and real rendered pages through the production code: navigation removed,
overlapping cards, price changes, themes, a page that tries to give the model orders, and a change 7,000 pixels down a
phone page. Three cases are marked ambiguous and scored apart. `--mock` checks everything except the model's judgement
and runs in CI.
