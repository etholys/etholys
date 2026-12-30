'use client';

import { useApp } from '@/app/providers';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { postLongJson, readSse } from '@/lib/lab-anvil/client-fetch';
import { lastTurnTodos, type TodoItem } from '@/lib/lab-anvil/agent/todos';
import { canMergeOpenPr, prStateLabel, type AnvilPrGithubState } from '@/lib/lab-anvil/pr-state';
import {
  Hammer,
  Send,
  Plus,
  Rocket,
  Users,
  Settings2,
  Loader2,
  Trash2,
  FolderTree,
  FileCode2,
  ExternalLink,
  GitBranch,
  FlaskConical,
  Upload,
  ShieldCheck,
  Square,
  MonitorPlay,
  Undo2,
  ListTodo,
  CheckCircle2,
  Circle,
} from 'lucide-react';

const AnvilTerminal = dynamic(() => import('./anvil-terminal'), { ssr: false });

type Todo = TodoItem;

function isFileWorkspace(kind: string | undefined): boolean {
  return kind === 'sandbox' || kind === 'etholys_monorepo' || kind === 'external_repo';
}

function isGitWorkspace(kind: string | undefined): boolean {
  return kind === 'etholys_monorepo' || kind === 'external_repo';
}

type LiveStep = {
  id: string;
  kind: 'tool' | 'text';
  name?: string;
  input?: string;
  output?: string;
  text?: string;
  /** Texto do modelo ainda a chegar (streaming token a token). */
  streaming?: boolean;
  done?: boolean;
};

/** Junta um pedaço de texto ao passo de texto em streaming da mesma iteração (ou cria um). */
function appendTextDelta(steps: LiveStep[], iteration: number, text: string): LiveStep[] {
  const id = `t-${iteration}`;
  const last = steps[steps.length - 1];
  if (last && last.id === id) {
    return [...steps.slice(0, -1), { ...last, text: `${last.text || ''}${text}` }];
  }
  return [...steps, { id, kind: 'text', text, streaming: true }];
}

type PreviewMode = 'build' | 'dev';

function fmtDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

type PreviewView = {
  phase: 'idle' | 'preparing' | 'waiting' | 'building' | 'starting' | 'running' | 'error';
  mode: PreviewMode | null;
  build: {
    step: string;
    label: string;
    pages: { done: number; total: number } | null;
    startedAt: number | null;
    warm: boolean;
    reused: boolean;
    waitReason: string | null;
    progress: number;
    elapsedSec: number;
    etaSec: number | null;
    overdue?: boolean;
  } | null;
  metrics: { buildSec: number; warm: boolean; peakMb: number; minHostAvailMb: number | null; runMb: number | null; reused?: boolean } | null;
  otherSessionActive: boolean;
  startedAt: string | null;
  readyAt: string | null;
  idleTimeoutMin: number;
  stopReason: string | null;
  error: string | null;
  login: { email: string; password: string } | null;
  memory: { hostAvailableMb: number | null; containerMb: number | null };
  errors: string[];
  logTail: string;
};

type WorkspaceStatus = {
  branch: string;
  baseBranch: string;
  head: string;
  ahead: number | null;
  behind: number | null;
  uncommitted: number;
  changedFiles: Array<{ status: string; path: string }>;
  deps: { state: string };
  prewarm?: { running: boolean; elapsedSec: number; expectedSec: number; progress: number };
};

function summarizeToolInput(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  const main = o.command ?? o.path ?? o.pattern ?? o.path_prefix ?? '';
  const extra = o.glob ? ` (${String(o.glob)})` : '';
  return `${String(main).slice(0, 200)}${extra}`;
}

function diffLineClass(line: string): string {
  if (line.startsWith('+++') || line.startsWith('---')) return 'text-slate-400';
  if (line.startsWith('+')) return 'text-emerald-300 bg-emerald-500/5';
  if (line.startsWith('-')) return 'text-red-300 bg-red-500/5';
  if (line.startsWith('@@')) return 'text-sky-300';
  if (line.startsWith('diff --git')) return 'text-amber-300 font-semibold pt-2';
  return 'text-slate-400';
}

type DeployTarget = {
  id: string;
  kind: string;
  label: string;
  isDefault: boolean;
  status: string;
  configJson?: { token?: string; entry?: string; fileCount?: number; builtAt?: string } | null;
};

type Message = {
  id: string;
  role: string;
  content: string;
  metaJson?: {
    plan?: string[];
    artifacts?: Array<{ path: string; summary: string; language?: string; content?: string }>;
    policyWarnings?: string[];
    suggestedDeployKind?: string;
    suggestedGitAction?: string;
    reuseDecision?: string;
    blockedReasons?: string[];
    appliedFiles?: Array<{ path: string; size: number }>;
    applyErrors?: Array<{ path: string; error: string }>;
    toolsUsed?: string[];
    writtenPaths?: string[];
    engine?: string;
    modelSelection?: string;
    modelRouting?: Array<{ model: string; tier?: string; auto?: boolean; reason?: string }>;
    estimatedUsd?: number;
    checkpoint?: string;
    todos?: Todo[];
    toolName?: string;
    stoppedByUser?: boolean;
  } | null;
  createdAt: string;
};

type Session = {
  id: string;
  title?: string | null;
  status: string;
  _count?: { messages: number };
};

type SandboxFileMeta = {
  id: string;
  path: string;
  size: number;
  sha256?: string | null;
  mimeType?: string | null;
  updatedAt: string;
};

type Project = {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  visibility: string;
  relation: string;
  workspaceKind: string;
  repoUrl?: string | null;
  repoPath?: string | null;
  defaultBranch?: string;
  allowedReuse?: string[];
  agent?: {
    id: string;
    status: string;
    systemPromptExtra?: string | null;
    memoryJson?: {
      lastGit?: {
        at?: string;
        branch?: string;
        prUrl?: string;
        prNumber?: number;
        commitSha?: string;
        repo?: string;
        files?: number;
      };
      lastDeploy?: { at?: string; status?: number; branch?: string; prUrl?: string | null };
      lastVerify?: {
        at?: string;
        ok?: boolean;
        mode?: string;
        scope?: string;
        logTail?: string;
      };
    } | null;
  } | null;
  deployTargets: DeployTarget[];
  members: Array<{ id: string; email: string; role: string; status: string }>;
  sessions: Session[];
};

export default function AnvilProjectPage() {
  const { locale } = useApp();
  const params = useParams();
  const projectId = params.projectId as string;
  const [project, setProject] = useState<Project | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [modelSelection, setModelSelection] = useState('auto');
  const [sending, setSending] = useState(false);
  const [tab, setTab] = useState<
    'chat' | 'workspace' | 'preview' | 'files' | 'test' | 'publish' | 'git' | 'deploy' | 'members' | 'settings'
  >('chat');
  const [stopping, setStopping] = useState(false);
  const [livePreview, setLivePreview] = useState<{
    enabled: boolean;
    preview?: PreviewView;
    depsPending?: string;
  } | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewFrame, setPreviewFrame] = useState<string | null>(null);
  const [previewPath, setPreviewPath] = useState('/');
  const [previewMode, setPreviewMode] = useState<PreviewMode>('build');
  const [gitBusy, setGitBusy] = useState<'sync' | 'pr' | 'ship' | 'verify' | 'publish' | null>(null);
  const [verifyLog, setVerifyLog] = useState('');
  const [verifyOk, setVerifyOk] = useState<boolean | null>(null);
  const [publishGate, setPublishGate] = useState<{
    ok: boolean;
    blockedReasons: string[];
    warnings: string[];
  } | null>(null);
  const [verifyOverride, setVerifyOverride] = useState(false);
  const [prTitle, setPrTitle] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [newTarget, setNewTarget] = useState({ kind: 'contabo', label: 'Contabo prod' });
  const [error, setError] = useState('');
  const [files, setFiles] = useState<SandboxFileMeta[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState('');
  const [fileDirty, setFileDirty] = useState(false);
  const [filesLoading, setFilesLoading] = useState(false);
  const [savingFile, setSavingFile] = useState(false);
  const [applyingMsgId, setApplyingMsgId] = useState<string | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [buildingPreview, setBuildingPreview] = useState(false);
  const [newFilePath, setNewFilePath] = useState('index.html');
  const [liveSteps, setLiveSteps] = useState<LiveStep[]>([]);
  const [liveModel, setLiveModel] = useState('');
  const [wsEnabled, setWsEnabled] = useState<boolean | null>(null);
  const [wsStatus, setWsStatus] = useState<WorkspaceStatus | null>(null);
  const [wsDiff, setWsDiff] = useState('');
  const [wsBusy, setWsBusy] = useState<'status' | 'diff' | null>(null);
  const [todos, setTodos] = useState<Todo[]>([]);
  const [interrupted, setInterrupted] = useState(false);
  const [undoBusy, setUndoBusy] = useState<string | null>(null);
  const [mention, setMention] = useState<{ start: number; query: string; items: string[]; index: number } | null>(
    null,
  );
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [publishResult, setPublishResult] = useState<{
    prUrl?: string;
    prNumber?: number;
    merged: boolean;
    deployed: boolean;
  } | null>(null);
  const [prState, setPrState] = useState<{
    number: number;
    url: string;
    state: AnvilPrGithubState;
    merged: boolean;
    title?: string;
  } | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const t = (es: string, pt: string, en: string) =>
    locale === 'pt' ? pt : locale === 'en' ? en : es;

  const loadProject = useCallback(async () => {
    const res = await fetch(`/api/lab/anvil/projects/${projectId}`);
    if (!res.ok) {
      setError('Projeto inacessível');
      setLoading(false);
      return;
    }
    const data = await res.json();
    setProject(data.project);
    setIsOwner(!!data.isOwner);
    setLoading(false);
  }, [projectId]);

  const loadSession = useCallback(async (id: string) => {
    const res = await fetch(`/api/lab/anvil/sessions/${id}`);
    if (!res.ok) return;
    const data = await res.json();
    const msgs: Message[] = data.session.messages || [];
    setSessionId(id);
    setMessages(msgs);
    setTodos(lastTurnTodos(msgs));
    // Turno sem resposta final e já sem loop no servidor ⇒ foi interrompido (ex.: reinício do web).
    const last = msgs[msgs.length - 1];
    setInterrupted(!data.running && !!last && last.role !== 'assistant' && last.metaJson?.toolName !== 'undo');
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.get('session') !== id) {
        url.searchParams.set('session', id);
        window.history.replaceState(null, '', url);
      }
    }
  }, []);

  const loadFiles = useCallback(async () => {
    if (!projectId) return;
    setFilesLoading(true);
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/files`);
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 400) {
          setFiles([]);
          return;
        }
        setError(data.error || 'Erro ao listar ficheiros');
        return;
      }
      setFiles(data.files || []);
    } finally {
      setFilesLoading(false);
    }
  }, [projectId]);

  const loadPublishGate = useCallback(async () => {
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
    const res = await fetch(`/api/lab/anvil/projects/${projectId}/publish${qs}`);
    if (!res.ok) return;
    const data = await res.json();
    if (data.workspace) setWsStatus(data.workspace);
    setPublishGate(data.gate || null);
    setPrState(data.pr || null);
    if (data.lastVerify?.ok != null) setVerifyOk(!!data.lastVerify.ok);
    if (data.lastVerify?.logTail) setVerifyLog((prev) => prev || data.lastVerify.logTail);
  }, [projectId, sessionId]);

  const loadWorkspace = useCallback(async (sid: string) => {
    setWsBusy('status');
    try {
      const res = await fetch(`/api/lab/anvil/sessions/${sid}/workspace`);
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Workspace indisponível');
        return;
      }
      setWsEnabled(!!data.enabled);
      setWsStatus(data.enabled ? data.status : null);
    } finally {
      setWsBusy(null);
    }
  }, []);

  const openFile = async (path: string) => {
    const res = await fetch(
      `/api/lab/anvil/projects/${projectId}/files?path=${encodeURIComponent(path)}`,
    );
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Erro ao ler ficheiro');
      return;
    }
    setSelectedPath(path);
    setFileContent(data.file?.contentText ?? '');
    setFileDirty(false);
  };

  const saveFile = async () => {
    if (!selectedPath) return;
    setSavingFile(true);
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/files`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: selectedPath, content: fileContent }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro ao gravar');
        return;
      }
      setFileDirty(false);
      await loadFiles();
    } finally {
      setSavingFile(false);
    }
  };

  const createFile = async () => {
    const path = newFilePath.trim();
    if (!path) return;
    const res = await fetch(`/api/lab/anvil/projects/${projectId}/files`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        content: path.endsWith('.html')
          ? '<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"><title>ANVIL</title></head>\n<body>\n  <h1>Hello ANVIL</h1>\n</body>\n</html>\n'
          : '',
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Erro ao criar');
      return;
    }
    await loadFiles();
    await openFile(path);
  };

  const deleteFile = async (path: string) => {
    if (!confirm(`Apagar ${path}?`)) return;
    const res = await fetch(`/api/lab/anvil/projects/${projectId}/files`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Erro ao apagar');
      return;
    }
    if (selectedPath === path) {
      setSelectedPath(null);
      setFileContent('');
      setFileDirty(false);
    }
    await loadFiles();
  };

  const applyArtifacts = async (msg: Message) => {
    const arts = (msg.metaJson?.artifacts || [])
      .filter((a) => a.path && typeof a.content === 'string')
      .map((a) => ({ path: a.path, content: a.content as string, summary: a.summary }));
    if (arts.length === 0) {
      setError(
        t(
          'Sin content en artifacts — pide al agente que incluya content en el JSON.',
          'Sem content nos artifacts — pede ao agente que inclua content no JSON.',
          'No content in artifacts — ask the agent to include content in the JSON.',
        ),
      );
      return;
    }
    setApplyingMsgId(msg.id);
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/files`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply', artifacts: arts }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro ao aplicar');
        return;
      }
      if (data.errors?.length) {
        setError(data.errors.map((e: { path: string; error: string }) => `${e.path}: ${e.error}`).join('; '));
      }
      await loadFiles();
      setTab('files');
    } finally {
      setApplyingMsgId(null);
    }
  };

  const buildPreview = async () => {
    setBuildingPreview(true);
    setError('');
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/preview`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro no preview');
        return;
      }
      setPreviewUrl(data.url || data.path);
      await loadProject();
    } finally {
      setBuildingPreview(false);
    }
  };

  useEffect(() => {
    loadProject();
  }, [loadProject]);

  // ?session=<id> na URL abre essa sessão (partilha / reload).
  useEffect(() => {
    if (!project || sessionId) return;
    const wanted = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('session') : null;
    if (wanted && project.sessions.some((s) => s.id === wanted)) {
      void loadSession(wanted);
    }
  }, [project, sessionId, loadSession]);

  useEffect(() => {
    if (tab === 'files' && project && isFileWorkspace(project.workspaceKind)) {
      loadFiles();
    }
    if ((tab === 'publish' || tab === 'test') && project && isFileWorkspace(project.workspaceKind)) {
      loadPublishGate();
    }
  }, [tab, project?.workspaceKind, project, loadFiles, loadPublishGate]);

  const syncFromGithub = async () => {
    setGitBusy('sync');
    setError('');
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/git/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro no sync');
        return;
      }
      await loadProject();
      await loadFiles();
      setTab('files');
    } finally {
      setGitBusy(null);
    }
  };

  const openGithubPr = async () => {
    setGitBusy('pr');
    setError('');
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/git/pr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: prTitle.trim() || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro ao criar PR');
        return;
      }
      await loadProject();
    } finally {
      setGitBusy(null);
    }
  };

  const runVerify = async (scope: 'typecheck' | 'lint' = 'typecheck') => {
    setGitBusy('verify');
    setError('');
    try {
      if (sessionId && wsStatus?.prewarm?.running) {
        setVerifyLog(
          t(
            'preparando cache… el typecheck en frío tarda ~2 min; el verify espera a que termine.',
            'preparando cache… o typecheck a frio demora ~2 min; o verify espera que termine.',
            'preparing cache… a cold typecheck takes ~2 min; verify waits until it finishes.',
          ),
        );
        const started = Date.now();
        while (Date.now() - started < 180_000) {
          const res = await fetch(`/api/lab/anvil/sessions/${sessionId}/workspace`);
          const data = await res.json().catch(() => ({}));
          if (data.status) setWsStatus(data.status);
          if (!data.status?.prewarm?.running) break;
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
      const { ok, data } = await postLongJson<{ outcome?: unknown }>(
        `/api/lab/anvil/projects/${projectId}/test/verify`,
        { scope, sessionId: wsEnabled !== false ? sessionId || undefined : undefined },
      );
      if (!ok) {
        setError(data.error || 'Verify falhou');
        return;
      }
      const outcome = data.outcome as { ok?: boolean; log?: string; mode?: string; pending?: boolean };
      setVerifyLog(outcome.log || '');
      setVerifyOk(outcome.pending ? null : !!outcome.ok);
      await loadProject();
      await loadPublishGate();
    } finally {
      setGitBusy(null);
    }
  };

  const publishPipeline = async () => {
    setGitBusy('publish');
    setError('');
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: prTitle.trim() || undefined,
          verifyOverride: verifyOverride && isOwner,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPublishGate(data.gate || null);
        setError(data.error || 'Publish bloqueado');
        return;
      }
      await loadProject();
      await loadPublishGate();
    } finally {
      setGitBusy(null);
    }
  };

  const shipToContabo = async (withPr: boolean) => {
    setGitBusy('ship');
    setError('');
    try {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/git/ship`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          createPr: withPr,
          skipPr: !withPr,
          title: prTitle.trim() || undefined,
          verifyOverride: verifyOverride && isOwner,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro no ship');
        return;
      }
      await loadProject();
    } finally {
      setGitBusy(null);
    }
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending, liveSteps.length]);

  useEffect(() => {
    setWsStatus(null);
    setWsDiff('');
    setPublishResult(null);
    setPrState(null);
    setLivePreview(null);
    setPreviewFrame(null);
    setMention(null);
  }, [sessionId]);

  // Erros de um separador não ficam pendurados nos outros.
  useEffect(() => {
    setError('');
  }, [tab]);

  useEffect(() => {
    if (!sessionId || !project || !isGitWorkspace(project.workspaceKind)) return;
    loadWorkspace(sessionId);
  }, [sessionId, project?.workspaceKind, project, loadWorkspace]);

  const prewarmRunning = !!wsStatus?.prewarm?.running;
  useEffect(() => {
    if (!sessionId || !prewarmRunning) return;
    const iv = setInterval(() => {
      void loadWorkspace(sessionId);
    }, 2000);
    return () => clearInterval(iv);
  }, [sessionId, prewarmRunning, loadWorkspace]);

  // Sync preview URL from deploy target config
  useEffect(() => {
    const preview = project?.deployTargets?.find((d) => d.kind === 'preview' && d.configJson?.token);
    if (preview?.configJson?.token) {
      setPreviewUrl(`/api/lab/anvil/preview/${preview.configJson.token}`);
    }
  }, [project?.deployTargets]);

  const startSession = async () => {
    const res = await fetch(`/api/lab/anvil/projects/${projectId}/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Erro');
      return;
    }
    setMessages([]);
    setTab('chat');
    await loadSession(data.session.id);
    await loadProject();
  };

  const sendMessage = async () => {
    if (!input.trim()) return;
    let sid = sessionId;
    if (!sid) {
      const res = await fetch(`/api/lab/anvil/projects/${projectId}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro');
        return;
      }
      sid = data.session.id;
      if (!sid) return;
      await loadSession(sid);
    }
    if (!sid) return;

    const text = input.trim();
    setInput('');
    setMention(null);
    setInterrupted(false);
    setError('');
    setSending(true);
    setMessages((prev) => [
      ...prev,
      {
        id: `tmp-${Date.now()}`,
        role: 'user',
        content: text,
        createdAt: new Date().toISOString(),
      },
    ]);

    setLiveSteps([]);
    setTodos([]);
    try {
      const res = await fetch(`/api/lab/anvil/sessions/${sid}/messages/stream`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: text, modelSelection }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || 'Erro do agente');
      } else {
        await readSse(res.body, (event, data) => {
          const d = data as Record<string, unknown>;
          if (event === 'tool_call') {
            setLiveSteps((prev) => [
              ...prev,
              { id: String(d.id), kind: 'tool', name: String(d.name), input: summarizeToolInput(d.input) },
            ]);
          } else if (event === 'tool_result') {
            setLiveSteps((prev) =>
              prev.map((s) =>
                s.id === String(d.id) ? { ...s, output: String(d.output || '').slice(0, 1500), done: true } : s,
              ),
            );
          } else if (event === 'text_delta') {
            setLiveSteps((prev) => appendTextDelta(prev, Number(d.iteration) || 0, String(d.text || '')));
          } else if (event === 'assistant_text') {
            const id = `t-${Number(d.iteration) || 0}`;
            setLiveSteps((prev) =>
              prev.some((s) => s.id === id)
                ? prev.map((s) => (s.id === id ? { ...s, text: String(d.text || ''), streaming: false } : s))
                : [...prev, { id, kind: 'text', text: String(d.text || '') }],
            );
          } else if (event === 'todos') {
            setTodos(Array.isArray(d.todos) ? (d.todos as Todo[]) : []);
          } else if (event === 'stopped') {
            setLiveSteps((prev) => prev.map((s) => ({ ...s, streaming: false, done: true })));
          } else if (event === 'model') {
            setLiveModel(`${String(d.model)} · ${String(d.tier)}`);
          } else if (event === 'workspace') {
            setWsStatus(d.status as WorkspaceStatus);
            setWsEnabled(true);
          } else if (event === 'error') {
            setError(String(d.message || 'Erro do agente'));
          }
        });
      }
      await loadSession(sid!);
      await loadProject();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ligação interrompida — o agente continua no servidor; recarrega a sessão.');
      if (sid) await loadSession(sid);
    } finally {
      setSending(false);
      setLiveSteps([]);
      setLiveModel('');
    }
  };

  const stopAgent = async () => {
    if (!sessionId) return;
    setStopping(true);
    try {
      await fetch(`/api/lab/anvil/sessions/${sessionId}/stop`, { method: 'POST' });
    } finally {
      setStopping(false);
    }
  };

  const loadPreview = useCallback(async (sid: string, path = '/') => {
    const res = await fetch(`/api/lab/anvil/sessions/${sid}/preview?path=${encodeURIComponent(path)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data.error || 'Preview indisponível');
      return null;
    }
    setLivePreview((prev) => ({ enabled: !!data.enabled, preview: data.preview, depsPending: prev?.depsPending }));
    if (data.preview?.mode && data.preview.phase !== 'idle') setPreviewMode(data.preview.mode);
    return data as { enabled: boolean; preview?: PreviewView; openUrl?: string | null };
  }, []);

  const previewAction = async (action: 'start' | 'restart' | 'stop') => {
    if (!sessionId) return;
    setPreviewBusy(true);
    setError('');
    try {
      const { ok, data } = await postLongJson<{ preview?: PreviewView; depsPending?: string }>(
        `/api/lab/anvil/sessions/${sessionId}/preview`,
        { action, mode: previewMode },
      );
      if (!ok) {
        setError(data.error || 'Erro no preview');
        return;
      }
      if (action !== 'start' || !previewFrame) setPreviewFrame(null);
      setLivePreview((prev) => ({
        enabled: true,
        preview: data.preview ?? prev?.preview,
        depsPending: data.depsPending,
      }));
    } finally {
      setPreviewBusy(false);
    }
  };

  // Dependências a instalar: volta a tentar «Iniciar» sozinho a cada 20 s (até ~15 min).
  const depsPending = livePreview?.depsPending;
  const previewActionRef = useRef(previewAction);
  previewActionRef.current = previewAction;
  useEffect(() => {
    if (!depsPending || tab !== 'preview') return;
    let tries = 0;
    const iv = setInterval(() => {
      tries += 1;
      if (tries > 45) {
        clearInterval(iv);
        return;
      }
      previewActionRef.current('start');
    }, 20_000);
    return () => clearInterval(iv);
  }, [depsPending, tab]);

  const openPreviewTab = async () => {
    if (!sessionId) return;
    const data = await loadPreview(sessionId, previewPath);
    if (data?.openUrl) window.open(data.openUrl, '_blank', 'noopener');
  };

  const showPreviewPath = async () => {
    if (!sessionId) return;
    const data = await loadPreview(sessionId, previewPath);
    if (data?.openUrl) setPreviewFrame(data.openUrl);
  };

  // Preview: estado ao abrir o separador + polling enquanto prepara/compila.
  const previewPhase = livePreview?.preview?.phase;
  const previewWaiting =
    previewPhase === 'preparing' || previewPhase === 'waiting' || previewPhase === 'building' || previewPhase === 'starting';
  const previewBuild = livePreview?.preview?.build;
  const previewMetrics = livePreview?.preview?.metrics;
  useEffect(() => {
    if (tab !== 'preview' || !sessionId) return;
    let cancelled = false;
    const tick = async () => {
      const data = await loadPreview(sessionId);
      if (cancelled || !data) return;
      if (data.preview?.phase === 'running' && data.openUrl) {
        setPreviewFrame((cur) => cur || data.openUrl || null);
      }
    };
    tick();
    const iv = previewWaiting ? setInterval(tick, 3000) : null;
    return () => {
      cancelled = true;
      if (iv) clearInterval(iv);
    };
  }, [tab, sessionId, previewWaiting, loadPreview]);

  const loadDiff = async (path?: string) => {
    if (!sessionId) return;
    setWsBusy('diff');
    try {
      const res = await fetch(`/api/lab/anvil/sessions/${sessionId}/workspace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'diff', path }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Erro no diff');
        return;
      }
      setWsDiff(data.diff.patch || '(sem alterações)');
    } finally {
      setWsBusy(null);
    }
  };

  /** Repõe o workspace ao estado antes do turno desta mensagem (o estado actual fica num checkpoint). */
  const undoToCheckpoint = async (msg: Message) => {
    const checkpoint = msg.metaJson?.checkpoint;
    if (!sessionId || !checkpoint) return;
    if (
      !confirm(
        t(
          '¿Deshacer los cambios del workspace desde este mensaje? (el estado actual queda guardado y se puede recuperar)',
          'Desfazer as alterações do workspace desde esta mensagem? (o estado actual fica guardado e pode ser recuperado)',
          'Undo workspace changes since this message? (the current state is saved and can be restored)',
        ),
      )
    ) {
      return;
    }
    setUndoBusy(msg.id);
    setError('');
    try {
      const res = await fetch(`/api/lab/anvil/sessions/${sessionId}/workspace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'restore', checkpoint }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || 'Erro ao desfazer');
        return;
      }
      if (data.status) setWsStatus(data.status);
      setWsDiff('');
      await loadSession(sessionId);
    } finally {
      setUndoBusy(null);
    }
  };

  // @ficheiro: autocomplete a partir do glob do workspace da sessão.
  const updateMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const m = before.match(/(^|\s)@([A-Za-z0-9_.\-/[\]()]*)$/);
    if (!m || !sessionId || m[2].length < 2) {
      setMention(null);
      return;
    }
    setMention((cur) => ({ start: caret - m[2].length - 1, query: m[2], items: cur?.items || [], index: 0 }));
  };

  useEffect(() => {
    if (!mention?.query || !sessionId) return;
    const q = mention.query;
    const timer = setTimeout(async () => {
      const res = await fetch(`/api/lab/anvil/sessions/${sessionId}/workspace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'files', q }),
      }).catch(() => null);
      const data = res?.ok ? await res.json().catch(() => ({})) : {};
      setMention((cur) => (cur && cur.query === q ? { ...cur, items: data.files || [], index: 0 } : cur));
    }, 180);
    return () => clearTimeout(timer);
  }, [mention?.query, sessionId]);

  const pickMention = (path: string) => {
    if (!mention) return;
    const end = mention.start + 1 + mention.query.length;
    const next = `${input.slice(0, mention.start)}@${path} ${input.slice(end)}`;
    setInput(next);
    setMention(null);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      const pos = mention.start + path.length + 2;
      el.focus();
      el.setSelectionRange(pos, pos);
    });
  };

  const publishWorkspace = async (mode: 'pr' | 'merge_ship') => {
    if (!sessionId) return;
    if (
      mode === 'merge_ship' &&
      !confirm(
        t(
          '¿Merge a main y desplegar en producción (Contabo)?',
          'Fazer merge em main e deploy em produção (Contabo)?',
          'Merge into main and deploy to production (Contabo)?',
        ),
      )
    ) {
      return;
    }
    setGitBusy('publish');
    setError('');
    setPublishResult(null);
    try {
      const { ok, data } = await postLongJson<{
        gate?: { ok: boolean; blockedReasons: string[]; warnings: string[] };
        conflicts?: string[];
        pr?: { url?: string; number?: number };
        merged?: { merged?: boolean };
        deploy?: { ok?: boolean };
      }>(`/api/lab/anvil/projects/${projectId}/publish`, {
        sessionId,
        title: prTitle.trim() || undefined,
        verifyOverride: verifyOverride && isOwner,
        merge: mode === 'merge_ship',
        ship: mode === 'merge_ship',
      });
      if (data.gate) setPublishGate(data.gate);
      if (!ok) {
        setError(
          [data.error || 'Publish bloqueado', ...(data.conflicts?.length ? [`Conflitos: ${data.conflicts.join(', ')}`] : [])].join(' — '),
        );
        return;
      }
      setPublishResult({
        prUrl: data.pr?.url,
        prNumber: data.pr?.number,
        merged: !!data.merged?.merged,
        deployed: !!data.deploy?.ok,
      });
      await loadProject();
      await loadWorkspace(sessionId);
      await loadPublishGate();
    } finally {
      setGitBusy(null);
    }
  };

  const addMember = async () => {
    if (!memberEmail.trim()) return;
    const res = await fetch(`/api/lab/anvil/projects/${projectId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: memberEmail.trim() }),
    });
    const data = await res.json();
    if (!res.ok) setError(data.error || 'Erro');
    setMemberEmail('');
    await loadProject();
  };

  const revokeMember = async (id: string) => {
    await fetch(`/api/lab/anvil/projects/${projectId}/members`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    await loadProject();
  };

  const addDeployTarget = async () => {
    const res = await fetch(`/api/lab/anvil/projects/${projectId}/deploy-targets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(newTarget),
    });
    const data = await res.json();
    if (!res.ok) setError(data.error || 'Erro');
    await loadProject();
  };

  const setDefaultTarget = async (id: string) => {
    await fetch(`/api/lab/anvil/projects/${projectId}/deploy-targets`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, isDefault: true }),
    });
    await loadProject();
  };

  if (loading) {
    return (
      <div className="flex justify-center py-20">
        <div className="w-8 h-8 border-3 border-amber-500/30 border-t-amber-500 rounded-full animate-spin" />
      </div>
    );
  }

  if (!project) {
    return (
      <div className="text-center py-16 text-slate-400">
        {error || 'Not found'}
        <div className="mt-4">
          <Link href="/lab/anvil" className="text-amber-400 text-sm">
            ← ANVIL
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4 flex-wrap">
        <div>
          <Link href="/lab/anvil" className="text-sm text-slate-500 hover:text-slate-300">
            ← ANVIL
          </Link>
          <div className="flex items-center gap-3 mt-2">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-amber-500 to-orange-700 flex items-center justify-center">
              <Hammer className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl font-bold text-white">{project.name}</h1>
              <p className="text-xs text-slate-400">
                {project.visibility} · {project.relation} · {project.workspaceKind}
                {project.agent ? ` · agente ${project.agent.status}` : ''}
              </p>
            </div>
          </div>
        </div>
        <button
          onClick={startSession}
          className="flex items-center gap-2 px-3 py-2 text-sm rounded-lg bg-amber-600 text-white hover:bg-amber-500"
        >
          <Plus className="w-4 h-4" />
          {t('Nueva sesión', 'Nova sessão', 'New session')}
        </button>
      </div>

      {error && (
        <div className="text-sm text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-4 py-2">
          {error}
        </div>
      )}

      <div className="flex gap-2 flex-wrap">
        {(
          [
            ['chat', t('Chat', 'Chat', 'Chat')],
            ...(isGitWorkspace(project.workspaceKind)
              ? ([
                  ['workspace', t('Workspace', 'Workspace', 'Workspace')],
                  ['preview', t('Vista previa', 'Preview', 'Preview')],
                ] as const)
              : []),
            ['files', t('Archivos', 'Ficheiros', 'Files')],
            ...(isFileWorkspace(project.workspaceKind)
              ? ([
                  ['test', t('Test', 'Test', 'Test')],
                  ['publish', t('Publicar', 'Publicar', 'Publish')],
                ] as const)
              : []),
            ...(isGitWorkspace(project.workspaceKind)
              ? ([['git', 'GitHub']] as const)
              : []),
            ['deploy', t('Deploy', 'Deploy', 'Deploy')],
            ['members', t('Miembros', 'Membros', 'Members')],
            ['settings', t('Política', 'Política', 'Policy')],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 text-sm rounded-lg transition ${
              tab === key
                ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/30'
                : 'text-slate-400 hover:bg-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {prewarmRunning && (
        <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 px-4 py-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <Loader2 className="w-3 h-3 animate-spin" />
              {t('preparando cache…', 'preparando cache…', 'preparing cache…')}
            </span>
            <span className="font-mono text-slate-400">
              {fmtDuration(wsStatus?.prewarm?.elapsedSec ?? 0)} · ~
              {fmtDuration(Math.max(0, (wsStatus?.prewarm?.expectedSec ?? 140) - (wsStatus?.prewarm?.elapsedSec ?? 0)))}{' '}
              {t('restantes', 'restantes', 'left')}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-amber-500 transition-all duration-700"
              style={{ width: `${Math.round(Math.max(0.04, wsStatus?.prewarm?.progress ?? 0.04) * 100)}%` }}
            />
          </div>
        </div>
      )}

      {tab === 'chat' && (
        <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-4">
          <div className="bg-slate-900 rounded-2xl border border-slate-800 p-3 space-y-1 max-h-[70vh] overflow-y-auto">
            <p className="text-[10px] uppercase text-slate-500 px-2 mb-2">Sessions</p>
            {project.sessions.map((s) => (
              <button
                key={s.id}
                onClick={() => loadSession(s.id)}
                className={`w-full text-left px-2 py-2 rounded-lg text-sm truncate ${
                  sessionId === s.id
                    ? 'bg-amber-500/15 text-amber-200'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                {s.title || s.id.slice(0, 8)}
              </button>
            ))}
            {project.sessions.length === 0 && (
              <p className="text-xs text-slate-500 px-2">
                {t('Sin sesiones', 'Sem sessões', 'No sessions')}
              </p>
            )}
          </div>

          <div className="bg-slate-900 rounded-2xl border border-slate-800 flex flex-col min-h-[60vh] max-h-[75vh]">
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {messages.length === 0 && (
                <div className="text-sm text-slate-500 text-center py-12 px-4 space-y-2">
                  <p className="text-amber-200/90 font-medium">
                    {t(
                      'ANVIL · agente de programación (estilo Claude Code)',
                      'ANVIL · agente de programação (estilo Claude Code)',
                      'ANVIL · programming agent (Claude Code style)',
                    )}
                  </p>
                  <p>
                    {t(
                      'Pide un cambio. El agente usa herramientas (leer/escribir/verify). Luego: Test → Publicar (PR + Ship).',
                      'Pede uma mudança. O agente usa ferramentas (ler/escrever/verify). Depois: Test → Publicar (PR + Ship).',
                      'Ask for a change. The agent uses tools (read/write/verify). Then: Test → Publish (PR + Ship).',
                    )}
                  </p>
                </div>
              )}
              {messages.map((m) => (
                <div
                  key={m.id}
                  className={`rounded-xl px-4 py-3 text-sm whitespace-pre-wrap ${
                    m.role === 'user'
                      ? 'bg-slate-800 text-slate-100 ml-8'
                      : m.role === 'tool'
                        ? 'bg-slate-800/40 border border-slate-700 text-slate-400 mx-6 text-xs font-mono'
                        : 'bg-amber-500/5 border border-amber-500/10 text-slate-200 mr-4'
                  }`}
                >
                  <div className="text-[10px] uppercase text-slate-500 mb-1 flex items-center justify-between gap-2">
                    <span>{m.role}</span>
                    {m.role === 'user' && m.metaJson?.checkpoint && wsEnabled !== false && (
                      <button
                        type="button"
                        onClick={() => undoToCheckpoint(m)}
                        disabled={sending || undoBusy !== null}
                        title={t(
                          'Deshacer los cambios del agente desde este mensaje',
                          'Desfazer as alterações do agente desde esta mensagem',
                          'Undo the agent changes since this message',
                        )}
                        className="normal-case flex items-center gap-1 text-[10px] text-slate-400 hover:text-amber-300 disabled:opacity-40"
                      >
                        {undoBusy === m.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <Undo2 className="w-3 h-3" />}
                        {t('Deshacer hasta aquí', 'Desfazer até aqui', 'Undo to here')}
                      </button>
                    )}
                  </div>
                  {m.role === 'tool' ? m.content.slice(0, 1200) : m.content}
                  {m.metaJson?.modelRouting && m.metaJson.modelRouting.length > 0 && (
                    <p className="mt-2 text-[11px] text-slate-500">
                      {m.metaJson.modelSelection === 'auto' || !m.metaJson.modelSelection
                        ? 'Auto'
                        : m.metaJson.modelSelection}
                      {' · '}
                      {[...new Set(m.metaJson.modelRouting.map((r) => r.model))].join(' → ')}
                      {typeof m.metaJson.estimatedUsd === 'number' && m.metaJson.estimatedUsd > 0
                        ? ` · ~$${m.metaJson.estimatedUsd.toFixed(4)}`
                        : ''}
                    </p>
                  )}
                  {m.metaJson?.toolsUsed && m.metaJson.toolsUsed.length > 0 && (
                    <p className="mt-2 text-[11px] text-slate-500">
                      tools: {m.metaJson.toolsUsed.join(', ')}
                    </p>
                  )}
                  {m.metaJson?.writtenPaths && m.metaJson.writtenPaths.length > 0 && (
                    <p className="mt-1 text-[11px] text-emerald-400/90">
                      {t('Escritos:', 'Escritos:', 'Written:')} {m.metaJson.writtenPaths.join(', ')}
                    </p>
                  )}
                  {m.metaJson?.artifacts && m.metaJson.artifacts.length > 0 && (
                    <div className="mt-3 pt-3 border-t border-slate-700/50 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-[10px] uppercase text-amber-400/80">Artifacts</div>
                        {isFileWorkspace(project.workspaceKind) &&
                          m.metaJson.artifacts.some((a) => a.content) && (
                            <button
                              type="button"
                              onClick={() => applyArtifacts(m)}
                              disabled={applyingMsgId === m.id}
                              className="text-[10px] px-2 py-0.5 rounded bg-amber-600/80 text-white hover:bg-amber-500 disabled:opacity-50"
                            >
                              {applyingMsgId === m.id
                                ? '…'
                                : t(
                                    'Aplicar a working copy',
                                    'Aplicar ao working copy',
                                    'Apply to working copy',
                                  )}
                            </button>
                          )}
                      </div>
                      {m.metaJson.artifacts.map((a, i) => (
                        <div key={i} className="text-xs text-slate-400">
                          <span className="font-mono text-amber-300/90">{a.path}</span> — {a.summary}
                          {a.content ? (
                            <span className="text-emerald-500/80 ml-1">(+content)</span>
                          ) : null}
                        </div>
                      ))}
                      {m.metaJson.appliedFiles && m.metaJson.appliedFiles.length > 0 && (
                        <p className="text-[11px] text-emerald-400/90 pt-1">
                          {t('Aplicado automáticamente:', 'Aplicado automaticamente:', 'Auto-applied:')}{' '}
                          {m.metaJson.appliedFiles.map((f) => f.path).join(', ')}
                        </p>
                      )}
                    </div>
                  )}
                  {m.metaJson?.suggestedDeployKind && (
                    <div className="mt-2 text-xs text-slate-500 flex items-center gap-1">
                      <Rocket className="w-3 h-3" />
                      deploy sugerido: {m.metaJson.suggestedDeployKind}
                    </div>
                  )}
                </div>
              ))}
              {sending && liveSteps.length > 0 && (
                <div className="space-y-1.5 mx-2">
                  {liveSteps.map((s) =>
                    s.kind === 'text' ? (
                      <div
                        key={s.id}
                        className="rounded-xl px-4 py-3 text-sm whitespace-pre-wrap bg-amber-500/5 border border-amber-500/10 text-slate-200 mr-4"
                      >
                        {s.text}
                        {s.streaming && <span className="inline-block w-2 h-4 ml-0.5 align-text-bottom bg-amber-400/80 animate-pulse" />}
                      </div>
                    ) : (
                      <details
                        key={s.id}
                        className="rounded-lg bg-slate-800/40 border border-slate-700/70 text-xs font-mono text-slate-400 mx-4"
                      >
                        <summary className="px-3 py-1.5 cursor-pointer flex items-center gap-2">
                          {s.done ? (
                            <span className="text-emerald-400">✓</span>
                          ) : (
                            <Loader2 className="w-3 h-3 animate-spin text-amber-400" />
                          )}
                          <span className="text-amber-300">{s.name}</span>
                          <span className="truncate">{s.input}</span>
                        </summary>
                        {s.output && (
                          <pre className="px-3 pb-2 whitespace-pre-wrap max-h-60 overflow-auto text-[11px]">
                            {s.output}
                          </pre>
                        )}
                      </details>
                    ),
                  )}
                </div>
              )}
              {sending && (
                <div className="flex items-center gap-2 text-amber-400 text-sm">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  ANVIL…{liveModel ? <span className="text-xs text-slate-500">{liveModel}</span> : null}
                </div>
              )}
              {interrupted && !sending && (
                <div className="text-xs text-amber-200/90 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                  {t(
                    'El último turno se interrumpió (reinicio del servidor o conexión perdida). Lo hecho está en el workspace — escribe «continúa» para seguir.',
                    'O último turno foi interrompido (reinício do servidor ou ligação perdida). O que foi feito está no workspace — escreve «continua» para seguir.',
                    'The last turn was interrupted (server restart or lost connection). Work so far is in the workspace — type “continue” to resume.',
                  )}
                </div>
              )}
              <div ref={bottomRef} />
            </div>
            {todos.length > 0 && (
              <div className="border-t border-slate-800 px-4 py-2 max-h-40 overflow-y-auto">
                <p className="text-[10px] uppercase text-slate-500 flex items-center gap-1.5 mb-1">
                  <ListTodo className="w-3 h-3 text-amber-400" />
                  {t('Plan', 'Plano', 'Plan')} · {todos.filter((x) => x.status === 'completed').length}/{todos.length}
                </p>
                <ul className="space-y-0.5">
                  {todos.map((td, i) => (
                    <li
                      key={i}
                      className={`text-xs flex items-start gap-2 ${
                        td.status === 'completed'
                          ? 'text-slate-500 line-through'
                          : td.status === 'in_progress'
                            ? 'text-amber-200'
                            : td.status === 'cancelled'
                              ? 'text-slate-600 line-through'
                              : 'text-slate-300'
                      }`}
                    >
                      {td.status === 'completed' ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-px" />
                      ) : td.status === 'in_progress' ? (
                        <Loader2
                          className={`w-3.5 h-3.5 text-amber-400 shrink-0 mt-px ${sending ? 'animate-spin' : ''}`}
                        />
                      ) : (
                        <Circle className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-px" />
                      )}
                      {td.content}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="border-t border-slate-800 p-3 space-y-2">
              <div className="flex items-center gap-2 text-xs text-slate-400 flex-wrap">
                <span className="text-slate-500">{t('Modelo', 'Modelo', 'Model')}</span>
                <select
                  value={modelSelection}
                  onChange={(e) => setModelSelection(e.target.value)}
                  disabled={sending}
                  className="px-2 py-1 rounded-lg bg-slate-800 border border-slate-700 text-slate-200 text-xs"
                >
                  <option value="auto">
                    {t('Auto (eficiente)', 'Auto (eficiente)', 'Auto (efficient)')}
                  </option>
                  <option value="claude-haiku-4-5">Haiku</option>
                  <option value="claude-sonnet-4-6">Sonnet</option>
                  <option value="claude-opus-4-6">Opus</option>
                </select>
                <span className="text-slate-600">
                  {t(
                    'Auto usa Haiku para explorar e Sonnet/Opus para implementar ou corrigir.',
                    'Auto usa Haiku para explorar e Sonnet/Opus para implementar ou corrigir.',
                    'Auto uses Haiku to explore and Sonnet/Opus to implement or fix.',
                  )}
                </span>
              </div>
              <div className="flex gap-2 relative">
              {mention && mention.items.length > 0 && (
                <div className="absolute bottom-full left-0 mb-1 w-full max-w-xl max-h-56 overflow-y-auto rounded-xl border border-slate-700 bg-slate-900 shadow-xl z-10">
                  {mention.items.map((f, i) => (
                    <button
                      key={f}
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickMention(f);
                      }}
                      className={`block w-full text-left px-3 py-1.5 text-xs font-mono truncate ${
                        i === mention.index ? 'bg-amber-500/15 text-amber-200' : 'text-slate-300 hover:bg-slate-800'
                      }`}
                    >
                      {f}
                    </button>
                  ))}
                </div>
              )}
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => {
                  setInput(e.target.value);
                  updateMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
                }}
                onKeyDown={(e) => {
                  if (mention && mention.items.length > 0) {
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                      e.preventDefault();
                      const n = mention.items.length;
                      setMention({ ...mention, index: (mention.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
                      return;
                    }
                    if (e.key === 'Enter' || e.key === 'Tab') {
                      e.preventDefault();
                      pickMention(mention.items[mention.index]);
                      return;
                    }
                    if (e.key === 'Escape') {
                      setMention(null);
                      return;
                    }
                  }
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    sendMessage();
                  }
                }}
                onBlur={() => setTimeout(() => setMention(null), 150)}
                rows={2}
                placeholder={t(
                  'Pide un cambio… (@ruta para adjuntar un archivo)',
                  'Pede uma mudança… (@caminho para anexar um ficheiro)',
                  'Ask for a change… (@path to attach a file)',
                )}
                className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-xl text-sm text-white resize-none"
              />
              {sending ? (
                <button
                  onClick={stopAgent}
                  disabled={stopping}
                  title={t('Detener el agente', 'Parar o agente', 'Stop the agent')}
                  className="px-4 py-2 bg-red-700 hover:bg-red-600 text-white rounded-xl disabled:opacity-50"
                >
                  {stopping ? <Loader2 className="w-4 h-4 animate-spin" /> : <Square className="w-4 h-4" />}
                </button>
              ) : (
                <button
                  onClick={sendMessage}
                  disabled={!input.trim()}
                  className="px-4 py-2 bg-amber-600 hover:bg-amber-500 text-white rounded-xl disabled:opacity-50"
                >
                  <Send className="w-4 h-4" />
                </button>
              )}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'workspace' && isGitWorkspace(project.workspaceKind) && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-4 space-y-4">
          {!sessionId ? (
            <p className="text-sm text-slate-400">
              {t(
                'Abre o crea una sesión: cada sesión tiene su clon git y su branch anvil/<sesión>.',
                'Abre ou cria uma sessão: cada sessão tem o seu clone git e branch anvil/<sessão>.',
                'Open or create a session: each session has its own git clone and anvil/<session> branch.',
              )}
            </p>
          ) : wsEnabled === false ? (
            <p className="text-sm text-slate-400">
              {t(
                'Runner no configurado en el servidor (ANVIL_RUNNER_URL). Usa Ficheiros/GitHub.',
                'Runner não configurado no servidor (ANVIL_RUNNER_URL). Usa Ficheiros/GitHub.',
                'Runner not configured on server (ANVIL_RUNNER_URL). Use Files/GitHub.',
              )}
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h3 className="font-semibold text-white flex items-center gap-2">
                  <GitBranch className="w-4 h-4 text-amber-400" />
                  <span className="font-mono text-sm">{wsStatus?.branch || '…'}</span>
                  {wsStatus && (
                    <span className="text-xs text-slate-500 font-normal">
                      ← {wsStatus.baseBranch} · {wsStatus.head.slice(0, 8)}
                      {wsStatus.behind ? ` · ${wsStatus.behind} behind` : ''}
                      {wsStatus.deps?.state ? ` · deps ${wsStatus.deps.state}` : ''}
                    </span>
                  )}
                </h3>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => loadWorkspace(sessionId)}
                    disabled={wsBusy !== null}
                    className="px-3 py-1.5 text-xs rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                  >
                    {wsBusy === 'status' ? <Loader2 className="w-3 h-3 animate-spin" /> : t('Actualizar', 'Atualizar', 'Refresh')}
                  </button>
                  <button
                    type="button"
                    onClick={() => loadDiff()}
                    disabled={wsBusy !== null}
                    className="px-3 py-1.5 text-xs rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50"
                  >
                    {wsBusy === 'diff' ? '…' : 'Diff'}
                  </button>
                </div>
              </div>
              {wsBusy === 'status' && !wsStatus && (
                <p className="text-xs text-slate-500">
                  {t(
                    'Preparando clon git (primera vez ~30 s)…',
                    'A preparar clone git (primeira vez ~30 s)…',
                    'Preparing git clone (first time ~30 s)…',
                  )}
                </p>
              )}
              {wsStatus && (
                <div className="space-y-1">
                  <p className="text-[10px] uppercase text-slate-500">
                    {t('Archivos cambiados', 'Ficheiros alterados', 'Changed files')} ({wsStatus.changedFiles.length})
                  </p>
                  {wsStatus.changedFiles.length === 0 && (
                    <p className="text-xs text-slate-500">{t('Sin cambios', 'Sem alterações', 'No changes')}</p>
                  )}
                  {wsStatus.changedFiles.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      onClick={() => loadDiff(f.path)}
                      className="block w-full text-left text-xs font-mono text-slate-300 hover:text-amber-300"
                    >
                      <span
                        className={`inline-block w-5 ${
                          f.status === 'A' ? 'text-emerald-400' : f.status === 'D' ? 'text-red-400' : 'text-amber-400'
                        }`}
                      >
                        {f.status}
                      </span>
                      {f.path}
                    </button>
                  ))}
                </div>
              )}
              {wsDiff && (
                <pre className="text-xs font-mono bg-slate-950 border border-slate-800 rounded-xl p-3 max-h-[55vh] overflow-auto">
                  {wsDiff.split('\n').map((line, i) => (
                    <div key={i} className={diffLineClass(line)}>
                      {line || ' '}
                    </div>
                  ))}
                </pre>
              )}
              {isOwner && (
                <AnvilTerminal
                  sessionId={sessionId}
                  labels={{
                    title: 'Terminal (owners)',
                    connecting: t('Conectando…', 'A ligar…', 'Connecting…'),
                    closed: t('Terminal cerrado.', 'Terminal fechado.', 'Terminal closed.'),
                    reconnect: t('Reconectar', 'Religar', 'Reconnect'),
                    restart: t('Reiniciar', 'Reiniciar', 'Restart'),
                    hint: t(
                      'Shell persistente en el workspace de esta sesión (cwd confinado; se cierra tras 20 min inactivo).',
                      'Shell persistente no workspace desta sessão (cwd confinado; fecha após 20 min inativo).',
                      'Persistent shell in this session workspace (confined cwd; closes after 20 min idle).',
                    ),
                  }}
                />
              )}
            </>
          )}
        </div>
      )}

      {tab === 'preview' && isGitWorkspace(project.workspaceKind) && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-4 space-y-4">
          {!sessionId ? (
            <p className="text-sm text-slate-400">
              {t(
                'Abre o crea una sesión: la vista previa muestra los cambios de esa sesión antes de publicar.',
                'Abre ou cria uma sessão: o preview mostra as alterações dessa sessão antes de publicar.',
                'Open or create a session: the preview shows that session’s changes before publishing.',
              )}
            </p>
          ) : livePreview && !livePreview.enabled ? (
            <p className="text-sm text-slate-400">
              {t(
                'Vista previa en vivo desactivada en este servidor (ANVIL_PREVIEW_ENABLED).',
                'Preview ao vivo desactivado neste servidor (ANVIL_PREVIEW_ENABLED).',
                'Live preview is disabled on this server (ANVIL_PREVIEW_ENABLED).',
              )}
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h3 className="font-semibold text-white flex items-center gap-2">
                  <MonitorPlay className="w-4 h-4 text-amber-400" />
                  {t('Vista previa en vivo', 'Preview ao vivo', 'Live preview')}
                  <span
                    className={`text-[10px] uppercase px-2 py-0.5 rounded-full ${
                      previewPhase === 'running'
                        ? 'bg-emerald-500/15 text-emerald-300'
                        : previewPhase === 'error'
                          ? 'bg-red-500/15 text-red-300'
                          : 'bg-slate-700 text-slate-300'
                    }`}
                  >
                    {livePreview?.depsPending ? 'deps' : previewPhase || '…'}
                  </span>
                </h3>
                <div className="flex gap-2 flex-wrap items-center">
                  <div className="flex rounded-lg border border-slate-700 overflow-hidden text-[11px]">
                    {(
                      [
                        ['build', t('App completa (build)', 'App completa (build)', 'Full app (build)')],
                        ['dev', t('Rápido (dev)', 'Rápido (dev)', 'Fast (dev)')],
                      ] as const
                    ).map(([m, label]) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setPreviewMode(m)}
                        disabled={previewBusy}
                        className={`px-2.5 py-1.5 ${
                          previewMode === m ? 'bg-amber-600/80 text-white' : 'text-slate-400 hover:bg-slate-800'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {previewPhase === 'running' || previewWaiting ? (
                    <>
                      <button
                        type="button"
                        onClick={() => previewAction('restart')}
                        disabled={previewBusy}
                        className="px-3 py-1.5 text-xs rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                      >
                        {t('Reiniciar', 'Reiniciar', 'Restart')}
                      </button>
                      <button
                        type="button"
                        onClick={() => previewAction('stop')}
                        disabled={previewBusy}
                        className="px-3 py-1.5 text-xs rounded-lg border border-red-500/40 text-red-300 hover:bg-red-500/10 disabled:opacity-50"
                      >
                        {t('Detener', 'Parar', 'Stop')}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => previewAction('start')}
                      disabled={previewBusy}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50"
                    >
                      {previewBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <MonitorPlay className="w-3 h-3" />}
                      {t('Iniciar vista previa', 'Iniciar preview', 'Start preview')}
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs text-slate-500">
                {previewMode === 'build'
                  ? t(
                      'Compila la app completa de esta sesión (build de producción, incluye /hub; incremental ~3–5 min, la primera ~8–10 min) con una base de datos de staging desechable. Espera si hay un verify o un deploy en curso. Una sola vista previa a la vez; se detiene tras',
                      'Compila a app completa desta sessão (build de produção, inclui /hub; incremental ~3–5 min, a primeira ~8–10 min) com uma base de dados de staging descartável. Espera se houver um verify ou um deploy em curso. Um só preview de cada vez; pára após',
                      'Builds this session’s whole app (production build, includes /hub; incremental ~3–5 min, first one ~8–10 min) against a disposable staging database. Waits while a verify or a deploy is running. One preview at a time; stops after',
                    )
                  : t(
                      'Modo rápido (next dev): bueno para páginas públicas; /hub no cabe en la memoria del servidor. Base de datos de staging desechable. Se detiene tras',
                      'Modo rápido (next dev): bom para páginas públicas; /hub não cabe na memória do servidor. Base de dados de staging descartável. Pára após',
                      'Fast mode (next dev): good for public pages; /hub does not fit in the server’s memory. Disposable staging database. Stops after',
                    )}{' '}
                {livePreview?.preview?.idleTimeoutMin ?? 20} min {t('sin uso.', 'sem uso.', 'idle.')}
              </p>
              {livePreview?.depsPending && (
                <p className="text-xs text-amber-200/80 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                  {t(
                    'Instalando dependencias del workspace (primera vez ~3–8 min). Pulsa «Iniciar» de nuevo en unos minutos.',
                    'A instalar dependências do workspace (primeira vez ~3–8 min). Carrega «Iniciar» de novo dentro de alguns minutos.',
                    'Installing workspace dependencies (first time ~3–8 min). Press Start again in a few minutes.',
                  )}
                </p>
              )}
              {livePreview?.preview?.otherSessionActive && (
                <p className="text-xs text-slate-400">
                  {t(
                    'Otra sesión tiene la vista previa activa; iniciar aquí la detiene.',
                    'Outra sessão tem o preview activo; iniciar aqui pára-o.',
                    'Another session has the preview running; starting here stops it.',
                  )}
                </p>
              )}
              {livePreview?.preview?.stopReason && previewPhase === 'idle' && (
                <p className="text-xs text-slate-500">
                  {t('Última parada:', 'Última paragem:', 'Last stop:')} {livePreview.preview.stopReason}
                </p>
              )}
              {livePreview?.preview?.error && (
                <pre className="text-xs font-mono bg-red-500/10 border border-red-500/20 rounded-xl p-3 text-red-200 whitespace-pre-wrap max-h-48 overflow-auto">
                  {livePreview.preview.error}
                </pre>
              )}
              {previewWaiting && !previewBuild && (
                <p className="text-xs text-amber-300 flex items-center gap-2">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  {previewPhase === 'preparing'
                    ? t(
                        'Preparando la base de datos de staging…',
                        'A preparar a base de dados de staging…',
                        'Preparing the staging database…',
                      )
                    : t('Compilando (1–3 min la primera vez)…', 'A compilar (1–3 min na primeira vez)…', 'Compiling (1–3 min the first time)…')}
                </p>
              )}
              {previewWaiting && previewBuild && (
                <div className="space-y-1.5 rounded-xl border border-amber-500/20 bg-amber-500/5 p-3">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-2 text-amber-200">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      {previewBuild.label}
                      {previewBuild.pages ? ` (${previewBuild.pages.done}/${previewBuild.pages.total})` : ''}
                      {previewBuild.startedAt ? (previewBuild.warm ? ' · incremental' : ' · cold') : ''}
                    </span>
                    {previewBuild.startedAt ? (
                      <span className="text-slate-400 font-mono">
                        {fmtDuration(previewBuild.elapsedSec)} ·{' '}
                        {previewBuild.overdue
                          ? t('tardando más de lo normal', 'a demorar mais do que o normal', 'taking longer than usual')
                          : `~${fmtDuration(previewBuild.etaSec ?? 0)} ${t('restantes', 'restantes', 'left')}`}
                      </span>
                    ) : null}
                  </div>
                  {previewBuild.startedAt ? (
                    <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-amber-500 transition-all duration-700"
                        style={{ width: `${Math.round(Math.max(0.02, previewBuild.progress) * 100)}%` }}
                      />
                    </div>
                  ) : null}
                  {previewPhase === 'waiting' && previewBuild.waitReason && (
                    <p className="text-[11px] text-slate-400">{previewBuild.waitReason}</p>
                  )}
                  {livePreview?.preview?.logTail && (
                    <pre className="font-mono text-[10px] text-slate-400 whitespace-pre-wrap max-h-24 overflow-hidden">
                      {livePreview.preview.logTail.split('\n').filter((l) => l.trim() && !/^\d\d:\d\d:\d\d\s+at /.test(l)).slice(-5).join('\n')}
                    </pre>
                  )}
                </div>
              )}
              {previewMetrics && (previewPhase === 'running' || previewWaiting) && (
                <p className="text-[11px] text-slate-500">
                  {t('Último build:', 'Último build:', 'Last build:')} {fmtDuration(previewMetrics.buildSec)}
                  {previewMetrics.warm ? ' (incremental)' : ' (cold)'}
                  {previewMetrics.reused ? ` · ${t('reutilizado, sin cambios', 'reutilizado, sem alterações', 'reused, no changes')}` : ''} ·{' '}
                  {t('pico', 'pico', 'peak')} {previewMetrics.peakMb} MB
                  {previewMetrics.minHostAvailMb != null
                    ? ` · ${t('RAM libre mín. del servidor', 'RAM livre mín. do servidor', 'min server free RAM')} ${previewMetrics.minHostAvailMb} MB`
                    : ''}
                  {previewMetrics.runMb != null ? ` · ${t('en ejecución', 'a correr', 'running')} ${previewMetrics.runMb} MB` : ''}
                </p>
              )}
              {previewPhase === 'running' && (
                <div className="space-y-2">
                  {livePreview?.preview?.login && (
                    <p className="text-xs text-slate-400">
                      {t('Login de la vista previa:', 'Login do preview:', 'Preview login:')}{' '}
                      <span className="font-mono text-slate-200">{livePreview.preview.login.email}</span> ·{' '}
                      <span className="font-mono text-slate-200">{livePreview.preview.login.password}</span>
                    </p>
                  )}
                  <div className="flex gap-2 flex-wrap">
                    <input
                      value={previewPath}
                      onChange={(e) => setPreviewPath(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') showPreviewPath();
                      }}
                      placeholder="/hub"
                      className="flex-1 min-w-[160px] px-3 py-1.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-100 font-mono"
                    />
                    <button
                      type="button"
                      onClick={showPreviewPath}
                      className="px-3 py-1.5 text-xs rounded-lg bg-slate-700 text-white hover:bg-slate-600"
                    >
                      {t('Ir', 'Ir', 'Go')}
                    </button>
                    <button
                      type="button"
                      onClick={openPreviewTab}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-amber-500/30 text-amber-300 hover:bg-amber-500/10"
                    >
                      <ExternalLink className="w-3 h-3" />
                      {t('Abrir en pestaña', 'Abrir em separador', 'Open in new tab')}
                    </button>
                  </div>
                  {previewFrame && (
                    <iframe
                      src={previewFrame}
                      title="ANVIL preview"
                      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                      className="w-full h-[70vh] rounded-xl border border-slate-700 bg-white"
                    />
                  )}
                  <p className="text-[11px] text-slate-500">
                    {t(
                      'Si el iframe no inicia sesión (cookies de terceros bloqueadas), usa «Abrir en pestaña».',
                      'Se o iframe não fizer login (cookies de terceiros bloqueados), usa «Abrir em separador».',
                      'If login fails inside the iframe (third-party cookies blocked), use “Open in new tab”.',
                    )}
                  </p>
                </div>
              )}
              {(livePreview?.preview?.errors?.length ?? 0) > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-red-300">
                    {t('Errores recientes', 'Erros recentes', 'Recent errors')} ({livePreview?.preview?.errors.length})
                  </summary>
                  <pre className="mt-2 font-mono bg-slate-950 border border-slate-800 rounded-xl p-3 text-red-200 whitespace-pre-wrap max-h-60 overflow-auto">
                    {livePreview?.preview?.errors.join('\n')}
                  </pre>
                </details>
              )}
              {livePreview?.preview?.logTail && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-slate-400">Log</summary>
                  <pre className="mt-2 font-mono bg-slate-950 border border-slate-800 rounded-xl p-3 text-slate-300 whitespace-pre-wrap max-h-72 overflow-auto">
                    {livePreview.preview.logTail}
                  </pre>
                </details>
              )}
            </>
          )}
        </div>
      )}

      {tab === 'files' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-4 space-y-4">
          {!isFileWorkspace(project.workspaceKind) ? (
            <p className="text-sm text-slate-400">
              {t(
                'Este proyecto no tiene working copy de archivos.',
                'Este projeto não tem working copy de ficheiros.',
                'This project has no file working copy.',
              )}
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <h3 className="font-semibold text-white flex items-center gap-2">
                  <FolderTree className="w-4 h-4 text-amber-400" />
                  {isGitWorkspace(project.workspaceKind)
                    ? t('Working copy (Git)', 'Working copy (Git)', 'Working copy (Git)')
                    : 'Sandbox'}
                </h3>
                <div className="flex gap-2 flex-wrap">
                  {project.workspaceKind === 'sandbox' && (
                    <>
                      <button
                        type="button"
                        onClick={buildPreview}
                        disabled={buildingPreview || files.length === 0}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50"
                      >
                        {buildingPreview ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Rocket className="w-3 h-3" />
                        )}
                        {t('Build preview', 'Build preview', 'Build preview')}
                      </button>
                      {previewUrl && (
                        <a
                          href={previewUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-amber-500/30 text-amber-300 hover:bg-amber-500/10"
                        >
                          <ExternalLink className="w-3 h-3" />
                          Open
                        </a>
                      )}
                    </>
                  )}
                  {isGitWorkspace(project.workspaceKind) && (
                    <button
                      type="button"
                      onClick={() => setTab('git')}
                      className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800"
                    >
                      <GitBranch className="w-3 h-3" />
                      GitHub
                    </button>
                  )}
                </div>
              </div>
              {isGitWorkspace(project.workspaceKind) && files.length === 0 && (
                <p className="text-xs text-amber-200/80 bg-amber-500/10 border border-amber-500/20 rounded-lg px-3 py-2">
                  {t(
                    'Sincroniza desde GitHub en la pestaña GitHub (hasta ~120 archivos bajo repoPath).',
                    'Sincroniza do GitHub no separador GitHub (até ~120 ficheiros sob repoPath).',
                    'Sync from GitHub on the GitHub tab (up to ~120 files under repoPath).',
                  )}
                </p>
              )}
              <div className="flex gap-2">
                <input
                  value={newFilePath}
                  onChange={(e) => setNewFilePath(e.target.value)}
                  placeholder="path/file.ext"
                  className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white font-mono"
                />
                <button
                  type="button"
                  onClick={createFile}
                  className="px-3 py-2 bg-slate-700 text-white rounded-lg text-sm hover:bg-slate-600"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-[220px_1fr] gap-3 min-h-[50vh]">
                <div className="bg-slate-800/40 rounded-xl border border-slate-800 p-2 max-h-[60vh] overflow-y-auto space-y-0.5">
                  {filesLoading && (
                    <div className="flex justify-center py-6">
                      <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                    </div>
                  )}
                  {!filesLoading && files.length === 0 && (
                    <p className="text-xs text-slate-500 px-2 py-4">
                      {t('Sin archivos', 'Sem ficheiros', 'No files')}
                    </p>
                  )}
                  {files.map((f) => (
                    <div
                      key={f.id}
                      className={`flex items-center gap-1 rounded-lg group ${
                        selectedPath === f.path ? 'bg-amber-500/15' : 'hover:bg-slate-800'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => openFile(f.path)}
                        className="flex-1 text-left px-2 py-1.5 text-xs font-mono text-slate-300 truncate"
                      >
                        <FileCode2 className="w-3 h-3 inline mr-1 text-amber-400/70" />
                        {f.path}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteFile(f.path)}
                        className="opacity-0 group-hover:opacity-100 p-1.5 text-slate-500 hover:text-red-400"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="flex flex-col bg-slate-800/30 rounded-xl border border-slate-800 min-h-[50vh]">
                  {selectedPath ? (
                    <>
                      <div className="flex items-center justify-between px-3 py-2 border-b border-slate-800">
                        <span className="text-xs font-mono text-amber-300">{selectedPath}</span>
                        <button
                          type="button"
                          onClick={saveFile}
                          disabled={!fileDirty || savingFile}
                          className="px-2.5 py-1 text-xs rounded-lg bg-amber-600 text-white disabled:opacity-40"
                        >
                          {savingFile ? '…' : t('Guardar', 'Guardar', 'Save')}
                        </button>
                      </div>
                      <textarea
                        value={fileContent}
                        onChange={(e) => {
                          setFileContent(e.target.value);
                          setFileDirty(true);
                        }}
                        className="flex-1 w-full p-3 bg-transparent text-sm text-slate-200 font-mono resize-none focus:outline-none min-h-[40vh]"
                        spellCheck={false}
                      />
                    </>
                  ) : (
                    <p className="text-sm text-slate-500 text-center py-16">
                      {t(
                        'Selecciona o crea un archivo',
                        'Selecciona ou cria um ficheiro',
                        'Select or create a file',
                      )}
                    </p>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {tab === 'test' && isFileWorkspace(project.workspaceKind) && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-4">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-amber-400" />
            {t('Entorno de prueba', 'Ambiente de teste', 'Test environment')}
          </h3>
          <p className="text-sm text-slate-400">
            {t(
              'Verify estático antes de publicar. En producción dispara CI; en dev local usa tsc si ANVIL_ALLOW_LOCAL_VERIFY=1.',
              'Verify estático antes de publicar. Em produção dispara CI; em dev local usa tsc se ANVIL_ALLOW_LOCAL_VERIFY=1.',
              'Static verify before publish. On prod dispatches CI; locally runs tsc if ANVIL_ALLOW_LOCAL_VERIFY=1.',
            )}
          </p>
          {prewarmRunning && (
            <p className="text-xs text-amber-200">
              {t(
                'preparando cache… el primer verify espera a que termine el typecheck en segundo plano.',
                'preparando cache… o primeiro verify espera o typecheck em segundo plano terminar.',
                'preparing cache… the first verify waits for the background typecheck to finish.',
              )}
            </p>
          )}
          <div className="flex flex-wrap gap-2 items-center">
            <button
              type="button"
              onClick={() => runVerify('typecheck')}
              disabled={gitBusy === 'verify'}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50 text-sm"
            >
              {gitBusy === 'verify' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              Typecheck (apps/web)
            </button>
            {verifyOk === true && (
              <span className="text-xs text-emerald-400 px-2 py-1 rounded-full bg-emerald-500/10 ring-1 ring-emerald-500/30">
                OK verify
              </span>
            )}
            {verifyOk === false && (
              <span className="text-xs text-red-400 px-2 py-1 rounded-full bg-red-500/10 ring-1 ring-red-500/30">
                Verify pendente / falhou
              </span>
            )}
          </div>
          {project.workspaceKind === 'sandbox' && previewUrl && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 text-sm text-amber-300 hover:underline"
            >
              <ExternalLink className="w-3 h-3" />
              Preview estático
            </a>
          )}
          {verifyLog && (
            <pre className="text-xs font-mono bg-slate-950 border border-slate-800 rounded-xl p-4 max-h-[50vh] overflow-auto text-slate-300 whitespace-pre-wrap">
              {verifyLog}
            </pre>
          )}
        </div>
      )}

      {tab === 'publish' && isFileWorkspace(project.workspaceKind) && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-5">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Upload className="w-4 h-4 text-amber-400" />
            {t('Publicar', 'Publicar', 'Publish')}
          </h3>
          {publishGate && (
            <div
              className={`text-sm rounded-xl px-4 py-3 border ${
                publishGate.ok
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
                  : 'bg-red-500/10 border-red-500/30 text-red-200'
              }`}
            >
              {publishGate.ok
                ? t('Checklist OK — pode publicar', 'Checklist OK — pode publicar', 'Checklist OK — ready to publish')
                : t('Bloqueado:', 'Bloqueado:', 'Blocked:')}
              {!publishGate.ok && (
                <ul className="list-disc ml-5 mt-1 text-xs">
                  {publishGate.blockedReasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              )}
              {publishGate.warnings?.length > 0 && (
                <p className="text-xs text-amber-200/80 mt-2">{publishGate.warnings.join(' · ')}</p>
              )}
            </div>
          )}
          {isOwner && (
            <label className="flex items-center gap-2 text-xs text-slate-400">
              <input
                type="checkbox"
                checked={verifyOverride}
                onChange={(e) => setVerifyOverride(e.target.checked)}
              />
              {t(
                'Override verify (owners, usar com cuidado)',
                'Override verify (owners, usar com cuidado)',
                'Override verify (owners only)',
              )}
            </label>
          )}
          <input
            value={prTitle}
            onChange={(e) => setPrTitle(e.target.value)}
            placeholder={t('Título PR (opcional)', 'Título PR (opcional)', 'PR title (optional)')}
            className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white"
          />
          {wsEnabled && sessionId ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                {t(
                  'Sesión actual → commit en',
                  'Sessão actual → commit em',
                  'Current session → commit on',
                )}{' '}
                <span className="font-mono text-amber-300">{wsStatus?.branch || `anvil/${sessionId}`}</span>
                {' · '}
                {wsStatus?.changedFiles.length ?? 0} {t('archivos', 'ficheiros', 'files')}.{' '}
                {t(
                  'Si no hay verify del contenido actual, Publicar ejecuta typecheck + tests relevantes primero. Integra main antes del PR (para en conflicto, sin pérdida). Merge + Deploy hace squash a main y dispara Ship (Contabo).',
                  'Se não houver verify do conteúdo actual, Publicar corre typecheck + testes relevantes primeiro. Integra main antes do PR (pára em conflito, sem perda). Merge + Deploy faz squash para main e dispara Ship (Contabo).',
                  'Without a verify of the current content, Publish runs typecheck + relevant tests first. Merges main before the PR (stops on conflict, no data loss). Merge + Deploy squashes into main and triggers Ship (Contabo).',
                )}
              </p>
              {prState && (
                <div className="text-sm bg-slate-800/60 rounded-xl px-4 py-3 border border-slate-700 space-y-1">
                  <a href={prState.url} target="_blank" rel="noreferrer" className="text-amber-400 hover:underline">
                    PR #{prState.number}
                  </a>
                  <p className="text-xs text-slate-400">
                    {prStateLabel(prState.state, locale === 'pt' || locale === 'en' ? locale : 'es')}
                    {prState.title ? ` · ${prState.title}` : ''}
                  </p>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => publishWorkspace('pr')}
                  disabled={!isOwner || gitBusy === 'publish' || prState?.state === 'merged'}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50 text-sm"
                >
                  {gitBusy === 'publish' ? <Loader2 className="w-4 h-4 animate-spin" /> : <GitBranch className="w-4 h-4" />}
                  {prState?.state === 'open'
                    ? t('Actualizar PR', 'Atualizar PR', 'Update PR')
                    : prState?.state === 'closed'
                      ? t('Abrir PR nueva', 'Abrir PR nova', 'Open new PR')
                      : t('Abrir PR', 'Abrir PR', 'Open PR')}
                </button>
                <button
                  type="button"
                  onClick={() => publishWorkspace('merge_ship')}
                  disabled={!isOwner || gitBusy === 'publish' || !canMergeOpenPr(prState?.state)}
                  className="flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-700 text-white hover:bg-emerald-600 disabled:opacity-50 text-sm"
                >
                  <Rocket className="w-4 h-4" />
                  {t('Merge + Deploy prod', 'Merge + Deploy prod', 'Merge + Deploy prod')}
                </button>
                <button
                  type="button"
                  onClick={() => loadPublishGate()}
                  disabled={gitBusy === 'publish'}
                  className="px-3 py-2 rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800 disabled:opacity-50 text-sm"
                >
                  {t('Actualizar estado', 'Atualizar estado', 'Refresh state')}
                </button>
              </div>
              {publishResult && (
                <div className="text-sm bg-slate-800/60 rounded-xl px-4 py-3 border border-slate-700 space-y-1">
                  {publishResult.prUrl && (
                    <a href={publishResult.prUrl} target="_blank" rel="noreferrer" className="text-amber-400 hover:underline">
                      PR #{publishResult.prNumber}
                    </a>
                  )}
                  <p className="text-xs text-slate-400">
                    {prState
                      ? prStateLabel(prState.state, locale === 'pt' || locale === 'en' ? locale : 'es')
                      : publishResult.merged
                        ? 'merged ✓'
                        : t('PR abierta (no merged)', 'PR aberta (não merged)', 'PR open (not merged)')}
                    {publishResult.deployed ? ' · deploy Contabo disparado (10–20 min)' : ''}
                  </p>
                </div>
              )}
            </div>
          ) : isGitWorkspace(project.workspaceKind) ? (
            <button
              type="button"
              onClick={publishPipeline}
              disabled={!isOwner || gitBusy === 'publish'}
              className="flex items-center gap-2 px-4 py-2 rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50 text-sm"
            >
              {gitBusy === 'publish' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
              {t('Publicar (PR + Ship)', 'Publicar (PR + Ship)', 'Publish (PR + Ship)')}
            </button>
          ) : (
            <p className="text-sm text-slate-500">
              {t(
                'Sandbox: usa Deploy → preview. Git PR só em monorepo.',
                'Sandbox: usa Deploy → preview. Git PR só em monorepo.',
                'Sandbox: use Deploy → preview. Git PR for monorepo only.',
              )}
            </p>
          )}
        </div>
      )}

      {tab === 'git' && isGitWorkspace(project.workspaceKind) && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-5">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-amber-400" />
            GitHub + Contabo
          </h3>
          <p className="text-sm text-slate-400">
            {t(
              '1) Sync → 2) edita en Ficheiros o chat → 3) PR → 4) Ship (webhook Contabo). Repo:',
              '1) Sync → 2) edita em Ficheiros ou chat → 3) PR → 4) Ship (webhook Contabo). Repo:',
              '1) Sync → 2) edit in Files or chat → 3) PR → 4) Ship (Contabo webhook). Repo:',
            )}{' '}
            <span className="font-mono text-amber-300/90">{project.repoUrl || '—'}</span>
            {project.repoPath ? (
              <span className="text-slate-500"> · path: {project.repoPath}</span>
            ) : null}
          </p>

          {project.agent?.memoryJson?.lastGit?.prUrl && (
            <div className="text-sm bg-slate-800/60 rounded-xl px-4 py-3 border border-slate-700">
              <p className="text-slate-300">
                {t('Última PR', 'Última PR', 'Last PR')}:{' '}
                <a
                  href={project.agent.memoryJson.lastGit.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-amber-400 hover:underline"
                >
                  #{project.agent.memoryJson.lastGit.prNumber ?? '—'}
                </a>
                {project.agent.memoryJson.lastGit.branch && (
                  <span className="text-slate-500 ml-2 font-mono text-xs">
                    {project.agent.memoryJson.lastGit.branch}
                  </span>
                )}
              </p>
            </div>
          )}

          <input
            value={prTitle}
            onChange={(e) => setPrTitle(e.target.value)}
            placeholder={t('Título do commit / PR (opcional)', 'Título do commit / PR (opcional)', 'Commit / PR title (optional)')}
            className="w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white"
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={syncFromGithub}
              disabled={gitBusy !== null}
              className="px-4 py-2 text-sm rounded-lg bg-slate-700 text-white hover:bg-slate-600 disabled:opacity-50"
            >
              {gitBusy === 'sync' ? '…' : t('Sync desde GitHub', 'Sync do GitHub', 'Sync from GitHub')}
            </button>
            {isOwner && (
              <>
                <button
                  type="button"
                  onClick={openGithubPr}
                  disabled={gitBusy !== null}
                  className="px-4 py-2 text-sm rounded-lg bg-amber-600 text-white hover:bg-amber-500 disabled:opacity-50"
                >
                  {gitBusy === 'pr' ? '…' : t('Abrir PR', 'Abrir PR', 'Open PR')}
                </button>
                <button
                  type="button"
                  onClick={() => shipToContabo(true)}
                  disabled={gitBusy !== null}
                  className="px-4 py-2 text-sm rounded-lg bg-emerald-700 text-white hover:bg-emerald-600 disabled:opacity-50"
                >
                  {gitBusy === 'ship' ? '…' : t('Ship (PR + deploy)', 'Ship (PR + deploy)', 'Ship (PR + deploy)')}
                </button>
                <button
                  type="button"
                  onClick={() => shipToContabo(false)}
                  disabled={gitBusy !== null}
                  className="px-4 py-2 text-sm rounded-lg border border-slate-600 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                >
                  {t('Só deploy main', 'Só deploy main', 'Deploy main only')}
                </button>
              </>
            )}
          </div>

          {project.agent?.memoryJson?.lastDeploy?.at && (
            <p className="text-xs text-slate-500">
              {t('Último deploy webhook', 'Último deploy webhook', 'Last deploy webhook')}:{' '}
              {new Date(project.agent.memoryJson.lastDeploy.at).toLocaleString()}
            </p>
          )}
        </div>
      )}

      {tab === 'deploy' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-4">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Rocket className="w-4 h-4 text-amber-400" />
            Deploy targets
          </h3>
          <p className="text-sm text-slate-400">
            {t(
              'Elige una vista previa primero; publica en producción cuando apruebes.',
              'Escolhe uma pré-visualização primeiro; publica em produção quando aprovares.',
              'Use a preview first; publish to production when you approve.',
            )}
          </p>
          <div className="space-y-2">
            {project.deployTargets.map((d) => (
              <div
                key={d.id}
                className="flex items-center justify-between bg-slate-800/50 rounded-lg px-4 py-3"
              >
                <div>
                  <div className="text-sm text-white">
                    {d.label}{' '}
                    <span className="text-xs text-slate-500">({d.kind})</span>
                  </div>
                  <div className="text-[10px] text-slate-500 uppercase">{d.status}</div>
                  {d.kind === 'preview' && d.configJson?.token && (
                    <a
                      href={`/api/lab/anvil/preview/${d.configJson.token}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs text-amber-400 hover:underline inline-flex items-center gap-1 mt-1"
                    >
                      <ExternalLink className="w-3 h-3" />
                      preview URL
                    </a>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {d.kind === 'preview' && project.workspaceKind === 'sandbox' && (
                    <button
                      type="button"
                      onClick={buildPreview}
                      disabled={buildingPreview}
                      className="text-xs text-amber-300 hover:text-amber-200"
                    >
                      {buildingPreview ? '…' : 'rebuild'}
                    </button>
                  )}
                  {d.isDefault ? (
                    <span className="text-[10px] text-amber-400">default</span>
                  ) : (
                    isOwner && (
                      <button
                        onClick={() => setDefaultTarget(d.id)}
                        className="text-xs text-slate-400 hover:text-amber-300"
                      >
                        set default
                      </button>
                    )
                  )}
                </div>
              </div>
            ))}
          </div>
          {isOwner && (
            <div className="flex gap-2 flex-wrap">
              <select
                value={newTarget.kind}
                onChange={(e) => setNewTarget({ ...newTarget, kind: e.target.value })}
                className="px-2 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white"
              >
                <option value="preview">preview</option>
                <option value="staging">staging</option>
                <option value="contabo">contabo</option>
                <option value="custom">custom</option>
              </select>
              <input
                value={newTarget.label}
                onChange={(e) => setNewTarget({ ...newTarget, label: e.target.value })}
                className="flex-1 min-w-[140px] px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white"
              />
              <button
                onClick={addDeployTarget}
                className="px-3 py-2 bg-amber-600 text-white rounded-lg text-sm"
              >
                {t('Añadir', 'Adicionar', 'Add')}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'members' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-4">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Users className="w-4 h-4 text-amber-400" />
            {t('Miembros del proyecto', 'Membros do projeto', 'Project members')}
          </h3>
          {project.members.map((m) => (
            <div
              key={m.id}
              className="flex items-center justify-between bg-slate-800/50 rounded-lg px-4 py-3"
            >
              <div className="text-sm text-slate-200">
                {m.email}{' '}
                <span className="text-xs text-slate-500">
                  {m.role} · {m.status}
                </span>
              </div>
              {isOwner && m.role !== 'owner' && (
                <button onClick={() => revokeMember(m.id)} className="text-slate-500 hover:text-red-400">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ))}
          {isOwner && (
            <div className="flex gap-2">
              <input
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                placeholder="email@..."
                className="flex-1 px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-sm text-white"
              />
              <button
                onClick={addMember}
                className="px-3 py-2 bg-amber-600 text-white rounded-lg text-sm"
              >
                {t('Añadir', 'Adicionar', 'Add')}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'settings' && (
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-6 space-y-3 text-sm">
          <h3 className="font-semibold text-white flex items-center gap-2">
            <Settings2 className="w-4 h-4 text-amber-400" />
            Política
          </h3>
          <Row label="slug" value={project.slug} />
          <Row label="visibility" value={project.visibility} />
          <Row label="relation" value={project.relation} />
          <Row label="workspace" value={project.workspaceKind} />
          <Row label="repo" value={project.repoUrl || '—'} />
          <Row
            label="allowedReuse"
            value={
              Array.isArray(project.allowedReuse) && project.allowedReuse.length
                ? project.allowedReuse.join(', ')
                : '(vazio)'
            }
          />
          {project.visibility === 'public_oss' && (
            <p className="text-amber-300/90 text-xs mt-2 bg-amber-500/10 rounded-lg px-3 py-2">
              OSS: o agente está bloqueado de ler/copiar o monorepo Etholys. Reuso só via API /
              allowedReuse / reimplementação.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-3 border-b border-slate-800/80 py-2">
      <span className="w-28 text-slate-500 shrink-0">{label}</span>
      <span className="text-slate-200 break-all">{value}</span>
    </div>
  );
}
