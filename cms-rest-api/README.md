# CMS REST API benchmark: Directus, Payload and Strapi

Compares **Directus 12.7.0**, **Payload 4.0.0-beta.13** (`@payloadcms/db-postgres`, Next.js 16) and **Strapi 5.66.0** over REST, on identical Postgres 16 data and the same container limits.

## Setup

- **App container:** `--cpus=1 --memory=1g --memory-swap=1g`, one contender at a time
- **Postgres 16:** `--cpus=1 --memory=1g --memory-swap=1g`, shared `postgres:16-alpine` container with a separate database per contender
- **Data:** 200 authors, 10,000 posts (8,572 published, 1,428 drafts, 372 published posts matching "quantum" in the title), 100 pages with 6 blocks each (2 hero, 2 rich text, 2 call to action)
- **Query setup:** same indexes on `posts` for every contender. Directus runs with `LOG_LEVEL=error`. Payload uses `select`/`populate` projections and `pagination=false` where no count is needed, and starts with `node` directly. Strapi uses `fields`/`populate` projections and runs a production build (`strapi build`, then `strapi start`).
- **Load:** [`oha`](https://github.com/hatoo/oha), 5s warm-up then 10s measured at 30 connections, plus a fixed 200 requests/sec pass with latency correction. Container memory is sampled every second.

## Where each contender is set up

- [`directus/`](./directus): `schema.sql` (tables, indexes and Directus metadata), `permissions.json` (public read access), and `env/` with one file per setup (`base.env` plus `default`, `cache`, `schema-freeze` and `freeze-and-cache`). Runs the stock `directus/directus:12.7.0` image.
- [`payload/`](./payload): the Payload app, its config and the Dockerfile the runner builds.
- [`strapi/`](./strapi): the Strapi app (content types, block components, and `src/index.js`, which grants public read access and creates the logged-in user), its Dockerfile, and `seed.sql`, which loads the rows after Strapi has created its tables. Draft and publish is off, so posts use a `status` field like the other contenders.

`run.mjs` holds only what all contenders share: starting Postgres, seeding the same rows into each database, checking responses, and running the load.

## Contenders

| Label | What it is |
|---|---|
| Directus (default) | Directus as installed: response cache off, `CACHE_SCHEMA_FREEZE_ENABLED=false` |
| Directus + cache | Turns on the built-in response cache only (memory store, 5 minute TTL, auto purge) |
| Directus + schema freeze | Adds `CACHE_SCHEMA_FREEZE_ENABLED=true`, so Directus reuses its in-memory schema instead of copying it on every request ([directus/directus#28602](https://github.com/directus/directus/issues/28602) proposes making this the default) |
| Directus + freeze + cache | Both of the above. Every request in this test repeats, so the cache rows show the best case for caching |
| Payload (default) | Payload as installed with the Postgres adapter |
| Strapi (default) | Strapi as installed with Postgres. Logged-in requests use a Users & Permissions login token |

## Results

Run on an idle AMD Ryzen 7 6800H, Ubuntu 26.04, Docker 29.8 (December 11, 2026). Requests per second, higher is better:

| Task | Directus (default) | Directus + cache | Directus + schema freeze | Directus + freeze + cache | Payload (default) | Strapi (default) |
|---|---:|---:|---:|---:|---:|---:|
| Single post by ID | 304 | 416 | 1,231 | 5,036 | 604 | 675 |
| List 25 published posts with total count | 242 | 346 | 695 | 2,181 | 342 | 285 |
| List 25 posts with author name (many-to-one) | 223 | 377 | 554 | 3,015 | 253 | 236 |
| 20 pages with 6 blocks each | 117 | 299 | 170 | 1,224 | 176 | 200 |
| Unindexed title search, 25 results with total | 103 | 351 | 81 | 2,101 | 98 | 74 |
| 20 authors with 5 posts each (one-to-many) | 164 | 363 | 281 | 2,392 | 135 | n/a |
| 100 posts with full body and author | 164 | 262 | 287 | 848 | 90 | 154 |
| Logged-in list of 25 posts, drafts included | 284 | 350 | 928 | 1,993 | 254 | 278 |
| Logged-in update of a post title | 244 | 240 | 659 | 617 | 116 | 271 |

| | Directus (default) | Directus + cache | Directus + schema freeze | Directus + freeze + cache | Payload (default) | Strapi (default) |
|---|---:|---:|---:|---:|---:|---:|
| Cold start | 9.6s | 9.6s | 9.6s | 9.6s | 0.7s | 2.8s |
| Idle memory | 206 MiB | 213 MiB | 212 MiB | 214 MiB | 58 MiB | 132 MiB |
| Peak memory under load | 288 MiB | 284 MiB | 283 MiB | 259 MiB | 220 MiB | 195 MiB |

Strapi has no result for "20 authors with 5 posts each": its REST API can't limit a nested list (`populate[posts][limit]` is rejected), so it would return all 50 posts per author instead of 5.

An earlier run without Strapi landed within 3% of these numbers on every task except unindexed title search, which swings more (Directus default has measured 88 and 103). Full latency percentiles, response sizes and error counts are in [`results.json`](./results.json). Payload 4.0 is in beta, so expect its numbers to move.

## Run it

Needs Docker and `oha` (`brew install oha`, or a binary from its releases page):

```bash
node run.mjs

# Reuse the Payload and Strapi images from a previous run:
node run.mjs --skip-build --duration 10 --connections 30
```

Results are written to `results.json`.
