import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { pickLocale } from "./i18n";
import { AppearanceProvider } from "./lib/appearance";
import { MessagesProvider } from "./lib/messages";
import "./styles.css";

/** What both windows stand on: how the page reads, and the status line's messages. */
export function Foundation({ children }: { children: ReactNode }) {
  return (
    <AppearanceProvider system={pickLocale(navigator.languages)}>
      <MessagesProvider>{children}</MessagesProvider>
    </AppearanceProvider>
  );
}

export function mount(app: ReactNode) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <Foundation>{app}</Foundation>
    </StrictMode>,
  );
}
