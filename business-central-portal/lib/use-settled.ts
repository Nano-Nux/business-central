import { useEffect, useState } from "react";

/** How long typing has to stop before a search runs. */
export const TYPING_PAUSE_MS = 300;

/** The typed value once it stopped changing, so that not every letter is searched. */
export function useSettled(value: string, delay = TYPING_PAUSE_MS) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    // Clearing a box shows the full list at once.
    const timer = window.setTimeout(() => setSettled(value), value ? delay : 0);
    return () => window.clearTimeout(timer);
  }, [value, settled, delay]);
  return settled;
}
