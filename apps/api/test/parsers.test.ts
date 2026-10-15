import { describe, expect, it } from "vitest";
import {
  DocumentParserRegistry,
  EmptyDocumentError,
  TextDocumentParser,
  UnsupportedDocumentTypeError,
} from "../src/documents/parsers.js";

describe("DocumentParserRegistry", () => {
  const registry = new DocumentParserRegistry([new TextDocumentParser()]);

  it("normalizes line endings and extracts a markdown document", async () => {
    const result = await registry.parse("guide.md", Buffer.from("# Guide\r\n\r\nHello RAG.\r\n", "utf8"));
    expect(result.mediaType).toBe("text/plain");
    expect(result.text).toBe("# Guide\n\nHello RAG.");
  });

  it("rejects file types without a registered adapter", async () => {
    await expect(registry.parse("payload.exe", Buffer.from("noop"))).rejects.toBeInstanceOf(
      UnsupportedDocumentTypeError,
    );
  });

  it("rejects empty extracted content", async () => {
    await expect(registry.parse("empty.txt", Buffer.from(" \n\u0000 "))).rejects.toBeInstanceOf(EmptyDocumentError);
  });

  it("rejects duplicate file-extension adapters", () => {
    expect(() => new DocumentParserRegistry([new TextDocumentParser(), new TextDocumentParser()])).toThrow(
      /Duplicate document parser/,
    );
  });
});
