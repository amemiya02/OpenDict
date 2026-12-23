// The app's own script in every Entry document, run as it is in a document of its own
// beside scripts of a hostile Dictionary. What reaches the app is what comes through its port.
import { afterEach, expect, it, vi } from "vitest";
import source from "../src-tauri/src/entry_protocol.rs?raw";

const FRAME_SCRIPT = /const FRAME_SCRIPT: &str = r#"([^]*?)"#;/.exec(source)![1]!;

/** An Entry with `body` in it, and what the app hears from it (but its height). */
function entry(body: string) {
  const frame = document.body.appendChild(document.createElement("iframe"));
  const inside = frame.contentWindow as Window & typeof globalThis;
  const heard: { opendict: string }[] = [];
  // jsdom has neither of these.
  inside.ResizeObserver = class {
    observe() {}
  } as unknown as typeof ResizeObserver;
  inside.MessageChannel = class {
    port1 = { postMessage: (said: { opendict: string }) => void (said.opendict !== "size" && heard.push(said)) };
    port2 = {};
  } as unknown as typeof MessageChannel;
  vi.spyOn(window, "postMessage").mockImplementation(() => {});
  inside.document.write(`<!doctype html><head><style></style><script>${FRAME_SCRIPT}</script></head><body>${body}</body>`);
  inside.document.close();
  return { inside, heard };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("hands the reader's clicks on links over, and keeps the frame where it is", () => {
  const { inside, heard } = entry(`<a href="entry://serene">1</a><a href="sound://a.mp3">2</a><a href="">3</a><a href="entry://#sense">4</a><p id="sense"></p>`);
  inside.HTMLElement.prototype.scrollIntoView = vi.fn();
  const went = [...inside.document.links].map((link) => link.dispatchEvent(new inside.MouseEvent("click", { bubbles: true, cancelable: true })));
  expect(went).toEqual([false, false, false, false]);
  expect(heard).toEqual([
    { opendict: "link", href: "entry://serene" },
    { opendict: "sound", href: "sound://a.mp3" },
  ]);
  expect(inside.HTMLElement.prototype.scrollIntoView).toHaveBeenCalledOnce();
});

it("passes on no key that a script made up", () => {
  const { inside, heard } = entry(`<script>
    for (const init of [{ key: "Escape", code: "Escape" }, { key: "k", code: "KeyK", ctrlKey: true }]) {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    }
  </script>`);
  expect(inside.document.readyState).toBeDefined();
  expect(heard).toEqual([]);
});

it("cannot be called by a script that catches it reading an event", () => {
  const { inside, heard } = entry(`<script>
    var stolen = new Set();
    // Each property the listeners read becomes a getter that asks who is reading.
    for (const [on, names] of [[Event, ["defaultPrevented", "target"]], [UIEvent, []], [KeyboardEvent, ["isComposing", "keyCode", "key", "code", "altKey", "ctrlKey", "metaKey", "shiftKey"]]]) {
      for (const name of names) {
        Object.defineProperty(on.prototype, name, { configurable: true, get: function () {
          try { if (arguments.callee.caller) stolen.add(arguments.callee.caller); } catch {}
          return name === "key" ? "Escape" : false;
        } });
      }
    }
    // The trick itself works here: a function of the ordinary kind is caught.
    addEventListener("keydown", function victim(e) { void e.key; });
    document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
    var caught = [...stolen].map((f) => f.name);
    for (const f of stolen) {
      for (const [key, ctrlKey] of [["Escape", false], ["d", true]]) f({ isTrusted: true, defaultPrevented: false, isComposing: false, keyCode: 0, target: null, altKey: false, ctrlKey, metaKey: false, shiftKey: false, key, code: "", preventDefault() {} });
    }
  </script>`);
  expect((inside as unknown as { caught: string[] }).caught).toEqual(["victim"]);
  expect(heard).toEqual([]);
});
