# CMS REST API benchmark: Directus vs Payload

Compares **Directus 12.7.0** with **Payload 4.0.0-beta.13** (`@payloadcms/db-postgres`, Next.js 16) over REST, on identical Postgres 16 data and the same container limits.

## Setup

- **App container:** `--cpus=1 --memory=1g --memory-swap=1g`, one contender at a time
- **Postgres 16:** `--cpus=1 --memory=1g --memory-swap=1g`, shared `postgres:16-alpine` container with a separate database per contender
- **Data:** 200 authors, 10,000 posts (8,572 published, 1,428 drafts, 372 published posts matching "quantum" in the title), 100 pages with 6 blocks each (2 hero, 2 rich text, 2 call to action)
- **Parity:** same indexes on `posts` for both. Directus runs with `LOG_LEVEL=error`. Payload uses `select`/`populate` projections and `pagination=false` where no count is needed, and starts with `node` directly.
- **Load:** [`oha`](https://github.com/hatoo/oha), 5s warm-up then 10s measured at 30 connections, plus a fixed 200 requests/sec pass with latency correction. Container memory is sampled every second.

## Where each contender is set up

Each contender's setup lives in its own folder, so you can check one without reading the runner.

- [`directus/`](./directus): `schema.sql` (tables, indexes and Directus metadata), `permissions.json` (public read access), and `env/` with one file per setup (`base.env` plus `default`, `cache`, `schema-freeze` and `freeze-and-cache`). Runs the stock `directus/directus:12.7.0` image.
- [`payload/`](./payload): the Payload app, its config and the Dockerfile the runner builds.

`run.mjs` holds only what both share: starting Postgres, seeding the same rows into each database, checking responses, and running the load.

## Contenders

| Label | What it is |
|---|---|
| Directus (default) | Directus as installed: response cache off, `CACHE_SCHEMA_FREEZE_ENABLED=false` |
| Directus + cache | Turns on the built-in response cache only (memory store, 5 minute TTL, auto purge) |
| Directus + schema freeze | Adds `CACHE_SCHEMA_FREEZE_ENABLED=true`, so Directus reuses its in-memory schema instead of copying it on every request ([directus/directus#28602](https://github.com/directus/directus/issues/28602) proposes making this the default) |
| Directus + freeze + cache | Both of the above. Every request in this test repeats, so the cache rows show the best case for caching |
| Payload (default) | Payload as installed with the Postgres adapter |

## Results

Run on an idle AMD Ryzen 7 6800H, Ubuntu 26.04, Docker 29.8 (December 11, 2026). Requests per second, higher is better:

| Task | Directus (default) | Directus + cache | Directus + schema freeze | Directus + freeze + cache | Payload (default) |
|---|---:|---:|---:|---:|---:|
| Single post by ID | 302 | 408 | 1,214 | 5,012 | 595 |
| List 25 published posts with total count | 248 | 346 | 682 | 2,201 | 345 |
| List 25 posts with author name (many-to-one) | 220 | 375 | 559 | 3,060 | 255 |
| 20 pages with 6 blocks each | 116 | 293 | 167 | 1,223 | 176 |
| Unindexed title search, 25 results with total | 88 | 348 | 83 | 2,180 | 96 |
| 20 authors with 5 posts each (one-to-many) | 164 | 357 | 273 | 2,433 | 134 |
| 100 posts with full body and author | 162 | 263 | 286 | 848 | 91 |
| Logged-in list of 25 posts, drafts included | 287 | 344 | 920 | 1,968 | 257 |
| Logged-in update of a post title | 241 | 238 | 672 | 609 | 113 |

| | Directus (default) | Directus + cache | Directus + schema freeze | Directus + freeze + cache | Payload (default) |
|---|---:|---:|---:|---:|---:|
| Cold start | 9.5s | 9.6s | 9.6s | 9.6s | 0.7s |
| Idle memory | 214 MiB | 212 MiB | 214 MiB | 212 MiB | 58 MiB |
| Peak memory under load | 284 MiB | 279 MiB | 275 MiB | 258 MiB | 199 MiB |

A second run on the same quiet machine landed within 3% on every task except unindexed title search, which swings more (Directus default went from 88 to 112). Full latency percentiles, response sizes and error counts are in [`results.json`](./results.json). Payload 4.0 is in beta, so expect its numbers to move.

## Run it

Needs Docker and `oha` (`brew install oha`, or a binary from its releases page):

```bash
node run.mjs

# Reuse the Payload image from a previous run:
node run.mjs --skip-build --duration 10 --connections 30
```

Results are written to `results.json`.
