import { observer } from "mobx-react";
import { transparentize } from "polished";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useHistory } from "react-router-dom";
import styled, { type DefaultTheme } from "styled-components";
import breakpoint from "styled-components-breakpoint";
import { EmojiText } from "@shared/components/EmojiText";
import { depths, hideScrollbars, s } from "@shared/styles";
import { useDocumentContext } from "~/components/DocumentContext";
import useWindowScrollPosition from "~/hooks/useWindowScrollPosition";
import { patchLocation } from "~/utils/history";
import { decodeURIComponentSafe } from "~/utils/urls";

const HEADING_OFFSET = 20;

/**
 * Displays a compact page outline next to the browser scrollbar, expanding to
 * reveal heading titles on hover or keyboard focus.
 */
export const FloatingTableOfContents = observer(
  function FloatingTableOfContents() {
    const history = useHistory();
    const { t } = useTranslation();
    const { headings } = useDocumentContext();
    const [activeId, setActiveId] = useState<string>();
    const scrollPosition = useWindowScrollPosition({ throttle: 100 });
    const visibleHeadings = useMemo(
      () => headings.filter((heading) => heading.level < 4),
      [headings]
    );
    const minHeading = visibleHeadings.reduce(
      (minimum, heading) => Math.min(minimum, heading.level),
      Infinity
    );

    const handleClick = useCallback(
      (event: React.MouseEvent<HTMLAnchorElement>, id: string) => {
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
        history.push(patchLocation(history.location, { hash: `#${id}` }));
      },
      [history]
    );

    useEffect(() => {
      let nextActiveId = visibleHeadings[0]?.id;

      for (const heading of visibleHeadings) {
        const element = window.document.getElementById(
          decodeURIComponentSafe(heading.id)
        );

        if (!element || element.getBoundingClientRect().top > HEADING_OFFSET) {
          break;
        }

        nextActiveId = heading.id;
      }

      setActiveId((currentActiveId) =>
        currentActiveId === nextActiveId ? currentActiveId : nextActiveId
      );
    }, [scrollPosition, visibleHeadings]);

    if (visibleHeadings.length < 2) {
      return null;
    }

    return (
      <Outline aria-label={t("Contents")}>
        <List>
          {visibleHeadings.map((heading) => {
            const level = heading.level - minHeading + 1;
            const active = activeId === heading.id;

            return (
              <ListItem key={heading.id}>
                <Link
                  href={`#${heading.id}`}
                  aria-current={active ? "location" : undefined}
                  onClick={(event) => handleClick(event, heading.id)}
                >
                  <Label $level={level}>
                    <EmojiText>{heading.title}</EmojiText>
                  </Label>
                  <Marker $level={level} $active={active} />
                </Link>
              </ListItem>
            );
          })}
        </List>
      </Outline>
    );
  }
);

const Outline = styled.nav`
  display: none;

  ${breakpoint("desktop")`
    ${hideScrollbars()}

    display: block;
    position: fixed;
    top: 50%;
    right: calc(var(--scrollbar-width, 0px) + 12px);
    z-index: ${depths.toc};
    width: 32px;
    max-height: calc(100vh - 160px);
    padding: 8px 6px;
    overflow: hidden;
    border: 1px solid transparent;
    border-radius: 10px;
    background: transparent;
    transform: translateY(-50%);
    transition:
      width 160ms ease,
      padding 160ms ease,
      background 160ms ease,
      box-shadow 160ms ease;

    &:hover,
    &:focus-within {
      width: 260px;
      padding: 10px 12px;
      overflow-y: auto;
      border-color: ${s("divider")};
      background: ${s("menuBackground")};
      box-shadow: 0 4px 18px rgba(0, 0, 0, 0.12);

      @supports (backdrop-filter: blur(20px)) {
        backdrop-filter: blur(20px);
        background: ${(props: { theme: DefaultTheme }) =>
          transparentize(0.08, props.theme.menuBackground)};
      }
    }
  `};

  @media print {
    display: none;
  }
`;

const List = styled.ol`
  padding: 0;
  margin: 0;
  list-style: none;
`;

const ListItem = styled.li`
  padding: 0;
  margin: 0;
`;

const Link = styled.a`
  position: relative;
  display: block;
  height: 26px;
  color: ${s("text")};
  line-height: 26px;

  &:focus-visible {
    outline: 2px solid ${s("accent")};
    outline-offset: 1px;
    border-radius: 4px;
  }
`;

const Label = styled.span<{ $level: number }>`
  display: block;
  padding-right: 28px;
  padding-left: ${({ $level }) => ($level - 1) * 12}px;
  overflow: hidden;
  opacity: 0;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
  transform: translateX(8px);
  transition:
    opacity 120ms ease,
    transform 160ms ease;

  ${Outline}:hover &,
  ${Outline}:focus-within & {
    opacity: 1;
    transform: translateX(0);
  }
`;

const Marker = styled.span<{ $level: number; $active: boolean }>`
  position: absolute;
  top: 12px;
  right: 0;
  width: ${({ $level }) => Math.max(8, 22 - ($level - 1) * 6)}px;
  height: 2px;
  border-radius: 1px;
  background: ${({ $active, theme }) =>
    $active ? theme.accent : theme.textTertiary};
  opacity: ${({ $active }) => ($active ? 1 : 0.55)};
  transition:
    width 160ms ease,
    background 160ms ease,
    opacity 160ms ease;

  ${Link}:hover & {
    background: ${s("accent")};
    opacity: 1;
  }
`;
