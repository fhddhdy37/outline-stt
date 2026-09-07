import Router from "koa-router";
import { Hour } from "@shared/utils/time";
import auth from "@server/middlewares/authentication";
import type { APIContext } from "@server/types";
import { CacheHelper } from "@server/utils/CacheHelper";
import {
  fetchGitHubActivity,
  type GitHubActivityData,
} from "@server/utils/GitHubActivity";

const router = new Router();

router.post("githubActivity.info", auth(), async (ctx: APIContext) => {
  const data = await CacheHelper.getDataOrSet<GitHubActivityData>(
    "github-activity:calendar:v1",
    fetchGitHubActivity,
    Hour.seconds
  );

  ctx.body = { data, policies: [] };
});

export default router;
