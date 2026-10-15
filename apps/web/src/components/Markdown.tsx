import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/**
 * Renders model output as Markdown (GFM: tables, task lists, strikethrough).
 * react-markdown never renders raw HTML unless rehype-raw is added, so model
 * output cannot inject markup.
 */
const overrides: Components = {
  a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
};

export function Markdown({ content }: { content: string }) {
  return (
    <div className="markdown-body">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={overrides}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
