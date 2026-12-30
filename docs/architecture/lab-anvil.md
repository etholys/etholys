# ETHOLYS Lab — ANVIL (agente de engenharia interno)

**Status:** F0–F4 feito · **F5 MVP** (motor agente com tools, test verify, publish gates) · **F5c live preview** · **F5d streaming, stop, terminal, checkpoints** · **F5e preview build de produção + verify incremental** · ponte MUSE → ANVIL  
**Versão:** 0.7.1  
**Data:** 2026-12-30  
**Público:** admin Etholys / agentes de IA  

**Fonte de verdade** para o desenvolvedor de código interno (**estilo Claude Code** no browser: chat → aplica ficheiros → PR → Contabo), exclusivo do Lab.  
**Entrada para agentes:** [AGENTS.md](../../AGENTS.md) → este ficheiro.

---

## 1. Princípio

> **Um runtime, um agente por projeto.** Contextos e regras de IP nunca se misturam.

ANVIL não é produto licenciado aos clientes. Vive em `/lab/anvil`, atrás de allowlist de owners + convites.

| Peça | Papel |
|------|--------|
| **Runtime** | LLM, APIs, UI, convites, audit |
| **Projeto** | Unidade de trabalho (Etholys, OSS, externo) |
| **Agente** | 1:1 com projeto — memória e regras desse contexto |
| **Sandbox** | Árvore de ficheiros (`LabAnvilFile`) quando `workspaceKind=sandbox` |
| **Deploy target** | preview / staging / Contabo / custom — preview F2 activo |
| **Reuse policy** | O que o agente pode e não pode tocar |

---

## 2. Tipos de projeto

| `relation` | `visibility` | Workspace | Uso típico |
|------------|--------------|-----------|------------|
| `etholys_core` | `private` | monorepo Etholys | Features / módulos internos |
| `standalone` | `private` | repo/sandbox externo | Software comercial externo |
| `consumes_etholys_api` | `public_oss` | repo público | UNICEF/OSS: app fina + API Etholys |
| `whitelabel_instance` | `private` | config + branding | Instância comercial Etholys |

### Regra OSS / UNICEF

- Projeto `public_oss` **nunca** lê o monorepo privado.
- Reuso Etholys = API/SDK público ou pacotes OSS aprovados em `allowedReuse`.
- Whitelabel premium continua em projeto `etholys_core` / `whitelabel_instance` separado.

---

## 3. Acesso

| Papel | Quem | Vê |
|-------|------|-----|
| **System admin** | Emails em `ETHOLYS_PLATFORM_ADMIN_EMAILS` | Hub completo + Lab + MUSE + ANVIL (owner) |
| **Convidado Lab** | `LabInvite` aceite | `/lab` + MUSE; ANVIL só com convite ANVIL |
| **Admin de empresa** | `CompanyUser.role=ADMIN` | Só a **sua** empresa — **não** Lab |

`User.role=ADMIN` **não** é system admin. Login normal (`/login`); o system admin vê o atalho **Lab** no Hub.

Owners ANVIL = mesma allowlist (`isSystemAdmin`). Convites de projeto: `LabAnvilProjectMember`.

---

## 4. Modelo de dados

```
LabAnvilProject 1──1 LabAnvilAgent
       │
       ├── LabAnvilDeployTarget[]   # preview configJson.token
       ├── LabAnvilFile[]           # sandbox FS (F2)
       ├── LabAnvilProjectMember[]
       └── LabAnvilSession[] ── LabAnvilMessage[]

LabAnvilMember  (acesso global à ferramenta)

MuseSuggestion.anvilProjectId ──► LabAnvilProject  (handoff MUSE)
```

Campos-chave do projeto: `visibility`, `relation`, `workspaceKind`, `repoUrl`, `repoPath`, `allowedReuse` (JSON), `parentProjectId` (subprojetos Etholys).

---

## 5. Roadmap

| Fase | Entrega | Estado |
|------|---------|--------|
| **F0** | Spec + Prisma + access + CRUD projetos/targets/membros | ✅ |
| **F1** | Chat por agente + system prompt com política + planos/artefactos | ✅ |
| **F2** | Sandbox de ficheiros + preview URL estático | ✅ (MVP) |
| **F3** | Deploy Contabo / custom por webhook | ✅ (MVP webhook) |
| **F4** | Sync GitHub → working copy → branch + PR → webhook Contabo | ✅ MVP (dez/2026) |
| **F5** | Motor agente (tool loop), Test/Verify, Publish gates | ✅ MVP (dez/2026) |
| **F6** | Extração assistida “para OSS” (sugerir API/pacote) | Pendente |

### F2 — APIs

| Rota | Papel |
|------|--------|
| `GET/PUT/DELETE /api/lab/anvil/projects/[id]/files` | Listar / ler / gravar / apagar; `PUT action=apply` (+ `messageId`) |
| `POST /api/lab/anvil/projects/[id]/preview` | Gera token no target `preview`, status `live` |
| `GET /api/lab/anvil/preview/[token]/[[...path]]` | Serve ficheiros do sandbox (público via token) |

### F3 — Deploy

| Rota | Papel |
|------|--------|
| `POST /api/lab/anvil/projects/[id]/deploy` | Body `{ targetId }` — POST webhook com manifest dos ficheiros |

`configJson.webhookUrl` (+ opcional `webhookSecret`) no target `contabo` / `custom` / `staging`.

### F4 — Git + Contabo (browser)

| Rota | Papel |
|------|--------|
| `POST /api/lab/anvil/projects/[id]/git/sync` | Puxa ficheiros do GitHub (`repoPath`, até ~120) para `LabAnvilFile` |
| `POST /api/lab/anvil/projects/[id]/git/pr` | Branch + commit + **Pull Request** |
| `POST /api/lab/anvil/projects/[id]/git/ship` | PR (opcional) + `ANVIL_CONTABO_DEPLOY_WEBHOOK` |

Fluxo Etholys Core: projeto `etholys-core` (`workspaceKind=etholys_monorepo`, `repoPath=apps/web`) — chat/edita → PR → merge no GitHub → Ship ou deploy manual.

Listener exemplo: `scripts/anvil-contabo-deploy-webhook.sh` (git reset `origin/main` + `deploy-forge-web.sh`).

### F5 — Motor de agente (próprio, sem Claude Agent SDK)

| Peça | Caminho |
|------|---------|
| Loop multi-turn | `lib/lab-anvil/agent/run-loop.ts` |
| Tools MVP | `grep_search`, `read_file`, `write_file`, `list_dir`, `run_verify`, `get_workspace_status` |
| LLM | `llmGenerateToolTurn` em `lib/llm-client.ts` (Anthropic Messages + `tool_use` / `tool_result`) |
| **Auto (modelo)** | `lib/lab-anvil/agent/auto-model.ts` — Haiku explora, Sonnet implementa, Opus/refino se verify falha ou loop longo; UI selector no chat (`modelSelection`) |
| Mensagens `tool` | `LabAnvilMessage.role=tool` + `metaJson` (tool calls / result blocks) |
| SSE opcional | `POST /api/lab/anvil/sessions/[id]/messages/stream` |

**Test (verify)** — `POST /api/lab/anvil/projects/[id]/test/verify`

- **Dev** (`ANVIL_ALLOW_LOCAL_VERIFY=1` + monorepo no disco): `npx tsc --noEmit` em `apps/web`.
- **Contabo (prod container)**: por defeito **não** corre build pesado — dispara `.github/workflows/anvil-verify.yml` via `workflow_dispatch` (precisa `ANVIL_GITHUB_TOKEN`).
- Resultado guardado em `LabAnvilAgent.memoryJson.lastVerify`.

**Publish gates** — `GET/POST /api/lab/anvil/projects/[id]/publish` e gate em `git/ship`

- Bloqueia: `.env`, chaves, paths `isBlockedRepoPath`, migrations Prisma **editadas no ANVIL** sem `allowMigrations`.
- Exige verify OK ou `verifyOverride` (owners).
- Ship webhook envia `allowMigrations: false` por defeito; **nunca** `prisma migrate deploy` automático no listener Contabo.
- Snapshot textual (`snapshotNote`) anexado ao webhook para auditoria.

UI: separadores **Test** (verify + log) e **Publicar** (checklist → PR + Ship) em `/lab/anvil/[projectId]`.

### F5b — Workspace cloud (anvil-runner) — estilo Claude Code

Serviço `services/anvil-runner` (Node, sem deps) no compose prod (`etholys-anvil-runner`), **só na rede Docker `anvil`** (partilhada com `web`; sem Postgres, sem portas publicadas). Limites: 1.5 CPU, 2.5 GB RAM, 512 pids, `no-new-privileges`, uid `runner`.

| Peça | Detalhe |
|------|---------|
| Workspace | 1 por **sessão**: `git worktree` de um clone base em `/data` (volume `anvil_runner_data`), branch `anvil/<sessionId>` |
| Token GitHub | Só no processo do runner (ficheiro lido e apagado no arranque); git fetch/push via `GIT_ASKPASS` só para github.com; hooks/fsmonitor desligados; config local perigosa bloqueia push |
| Comandos | `bash -c` com env limpo (sem segredos), cwd confinado, timeout (default 120 s, máx 900 s), output cortado |
| Bloqueios | `.env*` (excepto `*.example`), chaves, `.git/`, `node_modules/` |
| Deps | `node_modules` partilhado em `/data/cache/deps/<hash package-lock>` (npm ci 1×, symlink por workspace) |
| Verify | `tsc --noEmit` em `apps/web`; **OK = 0 erros nos ficheiros alterados** (erros antigos fora do diff são reportados, não bloqueiam). Guarda `tree` git → publish exige verify do mesmo conteúdo |

API (Bearer `ANVIL_RUNNER_SECRET`): `POST /v1/workspaces/ensure`, `POST /v1/workspaces/:id/{status|read|write|edit|delete|list|glob|grep|exec|diff|verify|commit|sync-base|push|deps|remove}`, `GET /health`.

Tools do agente (modo runner): `read_file`, `edit_file` (str_replace exacto), `write_file`, `delete_file`, `list_dir`, `glob`, `grep` (ripgrep), `run_command`, `git_diff`, `run_verify`, `get_workspace_status` — até 36 passos por mensagem, prompt caching Anthropic, compactação de outputs antigos. Projetos `sandbox` mantêm `LabAnvilFile`.

Publish (owners, separador **Publicar** com sessão aberta): commit → merge `origin/main` na branch (conflito ⇒ `merge --abort`, nada perdido) → push `anvil/<sessão>` (nunca force, nunca main) → PR → **Merge + Deploy prod** = squash merge via API + webhook Ship. Bloqueia `schema.prisma`/migrations sem `allowMigrations` (o contentor web corre `migrate deploy` ao arrancar).

UI: chat via SSE (passos das tools ao vivo), separador **Workspace** (branch, ficheiros alterados, diff, terminal para owners).

APIs web: `GET/POST /api/lab/anvil/sessions/[id]/workspace` (status / `diff` / `exec`), `POST …/test/verify` e `GET/POST …/publish` aceitam `sessionId`.

Testes: `cd apps/web && npm run test:anvil` · runner: `cd services/anvil-runner && npm test`.

Extras F5b (dez/2026):

- **Verify = tsc + testes relevantes** — além do `tsc`, o runner corre `tsx --test` nos testes ligados ao diff (`tests/<área>/` para alterações em `lib/<área>/` ou `app/api/<área>/`; `app/api/lab/anvil` → `tests/lab-anvil`; ficheiros de teste alterados correm directamente). OK exige ambos.
- **Publicar corre o verify** automaticamente quando não há verify OK do tree actual (sem override).
- **Parar** — botão no chat (`POST /api/lab/anvil/sessions/[id]/stop`): aborta o pedido LLM em curso e pára o loop após a tool actual; o trabalho fica no workspace.
- **Limpeza** — worktrees sem actividade há > `ANVIL_WS_IDLE_DAYS` (7) são removidos a cada 6 h (branch e commits ficam no clone base; `ensure` recria). Manual: `POST /v1/maintenance/cleanup { maxIdleDays, dryRun }`.

### F5c — Live preview por sessão

Ver as alterações **antes** de publicar: build de produção (F5e; ou `next dev` em modo rápido) do workspace da sessão contra um **Postgres de staging descartável**.

| Peça | Detalhe |
|------|---------|
| Contentor | `etholys-anvil-preview` (mesma imagem do runner, `preview.mjs`), perfil compose `anvil-preview`. 3 GB / 1.5 CPU / `cpu_shares 256` (abaixo de web, Postgres e CHORUS) |
| Staging DB | `etholys-anvil-preview-db` (postgres:16, 512 MB, `fsync=off`). Schema via `prisma db push` do schema **da sessão**; seed: 1 login admin + empresa demo. **Nunca** dados de produção |
| Redes | `anvil_preview` (web + caddy + preview) e `anvil_preview_db` (preview + db), ambas `internal: true` — sem internet, sem rota para o Postgres de prod |
| Uma de cada vez | Arrancar numa sessão pára a anterior. Pára sozinho após 20 min sem pedidos HTTP ou se a RAM livre do host < 900 MB; recusa arrancar com < ~2.1 GB livres |
| Acesso | `https://<ANVIL_PREVIEW_DOMAIN>` (por defeito `preview.84-247-187-155.sslip.io`, domínio separado de etholys.com de propósito). O web emite um handshake HMAC de 2 min (`/__anvil_gate?t=`) só a quem tem acesso ao projeto; o contentor troca-o por cookie `__anvil_pv` (8 h, preso à sessão). Sem cookie → 401 |
| Agente | Tools `start_preview`, `preview_status`, `preview_fetch` (GET interno a uma rota → status, snippet, erros de compilação) — só com `ANVIL_PREVIEW_ENABLED=1` |
| UI | Separador **Preview**: iniciar/reiniciar/parar, login demo, iframe + "Abrir em separador", erros e log |
| API web | `GET/POST /api/lab/anvil/sessions/[id]/preview` (`action: start | restart | stop`) |

Ops (Contabo):

```bash
# infra/anvil-preview.env (não versionado): ANVIL_PREVIEW_SECRET=<openssl rand -hex 32>
#   ANVIL_PREVIEW_PUBLIC_ORIGIN=https://preview.84-247-187-155.sslip.io
#   ANVIL_PREVIEW_FRAME_ANCESTORS=https://app.etholys.com
cd /opt/etholys/infra
docker compose -f docker-compose.prod.yml --profile anvil-preview up -d --build anvil-preview anvil-preview-db
docker network connect infra_anvil_preview etholys-caddy-prod   # sem recriar o Caddy
docker cp Caddyfile etholys-caddy-prod:/config/Caddyfile.next && docker exec etholys-caddy-prod caddy reload --config /config/Caddyfile.next --adapter caddyfile
# web (.env): ANVIL_PREVIEW_ENABLED=1, ANVIL_PREVIEW_URL=http://anvil-preview:8792, ANVIL_PREVIEW_SECRET=<igual>, ANVIL_PREVIEW_PUBLIC_ORIGIN=<igual>
```

Desligar: `ANVIL_PREVIEW_ENABLED=0` no web + `docker stop etholys-anvil-preview etholys-anvil-preview-db`.

Login no iframe: o preview é cross-site (embutido em app.etholys.com), por isso cookies de terceiros podem estar bloqueados. O proxy reescreve `Set-Cookie` da app para `Secure; SameSite=None; Partitioned` (CHIPS), reescreve redirects `localhost:3101` para a origem pública, e o `/__anvil_gate` já entrega o cookie de sessão NextAuth do utilizador demo (JWT assinado com o `NEXTAUTH_SECRET` do preview) → o iframe abre logado. `preview_fetch` também pede logado por defeito (`anonymous: true` para testar como visitante). Ruído offline (Google Fonts, Browserslist, stack frames) é filtrado dos erros. A UI repete automaticamente o arranque enquanto as dependências instalam (202 `depsPending`).

### F5d — Paridade Claude Code / Cursor (v0.6)

| Funcionalidade | Detalhe |
|------|---------|
| Streaming | `llmStreamToolTurn` (`lib/llm-client.ts` + `lib/llm-anthropic-stream.ts`): Messages API `stream: true`; eventos SSE `text_delta` (token a token) e `assistant_text` (final da iteração). Fallback de modelo só se nada foi emitido |
| Stop imediato | `POST /sessions/[id]/stop` aborta o fetch ao LLM **e** chama `cancel` no runner (mata o processo do `run_command`/verify em curso). Texto parcial fica guardado. GET da sessão expõe `running` → banner "turno interrompido" se o web reiniciou a meio |
| Respostas longas | Verify, publish, exec e preview start usam `longJsonResponse` (SSE com ping a cada 10 s + evento `result`) quando o cliente pede `Accept: text/event-stream` (`postLongJson`) — evita o 524 do Cloudflare (~100 s sem bytes) |
| Terminal interativo | Só owners. Separador Workspace → xterm.js. Runner: PTY persistente por workspace (`script` + `bash --login -i`, utilizador `runner`, cwd do workspace), máx. 3 abertos, buffer 256 KB (replay ao religar), input ≤ 64 KB por pedido, fecha após 20 min sem cliente ou 4 h. API: `POST /sessions/[id]/terminal` (`open | input | resize | close`) + `GET ?termId=` (SSE) |
| Plano (todos) | Tool `todo_write` → painel "Plano" acima do input; persistido no metaJson da mensagem de tool |
| Checkpoint / undo | Antes de cada turno o runner grava `git commit-tree` do estado (`refs/anvil/checkpoints/<ws>/…`, mantém 60). Botão ↶ na mensagem do utilizador → `restore` (cria antes um checkpoint "before restore"; 409 se houver turno a correr) |
| @menções | `@caminho/ficheiro` no input: autocomplete (`workspace` action `files`), até 4 ficheiros anexados ao pedido ao modelo (≤ 400 linhas cada; não vai para o histórico) |
| Âmbito por papel | Não-owners não recebem `run_command` (nem publish); prompt avisa o modelo |
| Verify | Coalescido por workspace; `tsc` corre sem lock (status/preview não bloqueiam); se a árvore mudar durante o verify, resultado `ok: false` |

### F5e — Preview build de produção, mutex de RAM, verify incremental (v0.7)

| Peça | Detalhe |
|------|---------|
| Modos do preview | **`build` (defeito)**: `rsync` do `apps/web` da sessão para um dir **estável** `/data/preview-build/web` → `next build` (`SKIP_TYPECHECK=1`, `--no-lint`, `outputFileTracing: false`, `cpus: 1`, `webpackBuildWorker`, heap `ANVIL_PREVIEW_BUILD_HEAP_MB`=2048, `nice 15`) → `next start` (heap 1024). Caminho fixo ⇒ `.next/cache` (webpack) reaproveitado entre sessões: build incremental. Sem alterações desde o último build OK ⇒ só `next start`. **`dev`** (“Rápido”): `next dev` como antes — páginas públicas; `/hub` não cabe na RAM |
| Fontes offline | O preview não tem internet: `next/font/google` usa `NEXT_FONT_GOOGLE_MOCKED_RESPONSES=/app/preview-fonts.cjs`; CSS+woff2 reais em `/data/preview-fonts` (host: `bash scripts/anvil-preview-fonts.sh`, lê `missing.txt`); sem cache ⇒ fallback `@font-face` (fonte de fallback) |
| Mutex “heavy” | `lib/heavy-lock.mjs`: dir atómico `/data/locks/heavy` (heartbeat 10 s, stale 90 s) partilhado por runner e preview — `next build` do preview e `tsc` do verify **nunca** em paralelo. `deploy-forge-web.sh` escreve `/data/locks/prod-web-build` (volume `infra_anvil_runner_data`) durante o build de produção: ANVIL espera; um `next build` do preview em curso é morto e retomado depois |
| Sessão em `next start` | O proxy e o `preview_fetch` enviam `Host: 127.0.0.1:3101` (+ `x-forwarded-host` público): em `next start` o `req.nextUrl` usa o `Host`, e o host público não resolve na rede do preview (self-fetches `/api/internal/*-scope` do middleware). O JWT do preview leva as mesmas claims de scope que o callback `jwt` dá a um admin de empresa — sem elas o middleware recorre a si próprio (OOM) |
| Guarda de RAM | Container `anvil-preview` 3584 MB (pico medido do build ~2,95 GB; `next start` ~150 MB RSS). Build só arranca com `MemAvailable ≥ pico (ANVIL_PREVIEW_BUILD_PEAK_MB=3000) + piso (ANVIL_PREVIEW_BUILD_FLOOR_MB=1500)` (espera até 10 min, depois erro claro); morto se a RAM livre do host cair abaixo do piso (2 amostras). Pico/mín. livre/RAM em execução medidos e mostrados (`metrics`, `/data/preview-build/stats.json`) |
| UI | Separador Preview: selector “App completa (build)” / “Rápido (dev)”, barra de progresso por passo (compile → page data → páginas estáticas x/y → finalize), decorrido + ETA (duração do último build cold/incremental), motivo de espera, últimas linhas do log, métricas do último build |
| Verify incremental | tsbuildinfo **dentro** do workspace (`<depsDir>/.anvil-verify.tsbuildinfo.anvil`, excluído do git) ⇒ caminhos relativos iguais em todos os workspaces; workspace novo copia `cache/tsbuild/warm-<lock>-<dir>.tsbuildinfo` (actualizado após cada verify) e só rechecka o que difere. Workspace novo com deps prontas ⇒ prewarm em background (`tsc` sem testes; um verify real espera por ele e corre fresco) |
| Deps | `package-lock` novo ⇒ cópia (`cp -a`, não hardlinks) do install pronto mais recente + `npm install --prefer-offline` (fallback `npm ci`); mantém os 3 installs mais recentes + os usados por workspaces |
| Publish | Re-verify mantém-se quando o tree mudou (merge de `main` pode partir tipos fora dos ficheiros da sessão), mas agora é incremental. O painel consulta o GitHub (`open` / `closed` / `merged`) ao abrir e no refresh; Merge + Deploy só com PR aberta |
| URL | `?session=<id>` selecciona a sessão; login respeita `callbackUrl` relativo same-origin |
| Middleware | `/api/internal/*` isento das verificações de scope (as rotas autenticam-se); fetches internos com timeout 5 s e fallback se o JWT não tiver claims |
| Cache preview | `.next/cache` persistido por repo em `/data/cache/next/`; seed a partir do cache de produção (`main`) após deploy web; skip `next build` se só documentação mudou |
| Prewarm | Status do workspace expõe `prewarm`; a UI mostra «preparando cache…» com progresso em vez de um verify aparentemente bloqueado |

### Ponte MUSE

`POST /api/muse` com `action: implement` → `implementMuseSuggestionToAnvil` (brief no agente + sessão). Ver [lab-muse.md](./lab-muse.md).

---

## 6. Onde está no código

```
apps/web/
  app/lab/anvil/           # UI
  app/api/lab/anvil/       # APIs
  lib/lab-anvil/           # access, policy, agent/, safety/, sandbox-fs, github, git-sync, preview, deploy
  lib/muse/implement-to-anvil.ts
  prisma/schema.prisma     # LabAnvil*
  prisma/migrations/manual_lab_anvil.sql
  prisma/migrations/manual_lab_anvil_f2.sql
  prisma/migrations/manual_muse_anvil_handoff.sql
```

---

## 7. Env

```
ETHOLYS_PLATFORM_ADMIN_EMAILS=tiago@etholys.com,etholys@gmail.com
ANVIL_GITHUB_TOKEN=ghp_...   # ou gho_ com push no repo
ANVIL_DEFAULT_REPO_URL=https://github.com/etholys/etholys
ANVIL_CONTABO_DEPLOY_WEBHOOK=http://172.18.0.1:8791/   # gateway da rede Docker → host
ANVIL_CONTABO_DEPLOY_SECRET=...
# Verify local (dev): ANVIL_ALLOW_LOCAL_VERIFY=1, opcional ANVIL_MONOREPO_ROOT=/caminho/repo
# Workspace cloud (web):
ANVIL_RUNNER_URL=http://anvil-runner:8790
ANVIL_RUNNER_SECRET=...      # = o do runner (openssl rand -hex 32)
```

`infra/anvil-runner.env` (no servidor, não versionado): `ANVIL_RUNNER_SECRET`, `ANVIL_GITHUB_TOKEN`. Tem de existir antes de qualquer `docker compose` com `docker-compose.prod.yml`.

Subir/actualizar só o runner: `cd /opt/etholys/infra && docker compose -f docker-compose.prod.yml up -d --build anvil-runner`.

(owners Lab+ANVIL = allowlist system admin; F4 precisa do token GitHub e webhook Contabo)

### Contabo (ops)

- Serviço: `anvil-contabo-deploy.service` → `scripts/anvil-contabo-deploy-webhook.py` em `0.0.0.0:8791`
- UFW: só `172.16.0.0/12` → `:8791` (não expor à internet)
- Fluxo UI: Sync → chat/edita → **Abrir PR** → merge → **Ship** (dispara `deploy-forge-web.sh`)
