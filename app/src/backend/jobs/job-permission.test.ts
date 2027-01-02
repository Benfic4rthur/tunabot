import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { readArchive } from "./job-archive";
import { OpenBotLiveStageExecutor } from "./job-executor";
import { describePermission } from "./job-permission";
import { phoneControls, runPhoneAction } from "./job-phone-actions";
import { JobPhoneNotices } from "./job-phone-view";
import { JobService } from "./job-service";
import { onlyCleansOwnTemporaryFolder } from "./job-temporary-cleanup";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("asks on the computer and on the phone, and accepts one answer", async () => {
  const root = mkdtempSync(join(tmpdir(), "tunabot-permissao-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const folderPath = join(root, "projeto");
  mkdirSync(folderPath);
  writeFileSync(join(folderPath, "package.json"), "{}");
  const asked = describePermission("pedido-1", "GPT (Codex)", {
    requestId: 1,
    agentId: "agente",
    threadId: "conversa",
    turnId: "vez",
    kind: "command",
    command: "npm install",
    cwd: null,
    reason: null,
    grantRoot: null,
    permissions: null,
  });
  const answers: Array<[string, boolean]> = [];
  let answered = () => {};
  const notices: string[] = [];
  const jobs = new JobService({
    dbPath: join(root, "jobs.db"),
    onNotice: (notice) => notices.push(notice.body),
    liveExecutor: new OpenBotLiveStageExecutor({
      getProviderStatuses: () =>
        (["codex", "claude", "antigravity"] as const).map((id) => ({
          id,
          displayName: id,
          state: "available",
          version: null,
          message: null,
        })),
      answerPermission: async (id, allow) => {
        answers.push([id, allow]);
        answered();
        return true;
      },
      runIsolatedProviderTurn: async ({ role, onPermissions }) => {
        if (role !== "implement") return { agentId: role, replyText: "Veredicto: Aprovado. Feito." };
        const done = new Promise<void>((resolve) => {
          answered = resolve;
        });
        onPermissions?.([asked]);
        await done;
        onPermissions?.([]);
        return { agentId: role, replyText: "Feito." };
      },
    }),
  });
  cleanups.push(() => jobs.dispose());
  const phone = new JobPhoneNotices({
    listJobs: () => jobs.listJobs(),
    listProjects: () => jobs.listProjects(),
    getJob: (id) => jobs.getJob(id),
    summary: (id) => jobs.db.getJobSummary(id),
    archive: () => readArchive(jobs.db.db),
    permission: (id) => jobs.permission(id),
  });
  const jobId = jobs.createJob({ executionMode: "openbot_live" }).job.id;
  await jobs.setJobFolder({ jobId, folderPath });
  await jobs.confirmJobStart({ jobId, taskDescription: "Instalar" });
  await jobs.waitForIdle(jobId);
  jobs.approveJobPlan({ jobId });
  await expect.poll(() => jobs.permission(jobId)).toMatchObject({ id: "pedido-1", detail: "npm install" });

  const title = "GPT (Codex) pede permissão para rodar um comando";
  expect(notices).toEqual([`${title}.`]);
  expect(phone.changed(jobId)?.body).toBe(`${title}.`);
  expect(phone.changed(jobId)).toBeNull();
  expect(phoneControls(jobs.getJob(jobId)).permission).toEqual({ id: "pedido-1", title, detail: "npm install" });

  const answer = (seen: string) => runPhoneAction(jobs, { type: "permission", jobId, seen, allow: true });
  await expect(answer("outro")).rejects.toThrow("Isto mudou");
  await answer("pedido-1");
  await jobs.waitForIdle(jobId);
  expect(answers).toEqual([["pedido-1", true]]);
  const finished = jobs.getJob(jobId);
  expect(finished.permission).toBeNull();
  expect(finished.job.status).toBe("awaiting_approval");
  expect(finished.timeline.some((event) => event.title === "Você permitiu")).toBe(true);
  await expect(jobs.answerPermission({ jobId, permissionId: "pedido-1", allow: false })).rejects.toThrow(
    "já foi respondido",
  );
});

const PROJECT = "C:\\projetos\\exemplo";
const CLEANUP_SCRIPT = String.raw`$ErrorActionPreference='Stop'
$dir=New-Item -ItemType Directory -Path (Join-Path (Get-Location) ('testes\resultados\revisao-'+[guid]::NewGuid().ToString('N')))
$env:TMP=$dir.FullName; $env:CI='1'
try {
@'
console.log("teste");
'@ | node -
}finally{
$check=(Resolve-Path -LiteralPath $dir.FullName).Path
if($check -match '^C:\\projetos' -and $check -eq $dir.FullName){Remove-Item -LiteralPath $check -Recurse -Force -ErrorAction Continue}
"Restou: $(Test-Path -LiteralPath $check)"
}`;

const cleanup = (script: string, cwd: string | null = PROJECT) =>
  onlyCleansOwnTemporaryFolder(
    {
      requestId: 1,
      agentId: "agente",
      threadId: "conversa",
      turnId: "vez",
      kind: "command",
      command: `"C:\\\\WINDOWS\\\\powershell.exe" -Command '${script.replaceAll("'", `'"'"'`)}'`,
      cwd,
      reason: null,
      grantRoot: null,
      permissions: null,
    },
    PROJECT,
  );

it("allows a command that deletes only the temporary folder it created in the project", () => {
  expect(cleanup(CLEANUP_SCRIPT)).toBe(true);
  expect(cleanup(CLEANUP_SCRIPT.replace("ToString('N')", "ToString('N').Substring(0,8)"))).toBe(true);
});

it.each([
  ["another folder", CLEANUP_SCRIPT.replace("-LiteralPath $check -Recurse", "-LiteralPath 'src' -Recurse")],
  ["one more deletion", `${CLEANUP_SCRIPT}\nRemove-Item -LiteralPath 'partidas' -Recurse -Force`],
  ["a deletion inside the script", CLEANUP_SCRIPT.replace("console.log", "fs.rmSync('src');console.log")],
  ["a fixed name", CLEANUP_SCRIPT.replace("+[guid]::NewGuid().ToString('N')", "")],
  ["a folder outside the project", CLEANUP_SCRIPT.replace("testes\\resultados", "..\\outro")],
  ["a variable that changes", CLEANUP_SCRIPT.replace("try {", "$dir=Get-Item 'src'\ntry {")],
  ["a different current folder", CLEANUP_SCRIPT.replace("$dir=", "Set-Location 'C:\\'\n$dir=")],
  [
    "a link to another folder",
    CLEANUP_SCRIPT.replace("try {", "New-Item -ItemType Junction -Path x -Target C:\\\ntry {"),
  ],
  ["a git reset", `git reset --hard\n${CLEANUP_SCRIPT}`],
  ["no deletion", "npm install"],
])("still asks the user about %s", (_name, script) => {
  expect(cleanup(script)).toBe(false);
});

it("still asks when the command runs outside the project or in an unknown folder", () => {
  expect(cleanup(CLEANUP_SCRIPT, "C:\\projetos\\outro")).toBe(false);
  expect(cleanup(CLEANUP_SCRIPT, null)).toBe(false);
});

it("always-allow accepts current and waiting permissions and stays saved after reopening", async () => {
  const root = mkdtempSync(join(tmpdir(), "tunabot-permissao-sempre-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const folderPath = join(root, "projeto");
  mkdirSync(folderPath);
  writeFileSync(join(folderPath, "package.json"), "{}");
  const dbPath = join(root, "jobs.db");
  const firstAsked = describePermission("pedido-a", "GPT (Codex)", {
    requestId: 1,
    agentId: "agente",
    threadId: "conversa",
    turnId: "vez",
    kind: "command",
    command: "npm test",
    cwd: folderPath,
    reason: null,
    grantRoot: null,
    permissions: null,
  });
  const secondAsked = describePermission("pedido-b", "GPT (Codex)", {
    requestId: 2,
    agentId: "agente",
    threadId: "conversa",
    turnId: "vez",
    kind: "command",
    command: "npm run build",
    cwd: folderPath,
    reason: null,
    grantRoot: null,
    permissions: null,
  });
  const answers: Array<[string, boolean]> = [];
  const reevaluated: Array<string | undefined> = [];
  let releaseTurn = () => {};
  const jobs = new JobService({
    dbPath,
    liveExecutor: new OpenBotLiveStageExecutor({
      getProviderStatuses: () =>
        (["codex", "claude", "antigravity"] as const).map((id) => ({
          id,
          displayName: id,
          state: "available",
          version: null,
          message: null,
        })),
      answerPermission: async (id, allow) => {
        answers.push([id, allow]);
        return true;
      },
      reevaluateWaitingPermissions: async (skipId) => {
        reevaluated.push(skipId);
        if (skipId !== "pedido-b") answers.push(["pedido-b", true]);
        releaseTurn();
      },
      runIsolatedProviderTurn: async ({ role, onPermissions }) => {
        if (role !== "implement") return { agentId: role, replyText: "Veredicto: Aprovado. Feito." };
        const done = new Promise<void>((resolve) => {
          releaseTurn = resolve;
        });
        onPermissions?.([firstAsked, secondAsked]);
        await done;
        onPermissions?.([]);
        return { agentId: role, replyText: "Feito." };
      },
    }),
  });
  cleanups.push(() => jobs.dispose());

  expect(jobs.getAutoApproveAgentPermissions()).toBe(false);
  expect(jobs.getWorkspace().autoApproveAgentPermissions).toBe(false);

  const jobId = jobs.createJob({ executionMode: "openbot_live" }).job.id;
  await jobs.setJobFolder({ jobId, folderPath });
  await jobs.confirmJobStart({ jobId, taskDescription: "Testar e compilar" });
  await jobs.waitForIdle(jobId);
  jobs.approveJobPlan({ jobId });
  await expect.poll(() => jobs.permission(jobId)?.id).toBe("pedido-a");

  const updated = await jobs.answerPermission({ jobId, permissionId: "pedido-a", allow: true, allowAlways: true });
  expect(updated.autoApproveAgentPermissions).toBe(true);
  await jobs.waitForIdle(jobId);
  expect(reevaluated).toEqual(["pedido-a"]);
  expect(answers).toEqual([
    ["pedido-a", true],
    ["pedido-b", true],
  ]);

  jobs.setAutoApproveAgentPermissions(false);
  expect(jobs.setAutoApproveAgentPermissions(true)).toBe(true);
  expect(reevaluated).toEqual(["pedido-a", undefined]);

  jobs.dispose();
  const reopened = new JobService({ dbPath });
  cleanups.push(() => reopened.dispose());
  expect(reopened.getAutoApproveAgentPermissions()).toBe(true);
  expect(reopened.getWorkspace().autoApproveAgentPermissions).toBe(true);
});
