import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import {
  mapQuests,
  parseSettledAt,
  resolveGameIdentity,
  useQuests,
  useSettledRounds,
  useLeaderboard,
} from "./player-data";
import { ApiClient } from "./typed-api-sdk";

type RecentGamesResult = Awaited<ReturnType<ApiClient["getRecentGames"]>>;

function recentGameDto(id: number) {
  return {
    id,
    chain_game_id: String(id),
    game_type: "coin-flip",
    bet_amount: 10,
    payout: 0,
    result: "loss",
    status: "resolved",
    created_at: "2026-10-17T12:00:00Z",
    resolved_at: "2026-10-17T12:01:00Z",
    server_seed: `seed-${id}`,
    commit_hash: `hash-${id}`,
    client_seed: `client-${id}`,
    nonce: id,
    range_size: 2,
  };
}

function recentGamesPage(
  ids: number[],
  pagination?: { nextCursor?: string | null; hasNextPage?: boolean },
): RecentGamesResult {
  return {
    success: true,
    data: {
      items: ids.map(recentGameDto),
      page: 1,
      pageSize: 50,
      total: ids.length,
      totalPages: 1,
      ...(pagination ? { pagination } : {}),
    },
  };
}

vi.mock("../hooks/useWalletStatus", () => ({
  useWalletStatus: vi.fn(() => ({ address: null, status: "DISCONNECTED" })),
}));

describe("mapQuests", () => {
  it("maps null/undefined/empty input to default catalog with 0 progress and uncompleted", () => {
    const questsFromNull = mapQuests(null);
    expect(questsFromNull.length).toBeGreaterThanOrEqual(3);
    for (const q of questsFromNull) {
      expect(q.progress).toBe(0);
      expect(q.completed).toBe(false);
      expect(q.claimed).toBe(false);
      expect(q.total).toBeGreaterThan(0);
    }

    const questsFromEmpty = mapQuests([]);
    expect(questsFromEmpty).toEqual(questsFromNull);
  });

  it("maps real progress from backend response for known and custom quests", () => {
    const rawDtos = [
      {
        questId: "daily-login",
        progress: 1,
        target: 1,
        claimed: true,
        streak: 3,
      },
      {
        questId: "play-5-games",
        progress: 3,
        target: 5,
        claimed: false,
        streak: 0,
      },
      {
        questId: "win-3-games",
        progress: 3,
        target: 3,
        claimed: false,
        streak: 0,
      },
      {
        questId: "community-challenge",
        progress: 8,
        target: 10,
        claimed: false,
        streak: 1,
      },
    ];

    const mapped = mapQuests(rawDtos);
    expect(mapped).toHaveLength(4);

    const login = mapped.find((q) => q.id === "daily-login");
    expect(login).toBeDefined();
    expect(login?.progress).toBe(1);
    expect(login?.total).toBe(1);
    expect(login?.completed).toBe(true);
    expect(login?.claimed).toBe(true);
    expect(login?.xpReward).toBe(50);

    const play = mapped.find((q) => q.id === "play-5-games");
    expect(play).toBeDefined();
    expect(play?.progress).toBe(3);
    expect(play?.total).toBe(5);
    expect(play?.completed).toBe(false);
    expect(play?.claimed).toBe(false);
    expect(play?.xpReward).toBe(150);

    const win = mapped.find((q) => q.id === "win-3-games");
    expect(win).toBeDefined();
    expect(win?.progress).toBe(3);
    expect(win?.total).toBe(3);
    expect(win?.completed).toBe(true);
    expect(win?.claimed).toBe(false);
    expect(win?.xpReward).toBe(250);

    const custom = mapped.find((q) => q.id === "community-challenge");
    expect(custom).toBeDefined();
    expect(custom?.title).toBe("Community Challenge");
    expect(custom?.progress).toBe(8);
    expect(custom?.total).toBe(10);
    expect(custom?.completed).toBe(false);
    // Unknown quest ids carry no server-published reward: never a fabricated XP amount.
    expect(custom?.xpReward).toBeNull();
    expect(custom?.desc).toMatch(/not published/i);
  });

  it("marks rewards unavailable for unknown quests instead of inventing XP", () => {
    const [unknown] = mapQuests([
      {
        questId: "mystery-quest",
        progress: 0,
        target: 3,
        claimed: false,
        streak: 0,
      },
    ]);

    expect(unknown.id).toBe("mystery-quest");
    expect(unknown.title).toBe("Mystery Quest");
    expect(unknown.total).toBe(3);
    expect(unknown.xpReward).toBeNull();
    expect(unknown.xpReward).not.toBe(100);

    const catalog = mapQuests(null);
    expect(catalog.find((q) => q.id === "daily-login")?.xpReward).toBe(50);
    expect(catalog.find((q) => q.id === "play-5-games")?.xpReward).toBe(150);
    expect(catalog.find((q) => q.id === "win-3-games")?.xpReward).toBe(250);
  });
});

describe("resolveGameIdentity", () => {
  it("maps supported backend types onto their known identities", () => {
    expect(resolveGameIdentity("coin-flip")).toEqual({ gameType: "coinflip", game: "Coin Flip" });
    expect(resolveGameIdentity("dice")).toEqual({
      gameType: "dice",
      game: "Verifiable Dice Roll",
    });
    expect(resolveGameIdentity("prize-pool-gauntlet")).toEqual({
      gameType: "gauntlet",
      game: "Prize Pool Gauntlet",
    });
  });

  it("keeps unfamiliar and missing types as unknown instead of claiming Coin Flip", () => {
    for (const raw of ["blackjack", "coin-toss-deluxe", "dice-challenge", "weekly-prize"]) {
      expect(resolveGameIdentity(raw)).toEqual({ gameType: "unknown", game: `Unknown Game (${raw})` });
    }
    expect(resolveGameIdentity(" COIN_FLIP ").gameType).toBe("coinflip");

    for (const missing of [null, undefined, "", "   "]) {
      const identity = resolveGameIdentity(missing);
      expect(identity.gameType).toBe("unknown");
      expect(identity.game).toBe("Unknown Game");
      expect(identity.game).not.toContain("Coin Flip");
    }
  });
});

describe("parseSettledAt", () => {
  it("parses valid server timestamps into epoch milliseconds", () => {
    expect(parseSettledAt("2026-10-17T12:01:00Z")).toBe(Date.parse("2026-10-17T12:01:00Z"));
  });

  it("returns null for absent and invalid timestamps", () => {
    expect(parseSettledAt(null)).toBeNull();
    expect(parseSettledAt(undefined)).toBeNull();
    expect(parseSettledAt("")).toBeNull();
    expect(parseSettledAt("not-a-timestamp")).toBeNull();
    expect(parseSettledAt("2026-13-45T99:99:99Z")).toBeNull();
  });
});

describe("useQuests hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns default catalog with 0 progress and not loading when no player is connected", () => {
    const { result } = renderHook(() => useQuests(null));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(result.current.items.length).toBeGreaterThanOrEqual(3);
    expect(result.current.items.every((q) => q.progress === 0)).toBe(true);
  });

  it("fetches quests from API when a player address is provided and maps them successfully", async () => {
    vi.spyOn(ApiClient.prototype, "getQuests").mockResolvedValueOnce({
      success: true,
      data: [
        {
          questId: "daily-login",
          progress: 1,
          target: 1,
          claimed: false,
          streak: 1,
        },
        {
          questId: "play-5-games",
          progress: 4,
          target: 5,
          claimed: false,
          streak: 0,
        },
      ],
    });

    const { result } = renderHook(() => useQuests("GALICE123"));

    // Initially loading
    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toHaveLength(2);
    expect(result.current.items[0]).toMatchObject({
      id: "daily-login",
      progress: 1,
      total: 1,
      completed: true,
    });
    expect(result.current.items[1]).toMatchObject({
      id: "play-5-games",
      progress: 4,
      total: 5,
      completed: false,
    });
  });

  it("records error state when API request fails", async () => {
    vi.spyOn(ApiClient.prototype, "getQuests").mockResolvedValueOnce({
      success: false,
      error: {
        code: "API_NETWORK_ERROR",
        message: "Failed to connect to backend",
        category: "network",
        severity: "terminal",
        domain: "api",
      },
    });

    const { result } = renderHook(() => useQuests("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe("Failed to connect to backend");
  });
});

describe("useSettledRounds hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns empty items and not loading when no player is connected", () => {
    const { result } = renderHook(() => useSettledRounds(null));

    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toEqual([]);
  });

  it("loads and maps recent rounds when player address is provided", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
      success: true,
      data: {
        items: [
          {
            id: 1,
            chain_game_id: "42",
            game_type: "coin-flip",
            bet_amount: 10,
            payout: 19.5,
            result: "win",
            status: "resolved",
            created_at: "2026-10-17T12:00:00Z",
            resolved_at: "2026-10-17T12:01:00Z",
            server_seed: "seed123",
            commit_hash: "hash123",
            client_seed: "client123",
            nonce: 1,
            range_size: 2,
          },
          {
            id: 2,
            chain_game_id: "43",
            game_type: "dice",
            bet_amount: 5,
            payout: 0,
            result: "loss",
            status: "resolved",
            created_at: "2026-10-17T12:05:00Z",
            resolved_at: "2026-10-17T12:06:00Z",
          },
        ],
        total: 2,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      },
    });

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toHaveLength(2);

    expect(result.current.items[0]).toMatchObject({
      id: "42",
      game: "Coin Flip",
      gameType: "coinflip",
      wagerXlm: 10,
      payoutXlm: 19.5,
      outcome: "WIN",
      serverSeed: "seed123",
      commitHash: "hash123",
      clientSeed: "client123",
      nonce: 1,
      rangeSize: 2,
    });

    expect(result.current.items[1]).toMatchObject({
      id: "43",
      game: "Verifiable Dice Roll",
      gameType: "dice",
      wagerXlm: 5,
      payoutXlm: 0,
      outcome: "LOSS",
    });
  });

  it("handles error state when getRecentGames fails", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
      success: false,
      error: {
        code: "API_NETWORK_ERROR",
        message: "Failed to load history",
        category: "network",
        severity: "terminal",
        domain: "api",
      },
    });

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe("Failed to load history");
    expect(result.current.items).toEqual([]);
  });

  it("keeps absent proof metadata unavailable without discarding explicit zero", async () => {
    const dto = {
      id: 1,
      game_type: "coin-flip",
      bet_amount: 1,
      result: "loss",
      status: "resolved",
      created_at: "",
      server_seed: " sample seed ",
      commit_hash: "sample",
      client_seed: "sample client",
    };
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
      success: true,
      data: {
        items: [
          dto,
          { ...dto, id: 2, nonce: 0, range_size: 2 },
          { ...dto, id: 3, nonce: -1, range_size: 0, client_seed: "   " },
        ],
        total: 3,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      },
    });

    const { result } = renderHook(() => useSettledRounds("GALICE123"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.items).toMatchObject([
      { nonce: null, rangeSize: null },
      { nonce: 0, rangeSize: 2, serverSeed: " sample seed " },
      { nonce: null, rangeSize: null, clientSeed: "" },
    ]);
  });

  it("falls back to created_at when resolved_at is missing", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
      success: true,
      data: {
        items: [
          {
            id: 1,
            chain_game_id: "70",
            game_type: "coin-flip",
            bet_amount: 1,
            payout: 0,
            result: "loss",
            status: "resolved",
            created_at: "2026-10-17T12:00:00Z",
            resolved_at: null,
          },
        ],
        total: 1,
        page: 1,
        pageSize: 10,
        totalPages: 1,
      },
    });

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.items[0].settledAt).toBe(Date.parse("2026-10-17T12:00:00Z"));
  });

  it("reports unknown settlement time and game identity instead of fabricating them", async () => {
    // Only Date is faked so waitFor's real timers keep working. The old code
    // stamped Date.now() onto rows with no timestamps; a moved clock must not
    // produce a settlement time that the backend never sent.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2030-01-01T00:00:00Z"));

    try {
      vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce({
        success: true,
        data: {
          items: [
            {
              id: 1,
              chain_game_id: "71",
              game_type: "plinko",
              bet_amount: 2,
              payout: 0,
              result: "loss",
              status: "resolved",
              created_at: "",
            },
            {
              id: 2,
              chain_game_id: "72",
              game_type: "",
              bet_amount: 2,
              payout: 0,
              result: "loss",
              status: "resolved",
              created_at: "not-a-timestamp",
            },
          ],
          total: 2,
          page: 1,
          pageSize: 10,
          totalPages: 1,
        },
      });

      const { result, rerender } = renderHook(() => useSettledRounds("GALICE123"));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });

      expect(result.current.items).toHaveLength(2);
      expect(result.current.items[0].gameType).toBe("unknown");
      expect(result.current.items[0].game).toBe("Unknown Game (plinko)");
      expect(result.current.items[0].settledAt).toBeNull();
      expect(result.current.items[1].game).not.toBe("Coin Flip");
      expect(result.current.items[1].settledAt).toBeNull();

      vi.setSystemTime(new Date("2030-06-01T00:00:00Z"));
      rerender();

      expect(result.current.items[0].settledAt).toBeNull();
      expect(result.current.items[1].settledAt).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useLeaderboard hook", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches and maps leaderboard entries parsing decimal scores", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValueOnce({
      success: true,
      data: [
        {
          rank: 1,
          playerAddress: "GBALICE123456789012345678901234567890123456789012345678",
          score: "250.75",
        },
        {
          rank: 2,
          playerAddress: "GBBOB12345678901234567890123456789012345678901234567890",
          score: "120.00",
        },
      ],
    });

    const { result } = renderHook(() => useLeaderboard());

    expect(result.current.isLoading).toBe(true);

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBeUndefined();
    expect(result.current.items).toHaveLength(2);

    expect(result.current.items[0].rank).toBe(1);
    expect(result.current.items[0].address).toBe(
      "GBALICE123456789012345678901234567890123456789012345678"
    );
    expect(result.current.items[0].totalVolumeXlm).toBe(250.75);
    expect(result.current.items[0].username).toBe("GBALIC…5678");

    expect(result.current.items[1].rank).toBe(2);
    expect(result.current.items[1].totalVolumeXlm).toBe(120);
  });

  it("handles error state when getLeaderboard fails", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValueOnce({
      success: false,
      error: {
        code: "API_SERVER_ERROR",
        message: "Server unavailable",
        category: "server",
        severity: "retryable",
        domain: "api",
      },
    });

    const { result } = renderHook(() => useLeaderboard());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.error).toBe("Server unavailable");
    expect(result.current.items).toEqual([]);
  });

  it("never implies fabricated wins or a win rate from scores alone", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValueOnce({
      success: true,
      data: [
        {
          rank: 1,
          playerAddress: "GBPOS123456789012345678901234567890123456789012345678",
          score: "250.75",
        },
        {
          rank: 2,
          playerAddress: "GBZERO12345678901234567890123456789012345678901234567",
          score: "0",
        },
        {
          rank: 3,
          playerAddress: "GBNEGV12345678901234567890123456789012345678901234567",
          score: "-40",
        },
      ],
    });

    const { result } = renderHook(() => useLeaderboard());

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.items).toHaveLength(3);

    for (const entry of result.current.items) {
      expect(entry.wins).toBeNull();
      expect(entry.winRate).toBeNull();
    }

    expect(result.current.items[0].totalVolumeXlm).toBe(250.75);
    expect(result.current.items[1].totalVolumeXlm).toBe(0);
    expect(result.current.items[2].totalVolumeXlm).toBe(-40);
  });
});

describe("useSettledRounds pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("exposes cursor and loading-more state and appends only distinct next-page rows", async () => {
    let resolveSecond!: (value: RecentGamesResult) => void;
    const spy = vi
      .spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce(recentGamesPage([1, 2], { nextCursor: "cursor-1", hasNextPage: true }))
      .mockImplementationOnce(
        () =>
          new Promise<RecentGamesResult>((resolve) => {
            resolveSecond = resolve;
          }),
      );

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.nextCursor).toBe("cursor-1");
    expect(result.current.hasMore).toBe(true);
    expect(result.current.isLoadingMore).toBe(false);

    act(() => {
      result.current.loadMore();
    });

    expect(result.current.isLoadingMore).toBe(true);
    expect(spy).toHaveBeenLastCalledWith({
      player: "GALICE123",
      limit: 50,
      cursor: "cursor-1",
    });

    await act(async () => {
      resolveSecond(
        recentGamesPage([1, 3, 3, 4, 3, 4], { nextCursor: null, hasNextPage: false }),
      );
    });

    await waitFor(() => {
      expect(result.current.isLoadingMore).toBe(false);
    });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.items.map((row) => row.id)).toEqual(["1", "2", "3", "4"]);
    expect(result.current.nextCursor).toBeNull();
    expect(result.current.hasMore).toBe(false);
    expect(result.current.error).toBeUndefined();
  });

  it("preserves honest labels and missing metadata when appending a cursor page", async () => {
    const getRecentGames = vi.spyOn(ApiClient.prototype, "getRecentGames");
    const next = recentGamesPage([2, 2]);
    if (!next.success) throw new Error("Expected a successful recent-games fixture");
    next.data.items[0] = {
      ...recentGameDto(2),
      game_type: "dice-variant",
      resolved_at: "not-a-timestamp",
      created_at: "",
    };
    delete (next.data.items[0] as Partial<(typeof next.data.items)[number]>).nonce;
    delete (next.data.items[0] as Partial<(typeof next.data.items)[number]>).range_size;
    next.data.items[0].server_seed = "  ";
    getRecentGames
      .mockResolvedValueOnce(recentGamesPage([1], { nextCursor: "cursor-1" }))
      .mockResolvedValueOnce(next);

    const { result } = renderHook(() => useSettledRounds("GPLAYER"));
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.items[0]).toMatchObject({ id: "1", gameType: "coinflip", nonce: 1, rangeSize: 2 });
    act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.items[1]).toMatchObject({
      id: "2",
      gameType: "unknown",
      game: "Unknown Game (dice-variant)",
      settledAt: null,
      serverSeed: "",
      nonce: null,
      rangeSize: null,
    });
    expect(result.current.hasMore).toBe(false);
  });

  it("treats a response without pagination as the end of the list and makes loadMore a no-op", async () => {
    const spy = vi
      .spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce(recentGamesPage([1]));

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.nextCursor).toBeNull();
    expect(result.current.hasMore).toBe(false);

    act(() => {
      result.current.loadMore();
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(result.current.isLoadingMore).toBe(false);
    expect(result.current.items).toHaveLength(1);
  });

  it("keeps rows and cursor when the next page fails, then retries with the same cursor", async () => {
    const spy = vi
      .spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce(recentGamesPage([1, 2], { nextCursor: "cursor-1", hasNextPage: true }))
      .mockResolvedValueOnce({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "next page failed",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      })
      .mockResolvedValueOnce(recentGamesPage([3], { nextCursor: null, hasNextPage: false }));

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    act(() => {
      result.current.loadMore();
    });

    await waitFor(() => {
      expect(result.current.isLoadingMore).toBe(false);
    });

    expect(result.current.error).toBe("next page failed");
    expect(result.current.items).toHaveLength(2);
    expect(result.current.nextCursor).toBe("cursor-1");
    expect(result.current.hasMore).toBe(true);

    act(() => {
      result.current.loadMore();
    });

    await waitFor(() => {
      expect(result.current.isLoadingMore).toBe(false);
    });

    expect(spy).toHaveBeenLastCalledWith({
      player: "GALICE123",
      limit: 50,
      cursor: "cursor-1",
    });
    expect(result.current.items.map((row) => row.id)).toEqual(["1", "2", "3"]);
    expect(result.current.error).toBeUndefined();
    expect(result.current.hasMore).toBe(false);
  });

  it("appends beyond fifty rounds without duplicates and stops on a repeated cursor", async () => {
    const pageOneIds = Array.from({ length: 50 }, (_, i) => i + 1);
    const pageTwoIds = Array.from({ length: 20 }, (_, i) => i + 41);
    const spy = vi
      .spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce(recentGamesPage(pageOneIds, { nextCursor: "cursor-1", hasNextPage: true }))
      .mockResolvedValueOnce(recentGamesPage(pageTwoIds, { nextCursor: "cursor-1", hasNextPage: true }));

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    act(() => {
      result.current.loadMore();
    });

    await waitFor(() => {
      expect(result.current.isLoadingMore).toBe(false);
    });

    expect(result.current.items).toHaveLength(60);
    const ids = result.current.items.map((row) => row.id);
    expect(new Set(ids).size).toBe(60);
    expect(result.current.hasMore).toBe(false);

    act(() => {
      result.current.loadMore();
    });

    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe("wallet transitions clear prior-wallet rows", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides wallet A rounds as soon as the wallet changes to B, even when B fails", async () => {
    let resolveB!: (value: RecentGamesResult) => void;
    vi.spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce(recentGamesPage([1, 2]))
      .mockImplementationOnce(
        () =>
          new Promise<RecentGamesResult>((resolve) => {
            resolveB = resolve;
          }),
      );

    const { result, rerender } = renderHook(({ player }) => useSettledRounds(player), {
      initialProps: { player: "WALLET_A" },
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.items).toHaveLength(2);

    rerender({ player: "WALLET_B" });

    expect(result.current.items).toEqual([]);
    expect(result.current.isLoading).toBe(true);

    await act(async () => {
      resolveB({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "B failed",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      });
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.items).toEqual([]);
    expect(result.current.error).toBe("B failed");
  });

  it("clears rounds when the wallet disconnects", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames").mockResolvedValueOnce(
      recentGamesPage([1, 2]),
    );

    const { result, rerender } = renderHook(({ player }) => useSettledRounds(player), {
      initialProps: { player: "WALLET_A" as string | null },
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.items).toHaveLength(2);

    rerender({ player: null });

    expect(result.current.items).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeUndefined();
  });

  it("never shows wallet A quest progress as wallet B progress", async () => {
    let resolveB!: (value: Awaited<ReturnType<ApiClient["getQuests"]>>) => void;
    vi.spyOn(ApiClient.prototype, "getQuests")
      .mockResolvedValueOnce({
        success: true,
        data: [
          { questId: "daily-login", progress: 1, target: 1, claimed: false, streak: 1 },
          { questId: "play-5-games", progress: 4, target: 5, claimed: false, streak: 0 },
        ],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveB = resolve;
          }),
      );

    const { result, rerender } = renderHook(({ player }) => useQuests(player), {
      initialProps: { player: "WALLET_A" },
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });
    expect(result.current.items.find((q) => q.id === "play-5-games")?.progress).toBe(4);

    rerender({ player: "WALLET_B" });

    const pending = result.current.items.find((q) => q.id === "play-5-games");
    expect(pending?.progress).toBe(0);
    expect(result.current.items.every((q) => q.progress === 0)).toBe(true);

    await act(async () => {
      resolveB({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "B failed",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      });
    });

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.items.every((q) => q.progress === 0)).toBe(true);
    expect(result.current.error).toBe("B failed");
  });
});

describe("refetch actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recovers failed history, quests and leaderboard reads through refetch", async () => {
    vi.spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "history down",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      })
      .mockResolvedValueOnce(recentGamesPage([7]));
    vi.spyOn(ApiClient.prototype, "getQuests")
      .mockResolvedValueOnce({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "quests down",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: [{ questId: "daily-login", progress: 1, target: 1, claimed: false, streak: 1 }],
      });
    vi.spyOn(ApiClient.prototype, "getLeaderboard")
      .mockResolvedValueOnce({
        success: false,
        error: {
          code: "API_SERVER_ERROR",
          message: "board down",
          category: "server",
          severity: "retryable",
          domain: "api",
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: [{ rank: 1, playerAddress: "GBALICE123456789012345678901234567890123456789012345678", score: "12.5" }],
      });

    const { result } = renderHook(() => ({
      rounds: useSettledRounds("GALICE123"),
      quests: useQuests("GALICE123"),
      leaderboard: useLeaderboard(),
    }));

    await waitFor(() => {
      expect(result.current.rounds.error).toBe("history down");
      expect(result.current.quests.error).toBe("quests down");
      expect(result.current.leaderboard.error).toBe("board down");
    });

    act(() => {
      result.current.rounds.refetch();
      result.current.quests.refetch();
      result.current.leaderboard.refetch();
    });

    await waitFor(() => {
      expect(result.current.rounds.items).toHaveLength(1);
      expect(result.current.quests.items.find((q) => q.id === "daily-login")?.progress).toBe(1);
      expect(result.current.leaderboard.items).toHaveLength(1);
    });

    expect(result.current.rounds.error).toBeUndefined();
    expect(result.current.quests.error).toBeUndefined();
    expect(result.current.leaderboard.error).toBeUndefined();
  });

  it("ignores a second retry while a request is already in flight", async () => {
    let resolveRetry!: (value: RecentGamesResult) => void;
    const spy = vi
      .spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "first attempt failed",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      })
      .mockImplementationOnce(
        () =>
          new Promise<RecentGamesResult>((resolve) => {
            resolveRetry = resolve;
          }),
      );

    const { result } = renderHook(() => useSettledRounds("GALICE123"));

    await waitFor(() => {
      expect(result.current.error).toBe("first attempt failed");
    });

    act(() => {
      result.current.refetch();
    });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.isLoading).toBe(true);

    act(() => {
      result.current.refetch();
    });

    expect(spy).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveRetry(recentGamesPage([1]));
    });

    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });

    expect(spy).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBeUndefined();
  });

  it("drops a stale retry response when the wallet changes mid-request", async () => {
    let resolveStale!: (value: RecentGamesResult) => void;
    vi.spyOn(ApiClient.prototype, "getRecentGames")
      .mockResolvedValueOnce({
        success: false,
        error: {
          code: "API_NETWORK_ERROR",
          message: "A down",
          category: "network",
          severity: "terminal",
          domain: "api",
        },
      })
      .mockImplementationOnce(
        () =>
          new Promise<RecentGamesResult>((resolve) => {
            resolveStale = resolve;
          }),
      )
      .mockResolvedValueOnce(recentGamesPage([9]));

    const { result, rerender } = renderHook(({ player }) => useSettledRounds(player), {
      initialProps: { player: "WALLET_A" as string | null },
    });

    await waitFor(() => {
      expect(result.current.error).toBe("A down");
    });

    act(() => {
      result.current.refetch();
    });

    rerender({ player: "WALLET_B" });

    await waitFor(() => {
      expect(result.current.items.map((row) => row.id)).toEqual(["9"]);
    });

    await act(async () => {
      resolveStale(recentGamesPage([1, 2]));
    });

    expect(result.current.items.map((row) => row.id)).toEqual(["9"]);
    expect(result.current.error).toBeUndefined();
  });
});

