import { beforeEach, describe, expect, it } from "vitest";
import { fakeShell, LEARNER, type FakeShell } from "../test/shell";
import { Lookup, PAGE_SIZE } from "./lookup";

let shell: FakeShell;
let lookup: Lookup;
let committed: string[];

function open(options?: Parameters<typeof fakeShell>[0]) {
  shell = fakeShell(options);
  lookup = new Lookup();
  committed = [];
  lookup.tell((headword) => committed.push(headword));
}

/** The headword on the page, or what kind of page it is. */
const page = () => {
  const { page } = lookup.get();
  return page.kind === "found" ? page.headword : page.kind;
};
const current = () => lookup.get().column.items[lookup.get().column.selected]?.headword;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => open());

describe("typing", () => {
  it("previews the first match without committing it", async () => {
    await lookup.ask("seren");
    expect(page()).toBe("serendipitous");
    expect(current()).toBe("serendipitous");
    expect(lookup.get().trail.words).toEqual([]);
    expect(committed).toEqual([]);
  });

  it("shows the headword index and a blank page for no text", async () => {
    await lookup.ask("serve");
    await lookup.ask(" ");
    expect(page()).toBe("blank");
    expect(lookup.get().column.browse).toBe(true);
    expect(lookup.get().column.selected).toBe(-1);
  });

  it("lists on a miss the headwords that follow, none of them current", async () => {
    await lookup.ask("serx");
    const { page, column } = lookup.get();
    expect(page).toMatchObject({ kind: "missing", query: "serx" });
    expect(page.kind === "missing" && page.next.map((item) => item.headword)).toEqual(["さくら", "たべる", "词典"]);
    expect(column.selected).toBe(-1);
  });
});

describe("answers out of order", () => {
  it("a slow answer to an earlier query changes neither column nor page", async () => {
    const release = shell.hold("suggest", ({ query }) => query === "serene");
    const slow = lookup.ask("serene");
    await lookup.ask("serve");
    await release();
    await slow;
    expect(lookup.get().column.query).toBe("serve");
    expect(page()).toBe("serve");
  });

  it("a slow page does not replace the one asked for after it", async () => {
    const release = shell.hold("look_up", ({ headword }) => headword === "serene");
    const slow = lookup.follow("serene");
    await lookup.follow("serve");
    await release();
    await slow;
    expect(page()).toBe("serve");
    expect(committed).toEqual(["serve"]);
    expect(lookup.get().trail.words).toEqual(["serve"]);
  });

  it("Enter waits for the suggestions of what is typed, not the ones still shown", async () => {
    await lookup.ask("serve");
    const release = shell.hold("suggest");
    const asking = lookup.ask("serene");
    const entering = lookup.enter();
    await release();
    await Promise.all([asking, entering]);
    expect(page()).toBe("serene");
    expect(committed).toEqual(["serene"]);
  });

  it("typing on after Enter leaves the word unchosen", async () => {
    const release = shell.hold("look_up", ({ headword }) => headword === "serve");
    const asking = lookup.ask("serve");
    const entering = lookup.enter();
    await settle();
    await lookup.ask("serene");
    await release();
    await Promise.all([asking, entering]);
    expect(page()).toBe("serene");
    expect(lookup.get().text).toBe("serene");
    expect(committed).toEqual([]);
  });

  it("typing on after Enter does so even before the suggestions are there", async () => {
    await lookup.follow("server");
    const release = shell.hold("suggest");
    const asking = lookup.ask("serene");
    const entering = lookup.enter();
    const typing = lookup.ask("serenex");
    await release();
    await Promise.all([asking, entering, typing]);
    expect(lookup.get().text).toBe("serenex");
    expect(committed).toEqual(["server"]);
  });

  it("headwords loaded for an earlier query are not added to the column", async () => {
    const words = Array.from({ length: 250 }, (_, i) => `a${String(i).padStart(3, "0")}`);
    open({ dictionaries: [{ ...LEARNER, words: [...words, "b"] }] });
    await lookup.ask("a");
    const release = shell.hold("suggest_after");
    const loading = lookup.more();
    await lookup.ask("b");
    await release();
    await loading;
    expect(lookup.get().column.items.map((item) => item.headword)).toEqual(["b"]);
  });

  it("holds under any order of answers: the page and the column are the last action's", async () => {
    // Every order in which four overlapping actions can be answered.
    const orders = (left: number[]): number[][] => (left.length === 0 ? [[]] : left.flatMap((n) => orders(left.filter((m) => m !== n)).map((rest) => [n, ...rest])));
    const queries = ["serendipity", "serene", "server", "serve"];
    for (const order of orders([0, 1, 2, 3])) {
      open();
      const releases = queries.map((query) => shell.hold("suggest", (args) => args.query === query));
      const asks = queries.map((query) => lookup.ask(query));
      for (const n of order) await releases[n]!();
      await Promise.all(asks);
      expect([lookup.get().column.query, page()], `answered in the order ${order}`).toEqual(["serve", "serve"]);
    }
  });
});

describe("choosing", () => {
  it("Enter commits the current suggestion and puts it in the field", async () => {
    await lookup.ask("seren");
    await lookup.move(1);
    expect(lookup.get().text).toBe("seren"); // moving only previews
    await lookup.enter();
    expect(lookup.get().text).toBe("serendipity");
    expect(committed).toEqual(["serendipity"]);
  });

  it("Enter on a miss keeps the headwords that follow on the page", async () => {
    await lookup.ask("serx");
    await lookup.enter();
    const { page, trail } = lookup.get();
    expect(page.kind === "missing" && page.next.length).toBe(3);
    expect(committed).toEqual([]);
    expect(trail.words).toEqual([]);
  });

  it("a followed word refreshes the column to where it stands", async () => {
    await lookup.ask("serve");
    await lookup.follow("serene");
    await settle();
    expect(lookup.get().column.query).toBe("serene");
    expect(current()).toBe("serene");
  });
});

describe("Back and Forward", () => {
  it("retrace the words visited without committing them again", async () => {
    await lookup.follow("serve");
    await lookup.follow("serene");
    await lookup.go(-1);
    expect([page(), lookup.get().text]).toEqual(["serve", "serve"]);
    await lookup.go(1);
    expect(page()).toBe("serene");
    expect(committed).toEqual(["serve", "serene"]);
  });

  it("Back right after Enter counts the word under way as visited", async () => {
    await lookup.follow("serve");
    const release = shell.hold("look_up", ({ headword }) => headword === "serene");
    void lookup.follow("serene");
    const back = lookup.go(-1);
    await release();
    await back;
    expect(page()).toBe("serve");
    expect(lookup.get().trail.words).toEqual(["serve", "serene"]);
  });
});

describe("Back from a page that is not a visited word", () => {
  const away = { "a miss": "serx", "a preview": "serene", "an empty field": "" };
  for (const [what, typed] of Object.entries(away)) {
    it(`returns to the last word visited after ${what}`, async () => {
      await lookup.follow("serve");
      await lookup.ask(typed);
      expect(lookup.get().away).toBe(true);
      await lookup.go(-1);
      expect([page(), lookup.get().text, lookup.get().away]).toEqual(["serve", "serve", false]);
      expect(lookup.get().trail.words).toEqual(["serve"]);
    });
  }

  it("quick presses go one word further each, however slow the pages are", async () => {
    for (const word of ["serve", "serene", "server"]) await lookup.follow(word);
    await lookup.ask("serx");
    const release = shell.hold("look_up");
    const backs = [lookup.go(-1), lookup.go(-1)];
    await release();
    await Promise.all(backs);
    expect(page()).toBe("serene");
  });

  it("a visited word that is gone from the Library is a place like any other", async () => {
    await lookup.follow("serve");
    await lookup.follow("serene");
    shell.kept.library.dictionaries.forEach((dictionary) => (dictionary.enabled = false));
    await lookup.again();
    expect(lookup.get().away).toBe(false);
  });
});

describe("moving through the column", () => {
  const words = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => `a${String(i).padStart(3, "0")}`);

  it("loads what follows at its end, and stops at the very last", async () => {
    open({ dictionaries: [{ ...LEARNER, words }] });
    await lookup.ask("a");
    await lookup.move(-1);
    expect(current()).toBe("a000");
    await lookup.move(PAGE_SIZE);
    expect(current()).toBe(`a${PAGE_SIZE}`);
    expect(page()).toBe(`a${PAGE_SIZE}`);
    await lookup.move(50);
    expect(current()).toBe(words.at(-1));
  });

  it("steps through the suggestions for what is typed, though they are still on their way", async () => {
    await lookup.ask("se");
    const release = shell.hold("suggest");
    const doing = [lookup.ask("serv"), lookup.move(1)];
    await release();
    await Promise.all(doing);
    expect([page(), current()]).toEqual(["server", "server"]);
    // Two steps are two, and typing on takes their place.
    const again = shell.hold("suggest");
    doing.push(lookup.ask("se"), lookup.move(1), lookup.move(1));
    await again();
    await Promise.all(doing);
    const third = lookup.get().column.items[2]!.headword;
    expect([page(), current()]).toEqual([third, third]);
    const last = shell.hold("suggest");
    doing.push(lookup.ask("seren"), lookup.move(1), lookup.ask("serv"));
    await last();
    await Promise.all(doing);
    expect([page(), current()]).toEqual(["serve", "serve"]);
  });

  it("does not offer again, in its place in the index, the base form that was put first", async () => {
    open({ dictionaries: [{ ...LEARNER, words: ["ran", ...words.map((word) => `r${word}`), "run", "rust"].sort() }] });
    await lookup.ask("ran");
    const offered = () => lookup.get().column.items.map((item) => item.headword);
    expect(offered().slice(0, 3)).toEqual(["ran", "run", "rust"]);
    open({ dictionaries: [{ ...LEARNER, words: ["ran", ...words.map((word) => `re${word}`), "run", "rust"].sort() }] });
    await lookup.ask("ran");
    expect(offered().slice(0, 3)).toEqual(["ran", "run", "rea000"]);
    await lookup.more();
    expect(offered().slice(-2)).toEqual([`re${words.at(-1)}`, "rust"]);
    expect(lookup.get().column.exhausted).toBe(true);
  });

  it("asks again after loading failed", async () => {
    open({ dictionaries: [{ ...LEARNER, words }] });
    await lookup.ask("a");
    shell.refuse("suggest_after", "the disk is gone");
    await lookup.more();
    expect(lookup.get().column.items).toHaveLength(PAGE_SIZE);
    shell.refuse("suggest_after");
    await lookup.more();
    expect(lookup.get().column.items).toHaveLength(words.length);
  });
});

describe("the page", () => {
  it("says why a Lookup failed, and the next one works", async () => {
    shell.refuse("look_up", "the index is gone");
    await lookup.ask("serve");
    expect(lookup.get().page).toEqual({ kind: "failed", reason: "the index is gone" });
    shell.refuse("look_up");
    await lookup.ask("serve");
    expect(page()).toBe("serve");
  });
});

describe("a reader faster than the answers", () => {
  type Act = [what: "ask" | "follow", word: string] | [what: "pick" | "move", by: number] | [what: "go", by: -1 | 1] | [what: "enter" | "again" | "reread"];
  const act = ([what, how]: Act) => (lookup[what] as (how?: unknown) => Promise<unknown>)(how);
  const MANY = Array.from({ length: 250 }, (_, i) => `a${String(i).padStart(3, "0")}`);

  /** No real time passes, so that a run goes the same way every time. */
  const pause = async (turns: number) => {
    for (; turns > 0; turns--) await null;
  };

  it("starting afresh, waits for nothing that came before", async () => {
    for (const how of ["ask", "follow", "preview"] as const) {
      open();
      await lookup.follow("server");
      const never = shell.hold("look_up", ({ headword }) => headword === "serve");
      void lookup.follow("serve");
      void lookup.enter();
      await settle();
      await lookup[how]("serene");
      expect(page(), how).toBe("serene");
      if (how === "ask") await lookup.enter();
      else await lookup.go(-1);
      expect(page(), how).toBe(how === "ask" ? "serene" : "server");
      await never();
      await settle();
      expect(page(), how).toBe(how === "ask" ? "serene" : "server");
      expect(committed, how).not.toContain("serve");
    }
  });

  /** Numbers from 0 up to `n`, the same for the same seed: a run that fails can be run again. */
  function dice(seed: number) {
    let state = seed;
    return (n: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
      mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
      return ((mixed ^ (mixed >>> 14)) >>> 0) % n;
    };
  }

  /** What the window comes to when `acts` are done one after the other, or (`roll`) at once with answers in any order and the Dictionaries asked anew in between. */
  async function outcome(many: boolean, before: Act[], acts: Act[], roll?: ReturnType<typeof dice>) {
    open(many ? { dictionaries: [{ ...LEARNER, words: MANY }] } : {});
    const slowly = async (acts: Act[]) => {
      for (const one of acts) {
        await act(one);
        await pause(200); // it is done when the page is there; the column may take longer
      }
    };
    await slowly(before);
    if (roll) {
      const wait = (n: number) => pause(roll(n));
      shell.slow(() => wait(80));
      const doing: Promise<unknown>[] = [];
      for (const one of acts) {
        doing.push(act(one));
        if (roll(4) === 0) doing.push(act([roll(2) === 0 ? "again" : "reread"]));
        await wait(40);
      }
      await Promise.all(doing);
    } else await slowly(acts);
    await settle();
    const { text, column, trail, away, word } = lookup.get();
    return { page: page(), text, current: current(), rows: column.query, trail, away, word, committed };
  }

  it("gets what a slow one does", async () => {
    for (let seed = 1; seed <= 200; seed++) {
      const roll = dice(seed);
      const one = <T,>(of: T[]) => of[roll(of.length)]!;
      const many = roll(3) === 0;
      const words = many ? ["a", "a1", "a120", "a240", "b"] : ["se", "ser", "serv", "serene", "serve", "seren", "serx", ""];
      const visited = many ? ["a001", "a130", "a249"] : ["serve", "serene", "server"];
      const afresh = (): Act => one<Act>([["ask", one(words)], ["ask", one(words)], ["follow", one(visited)], ["pick", roll(3)]]);
      const next = (): Act => one<Act>([["move", 1], ["move", 1], ["move", -1], ["move", 110], ["enter"], ["go", -1], ["go", 1]]);
      const before = [...visited.slice(0, 1 + roll(3)).map((word): Act => ["follow", word]), afresh(), ...Array.from({ length: roll(3) }, next)];
      const acts = [...(roll(3) === 0 ? [] : [afresh()]), ...Array.from({ length: 1 + roll(4) }, next)];
      const slow = await outcome(many, before, acts);
      expect(await outcome(many, before, acts, roll), `seed ${seed}: ${JSON.stringify({ before, acts })}`).toEqual(slow);
    }
  }, 30_000);
});

describe("the Dictionaries that answer change", () => {
  it("however far down the column is, it stays as long as it was", async () => {
    open({ dictionaries: [{ ...LEARNER, words: Array.from({ length: 450 }, (_, i) => `a${String(i).padStart(3, "0")}`) }] });
    for (const [query, selected] of [["a", 0], ["", -1]] as const) {
      await lookup.ask(query);
      await lookup.more();
      await lookup.more();
      await lookup.again();
      expect(lookup.get().column).toMatchObject({ selected, exhausted: false });
      expect(lookup.get().column.items).toHaveLength(3 * PAGE_SIZE);
    }
  });

  const LIST = Array.from({ length: 150 }, (_, i) => `a${String(i).padStart(3, "0")}`);

  it("while a chosen word is being looked up: it is still chosen", async () => {
    for (const change of ["again", "reread"] as const) {
      open();
      await lookup.follow("serve");
      const release = shell.hold("look_up", ({ headword }) => headword === "serene");
      const choosing = lookup.follow("serene");
      const changing = lookup[change]();
      await release();
      await Promise.all([choosing, changing]);
      expect([page(), lookup.get().text], change).toEqual(["serene", "serene"]);
      expect(committed, change).toEqual(["serve", "serene"]);
      expect(lookup.get().trail.words, change).toEqual(["serve", "serene"]);
    }
  });

  it("while a query is being answered: the query still gets its page", async () => {
    await lookup.follow("serve");
    const release = shell.hold("suggest", ({ query }) => query === "serene");
    const asking = lookup.ask("serene");
    const changing = [lookup.again(), lookup.reread()];
    await release();
    await Promise.all([asking, ...changing]);
    expect([page(), lookup.get().column.query]).toEqual(["serene", "serene"]);
  });

  /** Holds the first and the second call that `when` names apart. */
  function twice(command: Parameters<FakeShell["hold"]>[0], when: Parameters<FakeShell["hold"]>[1] = () => true) {
    const calls: unknown[] = [];
    const nth = (n: number) => shell.hold(command, (args) => when(args) && (calls.includes(args) || calls.push(args) > 0) && calls.indexOf(args) === n);
    return [nth(0), nth(1)] as const;
  }

  it("between Enter and the suggestions: Enter still chooses the first of them", async () => {
    const [first, second] = twice("suggest");
    const doing = [lookup.ask("seren"), lookup.enter(), lookup.again()];
    await first();
    await second();
    await Promise.all(doing);
    expect([page(), lookup.get().text]).toEqual(["serendipitous", "serendipitous"]);
    expect(committed).toEqual(["serendipitous"]);
  });

  it("between a word being chosen and Back: the word was visited, and Back goes to the one before it", async () => {
    const orders = (["again", "reread"] as const).flatMap((change) => [[change, "back"] as const, ["back", change] as const]);
    for (const order of orders) {
      open();
      await lookup.follow("server");
      await lookup.follow("serve");
      const [first, second] = twice("look_up", ({ headword }) => headword === "serene");
      const choosing = lookup.follow("serene");
      await settle();
      const doing = [choosing, ...order.map((what) => (what === "back" ? lookup.go(-1) : lookup[what]()))];
      await first();
      await second();
      await Promise.all(doing);
      expect(page(), order.join()).toBe("serve");
      expect(lookup.get().trail.words, order.join()).toEqual(["server", "serve", "serene"]);
      expect(committed, order.join()).toEqual(["server", "serve", "serene"]);
    }
  });

  it("the match on the page is gone: the page shows what the query finds now, and Enter chooses it", async () => {
    for (const [slow, then] of [[null], ["suggest"], ["look_up"], ["look_up", "again"], ["look_up", "reread"]] as const) {
      open({ dictionaries: [{ ...LEARNER, words: ["serendipitous"] }, { ...LEARNER, id: "other", words: ["serendipity"] }] });
      await lookup.ask("seren");
      expect(page()).toBe("serendipitous");
      shell.kept.library.dictionaries[0]!.enabled = false;
      const release = slow && shell.hold(slow);
      const doing = [lookup.again()];
      await settle();
      if (then) doing.push(lookup[then]());
      if (slow) doing.push(lookup.enter());
      await settle();
      await release?.();
      await Promise.all(doing);
      expect([page(), current()], `${slow} ${then}`).toEqual(["serendipity", "serendipity"]);
      expect(committed, `${slow} ${then}`).toEqual(slow ? ["serendipity"] : []);
    }
  });

  it("another order makes another page, since frames that move load again", async () => {
    await lookup.follow("serve");
    const before = lookup.get().page;
    const { library } = shell.kept;
    shell.kept.library = { ...library, dictionaries: library.dictionaries.toReversed() };
    await lookup.again();
    const { page } = lookup.get();
    if (before.kind !== "found" || page.kind !== "found") throw new Error("nothing found");
    const order = (entries: typeof page.entries) => entries.map((entry) => entry.dictionaryId);
    expect(order(page.entries)).toEqual(order(before.entries).toReversed());
    expect(page.id).not.toBe(before.id);
  });

  it("the page stays the same page, with what they add or take away", async () => {
    await lookup.follow("serve");
    const before = lookup.get().page;
    const { library } = shell.kept;
    shell.kept.library = { ...library, dictionaries: library.dictionaries.map((d) => ({ ...d, enabled: d.id === "learner" })) };
    await lookup.again();
    const { page } = lookup.get();
    expect(page.kind === "found" && page.entries.map((entry) => entry.dictionaryId)).toEqual(["learner"]);
    expect(page).toMatchObject({ kind: "found", id: before.kind === "found" ? before.id : "?" });
    await lookup.reread();
    expect(lookup.get().page).toMatchObject({ kind: "found", id: before.kind === "found" ? before.id : "?" });
    await lookup.follow("serene");
    expect(lookup.get().page).not.toMatchObject({ id: before.kind === "found" ? before.id : "?" });
  });

  it("the word on the page stays the current suggestion, however far down the column", async () => {
    open({ dictionaries: [{ ...LEARNER, words: LIST }] });
    await lookup.ask("a");
    await lookup.move(60);
    await lookup.move(60);
    expect([page(), current()]).toEqual(["a120", "a120"]);
    await lookup.again();
    expect([page(), current()]).toEqual(["a120", "a120"]);
  });
});

describe("the word the window is at", () => {
  it("is known as soon as the reader goes to it, whatever way that was", async () => {
    await lookup.ask("serve");
    expect(lookup.get().word).toBe("serve");
    const following = lookup.follow("serene");
    expect(lookup.get().word).toBe("serene");
    await following;
    await lookup.follow("server");
    await lookup.go(-1);
    expect(lookup.get().word).toBe("serene");
    await lookup.ask("");
    expect(lookup.get().word).toBeNull();
  });
});
