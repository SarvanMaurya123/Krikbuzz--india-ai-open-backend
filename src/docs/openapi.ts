const errorResponse = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: {
        code: { type: "string", example: "INVALID_CREDENTIALS" },
        message: { type: "string", example: "Invalid email or password" },
        details: {
          type: "array",
          items: {
            type: "object",
            properties: {
              path: { type: "string", example: "email" },
              message: { type: "string", example: "Invalid email address" },
            },
          },
        },
      },
      required: ["code", "message"],
    },
  },
  required: ["error"],
};

const authResponse = {
  type: "object",
  properties: {
    token: { type: "string", description: "Short-lived access token (also set as HttpOnly cookie)" },
    user: { $ref: "#/components/schemas/User" },
  },
  required: ["token", "user"],
};

export const openApiSpec = {
  openapi: "3.0.3",
  info: {
    title: "Krikbuzz Live API",
    version: "1.0.0",
    description:
      "Backend API documentation. Auth supports both Authorization: Bearer <token> and HttpOnly cookies (accessToken, refreshToken). Signup and login return { token, user }. Realtime events are delivered over native WebSocket at /ws?matchId=<id>&since=<seq> as JSON ball, chat, commentary, and innings_summary events.",
  },
  servers: [{ url: "/" }],
  tags: [
    { name: "Health" },
    { name: "Auth" },
    { name: "Admin" },
    { name: "Matches" },
    { name: "Predictions" },
    { name: "Leaderboard" },
    { name: "Chat" },
    { name: "Ask Match" },
    { name: "Commentary" },
    { name: "Simulator" },
  ],
  paths: {
    "/api/health": {
      get: {
        tags: ["Health"],
        summary: "Health check",
        responses: {
          "200": {
            description: "Service is up",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { status: { type: "string", example: "ok" } },
                  required: ["status"],
                },
              },
            },
          },
        },
      },
    },
    "/api/auth/signup": {
      post: {
        tags: ["Auth"],
        summary: "Register a fan account",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name", "email", "password"],
                properties: {
                  name: { type: "string", minLength: 2, maxLength: 50, example: "Cricket Fan" },
                  email: { type: "string", format: "email", example: "fan@example.com" },
                  password: { type: "string", minLength: 8, maxLength: 72, example: "password123" },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "User created as fan; returns Bearer token and sets auth cookies.",
            content: {
              "application/json": {
                schema: authResponse,
              },
            },
          },
          "400": {
            description: "Validation error",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "409": {
            description: "Email already registered",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/auth/login": {
      post: {
        tags: ["Auth"],
        summary: "Login with email and password",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["email", "password"],
                properties: {
                  email: { type: "string", format: "email", example: "fan@example.com" },
                  password: { type: "string", example: "password123" },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Login successful; sets accessToken and refreshToken cookies",
            content: { "application/json": { schema: authResponse } },
          },
          "400": {
            description: "Validation error",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "401": {
            description: "Invalid email or password",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/auth/refresh": {
      post: {
        tags: ["Auth"],
        summary: "Rotate refresh token and issue a new access token",
        security: [{ refreshCookie: [] }],
        responses: {
          "200": {
            description: "New access token cookie and rotated refresh token cookie issued",
            content: { "application/json": { schema: authResponse } },
          },
          "401": {
            description: "Invalid or expired refresh token cookie",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/auth/logout": {
      post: {
        tags: ["Auth"],
        summary: "Revoke refresh token and clear auth cookies",
        security: [{ refreshCookie: [] }],
        responses: {
          "200": {
            description: "Logged out",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { message: { type: "string", example: "Logged out" } },
                },
              },
            },
          },
        },
      },
    },
    "/api/auth/me": {
      get: {
        tags: ["Auth"],
        summary: "Get the current authenticated user",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        responses: {
          "200": {
            description: "Current user",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { user: { $ref: "#/components/schemas/User" } },
                  required: ["user"],
                },
              },
            },
          },
          "401": {
            description: "Missing, invalid, or expired access token",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/matches": {
      get: {
        tags: ["Matches"],
        summary: "List matches",
        responses: {
          "200": {
            description: "Matches ordered by creation time",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    matches: {
                      type: "array",
                      items: { $ref: "#/components/schemas/Match" },
                    },
                  },
                  required: ["matches"],
                },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}": {
      get: {
        tags: ["Matches"],
        summary: "Get a match with its current scoreboard",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        responses: {
          "200": {
            description: "Match state",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { match: { $ref: "#/components/schemas/Match" } },
                  required: ["match"],
                },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/admin/overview": {
      get: {
        tags: ["Admin"],
        summary: "Get aggregated platform metrics and live WebSocket viewer counts",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        responses: {
          "200": { description: "Platform overview stats" },
          "403": { description: "Admin role required" },
        },
      },
    },
    "/api/matches/{id}/analytics": {
      get: {
        tags: ["Matches"],
        summary: "Get win probability, partnership, run distribution, fall of wickets, and top performers",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
        ],
        responses: {
          "200": { description: "Computed live match analytics" },
          "404": { description: "Match not found" },
        },
      },
    },
    "/api/matches/{id}/reactions": {
      get: {
        tags: ["Matches"],
        summary: "Get persisted reaction counts for a match",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
        ],
        responses: { "200": { description: "Emoji reaction counters" } },
      },
      post: {
        tags: ["Matches"],
        summary: "Submit a live emoji reaction and broadcast it over /ws",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["emoji"],
                properties: {
                  emoji: { type: "string", enum: ["🔥", "👏", "🏏", "😱", "💯", "🎉"] },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Reaction counted and broadcast" },
          "429": { description: "Rate limited" },
        },
      },
    },
    "/api/matches/{id}/viewers": {
      get: {
        tags: ["Matches"],
        summary: "Get current live WebSocket viewer count for a match",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
        ],
        responses: { "200": { description: "Live viewer count" } },
      },
    },
    "/api/matches/{id}/balls": {
      get: {
        tags: ["Matches"],
        summary: "Get persisted deliveries after a sequence cursor",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
          {
            name: "since",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 0, default: 0 },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 5000, default: 1000 },
          },
        ],
        responses: {
          "200": {
            description: "Balls in ascending sequence order",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    balls: {
                      type: "array",
                      items: { $ref: "#/components/schemas/Ball" },
                    },
                    hasMore: { type: "boolean" },
                    nextSince: { type: "integer" },
                  },
                  required: ["balls", "hasMore", "nextSince"],
                },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/matches/{id}/predictions/insight": {
      post: {
        tags: ["Predictions"],
        summary: "Generate an advanced AI over forecast from verified match facts",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["innings", "over"],
                additionalProperties: false,
                properties: {
                  innings: { type: "integer", minimum: 1 },
                  over: { type: "integer", minimum: 0 },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "AI or deterministic local forecast",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    insight: {
                      type: "object",
                      properties: {
                        bucket: {
                          type: "string",
                          enum: ["0-5", "6-10", "11+"],
                        },
                        confidence: { type: "number", minimum: 0, maximum: 1 },
                        reasoning: { type: "string" },
                        source: {
                          type: "string",
                          enum: ["gemini", "local"],
                        },
                        generatedAt: {
                          type: "string",
                          format: "date-time",
                        },
                      },
                      required: ["bucket", "confidence", "reasoning", "source"],
                    },
                  },
                  required: ["insight"],
                },
              },
            },
          },
          "400": {
            description: "Validation error or over is not open",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "409": {
            description: "The match is not live or the over has started",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}/predictions": {
      post: {
        tags: ["Predictions"],
        summary: "Submit one pre-over bucket prediction as a fan",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["innings", "over", "bucket"],
                additionalProperties: false,
                properties: {
                  innings: { type: "integer", minimum: 1, example: 1 },
                  over: { type: "integer", minimum: 0, example: 5 },
                  bucket: {
                    type: "string",
                    enum: ["0-5", "6-10", "11+"],
                    example: "6-10",
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Prediction created and open until the over starts",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    prediction: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        matchId: { type: "string" },
                        userId: { type: "string" },
                        innings: { type: "integer" },
                        over: { type: "integer" },
                        overIndex: { type: "integer" },
                        bucket: {
                          type: "string",
                          enum: ["0-5", "6-10", "11+"],
                        },
                        status: {
                          type: "string",
                          enum: ["open", "locked", "scored"],
                        },
                        points: { type: "integer", nullable: true },
                        actualRuns: { type: "integer", nullable: true },
                        createdAt: { type: "string", format: "date-time" },
                        scoredAt: {
                          type: "string",
                          format: "date-time",
                          nullable: true,
                        },
                      },
                    },
                  },
                  required: ["prediction"],
                },
              },
            },
          },
          "400": {
            description: "Validation error or over is not currently open",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "403": {
            description: "Fan role required",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "409": {
            description:
              "Over already started, prediction locked, or duplicate prediction",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}/leaderboard": {
      get: {
        tags: ["Leaderboard"],
        summary: "Get a deterministic match leaderboard",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        responses: {
          "200": {
            description:
              "Ranked entries (total points desc, correct predictions desc, user ID asc)",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    leaderboard: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          rank: { type: "integer", example: 1 },
                          userId: { type: "string" },
                          name: { type: "string", example: "Cricket Fan" },
                          totalPoints: { type: "integer", example: 13 },
                          correctPredictions: { type: "integer", example: 1 },
                          adjacentPredictions: { type: "integer", example: 1 },
                          predictionCount: { type: "integer", example: 2 },
                          updatedAt: { type: "string", format: "date-time" },
                        },
                        required: ["rank", "userId", "name", "totalPoints"],
                      },
                    },
                  },
                  required: ["leaderboard"],
                },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}/predictions/me": {
      get: {
        tags: ["Predictions"],
        summary: "List the current user's predictions for a match",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        responses: {
          "200": {
            description: "Current user's predictions",
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/matches/{id}/commentary": {
      get: {
        tags: ["Commentary"],
        summary: "List persisted ball commentary for a match",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
          { name: "since", in: "query", required: false, schema: { type: "integer", minimum: 0, default: 0 } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 500, default: 200 } },
        ],
        responses: {
          "200": { description: "Persisted commentary items" },
        },
      },
    },
    "/api/matches/{id}/innings-summaries": {
      get: {
        tags: ["Commentary"],
        summary: "List AI-generated innings summaries with 3 highlights",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
        ],
        responses: {
          "200": { description: "Stored innings summaries" },
        },
      },
    },
    "/api/matches/{id}/chat": {
      get: {
        tags: ["Chat"],
        summary: "List recent approved chat messages for a match",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", example: "demo" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
        ],
        responses: {
          "200": { description: "Recent approved chat messages in chronological order" },
        },
      },
      post: {
        tags: ["Chat"],
        summary: "Moderate, rate-limit, persist and broadcast a chat message",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["text"],
                additionalProperties: false,
                properties: {
                  text: {
                    type: "string",
                    minLength: 1,
                    maxLength: 500,
                    example: "What a fantastic six!",
                  },
                },
              },
            },
          },
        },
        responses: {
          "201": {
            description: "Approved message persisted and broadcast on /ws",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    message: {
                      type: "object",
                      properties: {
                        id: { type: "string" },
                        matchId: { type: "string" },
                        user: {
                          type: "object",
                          properties: {
                            id: { type: "string" },
                            name: { type: "string" },
                          },
                          required: ["id", "name"],
                        },
                        text: { type: "string" },
                        createdAt: { type: "string", format: "date-time" },
                      },
                      required: ["id", "matchId", "user", "text", "createdAt"],
                    },
                  },
                  required: ["message"],
                },
              },
            },
          },
          "400": {
            description: "Validation error",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "422": {
            description: "Blocked by moderation; not persisted or broadcast",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "429": {
            description:
              "Chat rate limit exceeded (five attempts per rolling ten-second window); Retry-After header supplied",
            headers: {
              "Retry-After": {
                description: "Seconds until the next attempt is allowed",
                schema: { type: "integer" },
              },
            },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "503": {
            description:
              "Moderation provider unavailable; message failed closed and was not persisted",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}/ask": {
      post: {
        tags: ["Ask Match"],
        summary:
          "Answer a supported question from verified stored match data with explicit refusal when data is unavailable",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["question"],
                additionalProperties: false,
                properties: {
                  question: {
                    type: "string",
                    minLength: 1,
                    maxLength: 500,
                    example: "Who is the top scorer?",
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description:
              "Grounded answer or explicit refusal; unsupported questions never receive invented statistics",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    answer: {
                      type: "string",
                      example:
                        "Aarav Mehta is the top scorer with 42 runs from 28 balls.",
                    },
                  },
                  required: ["answer"],
                },
              },
            },
          },
          "400": {
            description: "Question validation error",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Match not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "429": {
            description:
              "Ask Match rate limit exceeded; Retry-After header supplied",
            headers: {
              "Retry-After": {
                description: "Seconds until the next request is allowed",
                schema: { type: "integer" },
              },
            },
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}/commentary/{seq}/reprocess": {
      post: {
        tags: ["Commentary"],
        summary: "Requeue a terminally failed commentary job (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
          {
            name: "seq",
            in: "path",
            required: true,
            schema: { type: "integer", minimum: 1, example: 1 },
          },
        ],
        responses: {
          "202": {
            description: "Failed commentary job reset to queued",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", example: "queued" },
                  },
                  required: ["status"],
                },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "403": {
            description: "Admin role required",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "404": {
            description: "Commentary job not found",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
          "409": {
            description: "Commentary job is not terminally failed",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/Error" },
              },
            },
          },
        },
      },
    },
    "/api/matches/{id}/simulate": {
      post: {
        tags: ["Simulator"],
        summary: "Control the demo simulator (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "string", example: "demo" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["action"],
                properties: {
                  action: {
                    type: "string",
                    enum: ["start", "pause", "resume"],
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Updated match state",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { match: { $ref: "#/components/schemas/Match" } },
                  required: ["match"],
                },
              },
            },
          },
          "401": {
            description: "Authentication required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "403": {
            description: "Admin role required",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
          "404": {
            description: "Match not found",
            content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
          },
        },
      },
    },
    "/api/admin/users": {
      get: {
        tags: ["Admin"],
        summary: "List users with pagination, search, and role/status filters (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          { name: "page", in: "query", schema: { type: "integer", minimum: 1, default: 1 } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
          { name: "search", in: "query", schema: { type: "string", maxLength: 100 } },
          { name: "role", in: "query", schema: { type: "string", enum: ["fan", "admin"] } },
          { name: "status", in: "query", schema: { type: "string", enum: ["active", "disabled"] } },
        ],
        responses: {
          "200": {
            description: "Safe user records and pagination metadata",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    users: { type: "array", items: { $ref: "#/components/schemas/AdminUser" } },
                    pagination: {
                      type: "object",
                      properties: {
                        page: { type: "integer" },
                        limit: { type: "integer" },
                        total: { type: "integer" },
                        totalPages: { type: "integer" },
                      },
                    },
                  },
                },
              },
            },
          },
          "400": { description: "Invalid query", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "401": { description: "Authentication required", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "403": { description: "Current active admin role required", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/admin/users/{id}/role": {
      patch: {
        tags: ["Admin"],
        summary: "Change a user's role with self/last-admin protection (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9a-fA-F]{24}$" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["role"], properties: { role: { type: "string", enum: ["fan", "admin"] } }, additionalProperties: false },
            },
          },
        },
        responses: {
          "200": { description: "Updated user", content: { "application/json": { schema: { type: "object", properties: { user: { $ref: "#/components/schemas/AdminUser" } } } } } },
          "400": { description: "Invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "404": { description: "User not found", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "409": { description: "Self role change, last-admin protection, or admin operation already in progress", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/admin/users/{id}/status": {
      patch: {
        tags: ["Admin"],
        summary: "Enable or disable a user and revoke sessions on disable (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9a-fA-F]{24}$" } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["active", "disabled"] } }, additionalProperties: false },
            },
          },
        },
        responses: {
          "200": { description: "Updated user", content: { "application/json": { schema: { type: "object", properties: { user: { $ref: "#/components/schemas/AdminUser" } } } } } },
          "400": { description: "Invalid input", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "404": { description: "User not found", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
          "409": { description: "Self status change, last-admin protection, or admin operation already in progress", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/admin/users/{id}/sessions/revoke": {
      post: {
        tags: ["Admin"],
        summary: "Revoke all refresh sessions for a user (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string", pattern: "^[0-9a-fA-F]{24}$" } },
        ],
        responses: {
          "200": { description: "Session revocation count", content: { "application/json": { schema: { type: "object", properties: { revokedSessions: { type: "integer" } } } } } },
          "404": { description: "User not found", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
    "/api/admin/audit-logs": {
      get: {
        tags: ["Admin"],
        summary: "List recent admin audit records (admin only)",
        security: [{ bearerAuth: [] }, { accessCookie: [] }],
        parameters: [
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
        ],
        responses: {
          "200": { description: "Recent audit records", content: { "application/json": { schema: { type: "object", properties: { logs: { type: "array", items: { type: "object" } } } } } } },
          "400": { description: "Invalid query", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
        },
      },
    },
  },
  components: {
    schemas: {
      AdminUser: {
        type: "object",
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          email: { type: "string" },
          role: { type: "string", enum: ["fan", "admin"] },
          status: { type: "string", enum: ["active", "disabled"] },
          createdAt: { type: "string", format: "date-time" },
          updatedAt: { type: "string", format: "date-time" },
        },
        required: ["id", "name", "email", "role", "status"],
      },
      User: {
        type: "object",
        properties: {
          id: { type: "string", example: "6703f0c2a1b2c3d4e5f60718" },
          name: { type: "string", example: "Cricket Fan" },
          email: { type: "string", example: "fan@example.com" },
          role: { type: "string", enum: ["fan", "admin"], example: "fan" },
        },
        required: ["id", "name", "email", "role"],
      },
      AuthResponse: authResponse,
      Match: {
        type: "object",
        properties: {
          id: { type: "string", example: "demo" },
          status: {
            type: "string",
            enum: ["scheduled", "live", "innings_break", "completed"],
          },
          format: { type: "string", enum: ["T20", "ODI", "TEST", "CUSTOM"] },
          totalOvers: { type: "integer", example: 20 },
          currentInnings: { type: "integer", example: 1 },
          currentOver: { type: "integer", example: 16 },
          legalBallsInOver: { type: "integer", example: 2 },
          nextSeq: { type: "integer", example: 102 },
          scoreboard: {
            type: "object",
            properties: {
              runs: { type: "integer", example: 142 },
              wickets: { type: "integer", example: 4 },
              legalBalls: { type: "integer", example: 98 },
              overs: { type: "string", example: "16.2" },
              runRate: { type: "number", example: 8.69 },
              extras: { type: "object" },
              strikerId: { type: "string" },
              nonStrikerId: { type: "string" },
              bowlerId: { type: "string" },
              batters: { type: "array", items: { type: "object" } },
              bowlers: { type: "array", items: { type: "object" } },
              target: { type: "integer", nullable: true },
            },
          },
          innings: { type: "array", items: { type: "object" } },
          simulator: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              generation: { type: "integer" },
            },
          },
        },
        required: ["id", "status", "scoreboard"],
      },
      Ball: {
        type: "object",
        properties: {
          id: { type: "string" },
          matchId: { type: "string", example: "demo" },
          seq: { type: "integer", example: 101 },
          innings: { type: "integer", example: 1 },
          overIndex: { type: "integer", example: 16 },
          deliveryInOver: { type: "integer", example: 3 },
          batterId: { type: "string" },
          nonStrikerId: { type: "string" },
          bowlerId: { type: "string" },
          batterRuns: { type: "integer", example: 4 },
          extras: { type: "integer", example: 0 },
          totalRuns: { type: "integer", example: 4 },
          extraType: { type: "string", nullable: true },
          isLegalDelivery: { type: "boolean" },
          isWicket: { type: "boolean" },
          wicketType: { type: "string", nullable: true },
          dismissedPlayerId: { type: "string", nullable: true },
          generation: { type: "integer" },
          timestamp: { type: "string", format: "date-time" },
        },
        required: ["matchId", "seq", "totalRuns"],
      },
      Error: errorResponse,
    },
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
      },
      accessCookie: {
        type: "apiKey",
        in: "cookie",
        name: "accessToken",
      },
      refreshCookie: {
        type: "apiKey",
        in: "cookie",
        name: "refreshToken",
      },
    },
  },
};
