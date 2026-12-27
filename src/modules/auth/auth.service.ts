import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import jwt, { type SignOptions } from "jsonwebtoken";
import type { ClientSession } from "mongoose";
import { runInTransaction } from "../../config/database.js";
import { env } from "../../config/env.js";
import { RefreshTokenModel } from "../../models/refresh-token.model.js";
import { UserModel, type User } from "../../models/user.model.js";
import { AppError } from "../../shared/errors/app-error.js";
import type { LoginInput, SignupInput } from "./auth.validation.js";

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: User["role"];
}

export interface AuthResult {
  token: string;
  accessToken: string;
  refreshToken: string;
  user: PublicUser;
}

function toPublicUser(user: {
  _id: unknown;
  name: string;
  email: string;
  role: User["role"];
}): PublicUser {
  return {
    id: String(user._id),
    name: user.name,
    email: user.email,
    role: user.role,
  };
}

function createAccessToken(user: PublicUser): string {
  const options: SignOptions = {
    algorithm: "HS256",
    expiresIn: env.JWT_ACCESS_TTL as SignOptions["expiresIn"],
  };
  return jwt.sign({ sub: user.id, role: user.role }, env.JWT_ACCESS_SECRET, options);
}

function generateRefreshToken(): string {
  return randomBytes(48).toString("hex");
}

function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === 11000
  );
}

async function issueSession(
  user: PublicUser,
  session?: ClientSession,
): Promise<AuthResult> {
  const accessToken = createAccessToken(user);
  const refreshToken = generateRefreshToken();
  const refreshTokenDoc = {
    userId: user.id,
    tokenHash: hashRefreshToken(refreshToken),
    expiresAt: new Date(Date.now() + env.JWT_REFRESH_TTL_MS),
  };

  if (session) {
    await RefreshTokenModel.create([refreshTokenDoc], { session });
  } else {
    await RefreshTokenModel.create(refreshTokenDoc);
  }

  return { token: accessToken, accessToken, refreshToken, user };
}

export async function signup(input: SignupInput): Promise<PublicUser> {
  const existing = await UserModel.exists({ email: input.email });
  if (existing) {
    throw new AppError(409, "EMAIL_TAKEN", "Email is already registered");
  }

  const passwordHash = await bcrypt.hash(input.password, env.PASSWORD_HASH_COST);

  try {
    const user = await UserModel.create({
      name: input.name,
      email: input.email,
      passwordHash,
    });
    return toPublicUser(user);
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new AppError(409, "EMAIL_TAKEN", "Email is already registered");
    }
    throw error;
  }
}

export async function login(input: LoginInput): Promise<AuthResult> {
  const user = await UserModel.findOne({ email: input.email }).select("+passwordHash");

  if (!user || user.status !== "active") {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  const passwordMatches = await bcrypt.compare(input.password, user.passwordHash);
  if (!passwordMatches) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password");
  }

  return issueSession(toPublicUser(user));
}

export async function refreshSession(refreshToken: string): Promise<AuthResult> {
  const tokenHash = hashRefreshToken(refreshToken);

  return runInTransaction(async (session) => {
    const storedToken = await RefreshTokenModel.findOneAndDelete(
      { tokenHash, expiresAt: { $gt: new Date() } },
      { session },
    );

    if (!storedToken) {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Invalid or expired refresh token");
    }

    const user = await UserModel.findById(storedToken.userId).session(session);
    if (!user || user.status !== "active") {
      throw new AppError(401, "INVALID_REFRESH_TOKEN", "Invalid or expired refresh token");
    }

    return issueSession(toPublicUser(user), session);
  });
}

export async function logout(refreshToken: string | undefined): Promise<void> {
  if (!refreshToken) return;
  await RefreshTokenModel.deleteOne({ tokenHash: hashRefreshToken(refreshToken) });
}

export async function getCurrentUser(userId: string): Promise<PublicUser> {
  const user = await UserModel.findById(userId);
  if (!user || user.status !== "active") {
    throw new AppError(401, "UNAUTHORIZED", "Authentication required");
  }
  return toPublicUser(user);
}
