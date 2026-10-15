import { Document } from "@langchain/core/documents";
import { describe, expect, it } from "vitest";
import { type Candidate, lexicalOverlap, rerank, tokenize } from "../src/rag/reranker.js";

function candidate(text: string, vectorScore: number): Candidate {
  return { doc: new Document({ pageContent: text }), vectorScore };
}

describe("tokenize", () => {
  it("splits latin words and builds CJK unigrams plus bigrams", () => {
    const tokens = tokenize("退款 Refund 政策");
    expect(tokens.has("refund")).toBe(true);
    expect(tokens.has("退")).toBe(true);
    expect(tokens.has("退款")).toBe(true);
  });
});

describe("lexicalOverlap", () => {
  it("scores chunks that cover the query higher than unrelated chunks", () => {
    const query = tokenize("退款政策如何申请");
    const relevant = lexicalOverlap(query, "退款政策需要在订单页面提交申请。");
    const irrelevant = lexicalOverlap(query, "服务器部署使用 docker compose 完成。");
    expect(relevant).toBeGreaterThan(irrelevant);
  });
});

describe("rerank", () => {
  it("promotes a lexically relevant chunk above a higher-scored unrelated one", async () => {
    const ranked = await rerank(
      "退款政策如何申请",
      [
        candidate("服务器部署使用 docker compose 完成，端口映射在 compose 文件里。", 0.91),
        candidate("退款政策：订单完成后 7 天内可在订单页面提交申请。", 0.72),
      ],
      "heuristic",
    );

    expect(ranked[0]?.doc.pageContent).toContain("退款政策");
    expect(ranked[0]?.rerankScore).toBeGreaterThan(ranked[1]?.rerankScore ?? 0);
  });

  it("keeps the vector ordering when the reranker is off", async () => {
    const ranked = await rerank(
      "任意问题",
      [candidate("第一篇文档内容", 0.9), candidate("第二篇文档内容", 0.5)],
      "off",
    );

    expect(ranked.map((item) => item.doc.pageContent)).toEqual(["第一篇文档内容", "第二篇文档内容"]);
  });

  it("penalises chunks that repeat an already selected chunk", async () => {
    const shared = "这是一段在相邻分片中重复出现的重叠文本，用于验证去冗余逻辑。";
    const ranked = await rerank(
      "重叠文本",
      [
        candidate(`${shared} 前半部分`, 0.8),
        candidate(`${shared} 后半部分`, 0.8),
        candidate("完全无关的一段说明文字。", 0.6),
      ],
      "heuristic",
    );

    const duplicate = ranked.find((item) => item.doc.pageContent.includes("后半部分"));
    expect(duplicate?.rerankScore).toBeLessThan(ranked[0]?.rerankScore ?? 1);
  });
});
