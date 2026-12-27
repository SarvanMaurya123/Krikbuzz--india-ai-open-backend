import jwt from "jsonwebtoken";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../models/match.model.js", () => ({
  MatchModel: {
    find: vi.fn(),
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    exists: vi.fn(),
  },
}));

vi.mock("../models/ball.model.js", () => ({
  BallModel: {
    find: vi.fn(),
  },
}));

vi.mock("../models/user.model.js", () => ({
  UserModel: {
    findById: vi.fn(),
  },
}));

import { createApp } from "../app";
import { env } from "../config/env";
import { BallModel } from "../models/ball.model.js";
import { MatchModel } from "../models/match.model.js";
import { UserModel } from "../models/user.model.js";
import { buildDemoTeams } from "../modules/simulator/demo-match.js";
import { createScoreboard } from "../modules/scoring/scoring.js";

const matchModel = MatchModel as unknown as {
  find: ReturnType<typeof vi.fn>;
  findById: ReturnType<typeof vi.fn>;
  findByIdAndUpdate: ReturnType<typeof vi.fn>;
  exists: ReturnType<typeof vi.fn>;
};

const ballModel = BallModel as unknown as {
  find: ReturnType<typeof vi.fn>;
};

const userModel = UserModel as unknown as {
  findById: ReturnType<typeof vi.fn>;
};

const app = createApp();
const teams = buildDemoTeams();

function makeMatch(overrides: Record<string, unknown> = {}) {
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  return {
    _id: "demo",
    status: "live",
    format: "T20",
    totalOvers: 20,
    teams,
    currentInnings: 1,
    currentOver: 0,
    legalBallsInOver: 0,
    nextSeq: 1,
    scoreboard: createScoreboard(teams.home, teams.away),
    innings: [],
    simulator: {
      enabled: true,
      generation: 1,
      leaseOwner: "secret-owner",
      leaseExpiresAt: createdAt,
    },
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function makeBall(seq: number) {
  return {
    _id: `ball-${seq}`,
    matchId: "demo",
    seq,
    innings: 1,
    overIndex: 0,
    deliveryInOver: seq,
    batterId: teams.home.players[0]!.id,
    nonStrikerId: teams.home.players[1]!.id,
    bowlerId: teams.away.players[10]!.id,
    batterRuns: 4,
    extras: 0,
    totalRuns: 4,
    extraType: null,
    isLegalDelivery: true,
    isWicket: false,
    wicketType: null,
    dismissedPlayerId: null,
    generation: 1,
    timestamp: new Date("2026-01-01T00:00:03.000Z"),
  };
}

function mockBallQuery(docs: unknown[]) {
  const lean = vi.fn().mockResolvedValue(docs);
  const limit = vi.fn().mockReturnValue({ lean });
  const sort = vi.fn().mockReturnValue({ limit });
  ballModel.find.mockReturnValue({ sort });
  return { sort, limit, lean };
}

function mockActiveUser(role: "fan" | "admin") {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        _id: role === "admin" ? "admin-1" : "user-1",
        role,
        status: "active",
      }),
    }),
  };
}

function tokenFor(role: "fan" | "admin"): string {
  return jwt.sign(
    { sub: role === "admin" ? "admin-1" : "user-1", role },
    env.JWT_ACCESS_SECRET,
    { expiresIn: "10m" },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  userModel.findById.mockImplementation((id: string) =>
    mockActiveUser(id === "admin-1" ? "admin" : "fan"),
  );
});

describe("GET /api/matches", () => {
  it("lists matches with derived scoreboard fields and hides lease internals", async () => {
    matchModel.find.mockReturnValue({
      sort: vi.fn().mockResolvedValue([makeMatch()]),
    });

    const response = await request(app).get("/api/matches");

    expect(response.status).toBe(200);
    expect(response.body.matches).toHaveLength(1);
    expect(response.body.matches[0]).toMatchObject({
      id: "demo",
      status: "live",
      nextSeq: 1,
      scoreboard: {
        runs: 0,
        wickets: 0,
        overs: "0.0",
        runRate: 0,
      },
      simulator: { enabled: true, generation: 1 },
    });
    expect(response.body.matches[0].simulator).not.toHaveProperty("leaseOwner");
  });
});

describe("GET /api/matches/:id", () => {
  it("returns a match", async () => {
    matchModel.findById.mockResolvedValue(makeMatch());

    const response = await request(app).get("/api/matches/demo");

    expect(response.status).toBe(200);
    expect(response.body.match.id).toBe("demo");
  });

  it("returns 404 for an unknown match", async () => {
    matchModel.findById.mockResolvedValue(null);

    const response = await request(app).get("/api/matches/unknown");

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("MATCH_NOT_FOUND");
  });
});

describe("GET /api/matches/:id/balls", () => {
  it("returns balls after since in ascending order", async () => {
    matchModel.exists.mockResolvedValue({ _id: "demo" });
    const chain = mockBallQuery([makeBall(6), makeBall(7)]);

    const response = await request(app).get("/api/matches/demo/balls?since=5");

    expect(response.status).toBe(200);
    expect(response.body.balls.map((ball: { seq: number }) => ball.seq)).toEqual([
      6, 7,
    ]);
    expect(response.body.hasMore).toBe(false);
    expect(response.body.nextSince).toBe(7);
    expect(response.body.balls[0]).toMatchObject({
      id: "ball-6",
      matchId: "demo",
      seq: 6,
      totalRuns: 4,
      isLegalDelivery: true,
    });
    expect(ballModel.find).toHaveBeenCalledWith({
      matchId: "demo",
      seq: { $gt: 5 },
    });
    expect(chain.sort).toHaveBeenCalledWith({ seq: 1 });
    expect(chain.limit).toHaveBeenCalledWith(1001);
  });

  it("reports pagination when more balls remain", async () => {
    matchModel.exists.mockResolvedValue({ _id: "demo" });
    const chain = mockBallQuery([makeBall(1), makeBall(2), makeBall(3)]);

    const response = await request(app).get(
      "/api/matches/demo/balls?since=0&limit=2",
    );

    expect(response.status).toBe(200);
    expect(response.body.balls).toHaveLength(2);
    expect(response.body.hasMore).toBe(true);
    expect(response.body.nextSince).toBe(2);
    expect(chain.limit).toHaveBeenCalledWith(3);
  });

  it("rejects a negative since cursor", async () => {
    const response = await request(app).get(
      "/api/matches/demo/balls?since=-1",
    );

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(ballModel.find).not.toHaveBeenCalled();
  });

  it("returns 404 when the match does not exist", async () => {
    matchModel.exists.mockResolvedValue(null);

    const response = await request(app).get("/api/matches/missing/balls");

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("MATCH_NOT_FOUND");
  });
});

describe("POST /api/matches/:id/simulate", () => {
  it("requires authentication", async () => {
    const response = await request(app)
      .post("/api/matches/demo/simulate")
      .send({ action: "pause" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("UNAUTHORIZED");
    expect(matchModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("forbids fans from controlling the simulator", async () => {
    const response = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Cookie", `accessToken=${tokenFor("fan")}`)
      .send({ action: "pause" });

    expect(response.status).toBe(403);
    expect(response.body.error.code).toBe("FORBIDDEN");
    expect(matchModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("allows an admin to pause and releases the lease", async () => {
    matchModel.findByIdAndUpdate.mockResolvedValue(
      makeMatch({ simulator: { enabled: false, generation: 1 } }),
    );

    const response = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ action: "pause" });

    expect(response.status).toBe(200);
    expect(response.body.match.simulator.enabled).toBe(false);
    expect(matchModel.findByIdAndUpdate).toHaveBeenCalledWith(
      "demo",
      {
        $set: { "simulator.enabled": false },
        $unset: {
          "simulator.leaseOwner": "",
          "simulator.leaseExpiresAt": "",
        },
      },
      { new: true },
    );
  });

  it("allows an admin to resume", async () => {
    matchModel.findByIdAndUpdate.mockResolvedValue(makeMatch());

    const response = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ action: "resume" });

    expect(response.status).toBe(200);
    expect(matchModel.findByIdAndUpdate).toHaveBeenCalledWith(
      "demo",
      { $set: { "simulator.enabled": true } },
      { new: true },
    );
  });

  it("rejects unsupported simulator actions", async () => {
    const response = await request(app)
      .post("/api/matches/demo/simulate")
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ action: "reset" });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(matchModel.findByIdAndUpdate).not.toHaveBeenCalled();
  });

  it("returns 404 when the match does not exist", async () => {
    matchModel.findByIdAndUpdate.mockResolvedValue(null);

    const response = await request(app)
      .post("/api/matches/missing/simulate")
      .set("Cookie", `accessToken=${tokenFor("admin")}`)
      .send({ action: "start" });

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("MATCH_NOT_FOUND");
  });
});
