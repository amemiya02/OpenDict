//! Local benchmark against real Dictionaries: index build time, start-up with stored
//! indexes, Lookup latency and the headword column's latency.
//!
//! ```text
//! OPENDICT_TEST_DICTS=<folder of .mdx files> cargo run --release -p opendict-core --example benchmark
//! ```
//!
//! Set `OPENDICT_BENCH_DATA` to a folder to keep the indexes there between runs, so a
//! second run measures Lookup without building them again.
//!
//! Prints counts and timings only, never Dictionary content. See `docs/benchmarks.md`.

use std::ops::ControlFlow;
use std::time::{Duration, Instant};

use opendict_core::{IndexState, Library};

/// Where in the index the sampled headwords start: Latin, kana and kanji.
const SAMPLE_KEYS: &[&str] = &[
    "a", "e", "k", "m", "s", "t", "あ", "か", "さ", "た", "な", "は", "ま", "や", "ら", "日", "中",
    "人", "大", "生",
];

/// Words typed letter by letter, as the headword column is asked while the reader types.
const TYPED: &[&str] = &[
    "understanding",
    "serendipity",
    "running",
    "たべる",
    "ことば",
    "中国語",
];

/// Misspelt queries: nothing starts with them, so close spellings are looked for.
const MISSPELT: &[&str] = &[
    "recieve",
    "acommodate",
    "definately",
    "seperately",
    "qwertyuiop",
    "たべろん",
    "こもれびび",
    "zzxxqq",
];

/// Patterns, with and without letters before the first wildcard.
const PATTERNS: &[&str] = &[
    "*ation", "*ology", "s?rif", "un*able", "*zzq*", "?a?e", "*食べ*", "*qx",
];

fn main() {
    let Some(folder) = std::env::var_os("OPENDICT_TEST_DICTS") else {
        eprintln!("Set OPENDICT_TEST_DICTS to a folder of MDict files.");
        std::process::exit(2);
    };
    let temporary = tempfile::tempdir().expect("a temporary data directory");
    let data = std::env::var_os("OPENDICT_BENCH_DATA")
        .map_or_else(|| temporary.path().to_owned(), std::path::PathBuf::from);
    let file = data.join("library.json");

    // First start: scan (opening every Dictionary lazily), then build every index.
    let started = Instant::now();
    let mut library = Library::load(&file).expect("load");
    library
        .add_folder(folder.as_ref())
        .expect("add the Library Folder");
    let scan = started.elapsed();
    let dictionaries = library.dictionaries().count();
    let entries: usize = library.dictionaries().map(|d| d.entry_count).sum();
    println!(
        "first scan: {dictionaries} dictionaries, {entries} headwords, {} ms",
        scan.as_millis()
    );

    let mut slowest = (Duration::ZERO, 0usize);
    let started = Instant::now();
    for job in library.index_jobs() {
        let count = job.entry_count();
        let one = Instant::now();
        let outcome = job.run(&mut |_| ControlFlow::Continue(()));
        library.finish_index(outcome);
        let took = one.elapsed();
        if took > slowest.0 {
            slowest = (took, count);
        }
    }
    let build = started.elapsed();
    let failed = library
        .dictionaries()
        .filter(|d| matches!(d.index, IndexState::Failed(_)))
        .count();
    let stored: u64 = std::fs::read_dir(data.join("indexes"))
        .map(|entries| {
            entries
                .filter_map(|e| e.ok()?.metadata().ok())
                .map(|m| m.len())
                .sum()
        })
        .unwrap_or(0);
    println!(
        "index build: {} ms in all ({:.0} headwords/ms), slowest {} ms for {} headwords, {failed} failed, {} MiB stored",
        build.as_millis(),
        entries as f64 / build.as_millis().max(1) as f64,
        slowest.0.as_millis(),
        slowest.1,
        stored / (1 << 20)
    );
    drop(library);

    // Later start: the stored indexes are reused.
    let started = Instant::now();
    let mut library = Library::load(&file).expect("load again");
    let restart = started.elapsed();
    let pending = library.index_jobs().len();
    println!(
        "later start: {} ms, {pending} dictionaries to index",
        restart.as_millis()
    );

    // Lookup: headwords sampled from every Dictionary, each asked as a Group of its own.
    let ids: Vec<String> = library.dictionaries().map(|d| d.id.clone()).collect();
    let mut sample = Vec::new();
    for id in ids {
        let group = library.create_group("benchmark").expect("a Group");
        library.set_in_group(&group, &[id], true).expect("a member");
        library.set_current_group(Some(&group)).expect("chosen");
        for key in SAMPLE_KEYS {
            let found = library.suggest(key, 2).items;
            sample.extend(found.into_iter().map(|item| item.headword));
        }
        library.delete_group(&group).expect("deleted");
    }
    let mut times = Vec::new();
    let (mut entries, mut failures) = (0, 0);
    for headword in &sample {
        let one = Instant::now();
        let answers = library.look_up(headword);
        times.push(one.elapsed());
        entries += answers.entries.len();
        failures += answers.failures.len();
    }
    report("look_up", &mut times);
    println!(
        "  {} lookups, {entries} entries, {failures} failures",
        sample.len()
    );

    // The headword column, as the interface asks for it: 100 suggestions a time.
    let suggest = |queries: &[String]| -> Vec<Duration> {
        queries
            .iter()
            .map(|query| {
                let one = Instant::now();
                std::hint::black_box(library.suggest(query, 100));
                one.elapsed()
            })
            .collect()
    };
    let typed: Vec<String> = TYPED
        .iter()
        .flat_map(|word| {
            word.char_indices()
                .map(|(at, c)| word[..at + c.len_utf8()].to_owned())
        })
        .collect();
    report("suggest, typing", &mut suggest(&typed));
    let owned = |queries: &[&str]| queries.iter().map(|q| (*q).to_owned()).collect::<Vec<_>>();
    report("suggest, misspelt", &mut suggest(&owned(MISSPELT)));
    report("suggest, pattern", &mut suggest(&owned(PATTERNS)));
}

fn report(what: &str, times: &mut [Duration]) {
    if times.is_empty() {
        println!("{what}: no samples");
        return;
    }
    times.sort();
    let micros = |d: Duration| d.as_secs_f64() * 1e6;
    let mean = times.iter().map(|&d| micros(d)).sum::<f64>() / times.len() as f64;
    println!(
        "{what}: median {:.0} µs, mean {mean:.0} µs, p95 {:.0} µs, max {:.0} µs",
        micros(times[times.len() / 2]),
        micros(times[times.len() * 95 / 100]),
        micros(times[times.len() - 1]),
    );
}
