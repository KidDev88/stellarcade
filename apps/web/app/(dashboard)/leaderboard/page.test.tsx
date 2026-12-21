import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LeaderboardPage from "./page";
import { ApiClient } from "../../../src/services/typed-api-sdk";

vi.mock("../../../src/hooks/useWalletStatus", () => ({
  useWalletStatus: vi.fn(() => ({ address: null, status: "DISCONNECTED" })),
}));

describe("LeaderboardPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows only the loading state while the ranking request is pending", () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockReturnValue(
      new Promise(() => {}) as never,
    );

    render(<LeaderboardPage />);

    expect(screen.getByTestId("leaderboard-loading")).toBeInTheDocument();
    expect(screen.getByText(/Loading rankings from network/)).toBeInTheDocument();
    expect(screen.queryByText("Nobody on the board yet")).not.toBeInTheDocument();
    expect(screen.queryByText("Play the first round")).not.toBeInTheDocument();
  });

  it("shows the empty competition copy after a successful empty response", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValue({
      success: true,
      data: [],
    });

    render(<LeaderboardPage />);

    expect(await screen.findByText("Nobody on the board yet")).toBeInTheDocument();
    expect(screen.getByText("Play the first round")).toBeInTheDocument();
    expect(screen.queryByTestId("leaderboard-loading")).not.toBeInTheDocument();
  });

  it("renders ranking entries after a successful populated response", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValue({
      success: true,
      data: [
        {
          rank: 1,
          playerAddress: "GBALICE12345678901234567890123456789012345678901234567890",
          score: "250.75",
        },
      ],
    });

    render(<LeaderboardPage />);

    expect(
      await screen.findByRole("heading", { name: "Top Ranked Players" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("GBALIC…7890").length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByTestId("leaderboard-loading")).not.toBeInTheDocument();
    expect(screen.queryByText("Nobody on the board yet")).not.toBeInTheDocument();
  });

  it("renders an unavailable prize state instead of a derived pool or rolling clock", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValue({
      success: true,
      data: [
        {
          rank: 1,
          playerAddress: "GBALICE12345678901234567890123456789012345678901234567890",
          score: "250.75",
        },
      ],
    });

    const { rerender } = render(<LeaderboardPage />);

    expect(await screen.findByTestId("leaderboard-prize-unavailable")).toBeInTheDocument();
    expect(screen.queryByTestId("leaderboard-prize-ticker")).not.toBeInTheDocument();
    expect(screen.queryByTestId("leaderboard-prize-ticker-clock")).not.toBeInTheDocument();
    expect(screen.queryByText(/XLM Pool/)).not.toBeInTheDocument();
    expect(screen.queryByText("Resets In")).not.toBeInTheDocument();
    expect(screen.queryByText(/Top Prizes/)).not.toBeInTheDocument();

    rerender(<LeaderboardPage />);
    expect(await screen.findByTestId("leaderboard-prize-unavailable")).toBeInTheDocument();
    expect(screen.queryByTestId("leaderboard-prize-ticker-clock")).not.toBeInTheDocument();
    expect(screen.queryByText(/XLM Pool/)).not.toBeInTheDocument();
  });

  it("renders the request failure instead of the empty state", async () => {
    vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValue({
      success: false,
      error: {
        code: "API_SERVER_ERROR",
        message: "Server unavailable",
        category: "server",
        severity: "retryable",
        domain: "api",
      },
    });

    render(<LeaderboardPage />);

    expect(await screen.findByText("Server unavailable")).toBeInTheDocument();
    expect(screen.queryByText("Nobody on the board yet")).not.toBeInTheDocument();
    expect(screen.queryByTestId("leaderboard-loading")).not.toBeInTheDocument();
  });

  it("keeps the unsupported weekly timeframe disabled with an explanation and one request", async () => {
    const spy = vi.spyOn(ApiClient.prototype, "getLeaderboard").mockResolvedValue({
      success: true,
      data: [
        {
          rank: 1,
          playerAddress: "GBALICE12345678901234567890123456789012345678901234567890",
          score: "250.75",
        },
      ],
    });

    render(<LeaderboardPage />);

    expect(
      await screen.findByRole("heading", { name: "Top Ranked Players" }),
    ).toBeInTheDocument();

    const weekly = screen.getByRole("button", { name: "Weekly Epoch" });
    expect(weekly).toBeDisabled();
    expect(weekly).toHaveAttribute("aria-describedby", "leaderboard-timeframe-note");
    expect(screen.getByText(/Weekly rankings are not available yet/)).toBeInTheDocument();

    const allTime = screen.getByRole("button", { name: "All-Time" });
    expect(allTime).toBeEnabled();
    expect(allTime).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(weekly);

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ game: undefined, limit: 50 });
    expect(allTime).toHaveAttribute("aria-pressed", "true");
  });
});
