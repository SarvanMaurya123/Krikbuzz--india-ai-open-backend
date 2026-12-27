import { randomUUID } from "node:crypto";
import os from "node:os";
import { MatchModel } from "../../models/match.model.js";

export function createLeaseOwnerId(): string {
  return `${os.hostname()}-${process.pid}-${randomUUID()}`;
}

export class SimulatorLease {
  constructor(
    private readonly matchId: string,
    private readonly ownerId: string,
    private readonly ttlMs: number,
  ) {}

  async acquireOrRenew(now: Date = new Date()): Promise<boolean> {
    const expiresAt = new Date(now.getTime() + this.ttlMs);
    const updated = await MatchModel.findOneAndUpdate(
      {
        _id: this.matchId,
        "simulator.enabled": true,
        $or: [
          { "simulator.leaseOwner": null },
          { "simulator.leaseOwner": this.ownerId },
          { "simulator.leaseExpiresAt": null },
          { "simulator.leaseExpiresAt": { $lte: now } },
        ],
      },
      {
        $set: {
          "simulator.leaseOwner": this.ownerId,
          "simulator.leaseExpiresAt": expiresAt,
        },
      },
      { new: true },
    );
    return updated !== null;
  }

  async release(): Promise<void> {
    await MatchModel.updateOne(
      { _id: this.matchId, "simulator.leaseOwner": this.ownerId },
      {
        $unset: {
          "simulator.leaseOwner": "",
          "simulator.leaseExpiresAt": "",
        },
      },
    );
  }
}
