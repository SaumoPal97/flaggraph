import { flags } from "../flags/client";

interface Item { sku: string; score: number; popularity: number }

// Two hops of parameter passing before the branch.
export function homeFeed(userId: string): Item[] {
  return buildFeed(userId, flags.isEnabled("recommendations-v2"));
}

function buildFeed(userId: string, useV2: boolean): Item[] {
  const candidates = fetchCandidates(userId);
  return rankItems(candidates, useV2);
}

function rankItems(items: Item[], useV2Ranking: boolean): Item[] {
  if (!useV2Ranking) {
    return rankByPopularity(items);
  }
  return [...items].sort((a, b) => b.score - a.score);
}

function rankByPopularity(items: Item[]): Item[] {
  return [...items].sort((a, b) => b.popularity - a.popularity);
}

function fetchCandidates(userId: string): Item[] {
  return [{ sku: `${userId}-a`, score: 0.9, popularity: 10 }];
}
