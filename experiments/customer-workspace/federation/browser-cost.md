# F2 — loopback browser receipt

`bash experiments/customer-workspace/federation/check.sh browser-cost`
at base `8eb094c122f8e123ee373f39d90d3011b7d372cc` plus the untracked
federation experiment. Bun 1.4.2, webpack 5.106.2, Playwright Core 1.63.0,
headless `/usr/bin/chromium` 155.0.8059.84. Two matching builds per profile
against the existing D1/C1 pins before serving; unchanged hosts check decoded
scripts before insertion. The command prints per-file SHA-256 and sizes.

Seven new contexts per profile, each with a cold page then a new page in
that same context and origin. Each row is incremental **server GETs:
gzip / decoded body bytes**, identical in both documents in all seven pairs.
Chromium Resource Timing matched server paths and sizes at every boundary.
Gzip 1.15 `-n -9 -c` per response. No headers or transport overhead counted;
`transferSize` only distinguishes zero from nonzero, not exact wire cost.

| Producer phase | D1 detached label | C1 lazy Card |
| --- | ---: | ---: |
| Discovery | 0: 0 / 0 | 0: 0 / 0 |
| First Card (label + Card; entry + 603 + 659 respectively) | 2: 2593 / 5218 | 3: 3205 / 6302 |
| Add Search / trusted click for detail 844 | 1: 2221 / 4606 | 1: 149 / 163 |
| Retire and remount Card / click expanded Card again | 0: 0 / 0 | 0: 0 / 0 |
| Per document total | 3: 4814 / 9824 | 4: 3354 / 6465 |

All JS responses allowed private caching for 3600 s. Producer fetches use
`cache: "no-store"`: same-realm reuse is not HTTP caching. Fresh documents
refetched producers but reused `/host.js` (zero transfer, no server GET).
Cold host incl. React: D1 1: 97494 / 566230; C1 1: 97202 / 563441 including
embedded approvals. Each document also fetched no-store HTML 1: 94 / 84
and D1 alone no-store approval JSON 1: 344 / 877 (checked against the trusted
fixture passed to discovery). Playwright instrumentation is out of band.

`performance.now()` ms from demand/start or capture of the first trusted
detail click to MutationObserver seeing the expected button text or labelled
input. Includes loading, verification and React work, not discovery, pointer
setup or paint. Repeat detail has no new UI state; checked clicks, settled
chunk and unchanged expanded button, not timed. Nearest-rank p95 is the
maximum here. No throttling, speed ranking or wider network inference.

| Phase | Median / p95 | Raw in order |
| --- | ---: | --- |
| D1 cold Card | 9.6 / 14.2 | 9.9,8.2,8.6,9.6,14.2,11.1,8.3 |
| Search | 3 / 3.7 | 2.7,3,2.6,3,3,3.7,3.2 |
| Remount | 0.4 / 0.5 | 0.4,0.4,0.3,0.4,0.5,0.3,0.3 |
| D1 fresh Card | 9.6 / 11.2 | 8.8,11.2,9,9.6,10.5,11.1,8.8 |
| Search | 3.1 / 3.7 | 3.3,2.6,2.6,3.4,3.7,3.1,2.9 |
| Remount | 0.4 / 0.4 | 0.4,0.4,0.3,0.4,0.4,0.3,0.4 |
| C1 cold Card | 10.1 / 18.5 | 9.6,9.8,11.7,10.1,12.6,18.5,9.7 |
| Detail | 15.3 / 15.8 | 13.7,15.8,14.1,15.7,15.3,9.1,15.5 |
| C1 fresh Card | 11 / 15 | 10.5,11.1,11,13.2,15,10.6,10.5 |
| Detail | 15.7 / 15.8 | 14.7,15.8,15.8,14.8,15.2,15.8,15.7 |

Isolated loopback HTTP, no routing or service workers. Checked root removal,
blob revocations, no residual blob scripts or page errors. Contexts, servers
and browser close on exit; shell trap removes private `/var/tmp` scratch.
