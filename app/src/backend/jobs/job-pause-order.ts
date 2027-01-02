const PAUSE_DONE_MARKER = "PAUSA FEITA";

export const PAUSE_LIMIT_MS = 90_000;

export const PAUSE_ORDER = [
  "Aviso do TunaBot: o usuário pediu para pausar o trabalho. Pare agora.",
  "Não comece nenhuma tarefa, leitura ou teste novo. Termine só a edição que já está aberta e deixe os arquivos gravados, sem nada pela metade. Se ela não fechar em poucos segundos, deixe o arquivo como estava antes. Encerre os comandos e processos que você abriu, mesmo que não tenham terminado.",
  "Atualize a lista de tarefas uma vez: marque como concluído só o que está pronto.",
  `Depois encerre com uma mensagem final curta que comece com a linha exata "${PAUSE_DONE_MARKER}" e diga em português o que ficou pronto, onde você parou e qual é o próximo passo. O TunaBot guarda tudo e o trabalho continua daí quando o usuário retomar.`,
  "Só não escreva essa linha se a etapa inteira já estiver terminada e conferida: nesse caso, entregue a resposta final normal.",
].join("\n");

export const PAUSE_CANCELLED_ORDER =
  "Aviso do TunaBot: o usuário cancelou a pausa. Ignore o aviso anterior e continue o trabalho normalmente, de onde você estava.";

export class AgentPausedError extends Error {
  constructor(readonly note: string) {
    super("O agente parou porque o usuário pediu a pausa.");
    this.name = "AgentPausedError";
  }
}

export function readPauseNote(reply: string): string | null {
  const lines = reply.split(/\r?\n/u);
  const at = lines.findIndex((line) => line.replace(/[*_#`".:\s]+/gu, " ").trim() === PAUSE_DONE_MARKER);
  return at < 0
    ? null
    : lines
        .slice(at + 1)
        .join("\n")
        .trim();
}

export function withoutPauseMarker(update: string): string {
  return readPauseNote(update) ?? update;
}
