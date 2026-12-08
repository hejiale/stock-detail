/**
 * 卡脖子选股 Agent
 *
 * 提示词正文来自 server/skills/chokepoint.mjs（改编自 fadewalk/serenity-stock-choke，MIT），
 * 这里只做 Agent 层面的注册与元信息。
 */

import {
  CHOKEPOINT_PROMPT,
  CHOKEPOINT_SKILL_META
} from "../skills/chokepoint.mjs";

export const CHOKEPOINT_AGENT = {
  id: "chokepoint",
  label: "卡脖子选股",
  prompt: CHOKEPOINT_PROMPT,
  skill: CHOKEPOINT_SKILL_META
};