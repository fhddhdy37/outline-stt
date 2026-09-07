import type MarkdownIt from "markdown-it";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";

const marker = "[[toc]]";

/**
 * Registers the block Markdown syntax used to persist a table of contents.
 *
 * @param md - the Markdown parser instance to extend.
 * @returns nothing.
 */
export function tableOfContents(md: MarkdownIt): void {
  md.block.ruler.before(
    "paragraph",
    "table_of_contents",
    (
      state: StateBlock,
      startLine: number,
      _endLine: number,
      silent: boolean
    ) => {
      if (state.sCount[startLine] - state.blkIndent >= 4) {
        return false;
      }

      const start = state.bMarks[startLine] + state.tShift[startLine];
      const end = state.eMarks[startLine];
      if (state.src.slice(start, end).trim().toLowerCase() !== marker) {
        return false;
      }

      if (silent) {
        return true;
      }

      const token = state.push("table_of_contents", "nav", 0);
      token.block = true;
      token.map = [startLine, startLine + 1];
      state.line = startLine + 1;
      return true;
    }
  );
}
