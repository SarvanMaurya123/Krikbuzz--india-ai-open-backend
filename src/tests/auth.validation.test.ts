import { describe, expect, it } from "vitest";
import { loginSchema, signupSchema } from "../modules/auth/auth.validation";

describe("auth validation", () => {
  it("normalizes signup email and trims name", () => {
    const result = signupSchema.parse({
      name: "  Cricket Fan  ",
      email: "  Fan@Example.COM ",
      password: "password123",
    });

    expect(result).toEqual({
      name: "Cricket Fan",
      email: "fan@example.com",
      password: "password123",
    });
  });

  it("rejects invalid signup input", () => {
    expect(() =>
      signupSchema.parse({ name: "A", email: "not-an-email", password: "short" }),
    ).toThrow();
  });

  it("rejects an invalid login email", () => {
    expect(() =>
      loginSchema.parse({ email: "invalid", password: "password123" }),
    ).toThrow();
  });
});
