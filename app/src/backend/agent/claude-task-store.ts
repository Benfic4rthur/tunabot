import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isString } from "@openbot/contracts/runtime-values";
import { isRecord } from "../protocol";
import { type ClaudePlanState, planStepStatus } from "./plan-updates";

const ABANDONED_LIST_GAP_MS = 6 * 60 * 60_000;

interface SavedTask {
  id: number;
  changedAt: number;
  step: { status: string };
}

function currentListStart(saved: readonly SavedTask[], updatedId: number): number {
  const newestFirst = [...saved].sort((left, right) => right.id - left.id);
  let start = Number.POSITIVE_INFINITY;
  let oldest = Number.POSITIVE_INFINITY;
  let finishedBetween = false;
  for (const { id, changedAt, step } of newestFirst) {
    if (step.status === "completed") {
      finishedBetween = true;
      continue;
    }
    if (
      finishedBetween &&
      id < updatedId &&
      oldest - changedAt > ABANDONED_LIST_GAP_MS &&
      start < Number.POSITIVE_INFINITY
    )
      break;
    start = id;
    oldest = Math.min(oldest, changedAt);
    finishedBetween = false;
  }
  return start;
}

export function restoreClaudePlan(
  state: ClaudePlanState,
  configFolder: string,
  sessionId: string,
  update: unknown = {},
): void {
  const change = isRecord(update) ? update : {};
  const known = state.steps;
  if (known.size > 0 && change.status === "deleted") return;
  const taskId = isString(change.taskId) ? change.taskId : null;
  const resumesOlderList = known.size === 0 && change.status === "in_progress" && taskId !== null;
  const updatedId = resumesOlderList ? Number.parseInt(taskId, 10) : Number.POSITIVE_INFINITY;
  const folder = join(configFolder, "tasks", sessionId);
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch {
    return;
  }
  const saved = names.flatMap((name) => {
    if (!/^\d+\.json$/u.test(name)) return [];
    try {
      const path = join(folder, name);
      const task = JSON.parse(readFileSync(path, "utf8"));
      if (!isRecord(task) || !isString(task.subject)) return [];
      return [
        {
          id: Number.parseInt(name, 10),
          changedAt: statSync(path).mtimeMs,
          step: {
            step: task.subject,
            status: planStepStatus(task.status),
            ...(isString(task.activeForm) ? { activeText: task.activeForm } : {}),
          },
        },
      ];
    } catch {
      return [];
    }
  });
  const firstId = currentListStart(saved, updatedId);
  const open = saved.filter((task) => task.step.status !== "completed" && task.id >= firstId);
  const listStart = Math.min(...open.map((task) => task.changedAt));
  const lastOfOlderList = Math.max(
    ...saved
      .filter((task) => task.id < firstId && (task.step.status !== "completed" || task.changedAt < listStart))
      .map((task) => task.id),
  );
  const restored = new Map(
    saved
      .filter((task) =>
        task.step.status === "completed"
          ? task.id > lastOfOlderList && task.changedAt >= listStart
          : task.id >= firstId,
      )
      .sort((left, right) => left.id - right.id)
      .map((task) => [String(task.id), task.step]),
  );
  if (known.size > 0 && taskId !== null && !restored.has(taskId)) return;
  for (const [id, step] of known) restored.set(id, step);
  state.steps = restored;
}
