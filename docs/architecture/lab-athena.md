# ETHOLYS Lab — Athena (assistente de trabalho)

**Versão:** 0.2  
**Data:** 2026-12-22  
**Status:** conversa, projetos, pesquisa web, seletor de modelo, modo Auto  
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

Cada resposta guarda `LabAthenaMessage.modelId` / `effort` e o ecrã mostra por baixo «Auto · Análise · Opus 5.5 · Alto».

## Dados

`LabAthenaProject`, `LabAthenaChat`, `LabAthenaMessage`. Migrações `20261217180000_lab_athena` e `20261222160000_lab_athena_auto`. O contentor web aplica `prisma migrate deploy` ao arrancar.

## Fora disto

Superfícies que só existem no produto Claude (Code, plugins, explorar, biblioteca, partilha pública) não foram copiadas vazias.
