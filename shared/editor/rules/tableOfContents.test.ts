import { extensionManager, schema } from "../../test/editor";

const serializer = extensionManager.serializer();
const parser = extensionManager.parser({
  schema,
  plugins: extensionManager.rulePlugins,
});

describe("table of contents", () => {
  it("parses the marker as a table of contents block", () => {
    const ast = parser.parse("# Heading\n\n[[toc]]\n\nParagraph");

    expect(ast?.toJSON()).toMatchObject({
      content: [
        { type: "heading" },
        { type: "table_of_contents" },
        { type: "paragraph" },
      ],
    });
  });

  it("round-trips through Markdown", () => {
    const ast = parser.parse("[[toc]]");

    if (!ast) {
      throw new Error("Expected the table of contents marker to parse");
    }

    const markdown = serializer.serialize(ast);
    expect(markdown).toBe("[[toc]]");
    expect(parser.parse(markdown)?.toJSON()).toEqual(ast.toJSON());
  });

  it("does not parse an inline marker", () => {
    const ast = parser.parse("Text [[toc]]");

    expect(ast?.firstChild?.type.name).toBe("paragraph");
  });
});
