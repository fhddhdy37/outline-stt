import { t } from "i18next";
import { useMemo, type MouseEvent } from "react";
import styled from "styled-components";
import { ProsemirrorHelper } from "../../utils/ProsemirrorHelper";
import { s } from "../../styles";
import type { ComponentProps } from "../types";

/**
 * Renders a live table of contents for the headings in the current document.
 *
 * @param props - the editor node component properties.
 * @returns the rendered table of contents.
 */
export function TableOfContents({ view }: ComponentProps) {
  const headings = useMemo(
    () =>
      ProsemirrorHelper.getHeadings(view.state.doc).filter(
        (heading) => heading.level < 4
      ),
    [view.state.doc]
  );
  const minLevel = headings.reduce(
    (level, heading) => Math.min(level, heading.level),
    Infinity
  );

  const handleMouseDown = (event: MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation();
  };

  const handleClick = (
    event: MouseEvent<HTMLAnchorElement>,
    headingId: string
  ) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const target = view.dom.ownerDocument.getElementById(headingId);
    if (!target) {
      return;
    }

    const ownerWindow = target.ownerDocument.defaultView;
    ownerWindow?.history.pushState(
      ownerWindow.history.state,
      "",
      `#${headingId}`
    );
    target.scrollIntoView({ block: "start" });
  };

  return (
    <Wrapper contentEditable={false} aria-label={t("Table of contents")}>
      <Title>{t("Table of contents")}</Title>
      {headings.length ? (
        <List>
          {headings.map((heading) => (
            <ListItem key={heading.id} $level={heading.level - minLevel}>
              <a
                href={`#${heading.id}`}
                onMouseDown={handleMouseDown}
                onClick={(event) => handleClick(event, heading.id)}
              >
                {heading.title}
              </a>
            </ListItem>
          ))}
        </List>
      ) : (
        <Empty>{t("Headings you add to the document will appear here")}</Empty>
      )}
    </Wrapper>
  );
}

const Wrapper = styled.nav`
  margin: 1em 0;
  padding: 12px 16px;
  border-left: 2px solid ${s("divider")};
  border-radius: 2px;
  color: ${s("text")};
`;

const Title = styled.div`
  margin-bottom: 8px;
  color: ${s("textTertiary")};
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.03em;
`;

const List = styled.ol`
  margin: 0;
  padding: 0;
  list-style: none;
`;

const ListItem = styled.li<{ $level: number }>`
  margin: 4px 0 4px ${({ $level }) => $level * 16}px;
  line-height: 1.4;
  word-break: break-word;

  a {
    color: ${s("text")};
    text-decoration: none;

    &:hover {
      color: ${s("accent")};
      text-decoration: underline;
    }
  }
`;

const Empty = styled.div`
  color: ${s("textTertiary")};
  font-size: 14px;
`;
