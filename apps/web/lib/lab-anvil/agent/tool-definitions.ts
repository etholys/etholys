import type { LlmClientToolDefinition } from '@/lib/llm-client';

/** Tools expostos ao modelo no loop ANVIL (MVP). */
export const ANVIL_AGENT_TOOLS: LlmClientToolDefinition[] = [
  {
    name: 'grep_search',
    description:
      'Procura regex (case-insensitive) no conteúdo dos ficheiros do working copy do projeto. Devolve até 40 correspondências.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Expressão regular (JavaScript).' },
        path_prefix: {
          type: 'string',
          description: 'Opcional: limitar a paths que começam com este prefixo.',
        },
        max_results: { type: 'number', description: 'Máximo de linhas (default 25, max 40).' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description: 'Lê um ficheiro do working copy. Paths conforme workspace (sandbox ou monorepo).',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relativo do ficheiro.' },
        offset: { type: 'number', description: 'Linha inicial (1-based), opcional.' },
        limit: { type: 'number', description: 'Número máximo de linhas (default 400).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description:
      'Cria ou substitui um ficheiro no working copy. Conteúdo completo. Respeita política (sem .env, node_modules, etc.).',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string', description: 'Conteúdo completo do ficheiro.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_dir',
    description: 'Lista ficheiros do working copy, opcionalmente filtrados por prefixo de path.',
    input_schema: {
      type: 'object',
      properties: {
        path_prefix: { type: 'string', description: 'Prefixo (ex: apps/web/lib/). Vazio = todos.' },
        limit: { type: 'number', description: 'Máximo de entradas (default 200).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_verify',
    description:
      'Corre verificação estática (typecheck/lint leve) no âmbito apps/web. Usa antes de sugerir Publish.',
    input_schema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['typecheck', 'lint'],
          description: 'typecheck = tsc --noEmit; lint só se permitido no servidor.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_workspace_status',
    description:
      'Resumo do projeto: workspace, repoPath, contagem de ficheiros, última verify, ficheiros bloqueados alterados, etc.',
    input_schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

/** Tools sobre um clone git real (anvil-runner), estilo Claude Code. Paths relativos à raiz do repo. */
export const ANVIL_RUNNER_TOOLS: LlmClientToolDefinition[] = [
  {
    name: 'read_file',
    description:
      'Read a file from the repo clone. Returns numbered lines (LINE|content). Use offset/limit for large files.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo-relative path, e.g. apps/web/lib/foo.ts' },
        offset: { type: 'number', description: '1-based start line (default 1)' },
        limit: { type: 'number', description: 'Max lines (default 800, max 2000)' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_file',
    description:
      'Exact string replacement in an existing file. old_string must match exactly once (include surrounding lines for uniqueness, keep indentation) unless replace_all=true. Prefer this over write_file for changes to existing files. Read the file first.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        old_string: { type: 'string', description: 'Exact text to replace (no line-number prefixes).' },
        new_string: { type: 'string', description: 'Replacement text.' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence (default false).' },
      },
      required: ['path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description: 'Create a new file or fully overwrite one with complete content. Creates parent dirs.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string', description: 'Full file content.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a single file from the repo clone.',
    input_schema: {
      type: 'object',
      properties: { path: { type: 'string' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_dir',
    description: 'List directory entries (dirs end with /). Skips .git, node_modules, .next.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory (default repo root).' },
        depth: { type: 'number', description: 'Recursion depth 1-4 (default 1).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'glob',
    description: 'Find files by glob pattern (ripgrep --files), e.g. "**/*anvil*.ts". Respects .gitignore.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        path: { type: 'string', description: 'Directory to search (default repo root).' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'grep',
    description:
      'Search file contents with ripgrep (Rust regex). Returns path:line:text. Use glob to filter files (e.g. "*.tsx") and path to scope the search.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
        path: { type: 'string', description: 'Directory or file (default repo root).' },
        glob: { type: 'string' },
        case_insensitive: { type: 'boolean' },
        context: { type: 'number', description: 'Context lines 0-5.' },
        files_only: { type: 'boolean', description: 'Only list matching file paths.' },
        max_results: { type: 'number', description: 'Max output lines (default 150).' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_command',
    description:
      'Run a bash command in the repo clone (isolated container, no prod secrets, no database). Use for git log/show, node scripts, tests (e.g. "cd apps/web && npx tsx --test tests/lab-anvil/*.test.ts"). Default timeout 120s (max 900s). Output is capped (tail kept). Do not start long-running servers.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string', description: 'Repo-relative working directory (default root).' },
        timeout_seconds: { type: 'number' },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'git_diff',
    description:
      'Show the diff of this session branch vs the base branch (includes uncommitted and new files). Optionally scope to a path.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        stat_only: { type: 'boolean' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_verify',
    description:
      'TypeScript typecheck of apps/web in this workspace (tsc --noEmit). Passes when no errors are in files you changed (pre-existing errors elsewhere are reported but ignored). Run after edits and fix failures before finishing.',
    input_schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'get_workspace_status',
    description: 'Branch, head, ahead/behind base, changed files, dependency cache state.',
    input_schema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

/** Live preview (só quando ANVIL_PREVIEW_ENABLED=1): build da sessão contra Postgres de staging. */
export const ANVIL_PREVIEW_TOOLS: LlmClientToolDefinition[] = [
  {
    name: 'start_preview',
    description:
      'Start (or restart) the live preview of this session against a disposable staging database, visible to the user in the Preview tab. Default mode "build" = production `next build` + `next start` of apps/web (whole app incl. /hub; incremental builds ~3-5 min, first cold build ~8-10 min; waits while a verify or production deploy is running). Mode "dev" = `next dev`, faster for public pages but /hub runs out of memory. Only one preview runs at a time (starting stops any other session). Returns immediately; poll preview_status (every ~60 s, not more often) until phase=running. Restart after further edits to rebuild.',
    input_schema: {
      type: 'object',
      properties: {
        restart: { type: 'boolean', description: 'Restart even if already running (rebuilds when files changed).' },
        mode: { type: 'string', enum: ['build', 'dev'], description: 'build (default, full app) or dev (fast, public pages only).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'preview_status',
    description:
      'Live preview state of this session: phase (idle|preparing|waiting|building|starting|running|error), build progress/ETA, recent compile/runtime errors and log tail.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'preview_fetch',
    description:
      'GET a path from the running preview (server-side) and return HTTP status, redirect location, a text snippet of the page and new server log lines (compile errors). Logged in as the preview demo admin by default (system admin of the demo company), so protected pages and APIs render; set anonymous=true to test the logged-out behaviour. Use to check that pages/API routes you changed compile and respond.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path starting with /, e.g. /lab/anvil or /api/forge/health' },
        anonymous: { type: 'boolean', description: 'Fetch without the demo login (default false).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
];

/** Plano visível ao utilizador (painel «Plano» no chat), estilo TodoWrite do Claude Code. */
export const ANVIL_TODO_TOOL: LlmClientToolDefinition = {
  name: 'todo_write',
  description:
    'Create or update the task plan shown to the user. Use it for multi-step work (3+ steps): write the full list each time, keep exactly one item in_progress while working, mark items completed as soon as they are done. Skip it for trivial one-step requests.',
  input_schema: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string', description: 'Short imperative description.' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed', 'cancelled'] },
          },
          required: ['content', 'status'],
          additionalProperties: false,
        },
      },
    },
    required: ['todos'],
    additionalProperties: false,
  },
};

export type AnvilTodo = { content: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled' };

const TODO_STATUSES = new Set(['pending', 'in_progress', 'completed', 'cancelled']);

export function normalizeTodos(input: unknown): AnvilTodo[] {
  const raw = (input as { todos?: unknown })?.todos;
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 30)
    .map((t) => {
      const o = (t || {}) as Record<string, unknown>;
      const status = TODO_STATUSES.has(String(o.status)) ? (String(o.status) as AnvilTodo['status']) : 'pending';
      return { content: String(o.content || '').trim().slice(0, 300), status };
    })
    .filter((t) => t.content);
}

/** Convidados (não owners) não correm comandos arbitrários; publicar já é só owners na API. */
export const ANVIL_OWNER_ONLY_TOOL_NAMES = new Set(['run_command']);

export function scopeToolsForRole(tools: LlmClientToolDefinition[], isOwner: boolean): LlmClientToolDefinition[] {
  return isOwner ? tools : tools.filter((t) => !ANVIL_OWNER_ONLY_TOOL_NAMES.has(t.name));
}

export const ANVIL_WRITE_TOOL_NAMES = new Set(['write_file', 'edit_file', 'delete_file']);
export const ANVIL_READ_ONLY_TOOL_NAMES = new Set([
  'grep_search',
  'grep',
  'glob',
  'read_file',
  'list_dir',
  'get_workspace_status',
  'git_diff',
  'preview_status',
  'preview_fetch',
]);