import { posix, win32 } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { AgentApproval } from "@openbot/contracts/ipc";
import type { JobPermission } from "@openbot/contracts/ipc-jobs";

const DELETES = /(^|[\s;|&"'({])(remove-item|rm|rmdir|rd|del|erase|unlink|ri)\s/iu;
const DETAIL_LIMIT = 4_000;
const WINDOWS_PATH = /^[a-z]:[\\/]|^\\\\/iu;
const AUTO_APPROVE_SETTING_KEY = "auto_approve_agent_permissions";

export function readAutoApproveAgentPermissions(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT value_json FROM job_settings WHERE key = ?").get(AUTO_APPROVE_SETTING_KEY);
  if (!row || typeof row.value_json !== "string") return false;
  try {
    return JSON.parse(row.value_json) === true;
  } catch {
    return false;
  }
}

export function saveAutoApproveAgentPermissions(db: DatabaseSync, enabled: boolean, updatedAt: string): boolean {
  const value = Boolean(enabled);
  db.prepare(`
    INSERT INTO job_settings(key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
  `).run(AUTO_APPROVE_SETTING_KEY, JSON.stringify(value), updatedAt);
  return value;
}

export function describePermission(
  id: string,
  agent: string,
  approval: AgentApproval,
  reason?: string | null,
): JobPermission {
  const detail = [
    approval.command,
    approval.grantRoot,
    ...(approval.permissions?.fileSystem?.read ?? []),
    ...(approval.permissions?.fileSystem?.write ?? []),
  ]
    .filter((line): line is string => Boolean(line?.trim()))
    .join("\n");
  return {
    id,
    agent,
    title: `${agent} pede permissão para ${wanted(approval)}`,
    detail: detail.slice(0, DETAIL_LIMIT) || null,
    ...(reason ? { reason } : {}),
    askedAt: new Date().toISOString(),
  };
}

function isInsideProjectPath(target: string, projectPath: string, baseDir?: string | null): boolean {
  const trimmed = target.trim();
  if (!trimmed) return true;
  const pathApi = WINDOWS_PATH.test(projectPath) || WINDOWS_PATH.test(trimmed) ? win32 : posix;
  const base = pathApi.resolve(baseDir?.trim() || projectPath);
  const resolvedProject = pathApi.resolve(projectPath);
  const resolvedTarget = pathApi.isAbsolute(trimmed) ? pathApi.resolve(trimmed) : pathApi.resolve(base, trimmed);
  const projectNorm = pathApi === win32 ? resolvedProject.toLowerCase() : resolvedProject;
  const targetNorm = pathApi === win32 ? resolvedTarget.toLowerCase() : resolvedTarget;
  const rel = pathApi.relative(projectNorm, targetNorm);
  return rel === "" || (!rel.startsWith("..") && !pathApi.isAbsolute(rel));
}

export function outsideProjectPaths(approval: AgentApproval, projectPath: string): string[] {
  const candidates = [
    approval.grantRoot,
    ...(approval.permissions?.fileSystem.read ?? []),
    ...(approval.permissions?.fileSystem.write ?? []),
  ].filter((entry): entry is string => Boolean(entry?.trim()));
  return candidates.filter((entry) => !isInsideProjectPath(entry, projectPath, approval.cwd));
}

function wanted({ kind, command }: AgentApproval): string {
  if (kind === "file-change") return "alterar arquivos";
  if (kind === "permissions") return "acessar mais coisas do computador";
  return command && DELETES.test(command) ? "apagar arquivos ou pastas" : "rodar um comando";
}
