# F1 — static production bodies only

Run `bash experiments/customer-workspace/federation/check.sh economics`.
The final JSON line includes each file's raw SHA-256, sizes, chunk edges
and module closure. Two independent outputs must match, including hashes;
the gate also checks fixed script pins and the totals below. No generated
script runs. Each minified webpack 5.106.2 script independently goes through
gzip 1.15 `-n -9 -c` and Brotli 1.2.0 `-q 11 -c` on stdin.

Cells are **requests: raw / gzip / Brotli bytes**. Cold Card first, then
Search in the same scope with no refetch. Count one request per needed JS
file, not per logical chunk. No headers, host (including React provision,
renderer and provider registration), external instrumentation, metadata,
or license sidecar transfers. The pinned `./identity` exposure stays in
every container and is charged, including C1's identity startup script.

**Discovery baseline (`discovery`): 0: 0 / 0 / 0.** Before activation,
the static model assumes metadata-only discovery with no producer scripts.
Host and metadata costs are excluded, not assumed free. This baseline and
the totals below are modeled costs, not browser observations (F2).

| Single-script containers | Card first | Add Search | Both |
| --- | ---: | ---: | ---: |
| B1 Card provides label | 1: 5035 / 2408 / 2194 | 1: 4606 / 2221 / 2016 | 2: 9641 / 4629 / 4210 |
| D1 detached label | 2: 5218 / 2593 / 2322 | 1: 4606 / 2221 / 2016 | 3: 9824 / 4814 / 4338 |
| Private label | 1: 4313 / 2131 / 1932 | 1: 4151 / 2062 / 1870 | 2: 8464 / 4193 / 3802 |
| Private React + label (invalid identity) | 1: 3590 / 1566 / 1357 | 1: 3416 / 1491 / 1302 | 2: 7006 / 3057 / 2659 |

The first three explicitly consume strict eager singleton React and JSX
runtime 19.2.8 without fallback. D1 first includes label-only provider
450 / 291 / 241 plus Card consumer 4768 / 2302 / 2081. B1 embeds that
label in Card; the matched private-label control embeds it twice instead
of sharing. **No break-even** here: B1 adds 408 Brotli bytes over private
label for both, D1 adds 536 and a request. Even incremental Search costs
146 more shared. This tiny string helper does not predict larger libraries.
The last row embeds both production React modules and their wrappers in
each container instead of paying share machinery; its smaller bodies do
not preserve host hook identity and are not a viable alternative.

| C1 Card only | Requests: raw / gzip / Brotli |
| --- | ---: |
| Entry | 1: 5749 / 2770 / 2529 |
| Card 603 | 1: 359 / 272 / 255 |
| Identity 659 | 1: 194 / 163 / 143 |
| Startup subtotal | 3: 6302 / 3205 / 2927 |
| Deferred detail 844 | 1: 163 / 149 / 119 |
| Complete | 4: 6465 / 3354 / 3046 |

Chunk 980 has no file. Despite deferring detail, C1 startup costs two
more requests and 733 more Brotli bytes than B1 Card with detail included;
after detail the difference is three requests and 852 bytes.
