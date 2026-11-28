import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { memo } from "react";
import { Streamdown } from "streamdown";

const plugins = { code, cjk };

/** Assistant text. Streamdown tolerates half-written markdown while a reply streams. */
export const Markdown = memo(function Markdown({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <Streamdown
      plugins={plugins}
      isAnimating={streaming}
      shikiTheme={["github-light", "github-dark"]}
      className="markdown text-[14px] leading-[1.7] text-foreground [&_a]:text-accent [&_a]:underline-offset-2 [&_code:not(pre_code)]:rounded [&_code:not(pre_code)]:bg-muted [&_code:not(pre_code)]:px-1 [&_code:not(pre_code)]:py-0.5 [&_code:not(pre_code)]:font-mono [&_code:not(pre_code)]:text-[12.5px]"
    >
      {text}
    </Streamdown>
  );
});
