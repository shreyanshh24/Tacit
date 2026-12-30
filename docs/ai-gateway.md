# Phase 3.1 AI gateway

Chat, routing, repository branch selection, capture suggestions, assumptions and decision extraction share the server-side gateway in lib/llm.ts. It handles streamed text and structured JSON. The caller still validates the shape and meaning of JSON.

## Local configuration

Set LLM_PROVIDER=gemini in .env.local and configure GOOGLE_API_KEY. GEMINI_MODEL is optional. Restart Tacit after changes. Gemini is the default when the variable is absent. **Earlier versions defaulted to Claude.** Set LLM_PROVIDER=claude explicitly before upgrading to keep Chat on the local Claude Code CLI. This choice now also routes formerly Gemini-only memory workflows to Claude.

Unknown names stop initialization. Fallback is disabled unless explicitly configured. Gemini retains its own bounded retries and 30-second Chat budget. Claude retains its CLI timeouts. Fast classification requests use CLAUDE_FAST_MODEL on Claude and the configured Gemini model on Gemini.

## Adding a provider

1. Implement ModelAdapter in a server-only module. Translate the prompt, system instruction, fast preference and timeout into the provider's API. Keep credentials inside the adapter.
2. Register it in the adapters map. Provide a safe error message, cancellation handling and a shared Chat deadline where supported.
3. Test both JSON and streaming, including timeout and failure after partial output. Run the same quality scenarios before selecting it for real projects. The current live Gemini harness includes Gemini-specific controls.

Embeddings and code execution remain independent. AGENT_PROVIDER still controls supported CLI workflows. The diff-only Gemini PR Quality path stays explicitly pinned to Gemini. Changing Chat cannot authorize a different tool to execute code.

## Phase 3.1C controlled fallback

Keep LLM_PROVIDER=gemini and omit LLM_FALLBACK_PROVIDER for local use. To authorize a second provider for **every project on this server**, set the following in .env.local and restart. Only enable this if sending project context to both providers is permitted. There is no per-tenant opt-in yet.

```dotenv
LLM_PROVIDER=gemini
LLM_FALLBACK_PROVIDER=openai
OPENAI_API_KEY=<server-only key>
OPENAI_MODEL=<Responses API model ID available to your account>
```

Choose a model that supports streaming and JSON object mode. To use OpenAI directly, set LLM_PROVIDER=openai and remove LLM_FALLBACK_PROVIDER. Missing OpenAI credentials or model fail before any OpenAI network request. No automatic switching from Claude or OpenAI. For estimated cost, add an openai:<model ID> entry to the pricing map below.

When enabled, Gemini gets two thirds of the remaining request budget, including retries. If it fails with HTTP 502, 503, 504 or a Gemini request timeout before emitting text, OpenAI gets one attempt within the remaining time. A partial answer, authentication error, quota rejection, malformed JSON or other failure ends the call. A partially streamed reply still has Gemini's shorter deadline. A timed-out call may still incur provider costs.

The adapter sends instructions and the same prompt to the [Responses API](https://developers.openai.com/api/docs/quickstart) with store=false and no tools. It checks for a completed response in [streaming](https://developers.openai.com/api/docs/guides/streaming-responses) and [JSON mode](https://developers.openai.com/api/docs/guides/structured-outputs). Metering creates a separate record per provider under the original project. Unknown costs remain null. The Gemini-only browser evaluation does not enable fallback.

## Phase 3.1B usage tracking

Each JSON or streaming call through the gateway produces one measurement. A single Chat turn may involve multiple calls. Direct agent CLI runs, the standalone PR Quality Gemini path, embeddings and retrieval are outside this meter.

Tacit saves measurements in SQLite's `ai_usage` table for a signed-in member with a selected project. Team and project are resolved before generation. Unscoped runs emit server diagnostics only. No prompt, response, API key or error text goes into these records. Storage failures do not block responses.

Duration starts after resolving the session and includes retries, backoff and stream consumption. First text measures the first non-empty chunk at the gateway. It is null for JSON and streams without text. These times exclude retrieval and browser rendering. Status distinguishes success, error and cancellation.

Gemini reports cumulative token snapshots. We keep the latest one, including thinking tokens in output when supplied. Retry attempts count separately within the row. Unreported usage from failed attempts cannot be recovered. Claude reports final CLI totals including cached input. A reported dollar amount takes precedence over estimates and may differ from a subscription invoice.

### Optional cost estimates

Set LLM_PRICES_USD_PER_MILLION in .env.local and restart. Use the exact provider and model ID with numeric USD prices per million tokens. This example is fictional, not a published price.

```dotenv
LLM_PRICES_USD_PER_MILLION='{"gemini:example-model":{"input":2,"output":8}}'
```

At those sample rates, 100 input and 25 output tokens cost $0.0004. Estimates require known counts and both rates. Cached requests, inconsistent totals and missing prices produce a null estimate. Use only for models with suitable flat rates. Existing rows retain the cost calculated at request time. This is operational telemetry, not a billing ledger.

For local analysis bind both IDs from the authorized workspace. Count unpriced calls separately so a partial sum is visible.

```sql
SELECT provider, model, operation, status, cost_source,
       COUNT(*) AS calls, SUM(attempts) AS attempts,
       AVG(first_text_ms) AS avg_first_ms, AVG(duration_ms) AS avg_ms,
       SUM(total_tokens) AS known_tokens, COUNT(*) - COUNT(total_tokens) AS unknown_tokens_calls,
       SUM(cost_usd) AS known_usd, COUNT(*) - COUNT(cost_usd) AS unpriced_calls
FROM ai_usage
WHERE team_id = :team AND project_id = :project
GROUP BY provider, model, operation, status, cost_source;
```
