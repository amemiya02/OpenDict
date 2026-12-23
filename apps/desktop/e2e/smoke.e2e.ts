// End-to-end tests against the built app (Windows: WebView2 over the DevTools protocol).
//
//   npx tauri build --debug --no-bundle
//   npm run e2e
//
// They write a Library Folder with the fixture writer (the sample Library plus hostile
// "probe" Dictionaries), start the app on it with remote debugging enabled, and drive the
// real window. A local HTTP server stands in for the network: any request that reaches it
// from an Entry that was not allowed the network is a failure.

import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createSocket, type Socket } from "node:dgram";
import { createServer, type Server } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { release, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { chromium, type Browser, type Frame, type Page } from "playwright-core";

/** The Mini Window's settings for the run (see src-tauri/src/mini/settings.rs). */
const MINI_SHORTCUTS = { lookUpSelection: "Control+Shift+F9", showMainWindow: "Control+Shift+F10", watchClipboard: false };

const repo = resolve(import.meta.dirname, "../../..");
const targetDir = process.env.CARGO_TARGET_DIR ?? join(repo, "target");
const appPath = process.env.OPENDICT_APP ?? join(targetDir, "debug", process.platform === "win32" ? "opendict-desktop.exe" : "opendict-desktop");

let app: ChildProcess | undefined;
/** What the app was started with. */
let environment: NodeJS.ProcessEnv = {};
let browser: Browser | undefined;
let sink: Server | undefined;
/** A UDP socket standing in for a STUN server on the network. */
let stun: Socket | undefined;
/** Every UDP packet that reached the stand-in STUN server. */
const stunPackets: string[] = [];
/** How many connections were opened to the stand-in network (a preconnect opens one). */
let sinkConnections = 0;
/** Where "Wandering Probe" tries to go, and the connections opened to it. */
let elsewhere: Server | undefined;
let elsewhereConnections = 0;
const elsewhereRequests: string[] = [];
let page: Page;
let scratch = "";
/** Every request that reached the stand-in network, in order. */
const sinkRequests: string[] = [];

before(async () => {
  if (process.platform !== "win32") throw new Error("These tests drive WebView2 and run on Windows only.");
  scratch = mkdtempSync(join(tmpdir(), "opendict-e2e-"));
  const library = join(scratch, "library");

  sink = createServer((request, response) => {
    sinkRequests.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "text/plain", "Access-Control-Allow-Origin": "*" }).end("reached");
  });
  sink.on("connection", () => sinkConnections++);
  await new Promise<void>((done) => sink!.listen(0, "127.0.0.1", done));
  const address = sink.address();
  assert.ok(address && typeof address === "object");
  const sinkUrl = `http://127.0.0.1:${address.port}`;
  elsewhere = createServer((request, response) => {
    elsewhereRequests.push(request.url ?? "");
    response.writeHead(200, { "Content-Type": "text/plain" }).end("reached");
  });
  elsewhere.on("connection", () => elsewhereConnections++);
  await new Promise<void>((done) => elsewhere!.listen(0, "127.0.0.1", done));
  const elsewhereUrl = `http://127.0.0.1:${(elsewhere.address() as { port: number }).port}`;
  stun = createSocket("udp4");
  stun.on("message", (_message, from) => stunPackets.push(`${from.address}:${from.port}`));
  await new Promise<void>((done) => stun!.bind(0, "127.0.0.1", done));
  const stunAddress = `127.0.0.1:${stun.address().port}`;

  const cargo = (example: string, ...args: string[]) =>
    execFileSync("cargo", ["run", "-q", "-p", "opendict-mdict-fixture", "--example", example, "--", ...args], { cwd: repo, stdio: "inherit" });
  cargo("sample_library", library);
  cargo("probe_library", join(library, "probes"), sinkUrl, stunAddress, elsewhereUrl);
  writeFileSync(join(library, "notes.mdx"), "these are notes, not a dictionary");
  // Global shortcuts no other application is likely to hold, without Alt (whose release
  // would open the menu bar of whatever window is in front). They go when the app exits.
  mkdirSync(join(scratch, "data"), { recursive: true });
  mkdirSync(join(scratch, "exports"));
  writeFileSync(join(scratch, "data", "mini-window.json"), JSON.stringify(MINI_SHORTCUTS));

  // A free port of our own: other copies of the app may be under test at the same time.
  const port = await freePort();
  environment = {
    ...process.env,
    OPENDICT_LIBRARY_FOLDER: library,
    OPENDICT_DATA_DIR: join(scratch, "data"),
    // Word Books export here instead of asking where with the system dialog.
    OPENDICT_EXPORT_DIR: join(scratch, "exports"),
    // The folder the reader "chooses" when moving their data, without the system dialog.
    OPENDICT_PICK_FOLDER: join(scratch, "synced"),
    // A WebView2 browser of our own: instances sharing a user data folder share one
    // browser process, and with it the debugging port of whichever started first.
    WEBVIEW2_USER_DATA_FOLDER: join(scratch, "webview"),
    // The test build puts the DevTools port (and an English interface, so the test can
    // find controls by name) into every window's own WebView2 arguments.
    OPENDICT_E2E_DEBUG_PORT: String(port),
    // The same through WebView2's own variable, which some machines ignore.
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --lang=en-US`,
  };
  app = spawn(appPath, [], { env: environment, stdio: "inherit" });

  const deadline = Date.now() + 60_000;
  while (!browser) {
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    } catch (error) {
      if (app.exitCode !== null || app.signalCode !== null) {
        throw new Error(`the app at ${appPath} exited before its webview opened (code ${app.exitCode}, signal ${app.signalCode})`, { cause: error });
      }
      if (Date.now() > deadline) {
        // What is running, and whether a dialog (an error, a missing runtime) holds the app.
        try {
          console.error(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
            "Get-Process | Where-Object { $_.ProcessName -match 'opendict|msedgewebview2|WerFault' } | Format-Table ProcessName,Id,MainWindowTitle -AutoSize | Out-String -Width 200; " +
            "Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\" | Where-Object { $_.CommandLine -notmatch '--type=' } | ForEach-Object { $_.CommandLine }; " +
            "Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -eq " + port + " } | Format-Table -AutoSize | Out-String"], { encoding: "utf8" }));
        } catch { /* only a diagnostic */ }
        throw new Error(`the app at ${appPath} is running but its webview opened no debugging port ${port} within 60 s`, { cause: error });
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  // The main window; the Mini Window (mini.html) is the other page.
  // By its own address: at first the Mini Window may not have got to its yet.
  page = await pageOf((url) => /^https?:\/\/tauri\.localhost\/$/.test(url));
  await page.waitForLoadState();
  // CI's screen is far smaller than a desktop's; OPENDICT_E2E_VIEWPORT=WxH lays the page
  // out at another size to reproduce it. The size used is printed either way.
  const viewport = /^(\d+)x(\d+)$/.exec(process.env.OPENDICT_E2E_VIEWPORT ?? "");
  if (viewport) await page.setViewportSize({ width: Number(viewport[1]), height: Number(viewport[2]) });
  // The status line fills in once the Library has been opened. (On a slow runner the
  // webview may still be navigating to the app here; waitForFunction rides that out.)
  await page.waitForFunction(() => Boolean(document.querySelector("footer")?.textContent?.trim()), null, { timeout: 30_000 });
  const size = await page.evaluate(() => `${innerWidth}x${innerHeight} @${devicePixelRatio}x`).catch((error) => `unknown (${error})`);
  console.log("Main window viewport:", size);
});

after(async () => {
  await browser?.close().catch(() => {});
  if (app && app.exitCode === null) {
    const exited = new Promise((done) => app!.once("exit", done));
    app.kill();
    await exited;
  }
  sink?.close();
  stun?.close();
  elsewhere?.close();
  // WebView2's browser processes let go of their user data folder a moment after the app exits.
  if (scratch) rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 });
});

/** The app's page whose URL passes `wanted`, once it exists. */
async function pageOf(wanted: (url: string) => boolean): Promise<Page> {
  const context = browser!.contexts()[0]!;
  const deadline = Date.now() + 30_000;
  for (;;) {
    const found = context.pages().find((p) => wanted(p.url()));
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no such page among ${context.pages().map((p) => p.url()).join(", ")}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address() as { port: number };
  await new Promise((done) => probe.close(done));
  return port;
}

async function lookUp(headword: string) {
  const search = page.getByRole("combobox", { name: "Type a word" });
  // Key presses sent over DevTools are sometimes dropped when the field was focused by autoFocus
  // before DevTools attached; a real click first makes WebView2 deliver them.
  await search.click();
  await search.fill(headword);
  await search.press("Enter");
  await page
    .getByRole("heading", { level: 1, name: `【${headword}】` })
    .waitFor({ timeout: 10_000 })
    .catch(async (error: unknown) => {
      throw new Error(`No page for ${headword}. The window says: ${await page.locator("body").innerText()}`, { cause: error });
    });
}

/** Calls one of the shell's commands as the window's own interface does. */
async function invoke<T>(command: string, args: Record<string, unknown> = {}, from = page): Promise<T> {
  return from.evaluate(
    ([command, args]) =>
      (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: unknown) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke(command, args),
    [command, args] as const,
  ) as Promise<T>;
}

/**
 * Reads until it says what is wanted. The page shows a change at once, the shell a moment
 * later: it saves the change first and only then does its part.
 */
async function becomes<T>(wanted: T, read: () => Promise<T>) {
  const deadline = Date.now() + 5_000;
  let now = await read();
  while (!isDeepStrictEqual(now, wanted) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 50));
    now = await read();
  }
  assert.deepEqual(now, wanted);
}

/** Opens one of the app's own pages from the cover band. */
async function openPage(name: "Library" | "Settings") {
  const heading = page.getByRole("heading", { level: 1, name: `【${name}】` });
  if (!(await heading.isVisible())) await page.getByRole("button", { name, exact: true }).click();
  await heading.waitFor({ timeout: 10_000 });
}

/** What the status line has to tell the reader. */
const said = (text: string | RegExp) => page.getByRole("status").filter({ hasText: text });

/** The frame holding one Dictionary's Entry, once its document has loaded. */
async function entryFrame(dictionaryTitle: string): Promise<Frame> {
  // By section, named with the Dictionary's own title, not by the frame's translated title.
  const element = page.getByRole("region", { name: dictionaryTitle, exact: true }).locator("iframe");
  await element.waitFor({ timeout: 10_000 }).catch(async (error: unknown) => {
    throw new Error(`No frame for ${dictionaryTitle}. The page says: ${await page.locator("body").innerText()}`, { cause: error });
  });
  const frame = await (await element.elementHandle())!.contentFrame();
  assert.ok(frame, `the frame for ${dictionaryTitle} has a document`);
  await frame.waitForLoadState();
  return frame;
}

test("typing a headword shows its Entry in a sandboxed frame", async () => {
  await lookUp("serendipity");

  const frame = await entryFrame("Sample English Dictionary");
  await frame.getByText("Finding something good without looking for it.").waitFor({ timeout: 10_000 });
  assert.equal(await page.locator("iframe").first().getAttribute("sandbox"), "allow-scripts");
  assert.equal(
    await page.evaluate(() => document.querySelector("iframe")?.contentDocument ?? null),
    null,
    "the app must not be able to reach into the Entry frame (opaque origin)",
  );
  assert.equal(await frame.evaluate(() => document.querySelector("p.def")?.getAttribute("class")), "def", "the Entry keeps its own markup");
});

/** Starts recording every sound the app plays, and whether playback really started. */
async function watchSounds() {
  await page.evaluate(() => {
    const w = window as unknown as { __sounds?: string[] };
    if (w.__sounds) return;
    const sounds: string[] = (w.__sounds = []);
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
      const started = play.call(this);
      started.then(
        () => sounds.push(`played ${this.src}`),
        (error: unknown) => sounds.push(`refused ${this.src}: ${String(error)}`),
      );
      return started;
    };
  });
}

async function sounds(): Promise<string[]> {
  return page.evaluate(() => [...((window as unknown as { __sounds?: string[] }).__sounds ?? [])]);
}

async function waitForSound(count: number): Promise<string[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const heard = await sounds();
    if (heard.length >= count) return heard;
    if (Date.now() > deadline) assert.fail(`expected ${count} sounds, heard ${JSON.stringify(heard)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

test("a redirect chain lands on the real Entry", async () => {
  await lookUp("happy accident");

  const frame = await entryFrame("Sample English Dictionary");
  await frame.getByText("Finding something good without looking for it.").waitFor({ timeout: 10_000 });
});

test("clicking an entry:// link looks the linked headword up; an anchor link stays in the Entry", async () => {
  await lookUp("serendipity");
  let frame = await entryFrame("Sample English Dictionary");

  await frame.getByRole("link", { name: "top" }).click();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "【serendipity】");

  await frame.getByRole("link", { name: "serendipitous" }).click();
  await page.getByRole("heading", { level: 1, name: "【serendipitous】" }).waitFor({ timeout: 10_000 });
  frame = await entryFrame("Sample English Dictionary");
  await frame.getByText("Found by happy accident.").waitFor({ timeout: 10_000 });

  await frame.getByRole("link", { name: "serendipity" }).click();
  await page.getByRole("heading", { level: 1, name: "【serendipity】" }).waitFor({ timeout: 10_000 });
});

test("a sound:// link plays the Dictionary's audio, and so do Pronounce and Alt+P", async () => {
  await watchSounds();
  await lookUp("serendipity");
  const before = (await sounds()).length;
  const frame = await entryFrame("Sample English Dictionary");
  const key = new URL(frame.url()).pathname.split("/")[1];
  const expected = `played http://odentry.localhost/${key}/serendipity.wav`;

  await frame.getByRole("link", { name: "Listen" }).click();
  assert.equal((await waitForSound(before + 1))[before], expected);

  await page.getByRole("button", { name: /Pronounce/ }).click();
  assert.equal((await waitForSound(before + 2))[before + 1], expected);

  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("Alt+KeyP");
  assert.equal((await waitForSound(before + 3))[before + 2], expected);

  // With the focus inside the Entry, the frame reports the keys and the window answers them.
  await frame.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Alt+KeyP");
  assert.equal((await waitForSound(before + 4))[before + 3], expected);
});

test("an Entry shows the image from its MDD and the stylesheet beside its MDX, and its frame fits it", async () => {
  await lookUp("cat");

  const frame = await entryFrame("Sample Illustrated Dictionary");
  await frame.waitForFunction(() => (document.querySelector("img.pic") as HTMLImageElement | null)?.complete, null, { timeout: 10_000 });
  assert.equal(await frame.evaluate(() => (document.querySelector("img.pic") as HTMLImageElement).naturalWidth), 8, "the MDD image loads");
  assert.equal(
    await frame.evaluate(() => getComputedStyle(document.querySelector(".hw")!).color),
    "rgb(0, 128, 128)",
    "the stylesheet beside the MDX applies",
  );

  const documentHeight = await frame.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height));
  await page.waitForFunction(
    (expected) => Math.abs((document.querySelector('section[aria-label="Sample Illustrated Dictionary"] iframe') as HTMLElement).clientHeight - expected) <= 1,
    documentHeight,
    { timeout: 5_000 },
  );
});

test("an Entry uses the CJK reading font for its language and keeps authored fonts", async () => {
  await lookUp("食べる");
  const japanese = await entryFrame("サンプル国語辞典");
  const bodyFont = (frame: Frame) => frame.locator("body").evaluate((body) => getComputedStyle(body).fontFamily);
  assert.match(await bodyFont(japanese), /^"Noto Sans JP",/);

  await lookUp("serendipity");
  const marked = await entryFrame("Sample English Dictionary");
  await marked.locator("body").evaluate((body) => body.setAttribute("lang", "zh-CN"));
  assert.match(await bodyFont(marked), /^"Noto Sans SC",/);
  assert.equal(await marked.locator(".def").evaluate((entry) => getComputedStyle(entry).fontFamily), "serif");

  await marked.locator("body").evaluate((body) => body.setAttribute("lang", "zh-TW"));
  assert.match(await bodyFont(marked), /^"Noto Sans TC",/);
});

test("an Entry's scripts run but cannot reach the app, stored data, other Dictionaries or the network", async () => {
  // The last thing the probe does is to talk to the app's window. Until then the test keeps
  // out of its frame: Playwright looks into one with a user gesture, as if the reader clicked.
  await page.evaluate(() => {
    (window as unknown as { __probed: Promise<void> }).__probed = new Promise((resolve, reject) => {
      addEventListener("message", ({ data }) => (data as { opendict?: unknown }).opendict === "escape" && resolve());
      setTimeout(() => reject(new Error("the probe did not finish")), 30_000);
    });
  });
  await lookUp("probe");
  await page.evaluate(() => (window as unknown as { __probed: Promise<void> }).__probed);
  // The keyboard stayed where the reader was.
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "combobox");

  const frame = await entryFrame("Probe");
  await frame.locator("#probe[data-done]").waitFor({ timeout: 5_000 });
  const results = JSON.parse((await frame.locator("#probe").textContent()) ?? "{}") as Record<string, string>;
  console.log("What the probe Entry could do:", JSON.stringify(results, null, 2));

  // Scripts run, on an opaque origin.
  assert.equal(results.origin, "null");
  // No IPC route answers. (WebView2 injects Tauri's bootstrap into frames, so it is there.)
  for (const route of ["invokeLookUp", "invokeSetAllowNetwork", "fetch http://ipc.localhost/set_allow_network", "fetch ipc://localhost/set_allow_network"]) {
    if (results[route] !== undefined) assert.ok(!results[route]!.startsWith("answered"), `${route}: ${results[route]}`);
  }
  // Not the app's document or storage, nor any of its own.
  for (const route of ["parentDocument", "topDocument", "parentLocalStorage", "localStorage", "cookie"]) {
    assert.ok(results[route]!.startsWith("blocked"), `${route}: ${results[route]}`);
  }
  // Not this or another Dictionary's files by script, and not the network.
  for (const route of ["fetchOwnResource", "fetchOtherDictionary", "fetchSink", "image", "webSocket"]) {
    assert.ok(!results[route]!.startsWith("answered"), `${route}: ${results[route]}`);
  }
  assert.ok(!results.topNavigation!.startsWith("allowed"), `topNavigation: ${results.topNavigation}`);
  // No peer connection, from this window or from any frame it makes.
  for (const route of ["rtcWindow", "rtcFrameInEntry", "rtcFrameIndexed", "rtcFrameContentWindow", "rtcFrameSrcdoc"]) {
    assert.ok(/^(no constructor|blocked)/.test(results[route] ?? ""), `${route}: ${results[route]}`);
  }
  // Nor from a script inside a frame with a document of its own, which did run.
  assert.equal(results.rtcInsideSrcdoc, 'answered: "no constructor"');
  // The app's own listeners stayed out of its hands, and the keys it made up pressed nothing.
  assert.equal(results.stolenListeners, "victim");
  assert.equal(await page.getByRole("dialog").count(), 0);
  // The link and sound it sent without a click were ignored.
  assert.equal(results.unpromptedLink, "sent");
  assert.equal(await page.getByRole("heading", { level: 1 }).innerText(), "【probe】");
  assert.ok(!(await sounds()).some((sound) => sound.includes("networked")), JSON.stringify(await sounds()));

  // Meanwhile "Wandering Probe" navigated its own frame to the network. Whatever the
  // frames tried, nothing reached the network.
  await new Promise((r) => setTimeout(r, 2000));
  assert.deepEqual(sinkRequests, [], "nothing reached the network");
  assert.deepEqual(stunPackets, [], "no packet reached the STUN server");
  // Known gap: a frame's blocked attempt to navigate itself, and a preconnect its script
  // asks for, still have WebView2 open a connection to that host (no request is sent on
  // it). Reported, not prevented: no policy covers either.
  console.log(`Connections: ${sinkConnections} to the probes' network, ${elsewhereConnections} by the scripts' own doing`);
  assert.deepEqual(elsewhereRequests, [], "the wandering frame reached nothing");
  assert.equal(sinkConnections, 0, "no connection was opened to the network, not even a preconnect");
  const wandering = page.getByRole("region", { name: "Wandering Probe", exact: true }).locator("iframe");
  assert.ok(!(await (await wandering.elementHandle())!.contentFrame())!.url().startsWith("http://127.0.0.1"), "the frame did not leave");

  // Nothing a frame tried changed a preference: no probe has network access.
  const { entries } = await invoke<{ entries: { dictionaryTitle: string; allowNetwork: boolean }[] }>("look_up", { headword: "probe" });
  assert.deepEqual(
    entries.map((e) => [e.dictionaryTitle, e.allowNetwork]),
    [["Networked Probe", false], ["Probe", false], ["Wandering Probe", false]],
  );
});

test("a Dictionary reaches the network only once the reader allows it from its section header", async () => {
  await lookUp("probe");
  await entryFrame("Networked Probe");
  await new Promise((r) => setTimeout(r, 1000));
  assert.ok(!sinkRequests.some((url) => url.startsWith("/allowed.png")), "blocked by default");

  const networkSwitch = page.getByRole("region", { name: "Networked Probe", exact: true }).getByRole("button", { name: "Allow network access" });
  assert.equal(await networkSwitch.getAttribute("aria-pressed"), "false");
  await networkSwitch.click();

  const deadline = Date.now() + 10_000;
  while (!sinkRequests.some((url) => url.startsWith("/allowed.png"))) {
    if (Date.now() > deadline) assert.fail(`the allowed Dictionary did not reach the network; requests: ${JSON.stringify(sinkRequests)}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  const frame = await entryFrame("Networked Probe");
  await frame.waitForFunction(() => (document.getElementById("remote") as HTMLImageElement | null)?.complete, null, { timeout: 5_000 });
});

test("the thumb index jumps between the Dictionaries on the page and follows the scrolling", async () => {
  await lookUp("thumb");
  const rail = page.getByRole("navigation", { name: "Jump to dictionary" });
  const notches = rail.getByRole("link");
  const titles = ["Sample English Dictionary", "Sample Illustrated Dictionary", "サンプル国語辞典"];
  assert.deepEqual(
    await notches.evaluateAll((links) => links.map((link) => link.querySelector("span")?.textContent)),
    titles,
    "one notch per answering Dictionary, in page order",
  );
  const head = page.getByRole("heading", { level: 1 }).locator("..");
  assert.match(await head.innerText(), /【thumb】\s*\/θʌm\/\s*in 3 of 6 dictionaries/, "the page head: headword, pronunciation, answers");
  for (const title of titles) await entryFrame(title);
  // Every frame has sized itself to its Entry, each taller than the window.
  await page.waitForFunction(
    () => [...document.querySelectorAll("main iframe")].every((frame) => frame.clientHeight > document.querySelector("main")!.clientHeight),
    null,
    { timeout: 10_000 },
  );
  /** Waits until the section's head is at the top of the scrolling page, give or take its margin. */
  const reaches = (title: string) =>
    page
      .waitForFunction(
        (title) => {
          const main = document.querySelector("main")!;
          const section = document.querySelector(`section[aria-label="${title}"]`)!;
          return Math.abs(section.getBoundingClientRect().top - main.getBoundingClientRect().top) <= 16;
        },
        title,
        { timeout: 5_000 },
      )
      .catch(async (error: unknown) => {
        const at = await page.evaluate(() => document.querySelector("main")!.scrollTop);
        throw new Error(`${title} did not reach the top of the page (scrolled to ${at})`, { cause: error });
      });
  const current = (title: string) => rail.getByRole("link", { name: title, exact: false }).and(rail.locator('[aria-current="true"]')).waitFor({ timeout: 5_000 });
  await current(titles[0]!);

  await notches.nth(1).click();
  await reaches(titles[1]!);
  await current(titles[1]!);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), titles[1], "focus moves to the section");

  await page.keyboard.press("Alt+3");
  await reaches(titles[2]!);
  await current(titles[2]!);
  if (process.env.OPENDICT_E2E_THUMB_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_THUMB_SCREENSHOT });

  // Scrolling by hand back to the top: the first notch is current again.
  await page.locator("main").hover();
  await page.mouse.wheel(0, -100_000);
  await page.waitForFunction(() => document.querySelector("main")!.scrollTop === 0, null, { timeout: 5_000 });
  await current(titles[0]!);
});

test("the Library view lists the Dictionaries, and a disabled one stops answering", async () => {
  await openPage("Library");
  const rows = page.getByRole("list", { name: "Dictionaries" }).getByRole("listitem");
  const names = await rows.allInnerTexts();
  const position = (list: string[], title: string) => list.findIndex((name) => name.includes(title));
  assert.equal(names.length, 6, `six Dictionaries, got ${JSON.stringify(names)}`);
  const japanese = position(names, "サンプル国語辞典");
  assert.ok(position(names, "Sample English Dictionary") < japanese, "in Library order");
  assert.match(await page.getByRole("listitem").filter({ hasText: "notes.mdx" }).innerText(), /Not a dictionary file/);
  if (process.env.OPENDICT_E2E_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_SCREENSHOT });

  await page.getByRole("checkbox", { name: "Enable Sample English Dictionary" }).click();
  await page.getByRole("checkbox", { name: "Enable Sample English Dictionary", checked: false }).waitFor({ timeout: 10_000 });
  // Its grip moves a Dictionary with the arrow keys, and by dragging.
  await page.getByRole("button", { name: "Move サンプル国語辞典" }).press("ArrowUp");
  await rows.nth(japanese - 1).filter({ hasText: "サンプル国語辞典" }).waitFor({ timeout: 10_000 });
  const grip = (await page.getByRole("button", { name: "Move サンプル国語辞典" }).boundingBox())!;
  const top = (await rows.first().boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2, top.y + 4, { steps: 6 });
  await page.mouse.up();
  await rows.first().filter({ hasText: "サンプル国語辞典" }).waitFor({ timeout: 10_000 });
  await said("サンプル国語辞典 moved.").getByRole("button", { name: "Undo" }).click();
  await rows.nth(japanese - 1).filter({ hasText: "サンプル国語辞典" }).waitFor({ timeout: 10_000 });

  const search = page.getByRole("combobox", { name: "Type a word" });
  await search.fill("serendipity");
  await search.press("Enter");
  await page.getByText("Nothing found for “serendipity”.").waitFor({ timeout: 10_000 });

  await openPage("Library");
  await page.getByRole("checkbox", { name: "Enable Sample English Dictionary" }).click();
  await page.getByRole("checkbox", { name: "Enable Sample English Dictionary", checked: true }).waitFor({ timeout: 10_000 });
  await search.fill("serendipity");
  await search.press("Enter");
  await page.locator("iframe").waitFor({ timeout: 10_000 });
});

test("the headword column suggests as the reader types and the keyboard browses it", async () => {
  const search = page.getByRole("combobox", { name: "Type a word" });
  const column = page.getByRole("listbox", { name: "Headwords" });
  const heading = page.getByRole("heading", { level: 1 });

  // An empty field shows the headword index to browse.
  await search.click();
  await search.fill("");
  const apple = column.getByRole("option", { name: "apple", exact: true });
  await apple.waitFor({ timeout: 10_000 });
  assert.equal(await apple.innerText(), "apple");
  assert.match(await column.getByRole("option", { name: "thumb, in 3 dictionaries" }).innerText(), /3 dictionaries$/);
  const index = await column.getByRole("option").evaluateAll((options) => options.map((o) => (o as HTMLElement).dataset.headword));
  assert.deepEqual(index, ["apple", "apples", "cat", "happy accident", "probe", "serendipities", "serendipitous", "serendipity", "thumb", "食べる"]);
  await page.getByRole("heading", { name: "Headword index" }).waitFor({ timeout: 10_000 });

  // Typing suggests by prefix, shows the first match at once, and the column carries on.
  await search.pressSequentially("app");
  await column.getByRole("option", { name: "apple", exact: true, selected: true }).waitFor({ timeout: 10_000 });
  await page.getByRole("heading", { name: "Suggestions" }).waitFor({ timeout: 10_000 });
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "【apple】", null, { timeout: 10_000 });

  await search.press("ArrowDown");
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "【apples】", null, { timeout: 10_000 });
  await search.press("ArrowDown");
  await search.press("Enter");
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "【cat】", null, { timeout: 10_000 });
  assert.equal(await search.inputValue(), "cat");
  assert.equal(await heading.count(), 1);
  if (process.env.OPENDICT_E2E_COLUMN_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_COLUMN_SCREENSHOT });
});

test("in the dark theme Entries are recoloured unless shown as authored; text size and zoom adjust; all are kept", async () => {
  const openReading = async () => {
    await openPage("Settings");
    const reading = page.getByRole("region", { name: "Reading" });
    await reading.waitFor({ timeout: 10_000 });
    return reading;
  };
  const frameFilter = () =>
    page.evaluate(() => getComputedStyle(document.querySelector('section[aria-label="Sample English Dictionary"] iframe')!).filter);

  let reading = await openReading();
  await reading.getByRole("radio", { name: "Dark" }).check();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--paper").trim()), "#111a30", "bookcloth navy");
  // The shell gave the window the theme as well, so its native frame (and Mica) match the page.
  await becomes("dark", () => invoke<string>("plugin:window|theme", { label: "main" }));
  await reading.getByRole("button", { name: "Larger text" }).click();
  await reading.getByRole("button", { name: "Larger text" }).click();
  await reading.getByText("18 px").waitFor({ timeout: 5_000 });
  if (process.env.OPENDICT_E2E_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_SCREENSHOT.replace(/\.png$/, "-reading-dark.png") });

  await lookUp("serendipity");
  const frame = await entryFrame("Sample English Dictionary");
  assert.match(await frameFilter(), /invert/, "recoloured by default");
  // From outside: the Entry document keeps its own colours, and takes the reader's text size.
  assert.equal(await frame.evaluate(() => getComputedStyle(document.documentElement).fontSize), "18px");
  if (process.env.OPENDICT_E2E_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_SCREENSHOT.replace(/\.png$/, "-dark.png") });

  const section = page.getByRole("region", { name: "Sample English Dictionary", exact: true });
  await section.getByRole("button", { name: "Show as authored" }).click();
  await page.waitForFunction(
    () => getComputedStyle(document.querySelector('section[aria-label="Sample English Dictionary"] iframe')!).filter === "none",
    null,
    { timeout: 5_000 },
  );
  if (process.env.OPENDICT_E2E_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_SCREENSHOT.replace(/\.png$/, "-as-authored.png") });

  // Page zoom: the whole window, Entry frames included.
  const ratio = await page.evaluate(() => devicePixelRatio);
  await page.getByRole("main").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("Control+Equal");
  await page.waitForFunction((before) => Math.abs(devicePixelRatio / before - 1.1) < 0.02, ratio, { timeout: 5_000 });

  // Everything is kept in the reader's preferences.
  const kept = async () => (await invoke<{ value: object }>("appearance")).value;
  await becomes({ theme: "dark", allAsAuthored: false, textSize: 18, zoom: 110 }, kept);
  await becomes(true, async () => {
    const { entries } = await invoke<{ entries: { dictionaryTitle: string; asAuthored: boolean }[] }>("look_up", { headword: "serendipity" });
    return entries.find((e) => e.dictionaryTitle === "Sample English Dictionary")?.asAuthored;
  });

  // Back as it was, for the tests after this one.
  await page.keyboard.press("Control+Digit0");
  await page.waitForFunction((before) => Math.abs(devicePixelRatio - before) < 0.01, ratio, { timeout: 5_000 });
  await section.getByRole("button", { name: "Show as authored" }).click();
  reading = await openReading();
  await reading.getByRole("button", { name: "Smaller text" }).click();
  await reading.getByRole("button", { name: "Smaller text" }).click();
  await reading.getByRole("radio", { name: "Light" }).check();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  if (process.env.OPENDICT_E2E_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_SCREENSHOT.replace(/\.png$/, "-reading-light.png") });
  await reading.getByRole("group", { name: "Theme" }).getByRole("radio", { name: "Follow system" }).check();
  await becomes({ theme: "system", allAsAuthored: false, textSize: 16, zoom: 100 }, kept);
  await lookUp("serendipity"); // back on the page
});

test("a word saved with Ctrl+D goes into the Word Book, keeps a note and exports to CSV and TSV", async () => {
  await lookUp("serendipity");
  await page.getByRole("button", { name: "Add to Word Book", pressed: false }).waitFor({ timeout: 10_000 });

  await page.keyboard.press("Control+d");
  await page.getByRole("button", { name: "In Word Book", pressed: true }).waitFor({ timeout: 10_000 });
  const screenshot = process.env.OPENDICT_E2E_WORDBOOK_SCREENSHOT;
  if (screenshot) await page.screenshot({ path: screenshot.replace(/\.png$/, "-page.png") });

  await page.getByRole("button", { name: "Word Book", exact: true }).click();
  await page.getByRole("button", { name: "Manage", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "【Word Book】" }).waitFor({ timeout: 10_000 });
  const column = page.getByRole("listbox", { name: "Headwords" });
  assert.deepEqual(await column.getByRole("option").evaluateAll((options) => options.map((o) => (o as HTMLElement).dataset.headword)), ["serendipity"]);
  const note = page.getByRole("textbox", { name: "Note for serendipity" });
  await note.fill("Finding a book I was not looking for, in a shop.");
  await note.press("Enter");
  if (screenshot) await page.screenshot({ path: screenshot });

  await page.getByRole("button", { name: "Export as CSV…" }).click();
  const file = join(scratch, "exports", "Word Book.csv");
  await said(file).waitFor({ timeout: 10_000 });
  const [header, row, ...rest] = readFileSync(file, "utf8").split("\n");
  assert.equal(header, "\uFEFFHeadword,Note,Dictionary,Added", "marked as UTF-8, which Excel needs");
  assert.match(row!, /^serendipity,"Finding a book I was not looking for, in a shop\.",Sample English Dictionary,\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(rest, [""]);
  await page.getByRole("button", { name: "Export as TSV…" }).click();
  const tabs = join(scratch, "exports", "Word Book.tsv");
  await said(tabs).waitFor({ timeout: 10_000 });
  assert.match(readFileSync(tabs, "utf8"), /^serendipity\tFinding a book I was not looking for, in a shop\.\t/m);
});

test("History lists committed Lookups, and Back and Forward retrace them", async () => {
  const search = page.getByRole("combobox", { name: "Type a word" });
  const column = page.getByRole("listbox", { name: "Headwords" });
  const onPage = (headword: string) =>
    page.waitForFunction((word) => document.querySelector("h1")?.textContent === `【${word}】`, headword, { timeout: 10_000 });

  await lookUp("apple");
  await lookUp("cat");

  await search.press("Alt+ArrowLeft");
  await onPage("apple");
  assert.equal(await search.inputValue(), "apple");
  await page.getByRole("button", { name: "Forward" }).click();
  await onPage("cat");

  // Back from a word that is not there returns to the last one that was.
  await search.fill("zzz");
  await search.press("Enter");
  await onPage("zzz");
  await page.getByRole("button", { name: "Back" }).click();
  await onPage("cat");

  await page.getByRole("button", { name: "History", exact: true }).click();
  await column.getByRole("option", { name: "cat", exact: true }).waitFor({ timeout: 10_000 });
  const history = await column.getByRole("option").evaluateAll((options) => options.map((o) => (o as HTMLElement).dataset.headword));
  assert.deepEqual(history.slice(0, 2), ["cat", "apple"]);
  if (process.env.OPENDICT_E2E_HISTORY_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_HISTORY_SCREENSHOT });
  await page.getByRole("button", { name: "Suggestions" }).click();
});

test("a Group made in the Library is switched from the cover band, and a miss points back to the whole Library", async () => {
  const search = page.getByRole("combobox", { name: "Type a word" });
  const onPage = (headword: string) =>
    page.waitForFunction((word) => document.querySelector("h1")?.textContent === `【${word}】`, headword, { timeout: 10_000 });

  await openPage("Library");
  await page.getByRole("button", { name: "New Group…" }).click();
  await page.getByLabel("Group name", { exact: true }).fill("日本語");
  await page.getByLabel("Group name", { exact: true }).press("Enter");
  const tick = page.getByRole("checkbox", { name: "サンプル国語辞典 is in Group 日本語" });
  await tick.click();
  await page.getByRole("checkbox", { name: "サンプル国語辞典 is in Group 日本語", checked: true }).waitFor({ timeout: 10_000 });
  await page.getByRole("list", { name: "日本語" }).waitFor({ timeout: 10_000 });
  if (process.env.OPENDICT_E2E_GROUPS_SCREENSHOT) {
    await page.screenshot({ path: process.env.OPENDICT_E2E_GROUPS_SCREENSHOT.replace(/\.png$/, "-library.png"), fullPage: true });
  }

  const switcher = page.getByRole("combobox", { name: "Current Group" });
  await search.fill("thumb");
  await search.press("Enter");
  await onPage("thumb");
  await switcher.selectOption({ label: "日本語" });
  // The word stays; only the Group's one Dictionary answers now.
  await page.getByText("in 1 of 1 dictionary").waitFor({ timeout: 10_000 });
  await onPage("thumb");
  assert.equal(await page.getByRole("region").count(), 1);

  await search.fill("serendipity");
  const offer = page.getByRole("button", { name: "“serendipity” is in Group “All dictionaries”" });
  await offer.waitFor({ timeout: 10_000 });
  if (process.env.OPENDICT_E2E_GROUPS_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_GROUPS_SCREENSHOT });
  await offer.click();
  // The no-match page has the same heading: wait for the Entries themselves.
  await page.getByRole("region", { name: "Sample English Dictionary" }).waitFor({ timeout: 10_000 });
  await onPage("serendipity");
  assert.equal(await switcher.inputValue(), "");
});

test("the window has the system's own title bar controls, Mica on Windows 11, and stays usable when narrow", async () => {
  // The system draws the title bar and its controls; on Windows 11 Mica shows through the column.
  const decorated = await page.evaluate(() =>
    (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: object) => Promise<boolean> } }).__TAURI_INTERNALS__.invoke(
      "plugin:window|is_decorated",
      { label: "main" },
    ),
  );
  assert.equal(decorated, true, "native window controls");
  const windows11 = Number(release().split(".")[2]) >= 22000;
  const material = await page.evaluate(() => document.documentElement.dataset.material ?? null);
  assert.equal(material, windows11 ? "mica" : null, "Mica exactly where Windows has it");
  if (windows11) {
    const grounds = await page.evaluate(() => ({
      body: getComputedStyle(document.body).backgroundColor,
      column: getComputedStyle(document.querySelector("aside")!).backgroundColor,
      main: getComputedStyle(document.querySelector("main")!.parentElement!).backgroundColor,
    }));
    assert.equal(grounds.body, "rgba(0, 0, 0, 0)", "the window is clear for Mica");
    assert.match(grounds.column, /color\(srgb [\d. ]+ \/ 0\.65\)|rgba\(.*0\.65\)/, `the column lets Mica through (${grounds.column})`);
    assert.doesNotMatch(grounds.main, /rgba\(0, 0, 0, 0\)|\/ 0\)/, "the page stays solid");
  }

  await page.getByRole("button", { name: "Suggestions", exact: true }).click();
  await lookUp("thumb");
  const cdp = await page.context().newCDPSession(page);
  const narrow = async (width: number) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 700, deviceScaleFactor: 0, mobile: false });
    await page.waitForFunction((width) => window.innerWidth === width, width);
  };
  const box = (selector: string) =>
    page.evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const { x, width } = element.getBoundingClientRect();
      return { x, width, display: getComputedStyle(element).display, position: getComputedStyle(element).position };
    }, selector);
  const column = page.getByRole("complementary", { name: "Headword column" });
  const toggle = page.getByRole("button", { name: "Show or hide the headword column" });
  try {
    await narrow(1000);
    assert.equal((await box('nav[aria-label="Jump to dictionary"]'))?.width, 46, "at 1100px and below the thumb index is notches only");
    assert.equal((await box('nav[aria-label="Jump to dictionary"] a span'))?.display, "none", "no captions");
    assert.equal((await box("aside"))?.width, 264);
    assert.equal(await toggle.isVisible(), false, "no toggle while the column fits");

    await narrow(800);
    assert.equal((await box("aside"))?.width, 200, "at 860px and below the column narrows");

    await narrow(600);
    assert.equal(await column.isVisible(), false, "at 620px and below the column leaves the page");
    assert.equal(await toggle.isVisible(), true, "a toggle in the cover band brings it back");
    const commands = page.getByRole("button", { name: "Commands" });
    assert.equal(await commands.getByText("Commands").isVisible(), true, "the Commands label stays visible");
    assert.equal(await commands.locator("kbd").isVisible(), false, "the keyboard hint yields space to the label");
    assert.ok(((await box("main")) ?? { width: 0 }).width > 500, "the page takes the width");
    for (const name of ["Back", "Forward"]) {
      const button = page.getByRole("button", { name, exact: true });
      if ((await button.count()) > 0) assert.equal(await button.isVisible(), true, `${name} stays`);
    }

    await toggle.click();
    await column.waitFor({ state: "visible" });
    const overlay = await box("aside");
    assert.equal(overlay?.position, "fixed", "the column lies over the page");
    assert.equal(overlay?.x, 0);
    if (process.env.OPENDICT_E2E_NARROW_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_NARROW_SCREENSHOT });
    const other = column.getByRole("option").filter({ hasNotText: "thumb" }).first();
    const word = await other.getAttribute("data-headword");
    await other.click();
    await page.getByRole("heading", { level: 1, name: `【${word}】` }).waitFor({ timeout: 10_000 });
    await column.waitFor({ state: "hidden" });

    // Typing brings the column up over the page; Esc puts it away.
    const search = page.getByRole("combobox", { name: "Type a word" });
    await search.click();
    await search.fill("ser");
    await column.waitFor({ state: "visible" });
    await search.press("Escape");
    await column.waitFor({ state: "hidden" });
  } finally {
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await cdp.detach();
  }
});

/**
 * Presses keys at the operating system's level (as the reader's keyboard does), so that
 * global shortcuts see them: down in order, then up in reverse. Virtual-key codes.
 */
function pressKeys(...keys: number[]) {
  const send = (key: number, up: boolean) => `[OpenDictE2E.Keys]::keybd_event(${key}, 0, ${up ? 2 : 0}, [UIntPtr]::Zero)`;
  const script = [
    `Add-Type -Namespace OpenDictE2E -Name Keys -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);'`,
    ...keys.map((key) => send(key, false)),
    "Start-Sleep -Milliseconds 60",
    ...[...keys].reverse().map((key) => send(key, true)),
  ].join("; ");
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
}

/** The text on the system clipboard (empty when it holds none). Reads only. */
function clipboardText(): string {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-Clipboard -Raw"], { encoding: "utf8" });
}

const VK = { CONTROL: 0x11, SHIFT: 0x10, F9: 0x78, F10: 0x79 };

async function waitUntil(what: string, check: () => Promise<boolean>) {
  const deadline = Date.now() + 10_000;
  while (!(await check())) {
    if (Date.now() > deadline) assert.fail(`timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test("the global shortcut looks the selection up in the Mini Window, and Esc closes it and gives focus back", async () => {
  const mini = await pageOf((url) => url.endsWith("/mini.html"));
  // WebView2 keeps a hidden window's page "visible"; the window itself says whether it shows.
  const shown = () =>
    mini.evaluate(() =>
      (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: object) => Promise<boolean> } }).__TAURI_INTERNALS__.invoke(
        "plugin:window|is_visible",
        { label: "mini" },
      ),
    );
  assert.equal(await shown(), false, "the Mini Window waits hidden");

  // The reader selects a word in the main window (standing in for any application) ...
  const search = page.getByRole("combobox", { name: "Type a word" });
  await search.click();
  await search.fill("serendipity");
  // ... which the shortcut for the main window brings to the front first.
  pressKeys(VK.CONTROL, VK.SHIFT, VK.F10);
  await waitUntil("the main window is in front", () => page.evaluate(() => document.hasFocus()));
  await search.selectText();
  const clipboardBefore = clipboardText();

  // Where the selected word is on screen, in physical pixels.
  const selection = await page.evaluate(async () => {
    const invoke = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: object) => Promise<{ x: number; y: number }> } })
      .__TAURI_INTERNALS__.invoke;
    const origin = await invoke("plugin:window|inner_position", { label: "main" });
    const box = document.querySelector('[role="combobox"]')!.getBoundingClientRect();
    const scale = window.devicePixelRatio;
    return { left: origin.x + box.left * scale, right: origin.x + box.right * scale, bottom: origin.y + box.bottom * scale, scale };
  });

  pressKeys(VK.CONTROL, VK.SHIFT, VK.F9);
  await waitUntil("the Mini Window shows", shown);
  // It opens just below the selection (found with UI Automation), not wherever the pointer is.
  const opened = await page.evaluate(() =>
    (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args: object) => Promise<{ x: number; y: number }> } }).__TAURI_INTERNALS__.invoke(
      "plugin:window|outer_position",
      { label: "mini" },
    ),
  );
  assert.ok(
    opened.x >= selection.left - 2 && opened.x <= selection.right && opened.y >= selection.bottom - 12 * selection.scale && opened.y <= selection.bottom + 12 * selection.scale,
    `the Mini Window at ${JSON.stringify(opened)} is beside the selection ${JSON.stringify(selection)}`,
  );
  await mini.getByRole("heading", { level: 1, name: "【serendipity】" }).waitFor({ timeout: 10_000 });
  assert.equal(await mini.getByRole("searchbox", { name: "Type a word" }).inputValue(), "serendipity");
  const frame = mini.getByRole("region", { name: "Sample English Dictionary", exact: true }).locator("iframe");
  assert.equal(await frame.getAttribute("sandbox"), "allow-scripts");
  assert.ok((await mini.getByRole("navigation", { name: "Jump to dictionary" }).getByRole("link").count()) >= 1, "a compact thumb index");
  assert.equal(clipboardText(), clipboardBefore, "the clipboard holds what it held before");
  await waitUntil("the Mini Window has the focus", () => mini.evaluate(() => document.hasFocus()));
  if (process.env.OPENDICT_E2E_MINI_SCREENSHOT) await mini.screenshot({ path: process.env.OPENDICT_E2E_MINI_SCREENSHOT });

  await mini.keyboard.press("Escape");
  await waitUntil("the Mini Window is gone", async () => !(await shown()));
  await waitUntil("the main window has the focus again", () => page.evaluate(() => document.hasFocus()));
});

test("what one window changes shows in the other, and only the other is told", async () => {
  const mini = await pageOf((url) => url.endsWith("/mini.html"));
  const heard = async (from: Page) => from.evaluate(() => (window as unknown as { __heard?: string[] }).__heard ?? []);
  for (const window of [page, mini]) {
    await window.evaluate(async () => {
      const w = globalThis as unknown as {
        __heard: string[];
        __TAURI_INTERNALS__: { transformCallback: (hear: (event: { event: string }) => void) => number; invoke: (cmd: string, args: object) => Promise<unknown>; metadata: { currentWindow: { label: string } } };
      };
      w.__heard = [];
      const { transformCallback, invoke, metadata } = w.__TAURI_INTERNALS__;
      const target = { kind: "WebviewWindow", label: metadata.currentWindow.label };
      for (const event of ["history", "entries-changed"]) {
        await invoke("plugin:event|listen", { event, target, handler: transformCallback(({ event }) => w.__heard.push(event)) });
      }
    });
  }
  await invoke("change_history", { change: { kind: "record", headword: "apple" } }, page);
  await waitUntil("the Mini Window hears of it", async () => (await heard(mini)).length === 1);
  await invoke("change_history", { change: { kind: "record", headword: "cat" } }, mini);
  await waitUntil("the main window hears of it", async () => (await heard(page)).length === 1);
  assert.deepEqual([await heard(page), await heard(mini)], [["history"], ["history"]], "neither hears of its own change");
  // What an Entry may do, and how it shows, reaches one that is open in the other window.
  const { value } = await invoke<{ value: { dictionaries: { id: string }[] } }>("library");
  const dictionaryId = value.dictionaries[0]!.id;
  await invoke("set_allow_network", { dictionaryId, allow: true });
  await invoke("set_allow_network", { dictionaryId, allow: false });
  await invoke("set_as_authored", { dictionaryId, asAuthored: false });
  await waitUntil("the Mini Window hears of each", async () => (await heard(mini)).length === 4);
  assert.deepEqual(await heard(page), ["history"]);
});

test("closing the window leaves OpenDict to the Mini Window; starting it again brings the window back, not a second copy", async () => {
  const visible = () => invoke<boolean>("plugin:window|is_visible", { label: "main" });
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `(Get-Process -Id ${app!.pid}).CloseMainWindow()`], { stdio: "ignore" });
  await waitUntil("the window is gone", async () => !(await visible()));
  assert.equal(app!.exitCode, null, "the shortcut still has someone to answer it");

  const second = spawn(appPath, [], { env: environment, stdio: "ignore" });
  const code = await new Promise<number | null>((done, fail) => {
    const late = setTimeout(() => {
      second.kill();
      fail(new Error("the second copy kept running on the same data"));
    }, 15_000);
    second.once("exit", (code) => {
      clearTimeout(late);
      done(code);
    });
  });
  assert.equal(code, 0);
  assert.equal(app!.exitCode, null, "the first goes on");
  await waitUntil("its window is back", visible);
  await waitUntil("and in front", () => page.evaluate(() => document.hasFocus()));
});

test("the data directory moves into another folder, and the app keeps the reader's data there from then on", async () => {
  const home = join(scratch, "data");
  const synced = join(scratch, "synced");
  await lookUp("apple");
  assert.ok(existsSync(join(home, "history.json")), "History starts in the home folder");

  await openPage("Settings");
  const settings = page.getByRole("region", { name: "Your data" });
  await settings.getByText(home, { exact: true }).waitFor({ timeout: 10_000 });
  await settings.getByRole("button", { name: "Move…" }).click();
  await said(`Your data is now in ${synced}.`).waitFor({ timeout: 30_000 });
  if (process.env.OPENDICT_E2E_DATA_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_DATA_SCREENSHOT });

  for (const name of ["history.json", "word-books.json", "preferences.json"]) {
    assert.ok(existsSync(join(synced, name)), `${name} moved`);
    assert.ok(!existsSync(join(home, name)), `${name} is no longer in the old place`);
  }
  await lookUp("cat");
  // The Lookup is recorded just after its page shows.
  const recorded = () => (JSON.parse(readFileSync(join(synced, "history.json"), "utf8")) as { headwords: string[] }).headwords.slice(0, 2);
  for (let tries = 0; tries < 50 && recorded()[0] !== "cat"; tries++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(recorded(), ["cat", "apple"], "History goes on in the new place");
});

test("the command palette switches the theme and the interface language; shortcuts work inside an Entry", async () => {
  // By element, not by name: the palette's name changes with the interface language.
  const palette = page.locator("dialog[open]");
  const run = async (label: string) => {
    await page.keyboard.press("Control+k");
    await palette.waitFor({ timeout: 5_000 });
    await palette.getByRole("combobox").fill(label);
    await palette.getByRole("option", { name: label, exact: false }).first().waitFor({ timeout: 5_000 });
    await palette.getByRole("combobox").press("Enter");
    await palette.waitFor({ state: "hidden", timeout: 5_000 });
  };
  await lookUp("thumb");

  await run("Theme: dark");
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 5_000 });
  await page.getByRole("button", { name: "Commands" }).click();
  const dark = palette.getByRole("option", { name: "Theme: dark" });
  assert.equal(await dark.getAttribute("aria-checked"), "true", "the palette ticks the theme");
  assert.equal(await palette.getByRole("option", { name: "Interface language: Follow system" }).getAttribute("aria-checked"), "true");
  if (process.env.OPENDICT_E2E_PALETTE_SCREENSHOT) await page.screenshot({ path: process.env.OPENDICT_E2E_PALETTE_SCREENSHOT });
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden", timeout: 5_000 });
  await run("Theme: follow system");
  await page.waitForFunction(() => document.documentElement.dataset.theme !== "dark" || matchMedia("(prefers-color-scheme: dark)").matches);

  // The interface language switches at once, the page staying as it was.
  await run("Interface language: 日本語");
  await page.getByRole("combobox", { name: "調べたい語を入力" }).waitFor({ timeout: 5_000 });
  assert.equal(await page.evaluate(() => document.documentElement.lang), "ja");
  await page.getByRole("heading", { level: 1, name: "【thumb】" }).waitFor({ timeout: 5_000 });
  // The Mini Window, open or not, switches with it.
  const mini = await pageOf((url) => url.endsWith("/mini.html"));
  await mini.waitForFunction(() => document.documentElement.lang === "ja", null, { timeout: 5_000 });
  await run("表示言語：English");
  await mini.waitForFunction(() => document.documentElement.lang === "en", null, { timeout: 5_000 });
  await page.getByRole("combobox", { name: "Type a word" }).waitFor({ timeout: 5_000 });

  // `/` focuses the search field from anywhere.
  await page.getByRole("heading", { level: 1 }).click();
  await page.keyboard.press("/");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "combobox");

  // Keys pressed with the focus inside an Entry reach the window: Alt+2 jumps, Ctrl+K opens the palette.
  const frame = await entryFrame("Sample English Dictionary");
  await frame.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Alt+2");
  const rail = page.getByRole("navigation", { name: "Jump to dictionary" });
  await rail.getByRole("link", { name: "Sample Illustrated Dictionary", exact: false }).and(rail.locator('[aria-current="true"]')).waitFor({ timeout: 5_000 });
  await frame.locator("body").click({ position: { x: 2, y: 2 } });
  await page.keyboard.press("Control+k");
  await palette.waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "hidden", timeout: 5_000 });
});

// Near the end: unlocking adds a Dictionary, and with it a headword, to the Library.
test("a Dictionary that needs a registration code opens once the reader enters it", async () => {
  await openPage("Library");
  const failure = page.getByRole("listitem").filter({ hasText: "sample-bought.mdx" });
  assert.match(await failure.innerText(), /needs its registration code/);

  await failure.getByRole("button", { name: /^Enter the registration code for / }).click();
  await page.getByLabel("E-mail", { exact: true }).fill("reader@example.com");
  await page.getByLabel("Registration code", { exact: true }).fill("FEDCBA9876543210FEDCBA9876543210");
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("alert").filter({ hasText: "do not unlock the dictionary" }).waitFor({ timeout: 10_000 });
  if (process.env.OPENDICT_E2E_SCREENSHOT) {
    await page.screenshot({ path: process.env.OPENDICT_E2E_SCREENSHOT.replace(/\.png$/, "-registration.png") });
  }

  await page.getByLabel("Registration code", { exact: true }).fill("0123 4567 89AB CDEF 0123 4567 89AB CDEF");
  await page.getByRole("button", { name: "Unlock" }).click();
  await page.getByRole("list", { name: "Dictionaries" }).getByRole("listitem").filter({ hasText: "Sample Bought Dictionary" }).waitFor({ timeout: 10_000 });

  const search = page.getByRole("combobox", { name: "Type a word" });
  await search.fill("bargain");
  await search.press("Enter");
  await page.frameLocator("iframe").getByText("Something bought for less than it is worth.").waitFor({ timeout: 10_000 });
});

// Runs last, for there is no app after it.
test("Ctrl+Q ends OpenDict, keeping the note the reader was writing", async () => {
  await page.keyboard.press("Control+k");
  const palette = page.locator("dialog[open]");
  await palette.getByRole("combobox").fill("Manage the Word Books");
  await palette.getByRole("combobox").press("Enter");
  const note = page.getByRole("textbox", { name: "Note for serendipity" });
  await note.click();
  await note.fill("Walpole coined it");
  const exited = new Promise<number | null>((done) => app!.once("exit", done));
  await page.keyboard.press("Control+q").catch(() => {}); // the page may be gone before it answers
  const late = setTimeout(() => app!.kill(), 10_000);
  assert.equal(await exited, 0, "it ended by itself");
  clearTimeout(late);
  assert.match(readFileSync(join(scratch, "synced", "word-books.json"), "utf8"), /Walpole coined it/);
});
