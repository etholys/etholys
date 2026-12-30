'use client';

import { useApp } from '@/app/providers';
import { AthenaMarkdown } from '@/components/lab/AthenaMarkdown';
import { AUTO_REASON_LABELS, escalateAthenaPick, type AutoReason } from '@/lib/lab-athena/auto-route';
import {
  ASSISTANT_MODELS,
  AUTO_MODEL_ID,
  EFFORT_LABELS,
  clampEffort,
  findAssistantModel,
  isAutoModel,
  type AssistantModel,
  type EffortId,
} from '@/lib/lab-athena/models';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  BarChart3,
  FileText,
  FolderClosed,
  Globe,
  Loader2,
  Paperclip,
  Plus,
  Search,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import { AthenaUsage } from '@/components/lab/AthenaUsage';
import { ATHENA_MAX_FILES, ATTACHMENT_ACCEPT } from '@/lib/lab-athena/attachments';

type Locale = 'pt' | 'es' | 'en';

type ChatSummary = {
  id: string;
  title: string;
  modelId: string;
  effort: string;
  webSearch: boolean;
  projectId: string | null;
  updatedAt: string;
};

type Project = {
  id: string;
  name: string;
  instructions: string;
  updatedAt: string;
};

type Msg = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  searchQueries: string[];
  modelId?: string | null;
  effort?: string | null;
  reason?: AutoReason | null;
  usage?: Usage | null;
  rating?: number | null;
  attachments?: AttachmentMeta[];
};

type AttachmentMeta = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: string;
  pages: number | null;
  native: boolean;
};

type ComposerFile = {
  key: string;
  name: string;
  status: 'uploading' | 'ready' | 'error';
  meta?: AttachmentMeta;
  error?: string;
};

type Usage = {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  costUsd: number | null;
};

type Budget = {
  spentUsd: number;
  limitUsd: number | null;
  status: 'open' | 'near' | 'over';
};

type StoredMessage = Partial<Usage> & {
  id: string;
  role: string;
  content: string;
  searchQueries: unknown;
  modelId?: string | null;
  effort?: string | null;
  autoReason?: string | null;
  rating?: number | null;
  attachments?: AttachmentMeta[];
};

const COPY: Record<Locale, Record<string, string>> = {
  pt: {
    new: 'Criar',
    search: 'Procurar',
    projects: 'Projetos',
    usage: 'Uso',
    chats: 'Conversas',
    placeholder: 'Escreva uma mensagem…',
    greeting: 'Como posso ajudar?',
    hint: 'Assistente interno. Em Auto, a Athena escolhe o modelo Claude ou Gemini e o esforço para cada pedido. Também podes fixar um modelo.',
    auto: 'Auto',
    autoBlurb: 'Escolhe Claude ou Gemini e o esforço conforme a tarefa',
    autoSub: 'Por tarefa',
    good: 'Útil',
    bad: 'Não ajudou',
    stronger: 'Tentar com modelo mais forte',
    web: 'Pesquisa web',
    searched: 'Pesquisou na web',
    searching: 'A pesquisar na web…',
    effort: 'Esforço',
    earlier: 'Anteriores',
    noKey: 'Sem chave nesta conta',
    back: 'Lab',
    disclaimer: 'A Athena pode errar. Confere o que importa.',
    projectHint: 'As instruções acompanham todas as conversas deste projeto.',
    projectName: 'Nome do projeto',
    instructions: 'Instruções',
    createProject: 'Criar projeto',
    talk: 'Conversar neste projeto',
    delete: 'Apagar',
    all: 'Todas as conversas',
    emptySearch: 'Nenhuma conversa com esse texto.',
    confirmDelete: 'Apagar esta conversa?',
    confirmProject: 'Apagar este projeto? As conversas ficam soltas.',
    save: 'Guardar',
    attach: 'Anexar PDF, imagem, Word, Excel ou texto',
    uploading: 'A carregar…',
    remove: 'Tirar',
    scanned: 'PDF digitalizado: vai como imagem e custa mais',
    tooMany: 'No máximo 5 anexos por mensagem.',
    budgetNear: 'Perto do limite deste mês ({spent} de {limit}). O Auto deixa de usar Opus e Fable.',
    budgetOver: 'Limite deste mês atingido ({spent} de {limit}). A Athena volta no dia 1.',
  },
  es: {
    new: 'Crear',
    search: 'Buscar',
    projects: 'Proyectos',
    usage: 'Uso',
    chats: 'Conversaciones',
    placeholder: 'Escribe un mensaje…',
    greeting: '¿En qué puedo ayudar?',
    hint: 'Asistente interno. En Auto, Athena elige el modelo Claude o Gemini y el esfuerzo para cada pedido. También puedes fijar un modelo.',
    auto: 'Auto',
    autoBlurb: 'Elige Claude o Gemini y el esfuerzo según la tarea',
    autoSub: 'Por tarea',
    good: 'Útil',
    bad: 'No ayudó',
    stronger: 'Probar con un modelo más fuerte',
    web: 'Búsqueda web',
    searched: 'Buscó en la web',
    searching: 'Buscando en la web…',
    effort: 'Esfuerzo',
    earlier: 'Anteriores',
    noKey: 'Sin clave en esta cuenta',
    back: 'Lab',
    disclaimer: 'Athena puede equivocarse. Revisa lo que importa.',
    projectHint: 'Las instrucciones valen para todas las conversaciones de este proyecto.',
    projectName: 'Nombre del proyecto',
    instructions: 'Instrucciones',
    createProject: 'Crear proyecto',
    talk: 'Hablar en este proyecto',
    delete: 'Borrar',
    all: 'Todas las conversaciones',
    emptySearch: 'Ninguna conversación con ese texto.',
    confirmDelete: '¿Borrar esta conversación?',
    confirmProject: '¿Borrar este proyecto? Las conversaciones quedan sueltas.',
    save: 'Guardar',
    attach: 'Adjuntar PDF, imagen, Word, Excel o texto',
    uploading: 'Subiendo…',
    remove: 'Quitar',
    scanned: 'PDF escaneado: va como imagen y cuesta más',
    tooMany: 'Máximo 5 adjuntos por mensaje.',
    budgetNear: 'Cerca del límite de este mes ({spent} de {limit}). Auto deja de usar Opus y Fable.',
    budgetOver: 'Límite de este mes alcanzado ({spent} de {limit}). Athena vuelve el día 1.',
  },
  en: {
    new: 'New',
    search: 'Search',
    projects: 'Projects',
    usage: 'Usage',
    chats: 'Chats',
    placeholder: 'Write a message…',
    greeting: 'How can I help?',
    hint: 'Internal assistant. In Auto, Athena picks the Claude or Gemini model and the effort for each request. You can also pin a model.',
    auto: 'Auto',
    autoBlurb: 'Picks Claude or Gemini and the effort to fit the task',
    autoSub: 'Per task',
    good: 'Helpful',
    bad: 'Not helpful',
    stronger: 'Try a stronger model',
    web: 'Web search',
    searched: 'Searched the web',
    searching: 'Searching the web…',
    effort: 'Effort',
    earlier: 'Earlier',
    noKey: 'No key on this account',
    back: 'Lab',
    disclaimer: 'Athena can be wrong. Check what matters.',
    projectHint: 'These instructions apply to every chat in this project.',
    projectName: 'Project name',
    instructions: 'Instructions',
    createProject: 'Create project',
    talk: 'Chat in this project',
    delete: 'Delete',
    all: 'All chats',
    emptySearch: 'No chat matches that text.',
    confirmDelete: 'Delete this chat?',
    confirmProject: 'Delete this project? Its chats stay, unassigned.',
    save: 'Save',
    attach: 'Attach a PDF, image, Word, Excel or text file',
    uploading: 'Uploading…',
    remove: 'Remove',
    scanned: 'Scanned PDF: sent as images, costs more',
    tooMany: 'Up to 5 attachments per message.',
    budgetNear: 'Close to this month’s limit ({spent} of {limit}). Auto stops using Opus and Fable.',
    budgetOver: 'This month’s limit is reached ({spent} of {limit}). Athena returns on the 1st.',
  },
};

function loc(locale: string): Locale {
  return locale === 'es' || locale === 'en' ? locale : 'pt';
}

function asQueries(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

async function readSse(response: Response, onEvent: (event: Record<string, unknown>) => void) {
  if (!response.body) throw new Error('Sem resposta.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (!data) continue;
      onEvent(JSON.parse(data) as Record<string, unknown>);
    }
  }
}

export default function AthenaApp() {
  const { locale: rawLocale } = useApp();
  const locale = loc(rawLocale);
  const t = COPY[locale];
  const { data: session } = useSession() || {};
  const firstName = session?.user?.name?.split(' ')?.[0] || 'Lab';

  const [ready, setReady] = useState(false);
  const [providers, setProviders] = useState({ anthropic: true, gemini: true });
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [view, setView] = useState<'chat' | 'projects' | 'usage'>('chat');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [draft, setDraft] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState('');
  const [modelId, setModelId] = useState(AUTO_MODEL_ID);
  const [effort, setEffort] = useState<EffortId>('medium');
  const [webSearch, setWebSearch] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebar, setSidebar] = useState(false);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [projectName, setProjectName] = useState('');
  const [projectNotes, setProjectNotes] = useState('');
  const [files, setFiles] = useState<ComposerFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const [budget, setBudget] = useState<Budget | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);
  const picker = useRef<HTMLInputElement | null>(null);

  const readyFiles = files.filter((file) => file.status === 'ready' && file.meta);
  const uploading = files.some((file) => file.status === 'uploading');
  const canSend = !streaming && !uploading && budget?.status !== 'over' && (!!draft.trim() || readyFiles.length > 0);

  const auto = isAutoModel(modelId);
  const model = findAssistantModel(modelId) ?? ASSISTANT_MODELS[2];
  const selectedId = auto ? AUTO_MODEL_ID : model.id;
  const effortLabel = EFFORT_LABELS[effort][locale];

  const load = useCallback(async () => {
    const response = await fetch('/api/lab/athena');
    if (!response.ok) return;
    const data = await response.json();
    setProviders(data.providers);
    setChats(data.chats || []);
    setProjects(data.projects || []);
    setBudget(data.budget ?? null);
    setReady(true);
  }, []);

  useEffect(() => {
    void load();
    const savedModel = window.localStorage.getItem('athena-model');
    const savedEffort = window.localStorage.getItem('athena-effort');
    const savedWeb = window.localStorage.getItem('athena-web');
    if (savedModel && (isAutoModel(savedModel) || findAssistantModel(savedModel))) setModelId(savedModel);
    if (savedEffort) setEffort(clampEffort(findAssistantModel(savedModel) ?? model, savedEffort));
    if (savedWeb === '0') setWebSearch(false);
    // O modelo inicial só precisa da leitura do browser uma vez.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages, streaming]);

  useEffect(() => {
    if (!ready || isAutoModel(modelId)) return;
    const current = findAssistantModel(modelId);
    const ok = current && (current.provider === 'anthropic' ? providers.anthropic : providers.gemini);
    if (ok) return;
    if (providers.gemini) remember('gemini-3.8-flash', 'medium', webSearch);
    else if (providers.anthropic) remember('claude-sonnet-4-6', 'high', webSearch);
    // Só corrige o modelo quando a chave do escolhido não existe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, providers, modelId]);

  const visibleChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return chats.filter((chat) => {
      if (projectId && chat.projectId !== projectId) return false;
      if (q && !chat.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [chats, projectId, search]);

  const lastAnswerId = [...messages].reverse().find((message) => message.role === 'assistant')?.id;
  const activeProject = projects.find((project) => project.id === projectId) || null;
  const activeChat = chats.find((chat) => chat.id === activeId) || null;

  function remember(nextModel: string, nextEffort: EffortId, nextWeb: boolean) {
    setModelId(nextModel);
    setEffort(nextEffort);
    setWebSearch(nextWeb);
    window.localStorage.setItem('athena-model', nextModel);
    window.localStorage.setItem('athena-effort', nextEffort);
    window.localStorage.setItem('athena-web', nextWeb ? '1' : '0');
  }

  function stop() {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
  }

  async function openChat(id: string) {
    stop();
    setView('chat');
    setSidebar(false);
    setError('');
    setActiveId(id);
    const response = await fetch(`/api/lab/athena/chats/${id}`);
    if (!response.ok) return;
    const data = await response.json();
    const chat = data.chat as ChatSummary;
    setMessages(
      (data.messages || []).map((message: StoredMessage) => ({
        id: message.id,
        role: message.role === 'assistant' ? 'assistant' : 'user',
        content: message.content,
        searchQueries: asQueries(message.searchQueries),
        attachments: message.attachments ?? [],
        modelId: message.modelId,
        effort: message.effort,
        reason: message.autoReason && message.autoReason in AUTO_REASON_LABELS ? (message.autoReason as AutoReason) : null,
        rating: message.rating ?? null,
        usage:
          typeof message.costUsd === 'number'
            ? {
                inputTokens: message.inputTokens ?? null,
                outputTokens: message.outputTokens ?? null,
                cacheReadTokens: message.cacheReadTokens ?? null,
                cacheWriteTokens: message.cacheWriteTokens ?? null,
                costUsd: message.costUsd,
              }
            : null,
      })),
    );
    if (isAutoModel(chat.modelId)) {
      remember(AUTO_MODEL_ID, effort, chat.webSearch);
    } else {
      const chosen = findAssistantModel(chat.modelId) ?? model;
      remember(chosen.id, clampEffort(chosen, chat.effort), chat.webSearch);
    }
    if (chat.projectId) setProjectId(chat.projectId);
  }

  function newChat() {
    stop();
    setActiveId(null);
    setMessages([]);
    setError('');
    setView('chat');
    setSidebar(false);
    setTitleDraft(null);
    box.current?.focus();
  }

  async function upload(list: FileList | File[]) {
    const incoming = Array.from(list);
    if (!incoming.length) return;
    const room = ATHENA_MAX_FILES - files.length;
    if (room <= 0) {
      setError(t.tooMany);
      return;
    }
    if (incoming.length > room) setError(t.tooMany);
    const batch = incoming.slice(0, room).map((file, index) => ({
      file,
      key: `${Date.now()}-${index}-${file.name}`,
    }));
    setFiles((prev) => [...prev, ...batch.map(({ key, file }) => ({ key, name: file.name, status: 'uploading' as const }))]);
    await Promise.all(
      batch.map(async ({ key, file }) => {
        const form = new FormData();
        form.append('file', file);
        try {
          const response = await fetch('/api/lab/athena/attachments', { method: 'POST', body: form });
          const data = await response.json().catch(() => ({}));
          if (!response.ok || !data.attachment) throw new Error(typeof data.error === 'string' ? data.error : 'O anexo falhou.');
          setFiles((prev) => prev.map((item) => (item.key === key ? { ...item, status: 'ready', meta: data.attachment } : item)));
        } catch (err) {
          const message = err instanceof Error ? err.message : 'O anexo falhou.';
          setFiles((prev) => prev.map((item) => (item.key === key ? { ...item, status: 'error', error: message } : item)));
        }
      }),
    );
  }

  function dropFile(file: ComposerFile) {
    setFiles((prev) => prev.filter((item) => item.key !== file.key));
    if (file.meta) void fetch(`/api/lab/athena/attachments/${file.meta.id}`, { method: 'DELETE' }).catch(() => undefined);
  }

  async function send() {
    const content = draft.trim();
    if (!canSend) return;
    const sending = readyFiles;
    const attachments = sending.map((file) => file.meta as AttachmentMeta);
    setDraft('');
    setFiles((prev) => prev.filter((file) => !sending.includes(file)));
    setError('');
    setView('chat');
    setMenuOpen(false);
    const userMsg: Msg = { id: `local-user-${Date.now()}`, role: 'user', content, searchQueries: [], attachments };
    const pending = `local-assistant-${Date.now()}`;
    setMessages((prev) => [...prev, userMsg, { id: pending, role: 'assistant', content: '', searchQueries: [] }]);
    const linked = await streamTurn(
      activeId ? `/api/lab/athena/chats/${activeId}/messages` : '/api/lab/athena/chats',
      { content, modelId: selectedId, effort, webSearch, projectId, attachmentIds: attachments.map((file) => file.id) },
      pending,
      userMsg.id,
    );
    if (!linked) {
      setMessages((prev) => prev.filter((message) => message.id !== userMsg.id));
      setDraft((current) => current || content);
      setFiles((prev) => [...sending, ...prev]);
    }
  }

  /** Depois de um 👎: refaz a última resposta com o modelo do degrau acima. */
  async function retry(messageId: string) {
    if (!activeId || streaming) return;
    setError('');
    const pending = `local-assistant-${Date.now()}`;
    setMessages((prev) => [...prev, { id: pending, role: 'assistant', content: '', searchQueries: [] }]);
    await streamTurn(`/api/lab/athena/chats/${activeId}/messages`, { retryOf: messageId }, pending, null);
  }

  async function rate(messageId: string, current: number | null | undefined, value: 1 | -1) {
    const next = current === value ? 0 : value;
    setMessages((prev) => prev.map((message) => (message.id === messageId ? { ...message, rating: next || null } : message)));
    await fetch(`/api/lab/athena/messages/${messageId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rating: next }),
    }).catch(() => undefined);
  }

  /** Devolve true quando o servidor já guardou a mensagem (evento meta). */
  async function streamTurn(
    url: string,
    payload: Record<string, unknown>,
    pending: string,
    userMsgId: string | null,
  ): Promise<boolean> {
    setStreaming(true);
    const controller = new AbortController();
    abortRef.current = controller;
    let saved = false;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(typeof data.error === 'string' ? data.error : 'O pedido falhou.');
      }
      await readSse(response, (event) => {
        if (event.type === 'meta' && event.chat && typeof event.chat === 'object') {
          const chat = event.chat as ChatSummary;
          saved = true;
          setActiveId(chat.id);
          setChats((prev) => [chat, ...prev.filter((item) => item.id !== chat.id)]);
          if (userMsgId && typeof event.userMessageId === 'string') {
            setMessages((prev) => prev.map((message) => (message.id === userMsgId ? { ...message, id: event.userMessageId as string } : message)));
          }
        }
        if (event.type === 'route' && typeof event.modelId === 'string') {
          const routed = {
            modelId: event.modelId,
            effort: typeof event.effort === 'string' ? event.effort : null,
            reason: typeof event.reason === 'string' ? (event.reason as AutoReason) : null,
          };
          setMessages((prev) => prev.map((message) => (message.id === pending ? { ...message, ...routed } : message)));
        }
        if (event.type === 'text' && typeof event.text === 'string') {
          const piece = event.text;
          setMessages((prev) => prev.map((message) => (message.id === pending ? { ...message, content: message.content + piece } : message)));
        }
        if (event.type === 'search' && typeof event.query === 'string') {
          const query = event.query;
          setMessages((prev) =>
            prev.map((message) =>
              message.id === pending && !message.searchQueries.includes(query)
                ? { ...message, searchQueries: [...message.searchQueries, query] }
                : message,
            ),
          );
        }
        if (event.type === 'done' && typeof event.messageId === 'string') {
          const messageId = event.messageId;
          const usage = event.usage && typeof event.usage === 'object' ? (event.usage as Usage) : null;
          const replaced = typeof event.replacedMessageId === 'string' ? event.replacedMessageId : null;
          setMessages((prev) =>
            prev
              .filter((message) => message.id !== replaced)
              .map((message) => (message.id === pending ? { ...message, id: messageId, usage } : message)),
          );
        }
        if (event.type === 'error' && typeof event.message === 'string') {
          setError(event.message);
        }
      });
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError(err instanceof Error ? err.message : 'O pedido falhou.');
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      setMessages((prev) => prev.filter((message) => message.id !== pending || message.content || message.searchQueries.length));
    }
    void load();
    return saved;
  }

  async function saveTitle(title: string) {
    setTitleDraft(null);
    if (!activeId) return;
    const next = title.trim();
    if (!next) return;
    const response = await fetch(`/api/lab/athena/chats/${activeId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: next }),
    });
    if (!response.ok) return;
    setChats((prev) => prev.map((chat) => (chat.id === activeId ? { ...chat, title: next } : chat)));
  }

  async function removeChat(id: string) {
    if (!window.confirm(t.confirmDelete)) return;
    await fetch(`/api/lab/athena/chats/${id}`, { method: 'DELETE' });
    setChats((prev) => prev.filter((chat) => chat.id !== id));
    if (activeId === id) newChat();
  }

  async function createProject() {
    const name = projectName.trim();
    if (!name) return;
    const response = await fetch('/api/lab/athena/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, instructions: projectNotes }),
    });
    if (!response.ok) return;
    const data = await response.json();
    setProjects((prev) => [data.project, ...prev]);
    setProjectName('');
    setProjectNotes('');
    setProjectId(data.project.id);
  }

  async function saveProject(project: Project, patch: { name?: string; instructions?: string }) {
    const response = await fetch(`/api/lab/athena/projects/${project.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!response.ok) return;
    const data = await response.json();
    setProjects((prev) => prev.map((item) => (item.id === project.id ? data.project : item)));
  }

  async function removeProject(id: string) {
    if (!window.confirm(t.confirmProject)) return;
    await fetch(`/api/lab/athena/projects/${id}`, { method: 'DELETE' });
    setProjects((prev) => prev.filter((project) => project.id !== id));
    setChats((prev) => prev.map((chat) => (chat.projectId === id ? { ...chat, projectId: null } : chat)));
    if (projectId === id) setProjectId(null);
  }

  function chooseModel(next: AssistantModel | null) {
    const nextId = next ? next.id : AUTO_MODEL_ID;
    const nextEffort = next ? clampEffort(next, effort) : effort;
    remember(nextId, nextEffort, webSearch);
    if (!next) setMenuOpen(false);
    if (activeId && !streaming) {
      void fetch(`/api/lab/athena/chats/${activeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ modelId: nextId, effort: nextEffort }),
      });
    }
  }

  const providerOk = (item: AssistantModel) => (item.provider === 'anthropic' ? providers.anthropic : providers.gemini);

  return (
    <div className="fixed inset-0 z-50 flex bg-[#21201c] text-[#f3f0e8]">
      {sidebar && <button className="absolute inset-0 z-10 bg-black/50 md:hidden" onClick={() => setSidebar(false)} aria-label="Fechar" />}
      <aside className={`${sidebar ? 'translate-x-0' : '-translate-x-full'} absolute z-20 flex h-full w-[272px] flex-col bg-[#1a1916] transition md:static md:translate-x-0`}>
        <div className="flex items-center gap-2 px-3 py-3">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#c96442] text-sm font-semibold text-white">A</div>
          <span className="text-[15px] font-semibold tracking-tight">Athena</span>
        </div>
        <nav className="space-y-0.5 px-2">
          <SideButton icon={<Plus className="h-4 w-4" />} label={t.new} onClick={newChat} />
          <SideButton
            icon={<Search className="h-4 w-4" />}
            label={t.search}
            onClick={() => {
              setSearchOpen((open) => !open);
              setView('chat');
            }}
          />
          <SideButton icon={<FolderClosed className="h-4 w-4" />} label={t.projects} onClick={() => setView('projects')} active={view === 'projects'} />
          <SideButton
            icon={<BarChart3 className="h-4 w-4" />}
            label={t.usage}
            onClick={() => {
              setView('usage');
              setSidebar(false);
            }}
            active={view === 'usage'}
          />
        </nav>
        {searchOpen && (
          <div className="px-3 pt-2">
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t.search}
              className="w-full rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5 text-sm outline-none placeholder:text-[#8d887e]"
            />
          </div>
        )}
        <div className="mt-4 px-3 text-[11px] font-medium uppercase tracking-wide text-[#8d887e]">{t.chats}</div>
        <div className="mt-1 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {visibleChats.length === 0 && search.trim() && <p className="px-2 py-2 text-xs text-[#8d887e]">{t.emptySearch}</p>}
          {visibleChats.map((chat) => (
            <div key={chat.id} className="group flex items-center">
              <button
                onClick={() => void openChat(chat.id)}
                className={`min-w-0 flex-1 truncate rounded-lg px-2 py-1.5 text-left text-[13px] ${
                  chat.id === activeId ? 'bg-white/10 text-white' : 'text-[#d9d4c8] hover:bg-white/5'
                }`}
              >
                {chat.title}
              </button>
              <button
                onClick={() => void removeChat(chat.id)}
                className="mr-1 hidden rounded p-1 text-[#8d887e] hover:text-white group-hover:block"
                aria-label={t.delete}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
        <div className="border-t border-white/10 px-3 py-3">
          <div className="truncate text-sm">{firstName}</div>
          <Link href="/lab" className="text-xs text-[#b7b2a8] hover:text-white">
            {t.back}
          </Link>
        </div>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 items-center gap-2 px-3 md:px-5">
          <button className="rounded-md p-1.5 text-[#d9d4c8] hover:bg-white/5 md:hidden" onClick={() => setSidebar(true)} aria-label="Menu">
            <span className="block h-0.5 w-4 bg-current" />
            <span className="mt-1 block h-0.5 w-4 bg-current" />
            <span className="mt-1 block h-0.5 w-4 bg-current" />
          </button>
          {view === 'chat' && activeChat ? (
            titleDraft !== null ? (
              <input
                autoFocus
                value={titleDraft}
                onChange={(event) => setTitleDraft(event.target.value)}
                onBlur={() => void saveTitle(titleDraft)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void saveTitle(titleDraft);
                }}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none"
              />
            ) : (
              <button className="min-w-0 truncate text-sm text-[#d9d4c8]" onClick={() => setTitleDraft(activeChat.title)}>
                {activeChat.title}
              </button>
            )
          ) : (
            <span className="text-sm text-[#8d887e]">{view === 'projects' ? t.projects : view === 'usage' ? t.usage : 'Athena'}</span>
          )}
        </header>

        {view === 'usage' ? (
          <AthenaUsage locale={locale} />
        ) : view === 'projects' ? (
          <div className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-6">
            <h1 className="text-2xl font-semibold">{t.projects}</h1>
            <p className="mt-1 text-sm text-[#b7b2a8]">{t.projectHint}</p>
            <div className="mt-5 space-y-2 rounded-2xl border border-white/10 bg-[#2a2926] p-4">
              <input
                value={projectName}
                onChange={(event) => setProjectName(event.target.value)}
                placeholder={t.projectName}
                className="w-full bg-transparent text-sm outline-none placeholder:text-[#8d887e]"
              />
              <textarea
                value={projectNotes}
                onChange={(event) => setProjectNotes(event.target.value)}
                placeholder={t.instructions}
                rows={4}
                className="w-full resize-none bg-transparent text-sm outline-none placeholder:text-[#8d887e]"
              />
              <button onClick={() => void createProject()} className="rounded-lg bg-[#c96442] px-3 py-1.5 text-sm text-white">
                {t.createProject}
              </button>
            </div>
            <div className="mt-4 space-y-3">
              {projects.map((project) => (
                <article key={project.id} className="rounded-2xl border border-white/10 p-4">
                  <input
                    defaultValue={project.name}
                    onBlur={(event) => {
                      if (event.target.value.trim() && event.target.value !== project.name) {
                        void saveProject(project, { name: event.target.value });
                      }
                    }}
                    className="w-full bg-transparent font-medium outline-none"
                  />
                  <textarea
                    defaultValue={project.instructions}
                    onBlur={(event) => {
                      if (event.target.value !== project.instructions) void saveProject(project, { instructions: event.target.value });
                    }}
                    rows={3}
                    placeholder={t.instructions}
                    className="mt-2 w-full resize-none bg-transparent text-sm text-[#d9d4c8] outline-none"
                  />
                  <div className="mt-2 flex gap-3 text-sm">
                    <button
                      className="text-[#e7b5a2]"
                      onClick={() => {
                        setProjectId(project.id);
                        newChat();
                      }}
                    >
                      {t.talk}
                    </button>
                    <button className="text-[#8d887e] hover:text-white" onClick={() => void removeProject(project.id)}>
                      {t.delete}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        ) : (
          <div ref={scroller} className="flex-1 overflow-y-auto">
            <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 py-6">
              {messages.length === 0 && (
                <div className="flex flex-1 flex-col items-center justify-center pb-16 text-center">
                  <h1 className="text-3xl font-semibold tracking-tight">{t.greeting}</h1>
                  <p className="mt-3 max-w-md text-sm text-[#b7b2a8]">{t.hint}</p>
                </div>
              )}
              {messages.map((message) => (
                <article key={message.id} className={`mb-6 ${message.role === 'user' ? 'flex justify-end' : ''}`}>
                  {message.role === 'user' ? (
                    <div className="flex max-w-[85%] flex-col items-end gap-2">
                      {!!message.attachments?.length && <SentAttachments items={message.attachments} scanned={t.scanned} />}
                      {message.content && (
                        <div className="whitespace-pre-wrap rounded-2xl bg-[#3a3834] px-4 py-2.5 text-[15.5px] leading-7">
                          {message.content}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="min-w-0">
                      {message.searchQueries.length > 0 && (
                        <details className="mb-2 text-sm text-[#b7b2a8]">
                          <summary className="cursor-pointer list-none">{t.searched}</summary>
                          <ul className="mt-1 space-y-0.5 pl-1 text-[13px]">
                            {message.searchQueries.map((query) => (
                              <li key={query}>{query}</li>
                            ))}
                          </ul>
                        </details>
                      )}
                      {message.content ? (
                        <AthenaMarkdown text={message.content} />
                      ) : streaming ? (
                        <p className="text-sm text-[#b7b2a8]">{message.searchQueries.length ? t.searching : '…'}</p>
                      ) : null}
                      <AnswerCaption message={message} locale={locale} />
                      {!message.id.startsWith('local-') && message.content && (
                        <div className="mt-1 flex items-center gap-1 text-[#8d887e]">
                          <button
                            title={t.good}
                            onClick={() => void rate(message.id, message.rating, 1)}
                            className={`rounded p-1 hover:bg-white/5 ${message.rating === 1 ? 'text-[#9fd3a8]' : 'hover:text-white'}`}
                          >
                            <ThumbsUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            title={t.bad}
                            onClick={() => void rate(message.id, message.rating, -1)}
                            className={`rounded p-1 hover:bg-white/5 ${message.rating === -1 ? 'text-[#e7b5a2]' : 'hover:text-white'}`}
                          >
                            <ThumbsDown className="h-3.5 w-3.5" />
                          </button>
                          {message.rating === -1 &&
                            message.id === lastAnswerId &&
                            !streaming &&
                            budget?.status !== 'near' &&
                            budget?.status !== 'over' &&
                            escalateAthenaPick(message.modelId, providers).length > 0 && (
                              <button
                                onClick={() => void retry(message.id)}
                                className="ml-1 rounded-full border border-white/10 px-2.5 py-0.5 text-[12px] text-[#e7b5a2] hover:bg-white/5"
                              >
                                {t.stronger}
                              </button>
                            )}
                        </div>
                      )}
                    </div>
                  )}
                </article>
              ))}
              {error && <p className="mb-4 text-sm text-[#e7b5a2]">{error}</p>}
            </div>
          </div>
        )}

        {view === 'chat' && (
          <div className="px-3 pb-3 md:px-5">
            {activeProject && (
              <div className="mx-auto mb-2 flex w-full max-w-3xl items-center justify-between text-xs text-[#b7b2a8]">
                <span>{activeProject.name}</span>
                <button onClick={() => setProjectId(null)} className="hover:text-white">
                  {t.all}
                </button>
              </div>
            )}
            {budget && budget.limitUsd != null && budget.status !== 'open' && (
              <p className="mx-auto mb-2 w-full max-w-3xl text-xs text-[#e7b5a2]">
                {(budget.status === 'over' ? t.budgetOver : t.budgetNear)
                  .replace('{spent}', `US$ ${budget.spentUsd.toFixed(2)}`)
                  .replace('{limit}', `US$ ${budget.limitUsd.toFixed(2)}`)}
              </p>
            )}
            <div
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return;
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                if (!event.dataTransfer.files.length) return;
                event.preventDefault();
                setDragging(false);
                void upload(event.dataTransfer.files);
              }}
              className={`relative mx-auto w-full max-w-3xl rounded-[26px] border bg-[#2c2b28] px-3 py-2 shadow-lg ${
                dragging ? 'border-[#c96442]' : 'border-white/10'
              }`}
            >
              {files.length > 0 && (
                <div className="flex flex-wrap gap-2 px-1 pb-1 pt-1.5">
                  {files.map((file) => (
                    <span
                      key={file.key}
                      title={file.error || (file.meta?.native ? t.scanned : file.name)}
                      className={`flex max-w-[240px] items-center gap-1.5 rounded-lg border px-2 py-1 text-[12.5px] ${
                        file.status === 'error' ? 'border-[#e7b5a2]/40 text-[#e7b5a2]' : 'border-white/10 text-[#d9d4c8]'
                      }`}
                    >
                      {file.status === 'uploading' ? (
                        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                      ) : (
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate">{file.status === 'error' ? file.error : file.name}</span>
                      {file.meta?.native && <span className="shrink-0 text-[#e7b5a2]">•</span>}
                      <button
                        type="button"
                        title={t.remove}
                        onClick={() => dropFile(file)}
                        className="shrink-0 rounded p-0.5 text-[#8d887e] hover:text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <textarea
                ref={box}
                value={draft}
                rows={1}
                placeholder={t.placeholder}
                onPaste={(event) => {
                  if (!event.clipboardData.files.length) return;
                  event.preventDefault();
                  void upload(event.clipboardData.files);
                }}
                onChange={(event) => {
                  setDraft(event.target.value);
                  event.target.style.height = 'auto';
                  event.target.style.height = `${Math.min(event.target.scrollHeight, 200)}px`;
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void send();
                  }
                }}
                className="max-h-[200px] w-full resize-none bg-transparent px-2 py-2 text-[15.5px] outline-none placeholder:text-[#8d887e]"
              />
              <div className="flex items-center gap-1 pb-1">
                <input
                  ref={picker}
                  type="file"
                  multiple
                  accept={ATTACHMENT_ACCEPT}
                  className="hidden"
                  onChange={(event) => {
                    if (event.target.files) void upload(event.target.files);
                    event.target.value = '';
                  }}
                />
                <button
                  type="button"
                  title={t.attach}
                  onClick={() => picker.current?.click()}
                  className="rounded-full p-2 text-[#8d887e] hover:bg-white/5 hover:text-white"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  title={t.web}
                  onClick={() => {
                    const next = !webSearch;
                    remember(selectedId, effort, next);
                    if (activeId && !streaming) {
                      void fetch(`/api/lab/athena/chats/${activeId}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ webSearch: next }),
                      });
                    }
                  }}
                  className={`rounded-full p-2 ${webSearch ? 'bg-white/10 text-white' : 'text-[#8d887e] hover:bg-white/5'}`}
                >
                  <Globe className="h-4 w-4" />
                </button>
                <div className="flex-1" />
                <button
                  type="button"
                  onClick={() => setMenuOpen((open) => !open)}
                  className="rounded-lg px-2 py-1 text-left text-[13px] text-[#d9d4c8] hover:bg-white/5"
                >
                  <span className="block leading-tight">{auto ? t.auto : model.label}</span>
                  <span className="block text-[11px] text-[#8d887e]">{auto ? t.autoSub : effortLabel}</span>
                </button>
                {streaming ? (
                  <button type="button" onClick={stop} className="flex h-8 w-8 items-center justify-center rounded-full bg-white text-black">
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void send()}
                    disabled={!canSend}
                    className="flex h-8 w-8 items-center justify-center rounded-full bg-[#c96442] text-white disabled:bg-white/10 disabled:text-[#8d887e]"
                  >
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
              {menuOpen && (
                <>
                  <button className="fixed inset-0 z-30 cursor-default" onClick={() => setMenuOpen(false)} aria-label="Fechar" />
                  <div className="absolute bottom-16 right-3 z-40 w-[320px] overflow-hidden rounded-2xl border border-white/10 bg-[#2a2926] shadow-2xl">
                    <div className="max-h-[360px] overflow-y-auto p-1.5">
                      <button
                        onClick={() => chooseModel(null)}
                        disabled={!providers.anthropic && !providers.gemini}
                        className="mb-1 flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/5 disabled:opacity-40"
                      >
                        <span className={`mt-1 h-2 w-2 rounded-full ${auto ? 'bg-[#c96442]' : 'bg-transparent'}`} />
                        <span className="min-w-0">
                          <span className="block text-sm">{t.auto}</span>
                          <span className="block text-[12px] text-[#8d887e]">{t.autoBlurb}</span>
                        </span>
                      </button>
                      <ModelGroup
                        title="Claude"
                        models={ASSISTANT_MODELS.filter((item) => item.provider === 'anthropic' && item.generation === 'current')}
                        current={selectedId}
                        locale={locale}
                        enabled={providerOk}
                        noKey={t.noKey}
                        onPick={chooseModel}
                      />
                      <ModelGroup
                        title="Gemini"
                        models={ASSISTANT_MODELS.filter((item) => item.provider === 'gemini' && item.generation === 'current')}
                        current={selectedId}
                        locale={locale}
                        enabled={providerOk}
                        noKey={t.noKey}
                        onPick={chooseModel}
                      />
                      <p className="px-2 pb-1 pt-2 text-[11px] uppercase tracking-wide text-[#8d887e]">{t.earlier}</p>
                      <ModelGroup
                        title=""
                        models={ASSISTANT_MODELS.filter((item) => item.generation === 'earlier')}
                        current={selectedId}
                        locale={locale}
                        enabled={providerOk}
                        noKey={t.noKey}
                        onPick={chooseModel}
                      />
                    </div>
                    {!auto && <div className="border-t border-white/10 p-2">
                      <p className="px-1 pb-1 text-[11px] uppercase tracking-wide text-[#8d887e]">{t.effort}</p>
                      <div className="flex flex-wrap gap-1">
                        {model.efforts.map((id) => (
                          <button
                            key={id}
                            onClick={() => {
                              remember(model.id, id, webSearch);
                              if (activeId && !streaming) {
                                void fetch(`/api/lab/athena/chats/${activeId}`, {
                                  method: 'PATCH',
                                  headers: { 'Content-Type': 'application/json' },
                                  body: JSON.stringify({ effort: id }),
                                });
                              }
                            }}
                            className={`rounded-full px-2.5 py-1 text-xs ${
                              id === effort ? 'bg-white text-black' : 'bg-white/5 text-[#d9d4c8] hover:bg-white/10'
                            }`}
                          >
                            {EFFORT_LABELS[id][locale]}
                          </button>
                        ))}
                      </div>
                    </div>}
                  </div>
                </>
              )}
            </div>
            <p className="mx-auto mt-2 max-w-3xl text-center text-[11px] text-[#8d887e]">{ready ? t.disclaimer : '…'}</p>
          </div>
        )}
      </section>
    </div>
  );
}

function SideButton({
  icon,
  label,
  onClick,
  active,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${
        active ? 'bg-white/10 text-white' : 'text-[#e7e2d8] hover:bg-white/5'
      }`}
    >
      {icon}
      {label}
    </button>
  );
}

function SentAttachments({ items, scanned }: { items: AttachmentMeta[]; scanned: string }) {
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {items.map((item) => {
        const href = `/api/lab/athena/attachments/${item.id}`;
        if (item.kind === 'image') {
          return (
            <a key={item.id} href={href} target="_blank" rel="noreferrer" title={item.name}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={href} alt={item.name} className="h-28 max-w-[220px] rounded-xl border border-white/10 object-cover" />
            </a>
          );
        }
        return (
          <a
            key={item.id}
            href={href}
            target="_blank"
            rel="noreferrer"
            title={item.native ? scanned : item.name}
            className="flex max-w-[260px] items-center gap-2 rounded-xl border border-white/10 bg-[#2c2b28] px-3 py-2 text-[13px] text-[#d9d4c8] hover:bg-white/5"
          >
            <FileText className="h-4 w-4 shrink-0 text-[#e7b5a2]" />
            <span className="min-w-0">
              <span className="block truncate">{item.name}</span>
              <span className="block text-[11px] text-[#8d887e]">
                {[item.pages ? `${item.pages} p.` : null, formatSize(item.size), item.native ? 'scan' : null]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </span>
          </a>
        );
      })}
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function AnswerCaption({ message, locale }: { message: Msg; locale: Locale }) {
  const used = findAssistantModel(message.modelId);
  if (!used) return null;
  const effort = message.effort && message.effort in EFFORT_LABELS ? EFFORT_LABELS[message.effort as EffortId][locale] : null;
  const usage = message.usage;
  const input = (usage?.inputTokens ?? 0) + (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0);
  const tokens = input + (usage?.outputTokens ?? 0);
  const intlLocale = locale === 'pt' ? 'pt-PT' : locale === 'es' ? 'es-ES' : 'en-US';
  const count = new Intl.NumberFormat(intlLocale, { notation: 'compact', maximumFractionDigits: 1 });
  const parts = [
    message.reason ? `Auto · ${AUTO_REASON_LABELS[message.reason][locale]}` : null,
    used.label,
    effort,
    usage && tokens ? `${count.format(tokens)} tokens` : null,
    usage?.costUsd != null ? `≈ US$ ${usage.costUsd < 0.01 ? usage.costUsd.toFixed(4) : usage.costUsd.toFixed(3)}` : null,
  ].filter(Boolean);
  const cached = usage && input ? Math.round(((usage.cacheReadTokens ?? 0) / input) * 100) : 0;
  const detail = usage
    ? `in ${usage.inputTokens ?? 0} · cache ${usage.cacheReadTokens ?? 0} (${cached}%) · cache write ${usage.cacheWriteTokens ?? 0} · out ${usage.outputTokens ?? 0}`
    : undefined;
  return (
    <p className="mt-1.5 text-[11px] text-[#8d887e]" title={detail}>
      {parts.join(' · ')}
    </p>
  );
}

function ModelGroup({
  title,
  models,
  current,
  locale,
  enabled,
  noKey,
  onPick,
}: {
  title: string;
  models: AssistantModel[];
  current: string;
  locale: Locale;
  enabled: (model: AssistantModel) => boolean;
  noKey: string;
  onPick: (model: AssistantModel) => void;
}) {
  if (!models.length) return null;
  return (
    <div className="mb-1">
      {title && <p className="px-2 pb-1 pt-1 text-[11px] uppercase tracking-wide text-[#8d887e]">{title}</p>}
      {models.map((item) => {
        const ok = enabled(item);
        return (
          <button
            key={item.id}
            disabled={!ok}
            onClick={() => onPick(item)}
            className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/5 disabled:opacity-40"
          >
            <span className={`mt-1 h-2 w-2 rounded-full ${item.id === current ? 'bg-[#c96442]' : 'bg-transparent'}`} />
            <span className="min-w-0">
              <span className="block text-sm">{item.label}</span>
              <span className="block text-[12px] text-[#8d887e]">{ok ? item.blurb[locale] : noKey}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
