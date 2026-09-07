import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import styled from "styled-components";
import useRequest from "~/hooks/useRequest";
import { client } from "~/utils/ApiClient";

interface GitHubActivityDay {
  date: string;
  count: number;
  level: number;
}

interface GitHubActivityData {
  days: GitHubActivityDay[];
  totalCount: number;
  recentCount: number;
  activeDays: number;
  updatedAt: string;
}

interface GitHubActivityResponse {
  data: GitHubActivityData;
}

/** Displays aggregate GitHub commit activity without repository details. */
export function GitHubActivity() {
  const { t, i18n } = useTranslation();
  const fetchActivity = useCallback(async () => {
    const response = await client.post<GitHubActivityResponse>(
      "/githubActivity.info"
    );
    return response.data;
  }, []);
  const { data, loading, error } = useRequest(fetchActivity, true);

  if (error) {
    return (
      <Card role="status">
        <Title>{t("Lab GitHub activity")}</Title>
        <Muted>{t("Activity data is temporarily unavailable")}</Muted>
      </Card>
    );
  }

  return (
    <Card aria-busy={loading}>
      <Header>
        <div>
          <Title>{t("Lab GitHub activity")}</Title>
          <Muted>{t("Default branch commits across lab repositories")}</Muted>
        </div>
        {data && (
          <Updated>
            {t("Updated {{time}}", {
              time: new Intl.DateTimeFormat(i18n.language, {
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              }).format(new Date(data.updatedAt)),
            })}
          </Updated>
        )}
      </Header>

      {data ? (
        <>
          <Stats>
            <Stat>
              <StatValue>{data.recentCount.toLocaleString()}</StatValue>
              <Muted>{t("commits in 30 days")}</Muted>
            </Stat>
            <Stat>
              <StatValue>{data.totalCount.toLocaleString()}</StatValue>
              <Muted>{t("commits in 53 weeks")}</Muted>
            </Stat>
            <Stat>
              <StatValue>{data.activeDays.toLocaleString()}</StatValue>
              <Muted>{t("active days")}</Muted>
            </Stat>
          </Stats>
          <Calendar aria-label={t("GitHub contribution calendar")}>
            {data.days.map((day) => {
              const label = t("{{date}}: {{count}} commits", {
                date: day.date,
                count: day.count,
              });
              return (
                <Day
                  key={day.date}
                  $level={day.level}
                  title={label}
                  aria-label={label}
                />
              );
            })}
          </Calendar>
          <Footer>
            <Muted>{t("Repository names and commit details are hidden")}</Muted>
            <Legend aria-label={t("Contribution intensity")}>
              <Muted>{t("Less")}</Muted>
              {[0, 1, 2, 3, 4].map((level) => (
                <Day key={level} $level={level} />
              ))}
              <Muted>{t("More")}</Muted>
            </Legend>
          </Footer>
        </>
      ) : (
        <Loading>{t("Loading activity…")}</Loading>
      )}
    </Card>
  );
}

const Card = styled.section`
  border: 1px solid ${(props) => props.theme.divider};
  border-radius: 12px;
  padding: 20px;
  margin: 12px 0 28px;
  overflow: hidden;
`;

const Header = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
`;

const Title = styled.h2`
  font-size: 16px;
  line-height: 24px;
  margin: 0;
`;

const Muted = styled.span`
  color: ${(props) => props.theme.textSecondary};
  font-size: 13px;
`;

const Updated = styled(Muted)`
  white-space: nowrap;
`;

const Stats = styled.div`
  display: flex;
  gap: 32px;
  margin: 20px 0;

  @media (max-width: 600px) {
    gap: 18px;
  }
`;

const Stat = styled.div`
  display: flex;
  flex-direction: column;
`;

const StatValue = styled.strong`
  font-size: 20px;
  line-height: 28px;
`;

const Calendar = styled.div`
  display: grid;
  grid-template-rows: repeat(7, 11px);
  grid-auto-flow: column;
  grid-auto-columns: 11px;
  gap: 3px;
  overflow-x: auto;
  padding: 2px 0 8px;
`;

const Day = styled.span<{ $level: number }>`
  display: block;
  width: 11px;
  height: 11px;
  border-radius: 2px;
  background: ${(props) => {
    if (props.$level === 0) {
      return props.theme.backgroundSecondary;
    }
    return {
      1: "#9be9a8",
      2: "#40c463",
      3: "#30a14e",
      4: "#216e39",
    }[props.$level];
  }};
`;

const Footer = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
  margin-top: 10px;

  @media (max-width: 600px) {
    align-items: flex-start;
    flex-direction: column;
  }
`;

const Legend = styled.div`
  display: flex;
  align-items: center;
  gap: 4px;
`;

const Loading = styled.div`
  color: ${(props) => props.theme.textSecondary};
  min-height: 128px;
  display: flex;
  align-items: center;
`;
