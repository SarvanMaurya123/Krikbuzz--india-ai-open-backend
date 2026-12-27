import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app";
import { openApiSpec } from "../docs/openapi";

describe("Swagger docs", () => {
  it("serves the Swagger UI page", async () => {
    const response = await request(createApp()).get("/api-docs/");

    expect(response.status).toBe(200);
    expect(response.text).toContain("Swagger UI");
  });

  it("serves the OpenAPI spec to Swagger UI", async () => {
    const response = await request(createApp()).get("/api-docs/swagger-ui-init.js");

    expect(response.status).toBe(200);
    expect(response.text).toContain("/api/auth/login");
  });

  it("documents Ask Match, commentary reprocessing, and admin management", () => {
    expect(openApiSpec.paths["/api/matches/{id}/ask"]).toBeDefined();
    expect(
      openApiSpec.paths["/api/matches/{id}/commentary/{seq}/reprocess"],
    ).toBeDefined();
    expect(openApiSpec.paths["/api/admin/users"]).toBeDefined();
    expect(openApiSpec.paths["/api/admin/users/{id}/role"]).toBeDefined();
  });
});
