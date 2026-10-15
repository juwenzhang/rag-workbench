import { describe, expect, it } from "vitest";
import { chatRequestSchema, documentStatusSchema } from "../../../packages/contracts/src/index.js";

describe("shared API contracts", () => {
  it("validates the chat request and defaults history", () => {
    expect(chatRequestSchema.parse({ question: "What does the policy say?" })).toEqual({
      question: "What does the policy say?",
      history: [],
    });
  });

  it("rejects blank questions", () => {
    expect(chatRequestSchema.safeParse({ question: "   " }).success).toBe(false);
  });

  it("uses explicit index states", () => {
    expect(documentStatusSchema.safeParse("ready").success).toBe(true);
    expect(documentStatusSchema.safeParse("done-ish").success).toBe(false);
  });
});
