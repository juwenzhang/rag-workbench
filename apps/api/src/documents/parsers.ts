import { createRequire } from "node:module";
import { extname } from "node:path";
import mammoth from "mammoth";
import type pdfParseDefault from "pdf-parse";

// pdf-parse@1.1.1's package entry runs a self-test on import: it treats
// `!module.parent` as "debug mode", which is always true under ESM, and then reads
// ./test/data/05-versions-space.pdf (absent in a runtime image) -> ENOENT crash.
// Load the implementation entry directly so the debug branch is never executed.
const nodeRequire = createRequire(import.meta.url);
const pdfParse = nodeRequire("pdf-parse/lib/pdf-parse.js") as typeof pdfParseDefault;

export interface ParsedDocument {
  text: string;
  mediaType: string;
}

export interface DocumentParser {
  readonly extensions: readonly string[];
  parse(buffer: Buffer): Promise<ParsedDocument>;
}

export class TextDocumentParser implements DocumentParser {
  readonly extensions = [".txt", ".md", ".markdown"] as const;

  async parse(buffer: Buffer): Promise<ParsedDocument> {
    return { text: buffer.toString("utf8"), mediaType: "text/plain" };
  }
}

export class PdfDocumentParser implements DocumentParser {
  readonly extensions = [".pdf"] as const;

  async parse(buffer: Buffer): Promise<ParsedDocument> {
    const result = await pdfParse(buffer);
    return { text: result.text, mediaType: "application/pdf" };
  }
}

export class DocxDocumentParser implements DocumentParser {
  readonly extensions = [".docx"] as const;

  async parse(buffer: Buffer): Promise<ParsedDocument> {
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: result.value,
      mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    };
  }
}

/** Adapter registry: file-format differences are isolated behind one contract. */
export class DocumentParserRegistry {
  private readonly byExtension = new Map<string, DocumentParser>();

  constructor(parsers: readonly DocumentParser[]) {
    for (const parser of parsers) {
      for (const extension of parser.extensions) {
        const normalized = extension.toLowerCase();
        if (this.byExtension.has(normalized)) {
          throw new Error(`Duplicate document parser for extension: ${normalized}`);
        }
        this.byExtension.set(normalized, parser);
      }
    }
  }

  async parse(filename: string, buffer: Buffer): Promise<ParsedDocument> {
    const extension = extname(filename).toLowerCase();
    const parser = this.byExtension.get(extension);
    if (!parser) {
      throw new UnsupportedDocumentTypeError(extension || "(no extension)");
    }

    const result = await parser.parse(buffer);
    const text = result.text
      // biome-ignore lint/suspicious/noControlCharactersInRegex: PDF/DOCX extractors emit stray NUL bytes.
      .replace(/\u0000/g, "")
      .replace(/\r\n/g, "\n")
      .trim();
    if (!text) {
      throw new EmptyDocumentError();
    }
    return { ...result, text };
  }
}

export class UnsupportedDocumentTypeError extends Error {
  constructor(extension: string) {
    super(`Unsupported document type: ${extension}. Allowed: .pdf, .txt, .md, .markdown, .docx`);
    this.name = "UnsupportedDocumentTypeError";
  }
}

export class EmptyDocumentError extends Error {
  constructor() {
    super("No extractable text found in the uploaded document.");
    this.name = "EmptyDocumentError";
  }
}

export const parserRegistry = new DocumentParserRegistry([
  new TextDocumentParser(),
  new PdfDocumentParser(),
  new DocxDocumentParser(),
]);
