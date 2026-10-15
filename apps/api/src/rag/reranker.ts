import type { Document } from "@langchain/core/documents";
import { ChatDeepSeek } from "@langchain/deepseek";
import { env } from "../config/env.js";

export type RerankerMode = "off" | "heuristic" | "llm";

export interface Candidate {
  doc: Document;
  /** Similarity reported by the vector store (higher is better). */
  vectorScore: number;
}

export interface RankedCandidate extends Candidate {
  /** Lexical overlap with the query, 0..1. */
  lexicalScore: number;
  /** Combined score used for the final ordering, 0..1. */
  rerankScore: number;
}

/** Weight of the dense (vector) signal when fusing scores; the rest is lexical. */
const VECTOR_WEIGHT = 0.65;
/** Penalty applied to chunks whose text repeats an already selected chunk. */
const REDUNDANCY_PENALTY = 0.12;
const MAX_LLM_CANDIDATES = 12;

/**
 * Tokenizer that works for both Latin words and Chinese text: CJK runs are cut
 * into unigrams and bigrams because there are no whitespace boundaries to use.
 */
export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  const normalized = text.toLowerCase();

  for (const word of normalized.match(/[a-z0-9]+/g) ?? []) {
    tokens.add(word);
  }

  for (const run of normalized.match(/[㐀-鿿぀-ヿ]+/g) ?? []) {
    for (let index = 0; index < run.length; index += 1) {
      tokens.add(run[index] ?? "");
      if (index + 1 < run.length) tokens.add(run.slice(index, index + 2));
    }
  }

  tokens.delete("");
  return tokens;
}

/** Fraction of the query's tokens that appear in the document, 0..1. */
export function lexicalOverlap(queryTokens: Set<string>, text: string): number {
  if (queryTokens.size === 0) return 0;
  const documentTokens = tokenize(text);
  let matched = 0;
  for (const token of queryTokens) {
    if (documentTokens.has(token)) matched += 1;
  }
  return matched / queryTokens.size;
}

function normalizeVectorScores(candidates: Candidate[]): number[] {
  const scores = candidates.map((candidate) => (Number.isFinite(candidate.vectorScore) ? candidate.vectorScore : 0));
  const min = Math.min(...scores);
  const max = Math.max(...scores);
  // Flat or unusable scores: fall back to reciprocal rank so ordering still carries signal.
  if (!Number.isFinite(min) || !Number.isFinite(max) || max - min < 1e-6) {
    return scores.map((_, index) => 1 / (1 + index));
  }
  // Cosine-style scores already live in 0..1: keep their magnitudes instead of
  // min-max stretching them, which would turn a tiny gap into a 0/1 split.
  if (min >= 0 && max <= 1) return scores;
  return scores.map((score) => (score - min) / (max - min));
}

/**
 * Two-stage retrieval stage 2: reorder the vector-recalled candidates.
 *
 * - `off`: keep the vector store ordering.
 * - `heuristic`: fuse the dense score with lexical overlap and penalise chunks
 *   that repeat text already selected (a cheap stand-in for a cross-encoder).
 * - `llm`: ask the chat model to grade every candidate, fall back to heuristic.
 */
export async function rerank(query: string, candidates: Candidate[], mode: RerankerMode): Promise<RankedCandidate[]> {
  if (candidates.length === 0) return [];
  if (mode === "off") {
    return candidates.map((candidate, index) => ({
      ...candidate,
      lexicalScore: 0,
      rerankScore: 1 / (1 + index),
    }));
  }

  const queryTokens = tokenize(query);
  const lexicalScores = candidates.map((candidate) => lexicalOverlap(queryTokens, candidate.doc.pageContent));

  let llmScores: number[] | undefined;
  if (mode === "llm") {
    try {
      llmScores = await gradeWithModel(query, candidates);
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "rag.rerank.llm_failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  const denseScores = normalizeVectorScores(candidates);
  const scored = candidates.map((candidate, index) => {
    const dense = denseScores[index] ?? 0;
    const lexical = llmScores?.[index] ?? lexicalScores[index] ?? 0;
    return {
      ...candidate,
      lexicalScore: Number(lexical.toFixed(4)),
      rerankScore: Number((VECTOR_WEIGHT * dense + (1 - VECTOR_WEIGHT) * lexical).toFixed(4)),
    };
  });

  scored.sort((a, b) => b.rerankScore - a.rerankScore);

  // Greedy redundancy filter: adjacent chunk overlap is common and wastes context.
  const selected: RankedCandidate[] = [];
  const fingerprints: string[] = [];
  for (const candidate of scored) {
    const fingerprint = candidate.doc.pageContent.slice(0, 120);
    const isRedundant = fingerprints.some((existing) => {
      const overlap = sharedPrefixLength(existing, fingerprint);
      return (
        overlap >= Math.min(existing.length, fingerprint.length) * 0.6 &&
        Math.min(existing.length, fingerprint.length) >= 24
      );
    });
    if (isRedundant && selected.length > 0) {
      selected.push({
        ...candidate,
        rerankScore: Number(Math.max(0, candidate.rerankScore - REDUNDANCY_PENALTY).toFixed(4)),
      });
      continue;
    }
    fingerprints.push(fingerprint);
    selected.push(candidate);
  }

  selected.sort((a, b) => b.rerankScore - a.rerankScore);
  return selected;
}

function sharedPrefixLength(a: string, b: string): number {
  const max = Math.min(a.length, b.length);
  let index = 0;
  while (index < max && a[index] === b[index]) index += 1;
  return index;
}

const RERANK_PROMPT = `You grade how well each passage answers the question.
Return ONLY a JSON array of objects: [{"index": <number>, "score": <number 0..1>}].
Score 1 means the passage directly answers the question, 0 means irrelevant.
Do not add commentary.`;

async function gradeWithModel(query: string, candidates: Candidate[]): Promise<number[]> {
  const apiKey = env.DEEPSEEK_API_KEY;
  if (!apiKey) throw new Error("DEEPSEEK_API_KEY is not configured.");

  const pool = candidates.slice(0, MAX_LLM_CANDIDATES);
  const model = new ChatDeepSeek({ apiKey, model: env.DEEPSEEK_MODEL, temperature: 0 });
  const passages = pool.map((candidate, index) => `[${index}] ${candidate.doc.pageContent.slice(0, 700)}`).join("\n\n");

  const response = await model.invoke([
    ["system", RERANK_PROMPT],
    ["human", `Question:\n${query}\n\nPassages:\n${passages}`],
  ]);

  const text = typeof response.content === "string" ? response.content : JSON.stringify(response.content);
  const parsed = parseScoreArray(text);
  if (!parsed) throw new Error("Model did not return a score array.");

  // Candidates beyond the LLM batch keep their lexical score (undefined -> fallback).
  return candidates.map((_, index) => parsed[index] ?? 0);
}

function parseScoreArray(text: string): Record<number, number> | null {
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  if (start === -1 || end <= start) return null;

  try {
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    if (!Array.isArray(parsed)) return null;
    const scores: Record<number, number> = {};
    for (const entry of parsed) {
      if (entry && typeof entry === "object" && "index" in entry && "score" in entry) {
        const index = Number((entry as { index: unknown }).index);
        const score = Number((entry as { score: unknown }).score);
        if (Number.isFinite(index) && Number.isFinite(score)) {
          scores[index] = Math.min(1, Math.max(0, score));
        }
      }
    }
    return Object.keys(scores).length > 0 ? scores : null;
  } catch {
    return null;
  }
}
