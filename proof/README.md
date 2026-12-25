# Can n8n run on a free 512 MB host?

**No, not with a safe margin.** n8n 3.7.6 can be made to start in 512 MB, but at the 0.1 CPU that [Render's free plan](https://render.com/docs/free) gives, it took over 2.5 minutes to start and lost track of requests. So n8n runs locally here, and the public demo will show recorded runs.

## Results

Measured on 2026-12-25 with Docker 29.7.2 on a Windows laptop (WSL 2) and Postgres 17 in a second container. The workflow is webhook, code step, stubbed model call (1.5 s), wait for approval, code step, finish. No real model or remote database was used.

| Setup | Runs | Ready after | Idle (median) | Peak | Result |
|---|---|---|---|---|---|
| 512 MB, default settings | 2 | never | - | - | Crashes in about 6 s: Node's own heap limit |
| 512 MB, heap raised to 384 MB | 2 | never | - | 512 MB | Killed in about 5 s: out of memory |
| 512 MB, tuned, full CPU | 4 | 4.7 to 5.9 s | 339 to 343 MB | 467 to 470 MB (3 runs) | Everything passed |
| 512 MB, tuned, 0.1 CPU | 2 | 159 and 164 s | 386 and 365 MB | 502 and 493 MB | One request took 14 to 15 s to reach approval. Later, at least one request in a batch of 5 hadn't got there after 300 s |
| 1 GB, default settings, full CPU | 2 | 6.4 and 7.6 s | 391 and 401 MB | 699 and 706 MB | Everything passed |

"Idle" leaves out file cache. "Peak" is the kernel's highest total for the container, with up to 30 requests at once.

**Waiting runs survive.** At full CPU, the n8n container was removed and recreated with an empty disk while 5 runs waited for approval. All 5 then finished exactly once, in each of 6 test runs, because Postgres holds them. Using a link a second time returned 409 and changed nothing. At 0.1 CPU the test never got as far as the restart.

"Tuned" (`tuned.env.sh`) turns off the editor and all 51 optional modules, which n8n doesn't document as a supported setup.

## Not proved

- Why requests stalled at 0.1 CPU. The logs show the code runner's offers expiring and database connections timing out.
- Render itself: its real CPU speed, short bursts above 0.1 CPU, and whether it waits this long for a start.
- Neon itself: network delay, TLS, waking from sleep, and first-time migrations over the network. Here migrations ran before the measured container started.
- Real model calls, larger messages, and hours of continuous use.

## Run it

Needs Docker and Node 24. On Windows it uses Docker inside WSL (`WSL_DISTRO` picks the distribution, default `Ubuntu`). It uses ports 5688 and 5689 and removes its containers when it ends.

```bash
node measure.mjs default                                    # default settings, 512 MB
. ./tuned.env.sh && node measure.mjs tuned                  # tuned
. ./tuned.env.sh && PROOF_CPUS=0.1 node measure.mjs slow    # tuned, 0.1 CPU
```

Each run writes `results/<label>.json`. `build-workflow.mjs` generates `workflow.json`. `tuned.json` was made before the kernel's peak was recorded, so it only has sampled values.

## Licence

n8n is used unmodified under its [Sustainable Use License](https://github.com/n8n-io/n8n/blob/master/LICENSE.md), which allows personal and non-commercial use.
