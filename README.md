# Directus performance benchmarks

Benchmarks for Directus that run entirely in Docker. Each folder is one suite with its own README, setup and results.

| Suite | What it measures |
|---|---|
| [`cms-rest-api`](./cms-rest-api) | REST API throughput, latency, startup time and memory for Directus, Payload and Strapi on the same Postgres data |

## How the suites work

- Each app runs in its own container capped at 1 CPU and 1 GB of RAM, one at a time. The database gets the same cap.
- Every contender is seeded with the same rows.
- Each request is run once and its response checked (row counts, related data, totals) before any load is measured.
- Each contender is measured with its default settings. Changed settings get their own labeled row.

Run suites on an otherwise idle machine. Other load on the host skews the results.

## Contributing

Issues and pull requests for new suites or changes to existing ones are welcome.
