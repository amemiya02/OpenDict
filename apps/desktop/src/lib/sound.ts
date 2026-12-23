import { useCallback } from "react";
import { useI18n } from "../i18n";
import { useMessages } from "./messages";

// The app's one audio player: Dictionary audio plays here, in the app, never inside an
// Entry frame. A new sound stops the one before it.
let current: HTMLAudioElement | null = null;

/**
 * Plays the sound at an Entry scheme URL (the app's CSP allows media from nowhere else).
 * One that is missing, or that the system cannot decode, is said on the status line.
 */
export function usePlaySound(): (url: string) => void {
  const { t } = useI18n();
  const { say } = useMessages();
  return useCallback(
    (url) => {
      current?.pause();
      const audio = new Audio(url);
      current = audio;
      audio.play().catch(() => {
        // Stopped by the next sound, it did not fail.
        if (current === audio) say({ text: t.soundFailed, problem: true });
      });
    },
    [say, t],
  );
}
