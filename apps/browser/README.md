# Private browser application

Actual public core/HTTP source/browser loader composition, native semantic form and
local downloaded-provider validation. Not a server proxy. Co-located view/HTML/styles
use semantic Pylons tokens, labelled controls, live status and keyboard operation.
Original early entry remains in `tests/feasibility/apps/browser` for independent proof.
See [demo runbook](../../docs/demo.md). No publishable browser package or Ghost adoption.

Keep `bun run demo` running and open its printed `/browser` URL. Title `four` is
valid for A (basic-validation, minimum3), invalid for B (minimum8 plus reference-required).
Load the long fixture for valid B, then clear Reference for invalid B. The host's
credential-policy is not a remote third plugin.

Lifecycle cards default to **All tenants (A + B)**. The native Lifecycle tenants
filter can show only the selected form tenant; tenant/session selection still owns
the validation request. Cards show selections in each tenant's current plan.
Removed generations no longer have cards. Expand details for identity/scope/revisions;
missing applied revision says `not applied`. Contribution metadata supplies declared
capability names, not a readiness boolean. Blocked is not always lazy: dependencies
may block execution. Metadata discovery, executable loading and scoped activation
are distinct. Refresh rereads metadata/configuration in the host and applies
only the current successful plan. During startup it also retries discovery for
the selected tenant; validation stays unavailable until both tenants have
successfully completed current discovery and startup. Restart the demo for a
new 60-second metadata read window. A failed read does not withdraw an applied
plan; the host still authorizes each call. Status remains live, but generation-card
updates do not spam announcements.

Discovery / source shows actual plan/catalog completion codes and timestamps for
both scopes, even when discovery fails before any plugin exists. `invalid-plan`
reports malformed metadata; `unavailable` can also mean the read grant has lapsed.
The separate host timeline shows the last 40 captured public state/provider events,
including stops and provider withdrawals, in observation order. The display window
does not remove host history.
No raw diagnostics/logging/configuration/document/error payload is rendered.
Rebuild and run from this worktree: an older already-running demo does not pick up
these source changes. Never replace another user's listener without permission.
