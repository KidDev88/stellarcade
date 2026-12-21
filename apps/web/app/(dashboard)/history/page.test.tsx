import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import React from "react";

import type { SettledRound } from "../../../src/services/player-data";

const rounds = vi.hoisted(() => ({ items: [] as SettledRound[] }));
vi.mock("../../../src/services/player-data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/services/player-data")>()),
  useSettledRounds: () => ({ items: rounds.items, isLoading: false, error: undefined }),
}));

import HistoryPage from "./page";

function makeRound(overrides: Partial<SettledRound> = {}): SettledRound {
  return {
    id: "42",
    game: "Coin Flip",
    gameType: "coinflip",
    wagerXlm: 10,
    payoutXlm: 19.5,
    outcome: "WIN",
    settledAt: Date.parse("2026-10-17T12:01:00Z"),
    serverSeed: "seed123",
    commitHash: "hash123",
    clientSeed: "client123",
    nonce: 1,
    rangeSize: 2,
    ...overrides,
  };
}

function proofLinkFor(id: string): HTMLAnchorElement | null {
  const row = screen.getByText(`ID: ${id}`).closest("tr");
  if (!row) return null;
  return within(row as HTMLElement).queryByRole("link", { name: /Verify Proof/i });
}

describe("HistoryPage proof links", () => {
  beforeEach(() => {
    rounds.items = [];
  });

  it("encodes proof query parameters so reserved characters round-trip exactly", () => {
    const trickySeed = "a&b+c#d=e%f é/💥";
    const trickyClient = "client seed with spaces & symbols=1";
    rounds.items = [makeRound({ serverSeed: trickySeed, clientSeed: trickyClient })];

    render(<HistoryPage />);

    const link = proofLinkFor("42");
    expect(link).not.toBeNull();

    const query = new URLSearchParams(link!.getAttribute("href")!.split("?")[1]);
    expect(query.get("serverSeed")).toBe(trickySeed);
    expect(query.get("clientSeed")).toBe(trickyClient);
    expect(query.get("commitHash")).toBe("hash123");
    expect(query.get("nonce")).toBe("1");
    expect(query.get("rangeSize")).toBe("2");
    expect([...query.keys()].sort()).toEqual([
      "clientSeed",
      "commitHash",
      "nonce",
      "rangeSize",
      "serverSeed",
    ]);
    // Raw reserved characters must not leak into the query structure.
    expect(link!.getAttribute("href")).not.toContain("#");
    expect(link!.getAttribute("href")).not.toContain(" ");
  });

  it("disables proof navigation when the server seed is absent", () => {
    rounds.items = [makeRound({ id: "43", serverSeed: "" })];

    render(<HistoryPage />);

    expect(proofLinkFor("43")).toBeNull();
    expect(screen.getByText(/Proof data unavailable for this round/i)).toBeInTheDocument();
  });

  it("disables proof navigation when the commitment is absent", () => {
    rounds.items = [makeRound({ id: "44", commitHash: "" })];

    render(<HistoryPage />);

    expect(proofLinkFor("44")).toBeNull();
    expect(screen.getByText(/Proof data unavailable for this round/i)).toBeInTheDocument();
  });

  it("disables proof navigation at the range boundary (rangeSize below 1)", () => {
    rounds.items = [makeRound({ id: "45", rangeSize: 0 })];

    render(<HistoryPage />);

    expect(proofLinkFor("45")).toBeNull();
    expect(screen.getByText(/Proof data unavailable for this round/i)).toBeInTheDocument();
  });

  it("hides navigation when numeric metadata is missing or a required field is blank", () => {
    rounds.items = [
      makeRound({ id: "47", nonce: null }),
      makeRound({ id: "48", rangeSize: null }),
      makeRound({ id: "49", clientSeed: "   " }),
      makeRound({ id: "50", nonce: 0 }),
    ];

    render(<HistoryPage />);

    for (const id of ["47", "48", "49"]) expect(proofLinkFor(id)).toBeNull();
    expect(proofLinkFor("50")).not.toBeNull();
  });

  it("disables proof navigation for a non-integer nonce", () => {
    rounds.items = [makeRound({ id: "46", nonce: 1.5 })];

    render(<HistoryPage />);

    expect(proofLinkFor("46")).toBeNull();
    expect(screen.getByText(/Proof data unavailable for this round/i)).toBeInTheDocument();
  });
});

describe("HistoryPage settlement time display", () => {
  beforeEach(() => {
    rounds.items = [];
  });

  it("shows an explicit unknown time instead of fabricating one", () => {
    rounds.items = [makeRound({ id: "50", settledAt: null })];

    render(<HistoryPage />);

    expect(screen.getByText("Unknown settlement time")).toBeInTheDocument();
    expect(screen.queryByText(/Invalid Date/i)).not.toBeInTheDocument();
  });

  it("renders a real settlement timestamp when one exists", () => {
    rounds.items = [makeRound({ id: "51" })];

    render(<HistoryPage />);

    expect(screen.getByText(new Date(Date.parse("2026-10-17T12:01:00Z")).toLocaleString())).toBeInTheDocument();
    expect(screen.queryByText("Unknown settlement time")).not.toBeInTheDocument();
  });
});

describe("HistoryPage game labels", () => {
  beforeEach(() => {
    rounds.items = [];
  });

  it("keeps an unfamiliar backend game identity instead of labeling it Coin Flip", () => {
    rounds.items = [makeRound({ id: "60", game: "Unknown Game (blackjack)", gameType: "unknown" })];

    render(<HistoryPage />);

    expect(screen.getByText("Unknown Game (blackjack)")).toBeInTheDocument();
    expect(screen.queryByText("Coin Flip")).not.toBeInTheDocument();
  });
});
