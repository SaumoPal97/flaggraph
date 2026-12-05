import { flags } from "../flags/client";

// This flag no longer exists in the flag service (deleted there, left in code).
export function suggestions(prefix: string): string[] {
  if (flags.isEnabled("search-autocomplete")) {
    return [`${prefix}shoes`, `${prefix}shirts`];
  }
  return [];
}
