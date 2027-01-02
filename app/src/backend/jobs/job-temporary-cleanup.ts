import { isAbsolute, relative, win32 } from "node:path";
import type { AgentApproval } from "@openbot/contracts/ipc";

const NEW_FOLDER =
  /\$(\w+)\s*=\s*New-Item\s+-ItemType\s+Directory\s+-Path\s+\(Join-Path\s+\(Get-Location\)\s+\('([^'\n]+)'\s*\+\s*\[guid\]::NewGuid\(\)\.ToString\('N'\)(?:\.Substring\(0,\s*(?:[89]|[12]\d|3[0-2])\))?\)\)/giu;
const SAME_FOLDER = /\$(\w+)\s*=\s*\(Resolve-Path\s+-LiteralPath\s+\$(\w+)\.FullName\)\.Path/giu;
const CLEANUP =
  /Remove-Item\s+-LiteralPath\s+\$(\w+)(?:\.FullName)?\s+-Recurse\s+-Force(?:\s+-ErrorAction\s+\w+)?(?=\s*(?:[;}\n]|$))/giu;
const OTHER_DANGER =
  /(?<![\w-])(?:remove-\w+|clear-\w+|move-\w+|rename-\w+|rm|rmdir|rd|ri|del|erase|unlink\w*|rmSync|rmdirSync|rimraf|shred|format-volume|set-location|push-location|pop-location|chdir|cd|sl|set-variable|sv|invoke-expression|iex|start-process|encodedcommand|mklink|junction|symboliclink|symlink\w*|reg|diskpart)(?![\w-])|\bgit\b[^\n;|]*\b(?:clean|reset|checkout|restore|rm|push|stash)\b|\[IO\.(?:File|Directory)\]::(?:Delete|Move)/iu;

/** Splits a command quoted for a POSIX shell, which is how the approval text arrives. */
function splitWords(command: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  for (let index = 0; index < command.length; index++) {
    const char = command.charAt(index);
    if (/\s/u.test(char)) {
      if (word !== null) words.push(word);
      word = null;
      continue;
    }
    word ??= "";
    if (char === "'") {
      const end = command.indexOf("'", index + 1);
      if (end < 0) return null;
      word += command.slice(index + 1, end);
      index = end;
    } else if (char === '"') {
      for (index++; index < command.length && command.charAt(index) !== '"'; index++) {
        if (command.charAt(index) === "\\" && /[\\"$`]/u.test(command.charAt(index + 1))) index++;
        word += command.charAt(index);
      }
      if (index >= command.length) return null;
    } else word += char;
  }
  if (word !== null) words.push(word);
  return words;
}

function insideProject(cwd: string, project: string): boolean {
  const path = relative(win32.normalize(project).toLowerCase(), win32.normalize(cwd).toLowerCase());
  return !path.startsWith("..") && !isAbsolute(path);
}

/** True only when all that the command deletes is a folder that the same command created, with a random name, inside the project. */
export function onlyCleansOwnTemporaryFolder(approval: AgentApproval, projectPath: string): boolean {
  const { kind, command, cwd, grantRoot, permissions } = approval;
  if (kind !== "command" || !command || !cwd || grantRoot || permissions || !insideProject(cwd, projectPath))
    return false;
  const [shell = "", option = "", script = "", ...rest] = splitWords(command) ?? [];
  if (rest.length > 0 || !/^(?:powershell|pwsh)(?:\.exe)?$/iu.test(win32.basename(shell))) return false;
  if (!/^-c(?:ommand)?$/iu.test(option)) return false;

  const own = new Set<string>();
  for (const [, name = "", prefix = ""] of script.matchAll(NEW_FOLDER)) {
    if (/\.\.|[:*?~$`]|^[\\/]/u.test(prefix)) return false;
    own.add(name.toLowerCase());
  }
  for (const [, name = "", source = ""] of script.matchAll(SAME_FOLDER))
    if (own.has(source.toLowerCase())) own.add(name.toLowerCase());
  const cleaned = [...script.matchAll(CLEANUP)].map(([, name = ""]) => name.toLowerCase());
  if (cleaned.length === 0 || OTHER_DANGER.test(script.replace(CLEANUP, ""))) return false;
  const assignedOnce = (name: string) =>
    [...script.matchAll(new RegExp(`\\$(?:\\{|\\w+:)?${name}\\}?\\s*[-+*/%]?=`, "giu"))].length === 1;
  return cleaned.every((name) => own.has(name)) && [...own].every(assignedOnce);
}
