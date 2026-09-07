import type {
  Node as ProsemirrorNode,
  NodeSpec,
  NodeType,
} from "prosemirror-model";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { TableOfContents as TableOfContentsComponent } from "../components/TableOfContents";
import type { CommandFactory } from "../lib/Extension";
import type { MarkdownSerializerState } from "../lib/markdown/serializer";
import { tableOfContents } from "../rules/tableOfContents";
import ReactNode from "./ReactNode";

interface TableOfContentsPluginState {
  decorations: DecorationSet;
  version: number;
}

/** A live table of contents block that links to headings in the document. */
export class TableOfContents extends ReactNode {
  get name() {
    return "table_of_contents";
  }

  get component() {
    return TableOfContentsComponent;
  }

  get schema(): NodeSpec {
    return {
      group: "block",
      atom: true,
      draggable: true,
      selectable: true,
      parseDOM: [{ tag: "nav[data-type='table_of_contents']" }],
      toDOM: () => [
        "nav",
        {
          "data-type": "table_of_contents",
          contenteditable: "false",
        },
      ],
    };
  }

  get rulePlugins() {
    return [tableOfContents];
  }

  get plugins() {
    const pluginKey = new PluginKey<TableOfContentsPluginState>(
      "tableOfContents"
    );
    const createDecorations = (
      doc: ProsemirrorNode,
      version: number
    ): DecorationSet => {
      const decorations: Decoration[] = [];

      doc.descendants((node, pos) => {
        if (node.type.name === this.name) {
          decorations.push(
            Decoration.node(
              pos,
              pos + node.nodeSize,
              { "data-toc-version": version.toString() },
              { version }
            )
          );
        }
      });

      return DecorationSet.create(doc, decorations);
    };

    return [
      new Plugin<TableOfContentsPluginState>({
        key: pluginKey,
        state: {
          init: (_config, { doc }) => ({
            decorations: createDecorations(doc, 0),
            version: 0,
          }),
          apply: (tr, pluginState) => {
            if (!tr.docChanged) {
              return pluginState;
            }

            const version = pluginState.version + 1;
            return {
              decorations: createDecorations(tr.doc, version),
              version,
            };
          },
        },
        props: {
          decorations: (state) => pluginKey.getState(state)?.decorations,
        },
      }),
    ];
  }

  commands({ type }: { type: NodeType }): CommandFactory {
    return () => (state, dispatch) => {
      dispatch?.(state.tr.replaceSelectionWith(type.create()).scrollIntoView());
      return true;
    };
  }

  toMarkdown(state: MarkdownSerializerState, node: ProsemirrorNode) {
    state.write("[[toc]]");
    state.closeBlock(node);
  }

  parseMarkdown() {
    return { node: "table_of_contents" };
  }
}
