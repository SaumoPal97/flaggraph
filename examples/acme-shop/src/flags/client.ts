// Thin wrapper around the feature-flag service SDK.
const cache: Record<string, boolean> = {};

export const flags = {
  isEnabled(key: string, fallback: boolean = false): boolean {
    return key in cache ? cache[key] : fallback;
  },
};

export function setFlagsForTest(values: Record<string, boolean>): void {
  Object.assign(cache, values);
}
