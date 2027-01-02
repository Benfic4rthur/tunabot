import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JobQuotaHandoff, JobStageId } from "@openbot/contracts/ipc-jobs";

export interface SavedJobProgress extends JobQuotaHandoff {
  stage: JobStageId;
  round: number;
  diary?: string[];
  lastAction?: string | null;
}

const DIARY_ENTRIES = 80;

export function savedDiary(raw: unknown, stage: JobStageId, round: number): string[] {
  if (typeof raw !== "object" || raw === null || !("stage" in raw) || raw.stage !== stage) return [];
  if (!("round" in raw) || raw.round !== round || !("diary" in raw) || !Array.isArray(raw.diary)) return [];
  return raw.diary.filter((entry): entry is string => typeof entry === "string");
}

/** Keeps every update of the stage. A longer version of the last entry replaces it. */
export function extendDiary(diary: readonly string[], updates: readonly string[]): string[] {
  const next = [...diary];
  for (const update of updates) {
    if (next.includes(update)) continue;
    const last = next.at(-1);
    if (last && update.startsWith(last.replace(/[.…\s]+$/u, ""))) next[next.length - 1] = update;
    else next.push(update);
  }
  return next.slice(-DIARY_ENTRIES);
}

export class JobProgressStore {
  readonly #folder: string;

  constructor(folder: string) {
    this.#folder = folder;
  }

  read(jobId: string): unknown {
    try {
      return JSON.parse(readFileSync(this.#file(jobId), "utf8"));
    } catch {
      return null;
    }
  }

  write(jobId: string, progress: SavedJobProgress): void {
    try {
      mkdirSync(this.#folder, { recursive: true });
      const target = this.#file(jobId);
      const staging = `${target}.tmp`;
      writeFileSync(staging, JSON.stringify(progress), "utf8");
      renameSync(staging, target);
    } catch {
      return;
    }
  }

  remove(jobId: string): void {
    rmSync(this.#file(jobId), { force: true });
  }

  #file(jobId: string): string {
    return join(this.#folder, `${jobId.replace(/[^\w-]/g, "_")}.json`);
  }
}
