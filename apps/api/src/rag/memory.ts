import { env } from "../config/env.js";
import { countMessages, getSummaryState, listMemories, listMessagesSince, saveMemoryState } from "../db/sessions.js";
import { createChatModel, type ModelRequest } from "./models.js";

/**
 * Two-tier conversation memory.
 *
 * - Short-term: the last `SHORT_TERM_WINDOW` turns, replayed verbatim (see `chat.ts`).
 * - Long-term: a rolling summary of everything that fell out of that window plus a
 *   small set of durable facts, both re-injected into the system prompt so a long
 *   conversation stays coherent without growing the prompt without bound.
 */

export interface LongTermMemory {
  summary: string;
  facts: string[];
}

const EXTRACTION_PROMPT = `You maintain the long-term memory of a chat session.

Existing summary (may be empty):
"""
{previous}
"""

Existing durable facts (may be empty):
{facts}

New conversation turns:
"""
{transcript}
"""

Produce:
1. "summary": an updated, self-contained summary (<= 200 words, Chinese if the turns are Chinese) that merges the existing summary with the new turns. Keep named entities, decisions, open questions and user preferences.
2. "facts": a list of at most {maxFacts} short durable facts worth remembering across the whole session (user preferences, standing constraints, key entities, decisions). Merge with the existing facts, drop duplicates and anything obsolete. Each fact is one short sentence, no labels.

Respond with JSON only: {"summary": string, "facts": string[]}`;

function parseExtraction(raw: string): { summary: string; facts: string[] } | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fenced?.[1] ?? raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;

  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as { summary?: unknown; facts?: unknown };
    const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
    const facts = Array.isArray(parsed.facts)
      ? parsed.facts
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim())
      : [];
    return summary || facts.length > 0 ? { summary, facts } : null;
  } catch {
    return null;
  }
}

export async function loadLongTermMemory(sessionId: string): Promise<LongTermMemory> {
  const [state, memories] = await Promise.all([getSummaryState(sessionId), listMemories(sessionId)]);
  return { summary: state.summary, facts: memories.map((memory) => memory.content) };
}

/**
 * Summarise once enough new turns piled up. Never throws: a failed consolidation
 * only means the window stays purely short-term until the next attempt.
 */
export async function consolidateMemory(
  sessionId: string,
  log: { warn: (payload: unknown, message?: string) => void },
  apiKey?: string,
  selection?: Pick<ModelRequest, "provider" | "model" | "baseUrl">,
): Promise<boolean> {
  // Prefer the caller's own key (bring-your-own-key) over the server default.
  const key =
    apiKey ||
    (selection?.provider === "deepseek" ? env.DEEPSEEK_API_KEY : undefined) ||
    (selection?.provider === "ollama" ? "ollama" : undefined);
  if (!key) return false;

  const [state, total] = await Promise.all([getSummaryState(sessionId), countMessages(sessionId)]);
  if (total - state.summaryMessageCount < env.MEMORY_INTERVAL) return false;

  const pending = await listMessagesSince(sessionId, state.summaryMessageCount);
  if (pending.length === 0) return false;

  const existingFacts = await listMemories(sessionId);
  const factsText = existingFacts.length > 0 ? existingFacts.map((fact) => `- ${fact.content}`).join("\n") : "- (none)";

  const transcript = pending
    .slice(-40)
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content.slice(0, 1200)}`)
    .join("\n");

  const { model } = await createChatModel({
    provider: selection?.provider ?? "deepseek",
    model: selection?.model,
    baseUrl: selection?.baseUrl,
    apiKey: key,
    temperature: 0,
  });
  try {
    const raw = await model.invoke(
      EXTRACTION_PROMPT.replace("{previous}", state.summary || "(none)")
        .replace("{facts}", factsText)
        .replace("{maxFacts}", String(env.MEMORY_MAX_FACTS))
        .replace("{transcript}", transcript),
    );
    const parsed = parseExtraction(typeof raw.content === "string" ? raw.content : String(raw.content));
    if (!parsed) return false;

    await saveMemoryState({
      sessionId,
      summary: parsed.summary.slice(0, 2000),
      summaryMessageCount: total,
      facts: dedupe(parsed.facts).slice(0, env.MEMORY_MAX_FACTS),
    });
    return true;
  } catch (error) {
    log.warn({ err: error, sessionId }, "Long-term memory consolidation failed");
    return false;
  }
}

/** Case-insensitive de-duplication that keeps the first (oldest) wording. */
function dedupe(facts: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const fact of facts) {
    const key = fact.toLowerCase().replace(/\s+/g, "");
    if (key.length === 0 || seen.has(key)) continue;
    seen.add(key);
    result.push(fact);
  }
  return result;
}
