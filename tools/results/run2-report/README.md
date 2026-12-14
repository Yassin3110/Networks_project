# Results used in the report (docs/report.pdf)

Server and load test on the same laptop (loopback), SQLite storage, code at commit 928b311.
Each `loadtest-*.csv` has one row per message; the name says
`<mode>-<clients>c-<messages per client>m-<text size>s-<interval ms>i`.

| Metric in the report | Files |
|---|---|
| 1. Latency vs number of clients | `*-1c-30m-32s-50i-*`, `*-5c-30m-32s-50i-ltmxnuo*`, `*-10c-30m-*`, `*-20c-30m-*` |
| 2. Maximum throughput | `*-100m-32s-0i-*` (for ws 1 client: `...pyul`, the re-run) |
| 3. Latency vs message size | `*-5c-30m-{32,1024,16384}s-50i-*` (for 32 characters: `...p3tt` / `...pb7l`) |
| 4. Cost of persistent storage | `storage-disk-*` and `storage-memory-*`: 3 alternating repeats, disk = SQLite file, memory = SQLite in RAM (`CHAT_DB_PATH=:memory:`) |

`summary-metrics-1-3.csv` and `summary-storage.csv` have one line per run.
Metrics 1-3 and metric 4 were measured in two separate sessions on battery power, so
absolute numbers differ between sessions; each metric only compares runs from one session.
