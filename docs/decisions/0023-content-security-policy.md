# ADR-0023: Content security policies for frontend HTML and the Stockfish worker

**Status:** Accepted

**Date:** 2026-12-29

## Context

The [static frontend](0021-frontend-rewrite.md) handles private games and credentials. It needs the API, room sockets and provider avatars. Only the [Stockfish worker](0018-browser-analysis-and-private-samples.md) needs WebAssembly. Its only network dependency is the matching WASM file.

## Decision

Use [two content security policies](../reference/runtime.md#content-security-policy) in production and Vite preview. Send one enforcing header per response. The API retains its own policy.

### Frontend HTML

Serve all HTML with the same policy, including SPA fallbacks, legal pages, the licensing page and the engine index.

- Load scripts and external stylesheets from the web origin. Block inline JavaScript and dynamic JavaScript compilation. Allow style attributes and generated style blocks for UI libraries.
- Allow local media and resource fetches. Permit bundled fonts and images as files or data URLs. Limit remote images to approved avatar hosts.
- Allow connections to the configured API and room socket. Use validated full-page navigation for OAuth.
- Use `worker-src 'self'` so engine upgrades require no change to the document policy.

### Stockfish worker

Apply the [worker policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy#csp_in_workers) only to the worker script response. Allow WebAssembly compilation and access to the matching WASM file. Block additional scripts, nested workers and API access. Derive both asset URLs from the trusted web origin, asset base and [engine manifest](../../vendor/stockfish/manifest.json).

## Consequences

Keep the web origin dedicated to trusted build output because it can supply worker scripts. Keep untrusted values out of CSS because injected styles could alter the interface. Verify that static pages work without JavaScript, authentication or API access. Run the [browser checks](../architecture/browser.md#production-csp) on the complete deployment before release.

## Alternatives considered

A single policy for HTML and the worker would give the page WebAssembly access and the worker API access. A separate policy for static pages would add routing rules. Per-response nonces require dynamic HTML, and fixed hashes cannot cover unpredictable styles generated at runtime.
