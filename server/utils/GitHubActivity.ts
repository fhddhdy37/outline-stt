import { createAppAuth } from "@octokit/auth-app";
import { Octokit } from "octokit";
import env from "@server/env";

export interface GitHubActivityDay {
  date: string;
  count: number;
  level: number;
}

export interface GitHubActivityData {
  days: GitHubActivityDay[];
  totalCount: number;
  recentCount: number;
  activeDays: number;
  updatedAt: string;
}

interface CommitDate {
  date: string;
}

type GitHubRepository = Awaited<
  ReturnType<Octokit["rest"]["apps"]["listReposAccessibleToInstallation"]>
>["data"]["repositories"][number];

type GitHubCommit = Awaited<
  ReturnType<Octokit["rest"]["repos"]["listCommits"]>
>["data"][number];

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Seoul",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * Fetches aggregate commit activity from the default branch of every
 * non-fork repository available to the configured GitHub App installation.
 * Repository names and commit metadata are discarded before returning.
 *
 * @returns the aggregate contribution calendar.
 */
export async function fetchGitHubActivity(): Promise<GitHubActivityData> {
  const appId = env.GITHUB_ACTIVITY_APP_ID;
  const installationId = env.GITHUB_ACTIVITY_INSTALLATION_ID;
  const organization = env.GITHUB_ACTIVITY_ORGANIZATION;
  const privateKey = env.GITHUB_ACTIVITY_PRIVATE_KEY;

  if (!appId || !installationId || !organization || !privateKey) {
    throw new Error("GitHub activity integration is not configured");
  }

  const octokit = new Octokit({
    authStrategy: createAppAuth,
    auth: { appId, installationId, privateKey },
  });
  const range = buildDateRange(new Date());
  const repositories: GitHubRepository[] = await octokit.paginate(
    octokit.rest.apps.listReposAccessibleToInstallation,
    { per_page: 100 }
  );
  const commitDates: CommitDate[] = [];
  const eligibleRepositories = repositories.filter(
    (repository) => !repository.fork && repository.owner.login === organization
  );

  for (let index = 0; index < eligibleRepositories.length; index += 4) {
    const batch = eligibleRepositories.slice(index, index + 4);
    const results = await Promise.all(
      batch.map(async (repository) => {
        try {
          const commits: GitHubCommit[] = await octokit.paginate(
            octokit.rest.repos.listCommits,
            {
              owner: organization,
              repo: repository.name,
              since: `${range.start}T00:00:00+09:00`,
              per_page: 100,
            }
          );

          return commits.flatMap((commit) => {
            const date =
              commit.commit.author?.date ?? commit.commit.committer?.date;
            return date ? [{ date }] : [];
          });
        } catch (error) {
          if (isEmptyRepositoryError(error)) {
            return [];
          }
          throw error;
        }
      })
    );
    commitDates.push(...results.flat());
  }

  return aggregateGitHubActivity(commitDates, range.days, new Date());
}

/**
 * Aggregates commit timestamps into calendar days in Asia/Seoul.
 *
 * @param commits commit timestamps to aggregate.
 * @param days ordered calendar day keys to include.
 * @param updatedAt time at which the aggregate was produced.
 * @returns the aggregate contribution calendar.
 */
export function aggregateGitHubActivity(
  commits: CommitDate[],
  days: string[],
  updatedAt: Date
): GitHubActivityData {
  const counts = new Map(days.map((date) => [date, 0]));

  for (const commit of commits) {
    const date = formatDateKey(new Date(commit.date));
    if (counts.has(date)) {
      counts.set(date, (counts.get(date) ?? 0) + 1);
    }
  }

  const calendarDays = days.map((date) => {
    const count = counts.get(date) ?? 0;
    return { date, count, level: contributionLevel(count) };
  });
  const recentDays = calendarDays.slice(-30);

  return {
    days: calendarDays,
    totalCount: calendarDays.reduce((total, day) => total + day.count, 0),
    recentCount: recentDays.reduce((total, day) => total + day.count, 0),
    activeDays: calendarDays.filter((day) => day.count > 0).length,
    updatedAt: updatedAt.toISOString(),
  };
}

function buildDateRange(now: Date) {
  const today = formatDateKey(now);
  const todayUtc = new Date(`${today}T00:00:00Z`);
  const startUtc = new Date(todayUtc);
  startUtc.setUTCDate(startUtc.getUTCDate() - startUtc.getUTCDay() - 52 * 7);
  const days: string[] = [];

  for (const cursor = new Date(startUtc); cursor <= todayUtc; ) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }

  return { start: days[0], days };
}

function formatDateKey(date: Date) {
  const parts = dateFormatter.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return `${year}-${month}-${day}`;
}

function contributionLevel(count: number) {
  if (count === 0) {
    return 0;
  }
  if (count <= 2) {
    return 1;
  }
  if (count <= 5) {
    return 2;
  }
  if (count <= 9) {
    return 3;
  }
  return 4;
}

function isEmptyRepositoryError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    error.status === 409
  );
}
