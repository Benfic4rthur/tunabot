# TunaBot — Guia técnico

O TunaBot é uma versão pessoal do [OpenBot](https://github.com/openbot-hub/openbot). Ele mantém o motor Electron, Node, SQLite e os provedores de agentes, e troca a experiência principal por uma interface em **React 19** organizada por **Projetos** e **Trabalhos**.

Este guia descreve a versão **0.113.23**. Para usar o programa, comece pelo [README](../../README.md). Para Onboarding, política Git, auditoria e pull requests, veja o [guia próprio](TUNABOT-ONBOARDING-AUDITORIA-PR.md).

O código do aplicativo fica na pasta `app` do repositório. Os caminhos deste guia partem dela.

## 1. Arquitetura

### Como o OpenBot original funciona
- **Armazenamento de execuções e conversas**: utiliza `node:sqlite` (`DatabaseSync`) em modo WAL em `<userData>/openbot.db` (`src/backend/database/database-core.ts`), com tabelas de agentes, threads, mensagens, entregas em fila (`projection_deliveries`), workflows (`workflow_runs`, `workflow_steps`) e recuperação no boot (`BootRecovery` e `Workflows.sweepOnce`).
- **Acesso a pastas locais**: usa `pickFolder` (`src/main/folder-dialog.ts`, baseado em `dialog.showOpenDialog`), validação de caminhos canônicos e proteção de diretórios do sistema (`src/main/agent-folders.ts`, `isProtectedFolder`) e propagação de raízes graváveis (`workspaceWritableRoots` em `src/backend/agent/workspace-sandbox.ts`).
- **Pausa para resposta ou aprovação**:
  - Nos **workflows visuais** (`src/backend/workflows/workflows.ts`), o nó `approval` pausa `workflow_runs`/`workflow_steps` no SQLite (sobrevive ao fechamento do app) e só avança após `decide()`.
  - Nos **turnos de agentes** (`src/backend/agent/attention-registry.ts`), perguntas/aprovações ficam em memória acopladas ao RPC do provedor e expiram ao reiniciar (`boot-recovery.ts`).
- **Fronteira UI ↔ Motor**: o processo principal (`src/main/`) e o preload (`src/preload/index.ts`) não têm acoplamento com SolidJS; toda comunicação passa por `window.openbot` (`packages/contracts/src/ipc-endpoints.ts`) com `contextIsolation: true` e `sandbox: true`.

### O que foi reaproveitado do OpenBot
- Processo principal Electron, isolamento de janela (`contextIsolation`, `sandbox`, `handleTrusted`), protocolos internos e preload tipado (`src/preload/index.ts`).
- Seletor nativo de pastas do sistema (`src/main/folder-dialog.ts`) e regras de contenção/proteção de pastas (`folderInside`, `agent-folders.ts`).
- Transações SQLite WAL (`src/backend/database/sqlite-transaction.ts`) com `node:sqlite`.
- Motor de provedores do OpenBot (`AgentService` para `codex` / GPT, `claude` e `antigravity` via ACP) através da ponte `src/main/jobs-openbot-bridge.ts`.

### O que foi criado para o TunaBot

| Área | Onde está |
| --- | --- |
| Contratos | `packages/contracts/src/ipc-jobs.ts` e `ipc-job-work.ts`, expostos em `window.openbot.jobs` |
| Trabalhos | `src/backend/jobs/job-service.ts` (máquina de estados) e `job-executor.ts` (pedidos aos agentes) |
| Banco | `job-database.ts` e `job-work-store.ts`, no arquivo `tunabot-jobs.db`, separado do `openbot.db` |
| Etapas do projeto | `job-roadmap.ts` |
| Git e GitHub | `job-git.ts` e `job-github.ts` |
| Publicação de aplicativos | `job-app-release.ts` |
| Onboarding, auditoria e memória | `job-study-flows.ts` |
| Franquia | `job-quota-wait.ts` e `src/main/job-quota-watch.ts` |
| Ligação com os agentes | `src/main/jobs-openbot-bridge.ts` |
| Isolador do Windows | `src/backend/windows-process-confinement.ts` e `build-tunabot/TunaBotConfine.cs` |
| Janelas de teste | `src/main/test-windows.ts` e `build-tunabot/TunaBotWindows.cs` |
| Atualização do TunaBot | `src/main/tunabot-updater.ts` e `build-tunabot/TunaBotUpdate.cs` |
| Identidade e pastas | `src/main/tunabot-identity.ts` |
| Interface | `src/renderer-react/`, com Tailwind v4 e `electron.vite.react.config.ts` |
| Painel do celular | `phone/` e `src/main/remote-control/` |
| Atualização de aplicativos privados | `update-feed/` (Cloudflare Worker) |

## 2. Como um trabalho funciona

### Tipos de trabalho

- **Tarefa** (`task`): um pedido em uma pasta.
- **Manutenção** (`maintenance`): um projeto que já existe, com várias tarefas na mesma conversa.
- **Onboarding** (`onboarding`): estudo de um projeto existente, só de leitura.

### As 5 etapas

Os nomes internos vêm da primeira versão. O agente de cada papel pode ser trocado.

| Etapa | Nome interno | Papel | Agente padrão |
| --- | --- | --- | --- |
| Coordenação e planejamento | `gpt_plan` | `plan` | GPT (Codex) |
| Implementação | `claude_implement` | `implement` | Claude |
| Revisão e testes | `antigravity_review` | `review` | Antigravity |
| Avaliação da revisão | `gpt_evaluate` | `evaluate` | GPT (Codex) |
| Aprovação final | `user_approval` | — | Você |

- Nada começa antes de você confirmar a tarefa e a pasta, e nada é programado antes de você aprovar o plano.
- São no máximo **3 rodadas** automáticas. Se ainda houver problema, a decisão fica com você na aprovação final.
- Quem implementa confere por script só o que mudou. Quem revisa roda a bateria completa uma vez e abre o programa. Quem avalia lê o parecer, sem testar de novo.
- Detalhe leve vira **nota** do projeto (`job_review_notes`) e não reabre a revisão.
- Se o TunaBot fechar no meio, `recoverOnBoot` marca a interrupção e **Retomar trabalho** continua da mesma etapa.

Há dois modos. **Agentes reais** usa `OpenBotLiveStageExecutor`. **Simulação** usa `LocalSandboxStageExecutor`, sem gastar franquia.

### Etapas do projeto

Quando um pedido é grande demais para uma entrega, o plano termina com o bloco `ETAPAS DO PROJETO`. O TunaBot lê esse bloco e guarda a lista em `project_roadmaps`.

- A próxima etapa **só começa pelo botão Continuar para a etapa N**. Um texto enviado pela conversa é tratado como melhoria e não inicia etapa.
- Uma melhoria entre etapas não conta como etapa e aumenta o último número da versão (0.5.0 vira 0.5.1).
- Uma etapa pronta aumenta o número do meio (0.5.2 vira 0.6.0).
- Para acrescentar algo a uma etapa, clique em **Continuar**, espere o plano e peça o ajuste antes de aprovar.
- A etapa seguinte espera até a entrega anterior chegar ao GitHub.

### Mensagens durante o trabalho

- **Pergunta:** outro agente do trabalho responde, sem parar quem está trabalhando (`job-side-answer.ts`).
- **Solicitar alteração:** a mensagem vai para o agente que está trabalhando e também entra nas próximas etapas.

### Franquia, reserva e esforço

| Janela | Aviso ao agente | Hora de parar |
| --- | --- | --- |
| 5 horas | 6% restantes | 3% restantes |
| Semanal | 3% restantes | 1% restante |

- A leitura acontece a cada minuto. Ao chegar no limite, o agente fecha o que está aberto e registra onde parou. Se ele não parar, o TunaBot pausa.
- Com **agente reserva**, o trabalho passa para ele, com a lista de tarefas e o que já foi feito. Sem reserva, o trabalho espera e continua quando a franquia renova, com o TunaBot aberto.
- A avaliação pode subir o esforço de quem implementa em um nível, só para aquela rodada. O esforço escolhido por você não muda (`job-effort.ts`).

### Permissões e isolador

- Um pedido de permissão do agente, como apagar uma pasta, aparece no computador e no celular. O trabalho espera a resposta.
- No Windows, as etapas protegidas rodam dentro do `TunaBotConfine.exe`. Ele limita a gravação à pasta da tarefa e fecha pastas pessoais, credenciais e outros projetos enquanto o agente trabalha.
- Uma tarefa que trabalha direto na pasta do projeto, sem política Git, **não é isolada**. Os detalhes estão no [guia de Onboarding](TUNABOT-ONBOARDING-AUDITORIA-PR.md#isolador-do-windows).
- Discos exFAT, FAT e de rede não têm essa proteção. O TunaBot avisa e proíbe os agentes de mexer neles.

### Publicação de aplicativos

Vale para projetos com `electron-builder` e `electron-updater`. Depois da aprovação, o TunaBot:

1. Confere se a versão é maior que a já publicada.
2. Compara o SHA-512 do instalador com o `latest.yml`. Se não bater, não publica.
3. Recusa um instalador mais antigo que o código.
4. Envia os arquivos, confere se chegaram inteiros e só então publica.

Se só a versão falhar, **Publicar a versão** tenta de novo. Em repositório privado, os aplicativos instalados precisam de um endereço de atualização próprio. O TunaBot avisa e mostra o passo a passo, que usa o Worker de `update-feed`.

## 3. Pastas e dados

| O que | Onde |
| --- | --- |
| Programa | `%LOCALAPPDATA%\Programs\TunaBot` |
| Dados | `%APPDATA%\TunaBot` |
| Banco dos trabalhos | `tunabot-jobs.db`, dentro da pasta de dados |
| Pasta de trabalho | `%USERPROFILE%\TunaBot` |

Quem veio do **ReactBot**, o nome antigo, continua com `%APPDATA%\ReactBot` e `%USERPROFILE%\ReactBot` enquanto não existir uma pasta `TunaBot` no mesmo lugar. O programa também continua na pasta em que já estava instalado, que pode ser `C:\Program Files\ReactBot`.

O TunaBot não usa nem altera os dados do OpenBot original.

## 4. Instalar e executar pelo código

### Requisitos

- Windows x64, **Bun** 1.4+ e **Node.js** 24+.
- **GitHub CLI** (`gh`) conectada, para publicar e acompanhar pull requests.

Se existirem as pastas `.tools\bun` e `.tools\node` dentro de `app`, o `scripts\run-tunabot.ps1` usa esses programas. Elas não vão para o Git.

### Instalação

```powershell
git clone https://github.com/Benfic4rthur/tunabot.git TunaBot
cd TunaBot\app
bun install --frozen-lockfile
```

### Comandos

| Ação | Comando | Pelo script |
| --- | --- | --- |
| Desenvolver | `bun run react:dev` | `.\scripts\run-tunabot.ps1 -Action dev` |
| Compilar | `bun run react:build` | `.\scripts\run-tunabot.ps1 -Action build` |
| Abrir o compilado | `bun run react:start` | `.\scripts\run-tunabot.ps1 -Action start` |
| Testar | `bun run react:test` | `.\scripts\run-tunabot.ps1 -Action test` |
| Gerar o instalador | `bun run react:package:win` | `.\scripts\run-tunabot.ps1 -Action package` |

O pacote sai em `dist-tunabot`, com a configuração de `electron-builder.tunabot.yml`.

### Atualização do TunaBot

O TunaBot procura uma versão nova no GitHub 10 segundos depois de abrir e a cada 30 minutos. Uma instalação em `Arquivos de Programas` usa o instalador e pode pedir autorização do Windows. As outras preferem o ZIP.

## 5. Como usar

1. Na tela inicial, clique em **Novo trabalho** e escolha o tipo.
2. Descreva a tarefa, digitando ou ditando, e anexe arquivos se precisar.
3. Escolha a pasta do projeto, confira os agentes e confirme para iniciar.
4. Leia o plano. Peça ajustes na conversa ou aprove para começar a implementação.
5. Acompanhe as tarefas, o progresso e a franquia. **Pausar com segurança** manda o agente salvar tudo e parar. Vale o que vier primeiro: a resposta dele, o fim da tarefa atual ou o limite de 1 minuto e meio.
6. Na aprovação final, aprove, marque o que deve voltar em **Corrigir** ou use **Pedir mudança**.
7. Se o projeto tiver etapas, use **Continuar para a etapa N** para seguir.

## 6. Remote Control (painel do celular)

- `phone/panel` é a página do celular (React) e `phone/relay` é o repassador, um Cloudflare Worker com um Durable Object por computador. O TunaBot (`src/main/remote-control`) abre uma conexão de saída com ele; nada fica exposto na rede de casa.
- O repassador só vê dados criptografados. A chave de cada celular nasce na leitura do QR Code (ECDH P-256 com o segredo do código) e cada conexão usa chaves novas (AES-256-GCM com contador). As regras ficam em `packages/contracts/src/phone-link.ts` e `phone-link-crypto.ts`.
- Os comandos do celular passam por `src/backend/jobs/job-phone-actions.ts`. Cada aprovação leva o identificador do que estava na tela; se mudou, o TunaBot recusa. Um comando repetido depois de uma reconexão roda uma vez só.
- A franquia do painel é lida com uma chave do Cloudflare só com as permissões Account Analytics: Read e Account Settings: Read, salva em **Configurações > Remote Control > Sou o administrador do painel**. Nunca coloque essa chave no código.
- Os avisos vão do computador direto para o serviço do navegador (Apple, Google, Mozilla ou Microsoft), sem passar pelo repassador. A exceção é o aviso de computador desligado, explicado abaixo.
- A franquia no topo do painel é a do agente da etapa que está rodando (`agent-quotas.ts`), relida no máximo uma vez por minuto.
- A temperatura vem da memória compartilhada do Core Temp (`core-temp.ts`), lida a cada segundo só com a opção ligada. O `heat-monitor.ts` decide o aviso e o desligamento automático. A instalação usa o pacote oficial `ALCPU.CoreTemp` do winget.
- Antes de desligar, o TunaBot para os trabalhos (`stopAllNow`) e deixa no repassador o aviso "Computador desligado" já criptografado. O repassador só envia quando a conexão do computador cai e apaga se ele voltar. Em desenvolvimento o computador nunca é desligado.
- Testar no computador: `node node_modules/vite/bin/vite.js build -c phone/vite.config.ts`, depois `wrangler dev` dentro de `phone`, e abrir o TunaBot de desenvolvimento com `TUNABOT_PANEL_URL=http://127.0.0.1:8787`.
- Publicar: o mesmo build e `wrangler deploy` dentro de `phone`.
## 7. Testes automatizados

```powershell
bun run react:test
```

A configuração é `vitest.react.config.ts`, com dois grupos:

- `jobs-backend`: trabalhos, isolador, ponte com os agentes, bandeja, janelas de teste e Remote Control.
- `react-ui`: telas em React.

Para rodar só um arquivo:

```powershell
bun run react:test src/backend/jobs/claude-task-store.test.ts
```

Os testes dos trabalhos usam pastas de exemplo temporárias, sem acessar projetos reais. Antes de mudar o código, leia o [AGENTS.md](../AGENTS.md).
