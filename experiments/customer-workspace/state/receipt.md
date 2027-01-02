# M5 local receipt — armada-62r3d.6

`bash experiments/customer-workspace/state/check.sh all` from the worktree
root. Bun 1.4.2, browser ESM `--production`, single file, no externals.
Each generated export entry built twice; require identical JS and identical
sorted input list, sizes and SHA-256 for all three encodings. gzip 1.15
`-n -9 -c` and Brotli 1.2.0 `-q 11 -c` both read raw JS on stdin.
The gate prints all hashes; raw SHA-256 below.

| Entry | Raw B | gzip B | br B | SHA-256 |
|---|---:|---:|---:|---|
| feed | 2633 | 1042 | 930 | `865db37210a964f7ea5ebb978e8c051e35da1a2ea135e0109bdaa9784f79edaa` |
| retained | 3657 | 1401 | 1273 | `a3dc7ae594c65a91b135f891e650cca046f3fc3b7a6350f942e4729183531e4b` |
| host | 182880 | 56868 | 49390 | `f5ef57fd85c78256c934b3d438e45edb53affccac619c581fb04cfe2f3b2d234` |
| existing | 186550 | 58148 | 50530 | `d97d159b161b2905ffe895f7d442e6a4014c54f0bdbcd9dcbe530db7dec6d8e4` |
| projected | 187785 | 58643 | 50978 | `b03b733c454442b6cab3c61faf9b224d65946c265d93d4815a474295d75252cf` |

Each closure includes its own entry. Feed exports `startChooser` from
selection; retained exports `CustomerSession` from session over selection.
Host exports hooks, JSX and createRoot (React and React DOM 19.2.8,
scheduler 0.27.0). Existing combines host + retained. Projected adds
`browser/views.tsx` including both components and the projection. Exact
metafile allowlists in `browser/size.ts`; no provider, Core, router,
browser driver or timer. Fixture counters, guards and delay hooks **are**
included. These are export surfaces, not whole apps or minimal stores.

In raw/gzip/br bytes retention adds **1024/359/343** over feed. With
React already present, projected minus host is **4905/1775/1588**;
just adding views to existing is **1235/495/448**. Introducing React
and views over retained costs **184128/57242/49705**. These are matched
whole-bundle differences, not independently cacheable chunks.

## Two-reader delivery, Chromium 155.0.8059.84

Separate production timing bundle, one local page, rotating mode order,
six discarded rounds then 30 batches per mode. Each phase processes
1,000 slots sequentially. `performance.now()` elapsed per batch rounded
to µs then divided by 1,000. Nearest-rank p50/p95 of these means (µs/slot):

| Path | Initialize | Update | Restart + reconnect |
|---|---:|---:|---:|
| feed | 1.5/3 | 0.7/1.2 | 1.9/2.3 |
| retained | 1.6/2.2 | 0.6/0.8 | 2/2.5 |
| retained + projection | 2.1/2.8 | 1/1.1 | 2.9/3.8 |

Initialize through both initial snapshots; arm both readers and select
2 through revision 1 delivery; disconnect both, replace the owner and
observe both fresh snapshots (feed 1/0, retained 2/1). Each mode acquired
and returned 120,000 readers, zero remaining readers/listeners; projection
unsubscribe also checks empty cache and subscriber set. Final teardown
outside timing. Includes promises, callback bridges, assertions, accounting
and allocation. Projected measures `subscribe` + `snapshot`, **not** React
render, lookup, network, startup or paint. Timer quantization, JIT and GC
can dominate; no per-event tail, speed ranking or latency guarantee.

Raw batch means in run order (initialize, update, reconnect):

```text
feed
3 1.5 1.5 1.9 1.5 1.5 1.9 1.4 1.4 1.9 1.4 1.4 2 1.4 1.4 1.9 1.5 1.4 2 1.5 1.4 1.8 1.4 1.5 1.8 1.5 1.5 4 1.5 1.5
0.8 0.7 0.7 0.6 0.6 1.1 0.6 0.6 1.1 0.6 0.7 1.2 0.5 0.7 1.2 0.6 0.7 1.2 0.6 0.7 1.1 0.6 0.7 1.1 0.6 0.6 1.4 0.8 0.6 1
2.3 1.9 2.3 1.9 1.9 1.9 1.9 1.9 1.9 1.9 1.8 1.8 1.9 1.8 1.8 1.8 1.8 1.8 1.9 2 2.1 1.9 1.9 1.8 1.8 1.9 1.8 2 1.8 1.9
retained
2.2 1.6 1.6 1.6 2.1 1.6 1.4 2.1 1.5 1.4 1.9 1.5 1.5 1.9 1.5 1.4 1.9 1.4 1.5 2.1 1.4 1.4 2 1.5 1.4 2 1.6 1.6 2.2 1.5
0.7 1.2 0.7 0.6 0.6 0.6 0.7 0.5 0.6 0.7 0.6 0.6 0.7 0.6 0.6 0.6 0.6 0.7 0.8 0.6 0.6 0.8 0.6 0.7 0.6 0.6 0.7 0.6 0.7 0.6
2.1 2 2 1.9 1.9 2 1.9 1.9 1.9 1.9 1.9 1.9 2.5 2 2 2.5 2 1.9 3.1 2 2 2.4 1.8 1.8 2.5 1.9 1.9 1.9 2.1 2
projected
2.5 2.1 2.8 2.1 2.1 2.6 2.1 2.1 2.5 2.1 2.1 2.6 2.2 2.1 2.4 2.1 2.1 2.4 2 2 2.5 2 2 2.5 2 2 2.5 2.8 2.1 2.4
0.9 1 1 1 1 1.1 1 1 1 0.9 1 0.9 1 0.9 1 0.9 1 1 1.1 0.9 0.9 1 1 0.8 0.8 0.9 0.9 1 0.9 1.1
3.1 3.8 2.9 3 3.7 2.8 2.9 3.8 2.8 2.8 3.7 2.9 3 3.5 2.8 2.9 3.6 2.9 3.1 3.8 2.8 2.7 3.5 2.9 2.8 3.5 2.8 3.1 4.1 2.8
```
