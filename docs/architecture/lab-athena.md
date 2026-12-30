# ETHOLYS Lab — Athena (assistente de trabalho)

**Versão:** 0.3  
**Data:** 2026-12-30  
**Status:** conversa, projetos, pesquisa web, seletor de modelo, modo Auto, anexos, limite mensal  
**Público:** system admin e convidados do Lab  

**Entrada:** [AGENTS.md](../../AGENTS.md) → este ficheiro.

Athena é o assistente geral **interno**. Vive em `/lab/athena`, atrás do mesmo gate do Lab (`hasLabAccess`: system admin ou `LabInvite` aceite). Não é produto de cliente e não substitui os agentes de um trabalho só (Advisor, NEXUS, Studio, SIEP, FundHub).

Cada pessoa vê só as suas conversas e os seus projetos.

## O que faz

- Conversa com histórico, título editável e pesquisa na lista.
- Projetos com instruções que entram no prompt de todas as conversas desse projeto.
- Pesquisa web quando o botão do globo está ligado (Claude: `web_search`; Gemini: Google Search).
- Seletor de modelo e de esforço. O esforço é `output_config.effort` na API Claude (`low` … `max`) e `thinkingLevel` / `thinkingBudget` no Gemini.

## Modelos

Catálogo fechado em `apps/web/lib/lab-athena/models.ts`. O seletor abre em **Auto**. Quem fixar um modelo à mão fica com ele (o fallback de catálogo continua `claude-sonnet-5-5` · `medium`).

A conta Claude e a conta Gemini são as mesmas chaves do resto da app (`ANTHROPIC_API_KEY` / `LLM_API_KEY` e `GEMINI_API_KEY`). Com modelo fixado, um modelo fora da conta devolve erro no chat; não há troca silenciosa por outro modelo.

### Modo Auto

`LabAthenaChat.modelId = 'auto'`. Em cada mensagem, `apps/web/lib/lab-athena/auto-route.ts` classifica o pedido por regras (sem chamada extra a um LLM, custo zero e sem latência) e escolhe o modelo mais barato que aguenta a tarefa:

| Perfil | 1.ª escolha | Alternativas |
|--------|-------------|--------------|
| Pedido curto (saudação, tradução, correção, resumo curto) | Haiku 5.5 · Baixo | Gemini 3.8 Flash, Gemini 4 Carbon |
| Informação atual (com pesquisa web) | Gemini 3.8 Flash · Médio | Haiku 5.5 |
| Geral | Sonnet 5.5 · Médio | Gemini 4 Hydrogen |
| Redação / Código simples | Sonnet 5.5 · Alto | Gemini 4 Neon |
| Texto longo colado (> 15 mil caracteres) | Gemini 4 Hydrogen · Alto | Sonnet 5.5 |
| Análise, depuração de código | Opus 5.5 · Alto | Gemini 4 Neon, Sonnet 5.5 |
| Raciocínio pesado (pedido explícito ou código + análise longos) | Fable 5.2 · Alto | Opus 5.5 · Extra, Gemini 4 Neon |

Uma continuação curta sem sinais próprios fica no modelo da resposta anterior (exceto Fable, que desce para o perfil de análise). Só entram modelos com chave na conta. Se o modelo escolhido falhar **antes** de escrever, passa para a alternativa seguinte; depois de começar a responder não troca.

Cada resposta guarda `LabAthenaMessage.modelId` / `effort` e o ecrã mostra por baixo «Auto · Análise · Opus 5.5 · Alto · 12 mil tokens · ≈ US$ 0.041».

### Custo e contexto

- **Tokens e custo por resposta:** `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `webSearches`, `costUsd` em `LabAthenaMessage`, lidos do `usage` do stream (Claude: `message_start` + `message_delta`; Gemini: `usageMetadata`, com raciocínio contado como saída). O custo é estimado com `LLM_PRICE_TABLE` em `apps/web/lib/llm-usage.ts`; os preços das gerações 5.x e Gemini 4 são estimativas até se confirmar na faturação. Os tokens são os reais.
- **Cache de prompt (Claude):** `cache_control: ephemeral` no system e na última mensagem. No turno seguinte o histórico entra como leitura de cache (~10% do preço). Abaixo do mínimo da API (≈1–2 mil tokens) não há cache nem custo extra. O Gemini usa a cache implícita dele.
- **Painel «Uso»** (barra lateral da Athena, `GET /api/lab/athena/usage?days=7|30|90&scope=me|all`): custo, respostas, tokens, % de entrada vinda da cache, quebras por dia, por modelo e — só system admin com «Todos» — por pessoa. Mostra a **poupança face ao Sonnet 5.5 fixo** (mesmo perfil de tokens preçado em `claude-sonnet-5-5`) e a % de respostas escolhidas pelo Auto. Agregação em `apps/web/lib/lab-athena/usage-report.ts`. Respostas anteriores a 23/12/2026 não têm custo e não entram.
- **👍/👎 e «Tentar com modelo mais forte»:** cada resposta tem 👍/👎 (`PATCH /api/lab/athena/messages/[id]`, `rating` 1/-1). Depois de um 👎 na última resposta aparece o botão que a refaz um degrau acima (`escalateAthenaPick`: rápido → Sonnet/Hydrogen → Opus/Neon → Fable; nada acima do Fable 5.2). A resposta antiga fica `replaced = true` só quando a nova está gravada — sai do ecrã e do histórico enviado ao modelo, mas continua a contar no custo. A nova fica com `autoReason = 'retry'`.
- **Perfil do Auto por resposta:** `LabAthenaMessage.autoReason` (null = modelo fixado). O painel usa-o para a % de Auto e para a secção «Por perfil do Auto» (respostas, custo, 👍/👎, refeitas) — onde se vê que perfis erram e as regras de `auto-route.ts` a afinar.
- **Limites do histórico** (`TURN_LIMITS` em `prompt.ts`): a mensagem atual vai inteira até 100 mil caracteres; as anteriores são cortadas a 40 mil (Claude) ou 100 mil (Gemini), com teto total de 300 mil / 800 mil caracteres — acima disso caem as trocas mais antigas.

### Anexos

Clipe no composer, colar (Ctrl+V) ou arrastar: PDF, imagem (png, jpg, webp, gif), Word, Excel, CSV, TXT, MD, JSON. Até 5 por mensagem, 10 MB por ficheiro (5 MB por imagem). Pode enviar-se só o anexo, sem texto.

- **Fluxo:** `POST /api/lab/athena/attachments` (multipart `file`) guarda o ficheiro solto em `LabAthenaAttachment` (bytes na BD, porque o disco do contentor não sobrevive ao deploy). O envio passa `attachmentIds`; o servidor liga-os à mensagem. Soltos com mais de um dia são apagados no upload seguinte. `GET /api/lab/athena/attachments/[id]` serve o ficheiro ao dono; `DELETE` só antes de enviar.
- **Regra de custo:** o que tem texto vai como texto — PDF com camada de texto, Word, Excel e CSV extraídos com `lib/siep/extract-file-text` / `pdf-parse`, até 200 mil caracteres. Só imagens e **PDFs digitalizados** (menos de ~100 caracteres por página) vão em binário (bloco `document`/`image` no Claude, `inlineData` no Gemini); o ecrã marca-os como «scan». Digitalizados acima de 100 páginas são recusados.
- **Histórico:** os anexos voltam em cada turno (com cache de prompt no Claude). Acima do orçamento por pedido (`ATTACHMENT_BUDGETS`: Claude 300 mil caracteres / 24 MB binário; Gemini 1 milhão / 14 MB) os mais antigos viram uma nota «anexo omitido».
- **Auto:** o tamanho dos anexos conta para o perfil (um edital de 40 mil caracteres vai para contexto longo); uma página digitalizada pesa ~2 mil caracteres. As regras de texto só leem o que a pessoa escreveu.

Código: `apps/web/lib/lab-athena/attachments.ts` (puro) e `attachments-store.ts` (servidor).

### Limite mensal

Sem limite definido, ninguém é travado. O system admin define um limite geral em US$ no painel «Uso» e, por pessoa, um limite próprio, «Segue o geral» ou «Sem teto». O gasto é a soma de `costUsd` das respostas do mês civil em UTC, incluindo as refeitas.

- **Abaixo de 80%:** comportamento normal.
- **A partir de 80%:** o Auto deixa de escolher Opus e Fable e desce esforço Extra/Máximo para Alto. Um modelo Opus ou Fable fixado à mão é recusado, com pedido para escolher Auto ou um modelo mais barato. «Tentar com modelo mais forte» fica escondido.
- **No limite:** o pedido é recusado antes de gravar a mensagem. Volta no dia 1, ou quando o limite sobe.
- O ecrã avisa por baixo da conversa quando a pessoa está perto ou no teto. `GET/PATCH /api/lab/athena/budget`.

Código: `apps/web/lib/lab-athena/budget.ts` (puro) e `budget-store.ts` (servidor).

## Dados

`LabAthenaProject`, `LabAthenaChat`, `LabAthenaMessage`, `LabAthenaAttachment`, `LabAthenaBudget`, `LabAthenaUserBudget`. Migrações `20261217180000_lab_athena`, `20261222160000_lab_athena_auto`, `20261223130000_lab_athena_usage`, `20261223170000_lab_athena_feedback`, `20261223230000_lab_athena_attachments` e `20261230120000_lab_athena_budget`. O contentor web aplica `prisma migrate deploy` ao arrancar.

## Fora disto

Superfícies que só existem no produto Claude (Code, plugins, explorar, biblioteca, partilha pública) não foram copiadas vazias.
