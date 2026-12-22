# Changelog

## Unreleased

- Internal: enable TypeScript's `noUncheckedIndexedAccess`. Index reads in the source now handle a missing item explicitly, and the tests read results through a checked `nth()` helper, so a missing item fails with a clear message instead of a TypeError. An impersonation template placeholder such as `{{constructor}}` is now rejected as unknown instead of resolving through the object prototype.

## 0.5.0 - 2026-12-22

- Web search, fetch and provider discovery now time out (60 s per attempt, 15 s for discovery), so fallback moves past a hung provider; model discovery also times out after 15 s. Cancellation still stops everything at once.
- A provider that answers HTTP 200 with an error body, non-JSON or a malformed result now falls back like any other failure. Response bodies over 16 MiB are refused, and error messages quote a short excerpt of the upstream body.
- `ninerouter_web_fetch` refuses non-http(s) URLs and local, private, link-local and CGNAT addresses before any request.
- Web content reaches the model inside `<untrusted_web_content>` markers, with a tool guideline to treat it as data. Tool result details keep only metadata, not a second copy of the page.
- Full outputs of truncated tool results go to one private temporary directory per Pi process, removed on exit. A failed save no longer turns a successful result into an error.
- Warn once per session when an API key would be sent over plain `http://` to another machine, and when `models.json` cannot be read. Settings warnings and command replies go to stderr when Pi runs without a UI.
- `/login 9router` trims the pasted key and refuses empty keys or keys containing whitespace. Web tools no longer read `NINE_ROUTER_API_KEY` from the process environment directly; they use what Pi resolved.
- Impersonation steps aside, with a one-time warning, if Pi's prompt options are not recognized or rendering fails. `/9router-config` lists the current impersonation.
- The discovered web-provider list is reused for 60 seconds. An unchanged settings file is not parsed again on every request.
- Internal: split `index.ts` into models, endpoint, routing, web-tools and HTTP helper modules; the settings panel edits settings through typed changes instead of command strings; stricter TypeScript (`verbatimModuleSyntax`, `erasableSyntaxOnly`); broader tests.

## 0.4.0 - 2026-12-18

- Add `/impersonate off | codex | claude | antigravity`: swap Pi's default system prompt for the Codex, Claude Code or Antigravity prompt, with your tools, rules and skills filled in. `off` restores Pi's original prompt.

## 0.3.0 - 2026-12-08

- First npm release of this project under `@ranalubis/pi-9router`. Install with `pi install npm:@ranalubis/pi-9router`. The provider ID stays `9router`; existing settings and credentials still work.

- Add `/9router-config` with a Factorio-style framed settings panel, inline searchable editors, and `status`, `set`, and `help`. Enable optional tool arguments by default for all routed Codex (`cx/*`) and OpenAI (`openai/*`) models. Show family defaults and exact model/alias exceptions separately. Existing saved rules and explicit Pi `models.json` compat are honored; direct providers are unchanged.
- Allow the AG prompt workaround, first-content timeout, repetition guard, and web-provider fallback to be configured independently. Show Pi’s retry policy read-only. Store preferences separately from credentials and apply changes on the next request without a reload.
- Add a 240-second first-content deadline to 9router chat requests, including requests waiting for headers or receiving only keep-alives/empty events. Cancel only that request and immediately surface a distinct retryable error without waiting for adapter shutdown; ignore late events and preserve user cancellation.
- Add exact-boundary virtual-timer tests and accelerated actual-pi retry tests for silent requests, keep-alives, disabled/exhausted retries, content disarming, and workflow-style watchdog completion/reset.
- Generalize the request-only stream guard to all tool arguments, answer text, and exposed reasoning, with independent state per content block/channel. Detect sustained exact prose cycles and literal/JSON-escaped U+200B/U+200C cycles without tool-name, JSON-order, or quoted-content exemptions.
- Add a second sanitized incident replay, healthy structured-output controls, and actual pi retry tests for `find`, answer text, and reasoning. Document detection gaps and the ambiguity of intentional long exact repetition. Preserve native retry budgets, request-only cancellation, and user cancellation.
- Add a request-only prompt compatibility workaround exclusively for `9router/ag/*` using OpenAI Chat Completions: replace pi's exact default identity and remove only its recognized built-in documentation block. Preserve custom prompts, tools, project content, user/history messages, other models, and other providers.
- Add model-switch, non-mutation, custom-docs, and actual pi wire-level isolation regression tests.

## 0.2.0

- Verify compatibility with pi 1.5.2 and 9router 0.5.119 while preserving the native provider/auth/catalog integration.
- Use pi's effective discovery endpoint and resolved web-tool endpoint/headers.
- Discover supported thinking levels from 9router, including explicit off, always-on thinking, and advertised `xhigh`/`max` levels. Keep the OpenAI request envelope so 9router handles backend translation.
- Propagate web-tool cancellation through discovery, requests, and fallback attempts.
- Update search content/answer parsing for current 9router responses.
- Truncate large web-tool output and save the full formatted output to a temporary file.
- Declare the host-provided `typebox` peer and add type checking plus regression tests.
- Guard the recorded unfinished bash argument-loop signature using bounded per-call detection and request-only cancellation; surface a fixed retryable stream error through pi's native retry policy. Preserve user cancellation and never repair/execute partial calls.
- Add sanitized incident replay, false-positive controls, and real pi HTTP 200/201 guard/retry integration tests. Document narrow detection scope and the native-catalog prerequisite.
- Correct installation/configuration documentation. No system-prompt reasoning injection is added.
