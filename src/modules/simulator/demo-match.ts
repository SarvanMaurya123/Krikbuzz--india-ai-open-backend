import type { Match, Player, PlayerRole, Team } from "../../models/match.model.js";
import { createScoreboard } from "../scoring/scoring.js";

export const DEMO_MATCH_ID = "demo";

const HOME_PLAYER_NAMES = [
  "Aarav Mehta",
  "Rohan Iyer",
  "Kabir Shah",
  "Dev Patel",
  "Arjun Nair",
  "Vikram Rao",
  "Ishan Kulkarni",
  "Yash Deshmukh",
  "Manav Joshi",
  "Siddharth Verma",
  "Nikhil Bhandari",
];

const AWAY_PLAYER_NAMES = [
  "Karan Reddy",
  "Aditya Menon",
  "Rahul Krishnan",
  "Sanjay Pillai",
  "Varun Subramanian",
  "Tejas Naik",
  "Harsh Vardhan",
  "Pranav Bhatia",
  "Kunal Chopra",
  "Dhruv Malhotra",
  "Omkar Sethi",
];

function buildPlayers(prefix: string, names: string[]): Player[] {
  return names.map((name, index) => {
    const role: PlayerRole =
      index < 6 ? "batter" : index < 8 ? "all_rounder" : "bowler";
    return {
      id: `${prefix}-${index + 1}`,
      name,
      role,
    };
  });
}

export function buildDemoTeams(): { home: Team; away: Team } {
  const home: Team = {
    id: "mumbai-falcons",
    name: "Mumbai Falcons",
    shortName: "MUM",
    players: buildPlayers("mum", HOME_PLAYER_NAMES),
  };
  const away: Team = {
    id: "chennai-kings",
    name: "Chennai Kings",
    shortName: "CHE",
    players: buildPlayers("che", AWAY_PLAYER_NAMES),
  };
  return { home, away };
}

export function createDemoMatchState(now: Date = new Date()): Match {
  const teams = buildDemoTeams();
  return {
    _id: DEMO_MATCH_ID,
    status: "live",
    format: "T20",
    totalOvers: 20,
    teams,
    currentInnings: 1,
    currentOver: 0,
    legalBallsInOver: 0,
    nextSeq: 1,
    predictionRevision: 0,
    scoreboard: createScoreboard(teams.home, teams.away),
    innings: [],
    simulator: {
      enabled: true,
      generation: 1,
      leaseOwner: null,
      leaseExpiresAt: null,
    },
    createdAt: now,
    updatedAt: now,
  };
}
