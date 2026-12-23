# Benchmarks

There are no numeric performance targets (see `docs/roadmap.md`), but index build time and
Lookup latency are measured locally against real Dictionaries to catch regressions. Real
Dictionaries are never committed; the benchmark prints counts and timings only.

## Running it

```sh
OPENDICT_TEST_DICTS=<folder of .mdx files> cargo run --release -p opendict-core --example benchmark
```

It loads a fresh Library (in a temporary data directory) with that folder as its Library
Folder, and reports:

- **first scan**: finding and opening every Dictionary (opening reads only headers and
  section tables).
- **index build**: building every index, with the slowest Dictionary and the size stored.
- **later start**: loading the Library again with its stored indexes.
- **look_up**: `Library::look_up` for headwords sampled from every index (40 per
  Dictionary, at Latin, kana and kanji starting points), across the whole Library.
- **suggest, typing**: the headword column after each letter of a few words.
- **suggest, misspelt**: the same for words nothing starts with, so that close spellings
  are looked for in every index.
- **suggest, pattern**: wildcard patterns, with and without letters before the first one.

Run it twice and keep the second result: the first run also measures reading the
Dictionary files from a cold disk. Set `OPENDICT_BENCH_DATA` to keep the indexes between
runs. Compare two versions on an idle computer, run in turn; other work easily doubles the
times.

## Results

Release build, Windows 11, Intel Core i9-13900H, 32 GB RAM, Dictionaries on a local SSD.
Compare against the line for the same collection; record new lines when the code changes
what is measured. Suggestions are medians; peak memory is the benchmark's own private
memory over the whole run.

| Date | Version | Collection | First scan | Index build (slowest) | Stored | Later start | look_up median / p95 / max | suggest typing / misspelt / pattern | Peak memory |
|---|---|---|---|---|---|---|---|---|---|
| 2026-12-23 | the version after 0.1.2 | 36 MDX, 8.73 M headwords | 21 ms | 3.8 s (0.7 s, 1.46 M headwords) | 458 MiB | 19 ms | 0.8 / 9.6 / 25 ms | 0.08 / 25 / 14 ms | 221 MiB |
| 2026-12-23 | 0.1.2 | the same | 23 ms | 10.6 s (1.7 s, 1.46 M headwords) | 458 MiB | 32 ms | 2.2 / 19 / 107 ms | 4.2 / 2,668 / 1,395 ms | 460 MiB |
| 2026-11-17 | ticket/6 | the same | 18 ms | 5.1–5.7 s (0.8–1.2 s, 1.46 M headwords) | 407 MiB | 18–23 ms | 1.9 / 18–19 / 40–49 ms | not measured | not measured |
| 2026-11-17 | ticket/6 | 1 MDX, 187 k headwords | 1 ms | 91 ms | 8 MiB | < 1 ms | 0.4 / 1.1 / 1.4 ms | not measured | not measured |

Notes:

- The slowest Lookups return the most text: single-kana headwords with two dozen Entries and
  over 1 MB of HTML. The parser keeps the last four record blocks it decompressed of each
  file, so a block is read once per Lookup, and not again for the next one in the same place.
- The two lines of 2026-12-23 were measured in turn, two rounds each, the second given here.
  The computer was doing other work as well (8–30 % load), so the version before is slower
  here than on the idle computer of November; compare those two lines with each other. The
  slowest single Lookup varies the most: 25 to 518 ms in six rounds of the new version, 36
  to 118 ms in six of the one before.
- For a misspelt word or a pattern every headword of every index is in question. The index
  keeps eight bytes for each (`signature.rs`) that rule most of them out unread.
- Before the index, opening the same 36 Dictionaries read every headword into memory:
  about 2 s per start in a release build, and several hundred megabytes of memory.
