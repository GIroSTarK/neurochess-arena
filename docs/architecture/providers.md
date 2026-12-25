# Provider boundary, telemetry, and cost

The [architecture overview](../architecture.md) separates provider adapters from deterministic game authority. This contract owns discovery, normalization, error classification, invocation telemetry, and cost estimates.

## AI provider boundary

Each provider adapter implements equivalent operations conceptually:

```ts
interface AiProviderAdapter {
  readonly provider: AiProvider;
  listModels(input: ProviderRequestAccess): Promise<ModelDiscoveryResult>;
  requestMove(input: MoveRequest): Promise<NormalizedMoveResponse>;
}
```

`ModelDescriptor` includes capability metadata used to build a capability-aware configuration UI. The server filters unsupported parameters rather than sending speculative fields to a provider.

`ProviderRequestAccess` carries the resolved request-scoped key, cancellation signal, optional pre-dispatch authorization callback and optional HTTP timer. `MoveRequest` adds inference inputs and requires the selected model's normalized capabilities from the current discovery request. Keep capabilities and the timer outside the chess context. Keep the timer outside the wire payload. `ProviderOperationAccess` describes an unresolved session key or saved credential reference and signal at the credential resolver's entry point.

Shared schemas distinguish supported, unsupported, and unknown move-generation capability. Null parameter capability never enables a speculative control. Adapters must not retain credentials. The reusable scripted adapter lives only in API test fixtures, with an architecture guard excluding it from production imports.

`ModelDiscoveryResult` returns model descriptors on success. A successful `NormalizedMoveResponse` carries a candidate UCI move and optional viewer commentary. Both operations return a [normalized failure](#error-taxonomy) on error. Move responses carry nullable usage and optional billing data on either outcome. Adapters omit upstream request IDs. Reported counts are independently nullable and absent totals are never synthesized.

`requestProviderJson` in `providers/transport.ts` checks cancellation before and after `beforeDispatch` for [credential and game authorization](identity-and-credentials.md#credential-lifecycle) on every request, including each discovery page. A rejected check propagates to the caller. A returned denial becomes a provider failure. Neither starts the HTTP timer or sends a request.

The transport issues one fetch with redirects and caching disabled, measures the HTTP interval, bounds JSON to 4 MiB, decodes UTF-8 strictly and releases the response stream. It normalizes network and cancellation failures. Provider HTTP modules own URLs, authentication headers, request bodies, pagination, envelopes, error mapping and billing. They receive the HTTP status even when a non-success response has no readable JSON.

Discovery accepts at most 10,000 models and, for paginated catalogs, at most 100 pages. Reject incomplete catalogs and duplicate IDs. The [provider reference](../reference/providers.md) specifies each adapter's cursor or offset rules.

`providers/move-output.ts` shares pure JSON move parsing and commentary sanitization across the four adapters. Provider envelopes and finish reasons remain adapter-owned. `providers/invoke-move.ts` validates the normalized envelope and measures service duration once per invocation. For schema-valid output, NUL or key-echo commentary is omitted without rejecting the move; malformed model output remains distinct from malformed provider envelopes, and missing usage remains distinct from reported zero.

Model lists come from the selected provider through the API. Discovery is uncached and scoped to the supplied request credential. Malformed, mismatched-provider, or credential-echoing descriptors become safe provider failures. A missing or explicitly unsupported selected model produces `provider_unavailable/unsupported_model` without inference. Unknown move-generation capability permits a runtime attempt with no optional parameters. For supported models, unknown or unsupported parameter fields are omitted. Values outside an advertised range or enumeration block inference and trigger the [game API's parameter error](../reference/http-api.md#ai-provider-and-game-api). Seat configuration is immutable, so invalidated settings require a new game. Invocation records contain the parameters actually supplied to inference. Discovery failures retain a safe failure attempt with no effective parameters or token usage.

A model being listed does not guarantee it supports the required chess response contract; adapters must surface capability or runtime errors clearly. Registration is explicit through `aiAdapters`; production has no fixture adapter or fallback.

The [OpenAI adapter](../reference/providers.md#openai-adapter) uses stateless Responses API requests and annotates live model discovery with conservative documented capabilities. The [Anthropic adapter](../reference/providers.md#anthropic-adapter) uses Messages and paginated discovery with advertised output/effort capabilities. The [Google adapter](../reference/providers.md#google-adapter) uses GenerateContent and paginated discovery with advertised generation methods, temperature ranges, and output limits. The [OpenRouter adapter](../reference/providers.md#openrouter-adapter) uses Chat Completions and account-filtered discovery, preserving routed identifiers and advertised capabilities while disabling fallback requests and context compression. An optional pure adapter parameter resolver supplies required wire defaults before invocation persistence; discovered capabilities are passed within the request, never retained on the adapter. These adapters discard raw usage metadata after extracting independently reported counts and separate bounded billing dimensions.

## Error taxonomy

[`ProviderFailure`](../../packages/contracts/src/provider.ts) carries only enumerated diagnostics. Upstream exception text stays outside this contract.

| Code                   | Meaning                                                                                                                                    |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `model_invalid`        | Malformed model output, refusal or truncation. The game executor adds `illegal_move` after checking the candidate against the legal moves. |
| `provider_auth`        | Credential unavailable locally or rejected upstream.                                                                                       |
| `provider_quota`       | Quota, balance or rate limit.                                                                                                              |
| `provider_timeout`     | Request timed out.                                                                                                                         |
| `provider_unavailable` | Network or upstream failure, malformed envelope or headline usage, unsupported model, or cancellation.                                     |

Adapters validate the envelope and headline usage before classifying the finish reason. Explicit truncation and refusal count as invalid model output regardless of text length or block boundaries. For normal completions, the shared parser limits all visible text combined to 64,000 UTF-16 code units before parsing move JSON. Exceeding this limit returns `provider_unavailable/invalid_response` and pauses play. All three outcomes retain validated usage. The 4 MiB transport limit applies first, before any envelope or usage can be trusted.

The [game executor](games.md#ai-failure-policy-and-invocation-records) selects a move, retry, pause or technical loss under the [product failure policy](../product.md#failure-policy). The [game HTTP contract](../reference/http-api.md#shared-game-routes) separately defines authorization errors and command conflicts.

## Telemetry and cost

Store operational metadata required by the product: provider/model, attempt number, duration, reported tokens, normalized errors, and estimated cost. Never store raw keys. Do not store raw provider payloads; retain the normalized move and user-facing commentary needed for replay.

The [invocation report](../reference/http-api.md#invocation-timing) uses monotonic elapsed times rounded to whole milliseconds. Zero is a measurement. Null means no measurement. Only `in_flight` and `interrupted` attempts have null `durationMs` and `timing`. Every resolved attempt, including a late discarded response, records service duration and elapsed time even if neither HTTP interval was measured.

| Field                  | Measurement                                                                                                                                                                                                                                                                                                                                       |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `timing.inferenceMs`   | From inference HTTP dispatch through the final response bytes, failure or cancellation. Excludes credential checks, lock waits, request construction, decoding and validation. Null if no request was measured, including catalog failure and local credential rejection.                                                                         |
| `timing.catalogMs`     | Sum of HTTP intervals for the catalog pages fetched for this command, including a failed request. Recorded once on its first attempt. Null on automatic retries and when no catalog request was measured.                                                                                                                                         |
| `timing.turnElapsedMs` | From entry into the AI turn executor through this normalized outcome, before its outcome transaction. Includes reservation, checks, catalog, earlier retries and their writes. The last attempt gives the elapsed time for that command. Never sum these cumulative samples. Explicit continuation starts a new command on the same logical turn. |
| `durationMs`           | Service interval, which can include authorization and normalization, a failed preparation interval or a zero placeholder. Show this interval separately in Events.                                                                                                                                                                                |

Group by logical turn and count recorded attempts, including preparation failures. A command rejected before attempt creation, such as invalid parameters, adds no measurement. Game and seat latency totals sum only measured inference intervals and require coverage of every attempt. Missing input, output and total token counts affect only their respective totals. A missing usage object, a reported object with unknown counts and a reported zero remain distinct.

Cost calculation uses provider-reported billing dimensions and an exact-match versioned catalogue. Every cost is a standard public list-price estimate, excluding account-specific free tiers, credits, discounts, taxes and surcharges; it does not reconcile invoices. Unknown usage, model, routing, tier or billable dimensions produce an enumerated `unavailable` reason, never zero. The [coverage and maintenance policy](../reference/providers.md#ai-cost-estimates) names supported combinations and source documents; it does not restrict live model discovery or gameplay.

When preparing an invocation, the executor pins pricing for the requested provider and model before any inference dispatch. A valid catalogue match stores the price version, source URL, observation date and rates with a null `pricingUnavailableReason`. Otherwise all four provenance fields are null and `pricingUnavailableReason` records why. Even with pinned rates, missing or incompatible billing data can leave the final estimate unavailable.

Stable amounts, currency and reasons use typed relational columns. Bounded billing dimensions and the variable rate map use `jsonb`. The pure calculator uses integer pico-USD (10^-12 USD), with rates represented as decimal USD per million tokens to six decimal places. It performs no binary floating-point monetary arithmetic or rounding and persists a 12-decimal USD string.

A new catalogue version affects only later invocations. Reads return the stored estimate and its provenance or an unavailable reason without recalculation or external calls. Unresolved dispatches retain `dispatch_unknown` until a final cost or a more specific reason is recorded.

Apply the [provider-specific billing rules](../reference/providers.md#ai-cost-estimates). Derive disjoint input counts only from reliable cache measurements. A reported zero aggregate cache write establishes zero for both TTL counts. Bad supplementary billing metadata affects only the estimate. Malformed headline usage or envelopes follow the [failure policy](#error-taxonomy). Pricing cannot reject moves or consume the invalid-output budget.

Keep estimates for accepted, invalid, known failed and late discarded attempts when possible, subject to atomic outcome, deduplication and deletion checks. Pricing and billing never reach prompts or chess authority.

### Display and totals

Sum stored integer pico-USD without repricing or rounding small positive amounts to zero. Use the [client helpers](../reference/frontend-integration.md#telemetry-and-cost) and [presentation rules](../interaction.md#game-screens).

| Scope           | Accounting                                                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AI move         | Latency and tokens from the accepted call. Cost includes every attempt in the logical turn. Human moves have no AI invocation cost.                     |
| Seat and game   | Group by color even for identical models. Include attempts without an accepted move. Replay selection never changes these totals.                       |
| Incomplete data | Mark each affected metric unavailable independently, including for a missing historical AI invocation. Show known cost subtotals, coverage and reasons. |

Keep per-attempt measurements in Events. Preserve the last successful history boundary and flag stale or failed reads. An explicit refresh can reveal a late discarded result at the same game revision.
