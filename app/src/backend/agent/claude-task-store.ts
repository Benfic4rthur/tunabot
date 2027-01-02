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
  updatedId = Number.POSITIVE_INFINITY,
): void {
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
  const known = state.steps;
  state.steps = new Map(
    saved
      .filter((task) => (task.step.status === "completed" ? task.changedAt >= listStart : task.id >= firstId))
      .sort((left, right) => left.id - right.id)
      .map((task) => [String(task.id), task.step]),
  );
  for (const [id, step] of known) state.steps.set(id, step);
}

export function claudeTaskNumber(input: unknown): number | undefined {
  const id = isRecord(input) && isString(input.taskId) ? Number.parseInt(input.taskId, 10) : Number.NaN;
  return Number.isNaN(id) ? undefined : id;
}
