# ETHOLYS Lab — Athena (assistente de trabalho)

**Versão:** 0.1  
**Data:** 2026-12-17  
**Status:** conversa, projetos, pesquisa web, seletor de modelo  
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

Catálogo fechado em `apps/web/lib/lab-athena/models.ts`. O predefinido é `claude-sonnet-5-5` com esforço `medium` (no ecrã: Sonnet 5.5 · Médio).

A conta Claude e a conta Gemini são as mesmas chaves do resto da app (`ANTHROPIC_API_KEY` / `LLM_API_KEY` e `GEMINI_API_KEY`). Um modelo fora da conta devolve erro no chat; não há troca silenciosa por outro modelo.

## Dados

`LabAthenaProject`, `LabAthenaChat`, `LabAthenaMessage`. Migração `20261217180000_lab_athena`. O contentor web aplica `prisma migrate deploy` ao arrancar.

## Fora disto

Superfícies que só existem no produto Claude (Code, plugins, explorar, biblioteca, partilha pública) não foram copiadas vazias.
