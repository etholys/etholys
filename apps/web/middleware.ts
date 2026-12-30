import { NextRequest, NextResponse } from 'next/server';
import { getToken } from 'next-auth/jwt';
import { isPublicForgePath } from '@/lib/forge/public-paths';
import { isPublicFundhubPath } from '@/lib/fundhub/public-paths';
import { apiPathToLicensedSystem, isApiLicenseExempt } from '@/lib/api-system-license-map';
import {
  defaultCourseOnlyHome,
  isApiAllowedForCourseOnlyUser,
  isPageAllowedForCourseOnlyUser,
} from '@/lib/forge/course-only-guard';
import {
  defaultStudioShareOnlyHome,
  isApiAllowedForStudioShareOnly,
  isPageAllowedForStudioShareOnly,
  type StudioShareTargetRef,
} from '@/lib/studio/share-guard';
import {
  defaultWorkShareOnlyHome,
  isApiAllowedForWorkShareOnly,
  isPageAllowedForWorkShareOnly,
  isPublicWorkSharePath,
} from '@/lib/work/share-guard';
import {
  defaultProjectGuestHome,
  isApiAllowedForProjectGuest,
  isPageAllowedForProjectGuest,
} from '@/lib/siep/project-guest-guard';
import {
  isEtholysToolPath,
  isHubShellPath,
  isPathAllowedForSystems,
  isPathAllowedForTools,
  isPrecommercialMode,
  type WorkspaceAccessMode,
} from '@/lib/platform-access';
import type { WorkspaceSystemKey, WorkspaceToolKey } from '@/lib/integrated-workspace-shared';
import { INTERNAL_SCOPE_FETCH_MS, isInternalApiPath, tokenMissingAccessClaims } from '@/lib/middleware-scope';

const PAGE_PREFIXES = [
  '/hub',
  '/dashboard',
  '/siep',
  '/tasks',
  '/reports',
  '/settings',
  '/team',
  '/templates',
  '/onboarding',
  '/finance',
  '/invoices',
  '/suppliers',
  '/hr',
  '/inventory',
  '/clients',
  '/planning',
  '/calculator',
  '/documents',
  '/chat',
  '/lab',
  '/acesso',
  '/studio',
];

/** Landing de convite Studio — tem de ser pública em fase precommercial. */
function isPublicStudioSharePath(pathname: string): boolean {
  return pathname === '/studio/shared' || pathname.startsWith('/studio/shared/');
}

function isProtectedPage(pathname: string): boolean {
  if (isPublicForgePath(pathname) || isPublicFundhubPath(pathname)) return false;
  if (isPublicStudioSharePath(pathname)) return false;
  if (isPublicWorkSharePath(pathname)) return false;
  return PAGE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

type AccessToken = {
  sub?: string;
  id?: string;
  forgeAccessMode?: string;
  allowedCourseIds?: string[];
  forgeHomePath?: string;
  workspaceAccessMode?: WorkspaceAccessMode;
  allowedSystems?: string[];
  allowedTools?: string[];
  workspaceHomePath?: string;
  platformAdmin?: boolean;
  studioAccessMode?: string;
  studioTargets?: StudioShareTargetRef[];
  studioHomePath?: string;
  workAccessMode?: string;
  workFolderIds?: string[];
  workHomePath?: string;
  siepAccessMode?: string;
  allowedProjectIds?: string[];
  siepHomePath?: string;
};

type ForgeScope = {
  mode: 'organization' | 'course_only';
  allowedCourseIds: string[];
  homePath: string;
};

type WorkspaceScope = {
  mode: WorkspaceAccessMode;
  allowedSystems: WorkspaceSystemKey[];
  allowedTools: WorkspaceToolKey[];
  homePath: string;
};

async function fetchInternal(req: NextRequest, pathAndQuery: string): Promise<Response | null> {
  try {
    const checkUrl = new URL(pathAndQuery, req.nextUrl.origin);
    const res = await fetch(checkUrl.toString(), {
      headers: { cookie: req.headers.get('cookie') ?? '' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(INTERNAL_SCOPE_FETCH_MS),
    });
    return res;
  } catch (e) {
    console.error('[middleware] internal fetch failed', pathAndQuery, e);
    return null;
  }
}

async function resolveForgeScope(req: NextRequest, token: AccessToken): Promise<ForgeScope | null> {
  // Platform admin / full workspace never entra em course_only
  if (token.platformAdmin || token.workspaceAccessMode === 'full') {
    return { mode: 'organization', allowedCourseIds: [], homePath: '/hub' };
  }
  if (token.forgeAccessMode === 'organization') {
    return { mode: 'organization', allowedCourseIds: [], homePath: '/hub' };
  }
  if (token.forgeAccessMode === 'course_only' && Array.isArray(token.allowedCourseIds)) {
    return {
      mode: 'course_only',
      allowedCourseIds: token.allowedCourseIds,
      homePath:
        typeof token.forgeHomePath === 'string'
          ? token.forgeHomePath
          : defaultCourseOnlyHome({ allowedCourseIds: token.allowedCourseIds }),
    };
  }

  try {
    const res = await fetchInternal(req, '/api/internal/forge-scope');
    if (!res?.ok) {
      // Sessão sem claims: fallback seguro (não prender no curso) em vez de voltar a tentar.
      if (tokenMissingAccessClaims(token)) {
        return { mode: 'organization', allowedCourseIds: [], homePath: '/hub' };
      }
      return null;
    }
    return (await res.json()) as ForgeScope;
  } catch (e) {
    console.error('[middleware] forge-scope check failed', e);
    return tokenMissingAccessClaims(token)
      ? { mode: 'organization', allowedCourseIds: [], homePath: '/hub' }
      : null;
  }
}

async function resolveWorkspaceScope(req: NextRequest, token: AccessToken): Promise<WorkspaceScope | null> {
  if (token.platformAdmin || token.workspaceAccessMode === 'full') {
    return { mode: 'full', allowedSystems: [], allowedTools: [], homePath: '/hub' };
  }
  if (token.workspaceAccessMode === 'function_only' || token.workspaceAccessMode === 'none') {
    return {
      mode: token.workspaceAccessMode,
      allowedSystems: (token.allowedSystems || []) as WorkspaceSystemKey[],
      allowedTools: (token.allowedTools || []) as WorkspaceToolKey[],
      homePath: typeof token.workspaceHomePath === 'string' ? token.workspaceHomePath : '/acesso',
    };
  }

  try {
    const res = await fetchInternal(req, '/api/internal/workspace-scope');
    if (!res?.ok) {
      if (tokenMissingAccessClaims(token)) {
        return { mode: 'full', allowedSystems: [], allowedTools: [], homePath: '/hub' };
      }
      return null;
    }
    return (await res.json()) as WorkspaceScope;
  } catch (e) {
    console.error('[middleware] workspace-scope check failed', e);
    return tokenMissingAccessClaims(token)
      ? { mode: 'full', allowedSystems: [], allowedTools: [], homePath: '/hub' }
      : null;
  }
}

function courseOnlyRedirect(req: NextRequest, scope: ForgeScope) {
  const home = defaultCourseOnlyHome({
    allowedCourseIds: scope.allowedCourseIds,
    homePath: scope.homePath,
  });
  return NextResponse.redirect(new URL(home, req.url));
}

async function enforceStudioShareOnlyScope(
  req: NextRequest,
  token: AccessToken | null,
): Promise<NextResponse | null> {
  const pathname = req.nextUrl.pathname;
  if (pathname === '/api/internal/studio-scope') return null;

  if (!token?.sub && !token?.id) return null;

  let mode = token.studioAccessMode;
  let targets = Array.isArray(token.studioTargets) ? token.studioTargets : [];
  let homePath = typeof token.studioHomePath === 'string' ? token.studioHomePath : '/studio/shared';

  if (mode !== 'share_only') {
    // Pode estar desatualizado no JWT — confirmar via API só se não for member explícito
    if (mode === 'member') return null;
    try {
      const res = await fetchInternal(req, '/api/internal/studio-scope');
      if (!res?.ok) return null;
      const scope = (await res.json()) as {
        mode?: string;
        targets?: StudioShareTargetRef[];
        homePath?: string;
      };
      if (scope.mode !== 'share_only') return null;
      mode = 'share_only';
      targets = scope.targets || [];
      homePath = scope.homePath || defaultStudioShareOnlyHome(targets);
    } catch {
      return null;
    }
  }

  if (pathname.startsWith('/api/')) {
    if (isApiAllowedForStudioShareOnly(pathname)) return null;
    return NextResponse.json(
      { error: 'Acesso restrito: apenas o conteúdo Studio partilhado consigo.', code: 'STUDIO_SHARE_ONLY' },
      { status: 403 },
    );
  }

  if (isPageAllowedForStudioShareOnly(pathname, targets)) return null;

  if (isProtectedPage(pathname) || pathname === '/hub' || pathname.startsWith('/hub/')) {
    return NextResponse.redirect(new URL(homePath || '/studio/shared', req.url));
  }

  return null;
}

async function enforceWorkShareOnlyScope(
  req: NextRequest,
  token: AccessToken | null,
): Promise<NextResponse | null> {
  const pathname = req.nextUrl.pathname;
  if (pathname === '/api/internal/work-scope') return null;
  if (isPublicWorkSharePath(pathname)) return null;

  if (!token?.sub && !token?.id) return null;

  let mode = token.workAccessMode;
  let folderIds = Array.isArray(token.workFolderIds) ? token.workFolderIds : [];
  let homePath = typeof token.workHomePath === 'string' ? token.workHomePath : '/hub/work';

  if (mode !== 'share_only') {
    if (mode === 'member') return null;
    try {
      const res = await fetchInternal(req, '/api/internal/work-scope');
      if (!res?.ok) return null;
      const scope = (await res.json()) as {
        mode?: string;
        folderIds?: string[];
        homePath?: string;
      };
      if (scope.mode !== 'share_only') return null;
      mode = 'share_only';
      folderIds = scope.folderIds || [];
      homePath = scope.homePath || defaultWorkShareOnlyHome(folderIds);
    } catch {
      return null;
    }
  }

  if (pathname.startsWith('/api/')) {
    if (isApiAllowedForWorkShareOnly(pathname)) return null;
    return NextResponse.json(
      { error: 'Acesso restrito: apenas o tablero eTask partilhado consigo.', code: 'WORK_SHARE_ONLY' },
      { status: 403 },
    );
  }

  if (isPageAllowedForWorkShareOnly(pathname, folderIds)) return null;

  if (isProtectedPage(pathname) || pathname === '/hub' || pathname.startsWith('/hub/')) {
    return NextResponse.redirect(new URL(homePath || '/hub/work', req.url));
  }

  return null;
}

async function resolveSiepGuestScope(
  req: NextRequest,
  token: AccessToken,
): Promise<{ mode: 'project_guest'; allowedProjectIds: string[]; homePath: string } | null> {
  if (token.siepAccessMode === 'organization') return null;
  if (token.siepAccessMode === 'project_guest') {
    return {
      mode: 'project_guest',
      allowedProjectIds: Array.isArray(token.allowedProjectIds) ? token.allowedProjectIds : [],
      homePath:
        typeof token.siepHomePath === 'string'
          ? token.siepHomePath
          : defaultProjectGuestHome(
              Array.isArray(token.allowedProjectIds) ? token.allowedProjectIds : [],
            ),
    };
  }

  try {
    const res = await fetchInternal(req, '/api/internal/siep-scope');
    if (!res?.ok) return null;
    const scope = (await res.json()) as {
      mode?: string;
      allowedProjectIds?: string[];
      homePath?: string;
    };
    if (scope.mode !== 'project_guest') return null;
    const ids = Array.isArray(scope.allowedProjectIds) ? scope.allowedProjectIds : [];
    return {
      mode: 'project_guest',
      allowedProjectIds: ids,
      homePath: scope.homePath || defaultProjectGuestHome(ids),
    };
  } catch (e) {
    console.error('[middleware] siep-scope check failed', e);
    return null;
  }
}

/** Convidado só de projeto: nada do Hub / outros sistemas Etholys. */
async function enforceProjectGuestScope(
  req: NextRequest,
  token: AccessToken | null,
): Promise<NextResponse | null> {
  const pathname = req.nextUrl.pathname;
  if (pathname === '/api/internal/siep-scope') return null;

  if (!token?.sub && !token?.id) return null;
  // Outros modos restritos têm prioridade própria
  if (token.forgeAccessMode === 'course_only') return null;
  if (token.studioAccessMode === 'share_only') return null;
  if (token.platformAdmin) return null;

  const scope = await resolveSiepGuestScope(req, token);
  if (!scope) return null;

  if (pathname.startsWith('/api/')) {
    if (isApiAllowedForProjectGuest(pathname)) return null;
    return NextResponse.json(
      {
        error: 'Acceso restringido: solo el proyecto SIEP al que fue invitado.',
        code: 'SIEP_PROJECT_GUEST',
      },
      { status: 403 },
    );
  }

  if (isPageAllowedForProjectGuest(pathname, scope.allowedProjectIds)) return null;

  if (isProtectedPage(pathname) || pathname === '/hub' || pathname.startsWith('/hub/') || pathname.startsWith('/siep')) {
    return NextResponse.redirect(new URL(scope.homePath || '/siep/projects', req.url));
  }

  return null;
}

async function enforceCourseOnlyScope(
  req: NextRequest,
  token: AccessToken | null,
): Promise<NextResponse | null> {
  const pathname = req.nextUrl.pathname;
  if (pathname === '/api/internal/forge-scope') return null;
  if (isPublicWorkSharePath(pathname) || isPublicStudioSharePath(pathname)) return null;

  if (!token?.sub && !token?.id) return null;
  if (token.forgeAccessMode === 'organization') return null;
  // Convidados externos eTask/Studio não são alunos FORGE — não aplicar este jail.
  if (token.workAccessMode === 'share_only') return null;
  if (token.studioAccessMode === 'share_only') return null;

  const needsScopeCheck =
    token.forgeAccessMode === 'course_only' ||
    !token.forgeAccessMode ||
    isProtectedPage(pathname) ||
    pathname.startsWith('/api/');

  if (!needsScopeCheck) return null;

  const scope = await resolveForgeScope(req, token);
  if (!scope || scope.mode !== 'course_only') return null;

  if (pathname.startsWith('/api/')) {
    if (isApiAllowedForCourseOnlyUser(pathname)) return null;
    // Aceitar / consultar partilha eTask mesmo se o JWT ainda tiver course_only velho.
    if (pathname.startsWith('/api/work-folders')) return null;
    return NextResponse.json(
      { error: 'Acceso restringido: solo el curso FORGE asignado.' },
      { status: 403 },
    );
  }

  if (isPageAllowedForCourseOnlyUser(pathname, scope.allowedCourseIds)) return null;

  if (isProtectedPage(pathname) || pathname === '/hub' || pathname.startsWith('/hub/')) {
    return courseOnlyRedirect(req, scope);
  }

  return null;
}

async function enforceFunctionOnlyScope(
  req: NextRequest,
  token: AccessToken | null,
): Promise<NextResponse | null> {
  if (!isPrecommercialMode()) return null;

  const pathname = req.nextUrl.pathname;
  if (
    pathname === '/api/internal/workspace-scope' ||
    pathname === '/api/internal/forge-scope' ||
    pathname === '/api/internal/studio-scope' ||
    pathname === '/api/internal/siep-scope' ||
    pathname.startsWith('/api/auth')
  ) {
    return null;
  }

  if (!token?.sub && !token?.id) return null;
  if (token.forgeAccessMode === 'course_only') return null;
  if (token.studioAccessMode === 'share_only') return null;
  if (token.workAccessMode === 'share_only') return null;
  if (token.siepAccessMode === 'project_guest') return null;

  const scope = await resolveWorkspaceScope(req, token);
  if (!scope || scope.mode === 'full') return null;

  if (pathname.startsWith('/api/')) {
    if (scope.mode === 'none') {
      return NextResponse.json({ error: 'Acceso restringido.' }, { status: 403 });
    }
    const system = apiPathToLicensedSystem(pathname);
    if (!system) return null;
    if (!scope.allowedSystems.includes(system)) {
      return NextResponse.json(
        { error: 'Sin permiso para este módulo.', code: 'FUNCTION_ONLY' },
        { status: 403 },
      );
    }
    return null;
  }

  if (pathname === '/acesso' || pathname.startsWith('/acesso/')) return null;

  // eCalendar é transversal: qualquer sessão com empresa, sem grant extra.
  if (pathname === '/hub/calendar' || pathname.startsWith('/hub/calendar/')) {
    if (scope.mode === 'none') {
      return NextResponse.redirect(new URL('/acesso', req.url));
    }
    return null;
  }

  // Etholys Tools — exige grant por utilizador (admins / full: passa acima).
  if (isEtholysToolPath(pathname)) {
    if (scope.mode === 'none') {
      return NextResponse.redirect(new URL('/acesso', req.url));
    }
    if (!isPathAllowedForTools(pathname, scope.allowedTools || [])) {
      return NextResponse.redirect(new URL(scope.homePath || '/acesso', req.url));
    }
    return null;
  }

  if (scope.mode === 'none') {
    if (isProtectedPage(pathname)) {
      return NextResponse.redirect(new URL('/acesso', req.url));
    }
    return null;
  }

  if (isHubShellPath(pathname)) {
    return NextResponse.redirect(new URL(scope.homePath || '/acesso', req.url));
  }

  if (isProtectedPage(pathname) && !isPathAllowedForSystems(pathname, scope.allowedSystems)) {
    return NextResponse.redirect(new URL(scope.homePath || '/acesso', req.url));
  }

  return null;
}

async function enforceApiLicense(
  req: NextRequest,
  token: AccessToken | null,
): Promise<NextResponse | null> {
  const pathname = req.nextUrl.pathname;
  if (!pathname.startsWith('/api/') || isApiLicenseExempt(pathname)) return null;

  const system = apiPathToLicensedSystem(pathname);
  if (!system) return null;

  if (!token?.sub) {
    return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
  }

  if (
    token.workAccessMode !== 'share_only' &&
    token.studioAccessMode !== 'share_only' &&
    (token.forgeAccessMode === 'course_only' || !token.forgeAccessMode)
  ) {
    const scope = await resolveForgeScope(req, token);
    if (scope?.mode === 'course_only') {
      if (isApiAllowedForCourseOnlyUser(pathname)) return null;
      if (pathname.startsWith('/api/work-folders')) return null;
      return NextResponse.json(
        { error: 'Acceso restringido: solo el curso FORGE asignado.' },
        { status: 403 },
      );
    }
  }

  try {
    const licensePath = new URL('/api/internal/system-license', 'http://internal.local');
    licensePath.searchParams.set('system', system);
    const companyId = req.nextUrl.searchParams.get('companyId');
    if (companyId) licensePath.searchParams.set('companyId', companyId);

    const licenseRes = await fetchInternal(req, `${licensePath.pathname}${licensePath.search}`);

    if (!licenseRes) {
      console.error('[middleware] license check failed — allowing request');
      return null;
    }
    if (licenseRes.status === 403) {
      const body = await licenseRes.text();
      return new NextResponse(body, { status: 403, headers: { 'content-type': 'application/json' } });
    }
    if (licenseRes.status === 401) {
      return NextResponse.json({ error: 'Não autorizado' }, { status: 401 });
    }
  } catch (e) {
    console.error('[middleware] license check failed — allowing request', e);
  }

  return null;
}

export async function middleware(req: NextRequest) {
  const pathname = req.nextUrl.pathname;

  if (pathname === '/api/nexus/ingest/readings' || pathname === '/api/radar/lorawan') {
    return NextResponse.next();
  }

  // Estas rotas autenticam-se sozinhas. Sem esta isenção, um JWT sem claims
  // faz o middleware chamar-se a si próprio até esgotar recursos.
  if (isInternalApiPath(pathname)) {
    return NextResponse.next();
  }

  // Um único decode JWT por pedido (antes: até 5× getToken nas enforcement chains).
  const token = (await getToken({
    req,
    secret: process.env.NEXTAUTH_SECRET,
  })) as AccessToken | null;

  if (!token && isProtectedPage(pathname) && !pathname.startsWith('/api/')) {
    if (isPrecommercialMode()) {
      return NextResponse.redirect(new URL('/', req.url));
    }
    const loginUrl = new URL('/login', req.url);
    loginUrl.searchParams.set('callbackUrl', `${pathname}${req.nextUrl.search}`);
    return NextResponse.redirect(loginUrl);
  }

  const courseOnlyBlock = await enforceCourseOnlyScope(req, token);
  if (courseOnlyBlock) return courseOnlyBlock;

  const studioShareBlock = await enforceStudioShareOnlyScope(req, token);
  if (studioShareBlock) return studioShareBlock;

  const workShareBlock = await enforceWorkShareOnlyScope(req, token);
  if (workShareBlock) return workShareBlock;

  const projectGuestBlock = await enforceProjectGuestScope(req, token);
  if (projectGuestBlock) return projectGuestBlock;

  const functionOnlyBlock = await enforceFunctionOnlyScope(req, token);
  if (functionOnlyBlock) return functionOnlyBlock;

  const apiBlock = await enforceApiLicense(req, token);
  if (apiBlock) return apiBlock;

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/fundhub/share/:path*',
    '/api/:path*',
    '/hub',
    '/hub/:path*',
    '/dashboard/:path*',
    '/siep/:path*',
    '/tasks/:path*',
    '/reports/:path*',
    '/settings/:path*',
    '/team/:path*',
    '/templates/:path*',
    '/onboarding/:path*',
    '/finance/:path*',
    '/invoices/:path*',
    '/suppliers/:path*',
    '/hr/:path*',
    '/inventory/:path*',
    '/clients/:path*',
    '/planning/:path*',
    '/calculator/:path*',
    '/documents/:path*',
    '/chat/:path*',
    '/lab/:path*',
    '/acesso',
    '/acesso/:path*',
    '/studio',
    '/studio/:path*',
    '/work/shared',
    '/work/shared/:path*',
  ],
};
