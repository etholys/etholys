# Documentação Etholys

Índice central da documentação do repositório. Agentes de IA devem começar por **[../AGENTS.md](../AGENTS.md)**.

## Arquitetura de produtos

| Documento | Descrição |
|-----------|-----------|
| [../ETHOLYS_Arquitectura_v2.md](../ETHOLYS_Arquitectura_v2.md) | Visão do ecossistema (6 sistemas + Core) |
| [../ETHOLYS_Arquitectura_Productos.md](../ETHOLYS_Arquitectura_Productos.md) | Versão anterior / complementar |
| [architecture/README.md](./architecture/README.md) | Índice de arquitetura por sistema |
| **[architecture/etholys-tools.md](./architecture/etholys-tools.md)** | **Etholys Tools — faixa de ferramentas (Advisor, Studio, Meet, CARTA, Work)** |
| **[architecture/etholys-work.md](./architecture/etholys-work.md)** | **Etholys Work — motor de tarefas (um Task, vários espelhos)** |
| **[architecture/forge-ead.md](./architecture/forge-ead.md)** | **FORGE — EAD unificado, jogos com IA, gamificação (fonte de verdade)** |
| **[architecture/etholys-meet.md](./architecture/etholys-meet.md)** | **Meet — reuniões transversais (motor + espelhos FORGE/SIEP/NEXUS)** |
| **[architecture/lab-muse.md](./architecture/lab-muse.md)** | **Lab MUSE — inteligência de inovação interna (pipeline → ANVIL)** |
| **[architecture/lab-anvil.md](./architecture/lab-anvil.md)** | **Lab ANVIL — agente de engenharia interno (Cursor/Abacus Lab)** |
| **[architecture/lab-athena.md](./architecture/lab-athena.md)** | **Lab Athena — assistente de trabalho interno (convite)** |
| **[architecture/etholys-billing.md](./architecture/etholys-billing.md)** | **Billing — licenças, faturas Etholys, Stripe Checkout/Invoicing** |
| **[architecture/etholys-fundhub.md](./architecture/etholys-fundhub.md)** | **FundHub — captação: evidência oficial, pipeline, proposta** |
| **[architecture/etholys-aurora-polaris-radar.md](./architecture/etholys-aurora-polaris-radar.md)** | **AURORA / POLARIS / RADAR — incubadora, mapa, digitalização produtiva** |
| **[architecture/etholys-radar.md](./architecture/etholys-radar.md)** | **RADAR — arquitetura, roadmap e módulo agricultura** |
| **[MEET-JITSI-CONTABO.md](./MEET-JITSI-CONTABO.md)** | **Subir Jitsi no Contabo (`meet.etholys.com`)** |
| **[MEET-VPS-JIBRI.md](./MEET-VPS-JIBRI.md)** | **VPS dedicado + Jibri → R2 / webhook** |

## Design

| Documento | Descrição |
|-----------|-----------|
| [design/ux-audit.md](./design/ux-audit.md) | Auditoria de UX/UI do ecossistema (análise por blocos) |

## Marca e comunicação

| Documento | Descrição |
|-----------|-----------|
| **[marca/apresentacao-publica.md](./marca/apresentacao-publica.md)** | **Kit externo: quem somos, copy ES/PT, pitch, o que não afirmar** (sites, anúncios, financiadores) |

## Operações

| Documento | Descrição |
|-----------|-----------|
| [backend-release-hygiene.md](./backend-release-hygiene.md) | Releases seguros do `backend/` |
| [DEPLOY-CONTABO-CLOUDFLARE.md](./DEPLOY-CONTABO-CLOUDFLARE.md) | Deploy app no Contabo |
| **[MEET-JITSI-CONTABO.md](./MEET-JITSI-CONTABO.md)** | **Jitsi / Etholys Meet no Contabo (`meet.etholys.com`)** |
| **[MEET-VPS-JIBRI.md](./MEET-VPS-JIBRI.md)** | **VPS 2 + Jibri → R2** |
| [FORGE-JITSI-DNS.md](./FORGE-JITSI-DNS.md) | Referência DNS Jitsi (legado Hetzner) |

## Código relacionado

- App web: `apps/web/`
- Backend Python (API separada): `backend/`
