# Directus performance benchmarks

Reproducible benchmarks for Directus. Each folder is one self-contained suite: it starts everything in Docker, seeds identical data, checks that every contender returns the same shape of response, then measures load.

| Suite | What it measures |
|---|---|
| [`cms-rest-api`](./cms-rest-api) | REST API throughput, latency, startup time and memory for Directus and Payload on the same Postgres data and hardware limits |

## Ground rules

- **Same limits for everyone.** Each app container gets 1 CPU and 1 GB of RAM. The database gets the same. Contenders run one at a time.
- **Same data, same answers.** Every request is checked before it's measured, so no contender wins by returning less.
- **Defaults first.** Each contender is measured as installed. Any tuning is shown as its own extra row and named, never folded into the default numbers.
- **Report losses too.** Results are published as they come out, including the tasks Directus loses.
- **Quiet machine.** Run on an otherwise idle host. Numbers from a busy laptop aren't comparable.

## Contributing

New suites and fixes to existing ones are welcome. If a contender's setup looks unfair to you, open an issue with the change you'd make. We'll rerun and publish both results.
