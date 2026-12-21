"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWalletStatus } from "../hooks/useWalletStatus";
import { ApiClient, type QuestProgressDto, type RecentGameItem } from "./typed-api-sdk";

/**
 * Player-facing data sources and hooks.
 *
 * Provides reactive hooks for on-chain game match history, global leaderboard
 * standings, quests, and rewards. Settled rounds are indexed directly from
 * Soroban contract events and exposed via the REST API.
 */

export interface SettledRound {
  id: string;
  game: string;
  gameType: "coinflip" | "dice" | "gauntlet" | "unknown";
  wagerXlm: number;
  payoutXlm: number;
  outcome: "WIN" | "LOSS";
  /** Epoch ms of settlement, or null when the backend supplied no usable time. */
  settledAt: number | null;
  /** Commit-reveal proof material, for deep-linking into /verify. */
  serverSeed: string;
  commitHash: string;
  clientSeed: string;
  /** Published values from the API, or null when missing or invalid. */
  nonce: number | null;
  rangeSize: number | null;
}

/** Parses a backend timestamp into epoch ms, or null when absent/invalid. */
export function parseSettledAt(value?: string | null): number | null {
  if (!value) return null;
  const time = new Date(value).getTime();
  return Number.isNaN(time) ? null : time;
}

const GAME_IDENTITY = [
  { aliases: ["coin-flip", "coin_flip", "coinflip"], gameType: "coinflip", game: "Coin Flip" },
  {
    aliases: ["dice", "dice-roll", "dice_roll", "verifiable-dice-roll", "verifiable_dice_roll"],
    gameType: "dice",
    game: "Verifiable Dice Roll",
  },
  {
    aliases: ["gauntlet", "prize-pool-gauntlet", "prize_pool_gauntlet"],
    gameType: "gauntlet",
    game: "Prize Pool Gauntlet",
  },
] satisfies Array<{ aliases: string[]; gameType: SettledRound["gameType"]; game: string }>;

/** Keeps an explicit integer, without substituting values for missing DTO fields. */
function readProofInteger(value: unknown, minimum: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum
    ? value
    : null;
}

/** Preserve backend text verbatim for navigation; blank or non-text data is unavailable. */
function readProofText(value: unknown): string {
  return typeof value === "string" && value.trim() !== "" ? value : "";
}

/**
 * Maps a raw backend game_type onto a supported identity. Unknown or missing
 * types keep the backend's own label instead of being assumed to be Coin Flip.
 */
export function resolveGameIdentity(rawGameType?: string | null): {
  gameType: SettledRound["gameType"];
  game: string;
} {
  const raw = String(rawGameType || "").trim().toLowerCase();
  if (!raw) return { gameType: "unknown", game: "Unknown Game" };
  const hit = GAME_IDENTITY.find((entry) => entry.aliases.includes(raw));
  if (hit) return { gameType: hit.gameType, game: hit.game };
  return { gameType: "unknown", game: `Unknown Game (${rawGameType})` };
}

export interface LeaderboardEntry {
  rank: number;
  address: string;
  username: string;
  /** Win count reported by the server; null until the backend supplies it. */
  wins: number | null;
  totalVolumeXlm: number;
  /** Win rate reported by the server; null until the backend supplies it. */
  winRate: string | null;
}

export interface Tournament {
  id: string;
  title: string;
  category: string;
  entryFeeXlm: number;
  prizePoolXlm: number;
  participants: number;
  maxParticipants: number;
  status: "live" | "registration" | "upcoming";
  startsIn: string;
}

export interface Quest {
  id: string;
  title: string;
  category: "Daily" | "Weekly" | "Special";
  /** XP the server awards; null when no verified reward is published. */
  xpReward: number | null;
  progress: number;
  total: number;
  completed: boolean;
  claimed: boolean;
  desc: string;
}

export interface RewardItem {
  id: string;
  title: string;
  source: string;
  amountXlm: number;
  status: "claimable" | "claimed" | "locked";
  expiry: string;
}

export interface Collection<T> {
  items: T[];
  isLoading: boolean;
}

function empty<T>(): Collection<T> {
  return { items: [], isLoading: false };
}

export interface QuestMetadata {
  title: string;
  category: "Daily" | "Weekly" | "Special";
  xpReward: number;
  total: number;
  desc: string;
}

export const KNOWN_QUESTS: Record<string, QuestMetadata> = {
  "daily-login": {
    title: "Log in today",
    category: "Daily",
    xpReward: 50,
    total: 1,
    desc: "Sign in and visit the arcade to maintain your daily streak.",
  },
  "play-5-games": {
    title: "Play 5 games",
    category: "Weekly",
    xpReward: 150,
    total: 5,
    desc: "Complete 5 provably fair games across coin-flip or dice arenas.",
  },
  "win-3-games": {
    title: "Win 3 games",
    category: "Weekly",
    xpReward: 250,
    total: 3,
    desc: "Achieve victory in 3 rounds on StellarCade.",
  },
};

/**
 * Maps raw backend QuestProgressDto objects to frontend Quest records.
 * When dtos is null/undefined or empty (e.g. no wallet connected), default
 * catalog definitions are returned with zero progress.
 * Quest ids missing from KNOWN_QUESTS get `xpReward: null` — the backend
 * publishes no reward for them, so none is inferred.
 * Rewards are never marked as claimable here because reward minting is coming soon.
 */
export function mapQuests(dtos?: QuestProgressDto[] | null): Quest[] {
  if (!dtos || dtos.length === 0) {
    return Object.entries(KNOWN_QUESTS).map(([id, meta]) => ({
      id,
      title: meta.title,
      category: meta.category,
      xpReward: meta.xpReward,
      progress: 0,
      total: meta.total,
      completed: false,
      claimed: false,
      desc: meta.desc,
    }));
  }

  return dtos.map((dto) => {
    const meta = KNOWN_QUESTS[dto.questId];
    const target = dto.target > 0 ? dto.target : (meta?.total ?? 1);
    const progress = Math.max(0, dto.progress);
    const completed = progress >= target;

    return {
      id: dto.questId,
      title: meta
        ? meta.title
        : dto.questId
            .replace(/-/g, " ")
            .replace(/\b\w/g, (c) => c.toUpperCase()),
      category: meta ? meta.category : "Special",
      // The backend quest DTO carries no reward field, so an unknown quest
      // has no verified payout — never infer one from the quest id.
      xpReward: meta ? meta.xpReward : null,
      progress,
      total: target,
      completed,
      claimed: Boolean(dto.claimed),
      desc: meta
        ? meta.desc
        : "The server has not published a definition or reward for this quest yet.",
    };
  });
}

/** Maps a single backend recent-game DTO into a SettledRound record. */
function mapRecentGame(dto: RecentGameItem): SettledRound {
  const { gameType, game: gameName } = resolveGameIdentity(dto.game_type);

  const isWin =
    String(dto.result || "").toLowerCase() === "win" ||
    (Number(dto.payout || 0) > 0 && String(dto.status || "") === "resolved");

  return {
    id: String(dto.chain_game_id || dto.id || ""),
    game: gameName,
    gameType,
    wagerXlm: Number(dto.bet_amount || 0),
    payoutXlm: Number(dto.payout || 0),
    outcome: isWin ? "WIN" : "LOSS",
    settledAt: parseSettledAt(dto.resolved_at) ?? parseSettledAt(dto.created_at),
    serverSeed: readProofText(dto.server_seed),
    commitHash: readProofText(dto.commit_hash),
    clientSeed: readProofText(dto.client_seed),
    nonce: readProofInteger(dto.nonce, 0),
    rangeSize: readProofInteger(dto.range_size, 1),
  };
}

/**
 * Rounds this wallet has settled.
 * Loads the connected wallet's settled rounds from GET /api/games/recent?player=.
 *
 * Pagination is cursor-based: the first page requests fifty rows, and
 * `loadMore` fetches the next page with the backend cursor and appends rows
 * whose ids are not already loaded. Outcomes for boundary inputs:
 * - a response without `pagination` ends the list (`hasMore` stays false);
 * - an empty or missing `nextCursor` ends the list;
 * - a `nextCursor` identical to the one just requested is treated as the end
 *   of the list so a misbehaving server cannot loop forever;
 * - `loadMore` is a no-op while `hasMore` is false, while no cursor is
 *   available, while the first page is still loading, or while another
 *   `loadMore` is already in flight;
 * - a failed next-page request sets `error`, keeps the loaded rows and the
 *   cursor unchanged, and can be retried with `loadMore`.
 *
 * Rows are identity-tagged with the wallet that loaded them: when `player`
 * changes, rows from the previous wallet are hidden immediately and are
 * never shown as belonging to the new wallet, even if the new wallet's
 * request is still pending or has failed.
 *
 * `refetch` re-requests the current wallet's first page with a stable
 * identity; calls made while a request is already in flight are ignored so
 * overlapping retries collapse into one request.
 *
 * Returned statistics derived by callers are scoped to the loaded rows only.
 */
export function useSettledRounds(
  playerOverride?: string | null,
): Collection<SettledRound> & {
  error?: string;
  nextCursor: string | null;
  hasMore: boolean;
  isLoadingMore: boolean;
  loadMore: () => void;
  refetch: () => void;
} {
  const wallet = useWalletStatus();
  const player = playerOverride !== undefined ? playerOverride : wallet.address;

  const [items, setItems] = useState<SettledRound[]>([]);
  const [owner, setOwner] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(player));
  const [error, setError] = useState<string | undefined>(undefined);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);

  const seqRef = useRef(0);
  const inFlightRef = useRef(false);

  const refetch = useCallback(() => {
    if (inFlightRef.current) return;
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let active = true;
    const seq = ++seqRef.current;

    if (!player) {
      setItems([]);
      setOwner(null);
      setIsLoading(false);
      setError(undefined);
      setNextCursor(null);
      setHasMore(false);
      setIsLoadingMore(false);
      inFlightRef.current = false;
      return;
    }

    setIsLoading(true);
    setError(undefined);
    setNextCursor(null);
    setHasMore(false);
    setIsLoadingMore(false);
    inFlightRef.current = true;

    const client = new ApiClient();
    client
      .getRecentGames({ player, limit: 50 })
      .then((result) => {
        if (!active || seq !== seqRef.current) return;
        if (result.success) {
          setItems((result.data.items || []).map(mapRecentGame));
          setOwner(player);
          const cursor = result.data.pagination?.nextCursor || null;
          setNextCursor(cursor);
          setHasMore(cursor !== null);
          setError(undefined);
        } else {
          setError(result.error.message || "Failed to load settled rounds.");
        }
      })
      .catch((err) => {
        if (!active || seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : "Failed to load settled rounds.");
      })
      .finally(() => {
        if (active && seq === seqRef.current) {
          setIsLoading(false);
          inFlightRef.current = false;
        }
      });

    return () => {
      active = false;
    };
  }, [player, reloadToken]);

  const loadMore = () => {
    if (!player || owner !== player || !hasMore || !nextCursor || isLoading || isLoadingMore) {
      return;
    }

    const cursor = nextCursor;
    const seq = ++seqRef.current;
    const isCurrent = () => seq === seqRef.current;
    setIsLoadingMore(true);
    setError(undefined);
    inFlightRef.current = true;

    const client = new ApiClient();
    client
      .getRecentGames({ player, limit: 50, cursor })
      .then((result) => {
        if (!isCurrent()) return;
        if (result.success) {
          setItems((prev) => {
            const seen = new Set(prev.map((row) => row.id));
            const next = (result.data.items || [])
              .map(mapRecentGame)
              .filter((row) => {
                if (seen.has(row.id)) return false;
                seen.add(row.id);
                return true;
              });
            return next.length > 0 ? [...prev, ...next] : prev;
          });
          const cursorNext = result.data.pagination?.nextCursor || null;
          setNextCursor(cursorNext);
          setHasMore(cursorNext !== null && cursorNext !== cursor);
        } else {
          setError(result.error.message || "Failed to load settled rounds.");
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setError(err instanceof Error ? err.message : "Failed to load settled rounds.");
      })
      .finally(() => {
        if (isCurrent()) {
          setIsLoadingMore(false);
          inFlightRef.current = false;
        }
      });
  };

  return {
    items: owner === player ? items : [],
    isLoading,
    error,
    nextCursor,
    hasMore,
    isLoadingMore,
    loadMore,
    refetch,
  };
}

/**
 * Player standings by net winnings.
 * Loads rankings from GET /api/leaderboard.
 *
 * `refetch` re-requests the current game/limit scope with a stable identity;
 * calls made while a request is already in flight are ignored so overlapping
 * retries collapse into one request. The board is global, so no wallet
 * identity boundary applies to its rows.
 *
 * The backend leaderboard payload carries only rank, address and score, so
 * `wins` and `winRate` stay null until the server reports them; scores are
 * never presented as measured win counts or win rates.
 */
export function useLeaderboard(
  opts?: { game?: string; limit?: number },
): Collection<LeaderboardEntry> & { error?: string; refetch: () => void } {
  const [items, setItems] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [reloadToken, setReloadToken] = useState(0);

  const inFlightRef = useRef(false);

  const refetch = useCallback(() => {
    if (inFlightRef.current) return;
    setReloadToken((token) => token + 1);
  }, []);

  const game = opts?.game;
  const limit = opts?.limit ?? 50;

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError(undefined);
    inFlightRef.current = true;

    const client = new ApiClient();
    client
      .getLeaderboard({ game, limit })
      .then((result) => {
        if (!active) return;
        if (result.success) {
          const mapped: LeaderboardEntry[] = (result.data || []).map((row, idx) => {
            const rawScore = String(row.score ?? "0");
            const numericScore = Number(rawScore) || 0;
            const addr = row.playerAddress || "";
            const short = addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "Anonymous";
            return {
              rank: row.rank || idx + 1,
              address: addr,
              username: short,
              wins: null,
              totalVolumeXlm: numericScore,
              winRate: null,
            };
          });
          setItems(mapped);
          setError(undefined);
        } else {
          setError(result.error.message || "Failed to load leaderboard.");
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load leaderboard.");
      })
      .finally(() => {
        if (active) {
          setIsLoading(false);
          inFlightRef.current = false;
        }
      });

    return () => {
      active = false;
    };
  }, [game, limit, reloadToken]);

  return { items, isLoading, error, refetch };
}

/**
 * Scheduled brackets and their escrowed prize pools.
 * Blocked on: the prize-pool contract (currently a stub) and a scheduler.
 */
export function useTournaments(): Collection<Tournament> {
  return empty();
}

/**
 * Quest milestones and per-player progress.
 * Fetches real progress from GET /api/quests?player= when a player address is available.
 * Shows default quest catalog with 0 progress when disconnected.
 *
 * Progress is identity-tagged with the wallet that loaded it: when `player`
 * changes, the previous wallet's progress is replaced by the default catalog
 * immediately and is never shown as belonging to the new wallet, even while
 * the new wallet's request is pending or has failed.
 *
 * `refetch` re-requests the current wallet's progress with a stable
 * identity; calls made while a request is already in flight are ignored so
 * overlapping retries collapse into one request.
 */
export function useQuests(
  playerOverride?: string | null,
): Collection<Quest> & { error?: string; refetch: () => void } {
  const wallet = useWalletStatus();
  const player = playerOverride !== undefined ? playerOverride : wallet.address;

  const [items, setItems] = useState<Quest[]>(() => mapQuests(null));
  const [owner, setOwner] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(Boolean(player));
  const [error, setError] = useState<string | undefined>(undefined);
  const [reloadToken, setReloadToken] = useState(0);

  const inFlightRef = useRef(false);

  const refetch = useCallback(() => {
    if (inFlightRef.current) return;
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let active = true;

    if (!player) {
      setItems(mapQuests(null));
      setOwner(null);
      setIsLoading(false);
      setError(undefined);
      inFlightRef.current = false;
      return;
    }

    setIsLoading(true);
    setError(undefined);
    inFlightRef.current = true;

    const client = new ApiClient();
    client
      .getQuests(player)
      .then((result) => {
        if (!active) return;
        if (result.success) {
          setItems(mapQuests(result.data));
          setOwner(player);
          setError(undefined);
        } else {
          setError(result.error.message || "Failed to load quests.");
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to load quests.");
      })
      .finally(() => {
        if (active) {
          setIsLoading(false);
          inFlightRef.current = false;
        }
      });

    return () => {
      active = false;
    };
  }, [player, reloadToken]);

  return { items: owner === player ? items : mapQuests(null), isLoading, error, refetch };
}

/**
 * Payouts this wallet can claim.
 * Blocked on: the prize-pool contract holding real balances. This one matters
 * most — a sample "125 XLM claimable" reads as money the player owns.
 */
export function useClaimableRewards(): Collection<RewardItem> {
  return empty();
}
