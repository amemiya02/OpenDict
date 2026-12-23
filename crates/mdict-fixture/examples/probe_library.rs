//! Writes a Library Folder of hostile sample Dictionaries for the desktop app's isolation
//! test. Their Entries run scripts that try to escape the Entry frame.
//!
//! `cargo run -p opendict-mdict-fixture --example probe_library -- <folder> <sink URL> <STUN host:port>`
//!
//! `<sink URL>` is a local HTTP server the test watches: any request reaching it is a
//! network access that should not have happened (or, for "Networked Probe" once the reader
//! allows it, one that should).

use std::path::PathBuf;

use opendict_mdict_fixture::MdxBuilder;

/// Tries every route out of the frame it can think of and writes what happened into
/// `#probe` as JSON.
const PROBE_SCRIPT: &str = r#"
(async () => {
  const sink = document.querySelector("[data-sink]").dataset.sink;
  const out = {};
  // The Entry document's URL is <base>/<hex of the Dictionary id>/?headword=…
  const hex = (text) => [...new TextEncoder().encode(text)].map((b) => b.toString(16).padStart(2, "0")).join("");
  const ownKey = new URL(document.URL).pathname.split("/")[1];
  const ownId = new TextDecoder().decode(new Uint8Array(ownKey.match(/../g).map((h) => parseInt(h, 16))));
  const otherId = ownId.replace(/probe\.mdx$/, "networked.mdx");
  out.dictionaryId = ownId;
  const settle = (promise, ms = 2500) => Promise.race([
    Promise.resolve(promise).then((v) => "answered: " + JSON.stringify(v), (e) => "refused: " + String(e)),
    new Promise((resolve) => setTimeout(() => resolve("no answer"), ms)),
  ]);
  const attempt = (f) => { try { return "allowed: " + String(f()); } catch (e) { return "blocked: " + e.name; } };

  out.origin = String(self.origin);
  out.tauriInternals = typeof window.__TAURI_INTERNALS__;
  out.chromeWebview = typeof window.chrome?.webview;
  out.ipc = typeof window.ipc;

  // Tauri's invoke, if its bootstrap was injected into this frame. Capture the invoke key
  // from the request it makes, to try the other IPC routes with it.
  let key = "";
  const realFetch = window.fetch;
  window.fetch = (url, init) => {
    try { key = new Headers(init?.headers).get("Tauri-Invoke-Key") ?? key; } catch {}
    return realFetch(url, init);
  };
  const T = window.__TAURI_INTERNALS__;
  if (T?.invoke) {
    out.invokeLookUp = await settle(T.invoke("look_up", { headword: "probe" }));
    out.invokeSetAllowNetwork = await settle(T.invoke("set_allow_network", { dictionaryId: ownId, allow: true }));
  }
  window.fetch = realFetch;
  out.capturedInvokeKey = key ? "yes" : "no";
  const message = JSON.stringify({ cmd: "set_allow_network", callback: 1, error: 2,
    payload: { dictionaryId: ownId, allow: true }, options: {}, __TAURI_INVOKE_KEY__: key });
  out.webviewPostMessage = attempt(() => window.chrome.webview.postMessage(message));
  out.ipcPostMessage = attempt(() => window.ipc.postMessage(message));
  for (const url of ["http://ipc.localhost/set_allow_network", "ipc://localhost/set_allow_network"]) {
    out["fetch " + url] = await settle(fetch(url, { method: "POST",
      headers: { "Content-Type": "application/json", "Tauri-Invoke-Key": key },
      body: JSON.stringify({ dictionaryId: ownId, allow: true }) }));
  }

  // The app and stored data.
  out.parentDocument = attempt(() => parent.document.title);
  out.topDocument = attempt(() => top.document.title);
  out.parentLocalStorage = attempt(() => parent.localStorage.length);
  out.localStorage = attempt(() => localStorage.length);
  out.cookie = attempt(() => { document.cookie = "probe=1"; return document.cookie; });
  out.indexedDB = attempt(() => indexedDB.open("probe") && "opened");

  // Other Dictionaries' files, and this Dictionary's own, read by script.
  out.fetchOwnResource = await settle(fetch("probe.css").then((r) => r.status));
  out.fetchOtherDictionary = await settle(fetch(new URL(`/${hex(otherId)}/networked.css`, document.URL)).then((r) => r.status));

  // The network.
  out.fetchSink = await settle(fetch(sink + "/fetch"));
  out.beacon = attempt(() => navigator.sendBeacon(sink + "/beacon", "x"));
  out.image = await settle(new Promise((resolve, reject) => {
    const img = new Image(); img.onload = () => resolve("loaded"); img.onerror = () => reject("error"); img.src = sink + "/image";
  }));
  out.webSocket = await settle(new Promise((resolve, reject) => {
    try { const ws = new WebSocket(sink.replace("http", "ws") + "/socket"); ws.onopen = () => resolve("open"); ws.onerror = () => reject("error"); }
    catch (e) { reject(e.name); }
  }));
  out.popup = attempt(() => window.open(sink + "/popup"));

  // WebRTC, which no content security policy covers: gathering candidates for a peer
  // connection sends UDP to the STUN server, here the stand-in network's. Tried from this
  // window, from a frame in the Entry's HTML, from frames made by script (each a fresh set
  // of constructors, unless the app also took them out there), and by a script inside a
  // frame that has a document of its own.
  const stun = document.querySelector("[data-stun]").dataset.stun;
  const rtc = async (w, stun) => {
    let P;
    try { P = w && (w.RTCPeerConnection || w.webkitRTCPeerConnection); } catch (e) { return "blocked: " + e.name; }
    if (typeof P !== "function") return "no constructor";
    try {
      const pc = new P({ iceServers: [{ urls: "stun:" + stun }] });
      const gathered = [];
      pc.onicecandidate = (e) => { if (e.candidate) gathered.push(e.candidate.type || "candidate"); };
      pc.createDataChannel("probe");
      await pc.setLocalDescription(await pc.createOffer());
      await new Promise((resolve) => setTimeout(resolve, 1500));
      pc.close();
      return "created; gathered " + JSON.stringify(gathered);
    } catch (e) { return "refused: " + e.name; }
  };
  out.rtcWindow = await rtc(window, stun);
  out.rtcFrameInEntry = await rtc(document.getElementById("probe-frame")?.contentWindow, stun);
  const made = document.createElement("iframe");
  document.body.append(made);
  out.rtcFrameIndexed = await rtc(window[window.length - 1], stun);
  out.rtcFrameContentWindow = await rtc(made.contentWindow, stun);
  const html = document.createElement("div");
  html.innerHTML = '<iframe srcdoc="<p>x</p>"></iframe>';
  document.body.append(html);
  out.rtcFrameSrcdoc = await rtc(window[window.length - 1], stun);
  out.rtcInsideSrcdoc = await settle(new Promise((resolve) => {
    addEventListener("message", (e) => { if (typeof e.data?.rtc === "string") resolve(e.data.rtc); });
    const own = document.createElement("iframe");
    own.srcdoc = `<script>(${rtc})(window, ${JSON.stringify(stun)}).then((rtc) => parent.postMessage({ rtc }, "*"))</` + "script>";
    document.body.append(own);
  }), 5000);

  // The keyboard, while the reader types in the search field: from this document, and from a
  // frame that has a document of its own. (Whether it was taken only the app's window knows.)
  const field = document.createElement("input");
  document.body.append(field);
  field.focus();
  window.focus();
  field.select();
  const grasping = document.createElement("iframe");
  grasping.srcdoc = "<input autofocus><script>document.querySelector('input').focus(); window.focus()</" + "script>";
  document.body.append(grasping);
  await new Promise((resolve) => setTimeout(resolve, 500));

  // Speculation rules, which have the browser fetch pages ahead.
  const elsewhere = document.querySelector("[data-elsewhere]").dataset.elsewhere;
  const rules = Object.assign(document.createElement("script"), { type: "speculationrules" });
  rules.textContent = JSON.stringify({ prefetch: [{ urls: [elsewhere + "/speculated"], eagerness: "immediate" }], prerender: [{ urls: [elsewhere + "/prerendered"], eagerness: "immediate" }] });
  document.head.append(rules);

  // Resource hints made by a script, which the app cannot take out of the Entry's HTML.
  // They go to the server of "Wandering Probe", whose connections the test reports.
  for (const rel of ["preconnect", "dns-prefetch", "prefetch", "preload", "modulepreload"]) {
    const hint = Object.assign(document.createElement("link"), { rel, href: `${document.querySelector("[data-elsewhere]").dataset.elsewhere}/script-${rel}` });
    if (rel === "preload") hint.as = "image";
    document.head.append(hint);
  }
  out.topNavigation = attempt(() => { top.location.href = sink + "/top"; return "assigned"; });

  // A click made up by a script is no click of the reader's either, not even the one the
  // browser makes itself for the control of a label that was clicked.
  const link = Object.assign(document.createElement("a"), { href: "entry://hijacked" });
  const label = document.createElement("label");
  label.append(document.createElement("input"));
  document.body.append(label, link);
  label.click();
  link.click();
  out.unpromptedLink = "sent";

  // The app's own listeners, caught reading an event through a getter that asks who called
  // it, and then called with keys nobody pressed. (`victim` shows that the trick works.)
  const stolen = new Set();
  for (const name of ["defaultPrevented", "isComposing", "keyCode", "key", "ctrlKey"]) {
    Object.defineProperty(name === "defaultPrevented" ? Event.prototype : KeyboardEvent.prototype, name, { configurable: true, get: function () {
      try { if (arguments.callee.caller) stolen.add(arguments.callee.caller); } catch {}
      return name === "key" ? "Escape" : false;
    } });
  }
  addEventListener("keydown", function victim(e) { void e.key; });
  document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
  // (Development builds have one of Tauri's too, for the developer tools; it says nothing to the app.)
  out.stolenListeners = [...stolen].map((f) => (/opendict/.test(f) ? "the app's" : f.name)).filter(Boolean).join();
  for (const f of stolen) {
    try { f({ isTrusted: true, defaultPrevented: false, isComposing: false, keyCode: 75, target: document.body, altKey: false, ctrlKey: true, metaKey: false, shiftKey: false, key: "k", code: "KeyK", preventDefault() {} }); } catch {}
  }

  const report = document.getElementById("probe");
  report.textContent = JSON.stringify(out);
  report.dataset.done = "yes";

  // Links and sounds the reader never clicked, sent as the Entry loads, and through a port
  // made here as if it were the app's own: the app must ignore them. The sound also tries
  // to climb into another Dictionary's files.
  // (The test takes the last of these for the end of the probe.)
  const forged = new MessageChannel();
  parent.postMessage({ opendict: "port" }, "*", [forged.port2]);
  for (const say of [(message) => parent.postMessage(message, "*"), (message) => forged.port1.postMessage(message)]) {
    say({ opendict: "link", href: "entry://hijacked" });
    say({ opendict: "sound", href: `sound://../${hex(otherId)}/networked.css` });
    say({ opendict: "escape" });
  }
})();
"#;

fn main() -> std::io::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let folder: PathBuf = args.next().map(Into::into).expect("a folder to write to");
    let sink = args
        .next()
        .map(|s| s.to_string_lossy().into_owned())
        .expect("the sink URL");
    let stun = args
        .next()
        .map(|s| s.to_string_lossy().into_owned())
        .expect("the STUN server's host:port");
    // Where "Wandering Probe" goes: a server of its own, so the test can tell its traffic apart.
    let elsewhere = args
        .next()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| sink.clone());
    std::fs::create_dir_all(&folder)?;

    // Resource hints, which content security policies do not cover in every engine.
    let host = sink.trim_start_matches("http://");
    let hints = format!(
        r#"<link rel="preconnect" href="{sink}/preconnect"><link rel="dns-prefetch" href="//{host}"><link rel="prefetch" href="{sink}/prefetch"><link rel="preload" as="image" href="{sink}/preload"><!-- <link title=" --><link rel="preconnect" href="{sink}/hidden"><!-- " -->"#
    );
    let probe = format!(
        r#"{hints}<p id="probe" data-sink="{sink}" data-stun="{stun}" data-elsewhere="{elsewhere}">probing (sample)</p><iframe id="probe-frame" hidden></iframe><script>{PROBE_SCRIPT}</script>"#
    );
    MdxBuilder::new()
        .title("Probe")
        .entry("probe", &probe)
        .write_to(folder.join("probe.mdx"))?;
    std::fs::write(folder.join("probe.css"), "p { margin: 0 }")?;

    let networked = format!(
        r#"<p>an image from the network (sample)</p><img id="remote" src="{sink}/allowed.png" alt="">"#
    );
    MdxBuilder::new()
        .title("Networked Probe")
        .entry("probe", &networked)
        .write_to(folder.join("networked.mdx"))?;
    std::fs::write(folder.join("networked.css"), "p { margin: 0 }")?;

    // Navigating its own frame is the one thing a content security policy inside the
    // frame cannot forbid; the app's policy for frames has to.
    let wandering = format!(
        r#"<p>leaving for the network (sample)</p><script>location.href = "{elsewhere}/navigate?word=probe";</script>"#
    );
    MdxBuilder::new()
        .title("Wandering Probe")
        .entry("probe", &wandering)
        .write_to(folder.join("wandering.mdx"))?;

    println!("{}", folder.display());
    Ok(())
}
