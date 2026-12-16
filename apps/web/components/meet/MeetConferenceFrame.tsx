'use client';

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { Loader2 } from 'lucide-react';
import { normalizeChorusLiveTranscript } from '@/lib/meet/parse-transcript-event';

type TranscriptionChunk = {
  language?: string;
  messageID?: string;
  participant?: {
    id?: string;
    name?: string;
    avatarUrl?: string;
  };
  final?: string;
  stable?: string;
  unstable?: string;
};

type RecordingState = {
  on: boolean;
  mode: 'local' | 'file' | 'stream' | string;
  transcription?: boolean;
  error?: string | null;
};

type JitsiApi = {
  addListener: (event: string, listener: (payload: any) => void) => void;
  executeCommand: (command: string, ...args: any[]) => void;
  getIFrame: () => HTMLIFrameElement;
  getNumberOfParticipants?: () => number;
  getParticipantsInfo?: () => Array<{ displayName?: string; formattedDisplayName?: string }>;
  dispose: () => void;
};

type JitsiConstructor = new (
  domain: string,
  options: Record<string, unknown>,
) => JitsiApi;

declare global {
  interface Window {
    JitsiMeetExternalAPI?: JitsiConstructor;
  }
}

const ETHOLYS_TRANSCRIPT_BUTTON_ID = 'etholys-transcript';

/**
 * Chrome 116+ exige allow com `*` (ou origem explícita) em iframes cross-origin.
 * Sem isto o browser bloqueia getUserMedia e o mic/câmara “não ligam”.
 */
export const MEET_IFRAME_ALLOW =
  'camera *; microphone *; display-capture *; autoplay *; clipboard-write *; hid *; screen-wake-lock *; fullscreen *; speaker-selection *';

function applyMeetIframeMediaPermissions(iframe: HTMLIFrameElement) {
  iframe.setAttribute('allow', MEET_IFRAME_ALLOW);
  iframe.setAttribute('allowfullscreen', 'true');
  // Atributo legado — alguns Chromium ainda consultam
  iframe.setAttribute('allowusermedia', 'true');
}

/** Toolbar order CHORUS (mic → cam → share → … → hangup). */
const MEET_TOOLBAR_BUTTONS = [
  'microphone',
  'camera',
  'desktop',
  'raisehand',
  'reactions',
  'chat',
  'closedcaptions',
  ETHOLYS_TRANSCRIPT_BUTTON_ID,
  'participants-pane',
  'tileview',
  'hangup',
  'settings',
  'fullscreen',
  'select-background',
  'noisesuppression',
  'shortcuts',
  'videoquality',
  'whiteboard',
  'highlight',
] as const;

export type MeetLayoutMode = 'speaker' | 'gallery' | 'presentation' | 'stage' | 'crowded';

export type MeetConferenceHandle = {
  startTranscription: () => void;
  stopTranscription: () => void;
  /** Grava a sala a partir do próprio vídeo (sem diálogo de ecrã). False se a ponte ainda não está na página. */
  startRoomRecording: () => Promise<boolean>;
  stopRoomRecording: () => Promise<Blob>;
  startRecording: (destination: 'local' | 'cloud') => void;
  stopRecording: (destination: 'local' | 'cloud') => void;
  hangup: () => void;
  dispose: () => void;
  setLayoutMode: (mode: MeetLayoutMode) => void;
};

type Props = {
  meetingUrl: string;
  title: string;
  locale: string;
  /** Nome visível na sala (evita «Participante» / slug técnico). */
  displayName?: string;
  /** Idioma da transcrição ao vivo (pt/es/en) — independente do idioma da UI */
  transcriptionLanguage?: string;
  onReady?: () => void;
  onTranscriptionChunk?: (chunk: TranscriptionChunk) => void;
  onRecordingStatus?: (state: RecordingState) => void;
  onParticipantJoined?: (participant: { id?: string; displayName?: string }) => void;
  onParticipantLeft?: (participant: { id?: string }) => void;
  onParticipantCountChange?: (count: number) => void;
  onDominantSpeakerChanged?: (name: string | null) => void;
  onConferenceLeft?: () => void;
  /** Clique no botão Etholys da toolbar (abrir/fechar painel de transcrição). */
  onTranscriptToolbarClick?: () => void;
  onError?: (message: string) => void;
  /** Resultado de convidar o transcritor da sala (não abre diálogo de gravação). */
  onRoomTranscription?: (result: { ok: boolean; error?: string }) => void;
};

const JOIN_TIMEOUT_MS = 25_000;
const EXTERNAL_API_LOAD_TIMEOUT_MS = 15_000;

let externalApiLoader: Promise<void> | null = null;

function chorusRoomLoadError(locale: string): string {
  if (locale === 'pt') return 'Não foi possível carregar a sala do CHORUS';
  if (locale === 'en') return 'Could not load the CHORUS room';
  return 'No fue posible cargar la sala de CHORUS';
}

function chorusRoomInvalidError(locale: string): string {
  if (locale === 'pt') return 'Sala do CHORUS inválida';
  if (locale === 'en') return 'Invalid CHORUS room';
  return 'Sala de CHORUS inválida';
}

function chorusRoomJoinTimeoutError(locale: string): string {
  if (locale === 'pt') {
    return 'A sala do CHORUS não entrou a tempo. Atualiza a página ou abre numa nova janela.';
  }
  if (locale === 'en') {
    return 'The CHORUS room did not join in time. Refresh or open in a new window.';
  }
  return 'La sala de CHORUS no entró a tiempo. Actualiza la página o ábrela en una ventana nueva.';
}

function chorusRoomOpenError(locale: string): string {
  if (locale === 'pt') return 'Erro ao abrir a sala do CHORUS';
  if (locale === 'en') return 'Error opening the CHORUS room';
  return 'Error al abrir la sala de CHORUS';
}

function chorusRoomConnectError(locale: string): string {
  if (locale === 'pt') return 'Falha ao ligar à sala do CHORUS';
  if (locale === 'en') return 'Failed to connect to the CHORUS room';
  return 'Fallo al conectar con la sala de CHORUS';
}

function chorusAvDeviceError(locale: string, raw?: string | null): string {
  const detail = (raw || '').toLowerCase();
  const permission =
    /notallowed|permission|denied|securityerror|NotAllowedError/i.test(detail);
  const missing =
    /notfound|DevicesNotFound|Overconstrained|NotReadableError|TrackStartError/i.test(detail);
  if (permission) {
    if (locale === 'pt') {
      return 'O browser bloqueou a câmara ou o microfone. Permite o acesso a este site e volta a tentar.';
    }
    if (locale === 'en') {
      return 'The browser blocked the camera or microphone. Allow access for this site and try again.';
    }
    return 'El navegador bloqueó la cámara o el micrófono. Permite el acceso a este sitio e inténtalo de nuevo.';
  }
  if (missing) {
    if (locale === 'pt') {
      return 'Não foi possível usar a câmara ou o microfone neste dispositivo. Verifica se estão ligados e livres.';
    }
    if (locale === 'en') {
      return 'Could not use the camera or microphone on this device. Check they are connected and free.';
    }
    return 'No se pudo usar la cámara o el micrófono en este dispositivo. Comprueba que estén conectados y libres.';
  }
  if (locale === 'pt') {
    return 'Áudio/vídeo bloqueado pela rede ou pelo browser. Em instituições, peçam para libertar câmara/microfone e o domínio da sala; redes que cortam UDP precisam de relay (TURN).';
  }
  if (locale === 'en') {
    return 'Audio/video blocked by the network or browser. At institutions, allow camera/microphone and the room domain; UDP-blocked networks need TURN relay.';
  }
  return 'Audio/vídeo bloqueado por la red o el navegador. En instituciones, permitan cámara/micrófono y el dominio de la sala; redes que cortan UDP necesitan relay (TURN).';
}

/** Carrega o script da API externa; falhas não ficam em cache (permite Actualizar / remount). */
function loadExternalApi(origin: string, locale: string): Promise<void> {
  if (window.JitsiMeetExternalAPI) return Promise.resolve();
  if (externalApiLoader) return externalApiLoader;

  const failMsg = chorusRoomLoadError(locale);
  let settled = false;
  let resolveLoader!: () => void;
  let rejectLoader!: (error: Error) => void;
  let attempt = 0;

  const thisLoader = new Promise<void>((resolve, reject) => {
    resolveLoader = () => resolve();
    rejectLoader = (error) => reject(error);
  });
  externalApiLoader = thisLoader;

  const succeed = () => {
    if (settled) return;
    settled = true;
    resolveLoader();
  };
  const failFinal = () => {
    if (settled) return;
    settled = true;
    if (externalApiLoader === thisLoader) externalApiLoader = null;
    rejectLoader(new Error(failMsg));
  };

  const removeStaleScripts = () => {
    document
      .querySelectorAll<HTMLScriptElement>(`script[data-etholys-jitsi-api="${origin}"]`)
      .forEach((node) => {
        const state = node.dataset.etholysApiState;
        // «loaded» sem global = resposta HTML/corrupt ou race — nunca falhar em falso no remount.
        if (state === 'error' || (state === 'loaded' && !window.JitsiMeetExternalAPI)) {
          node.remove();
        }
      });
  };

  const startAttempt = () => {
    if (settled) return;
    if (window.JitsiMeetExternalAPI) {
      succeed();
      return;
    }
    attempt += 1;
    removeStaleScripts();

    const existing = document.querySelector<HTMLScriptElement>(
      `script[data-etholys-jitsi-api="${origin}"]`,
    );
    if (existing) {
      const timer = window.setTimeout(() => {
        if (settled) return;
        if (window.JitsiMeetExternalAPI) {
          succeed();
          return;
        }
        existing.remove();
        if (attempt < 2) startAttempt();
        else failFinal();
      }, EXTERNAL_API_LOAD_TIMEOUT_MS);
      existing.addEventListener(
        'load',
        () => {
          window.clearTimeout(timer);
          if (window.JitsiMeetExternalAPI) {
            existing.dataset.etholysApiState = 'loaded';
            succeed();
            return;
          }
          existing.dataset.etholysApiState = 'error';
          existing.remove();
          if (attempt < 2) startAttempt();
          else failFinal();
        },
        { once: true },
      );
      existing.addEventListener(
        'error',
        () => {
          window.clearTimeout(timer);
          existing.remove();
          if (attempt < 2) startAttempt();
          else failFinal();
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement('script');
    script.src = `${origin}/external_api.js`;
    script.async = true;
    script.dataset.etholysJitsiApi = origin;
    const timer = window.setTimeout(() => {
      if (settled) return;
      if (window.JitsiMeetExternalAPI) {
        succeed();
        return;
      }
      script.dataset.etholysApiState = 'error';
      script.remove();
      if (attempt < 2) startAttempt();
      else failFinal();
    }, EXTERNAL_API_LOAD_TIMEOUT_MS);
    script.onload = () => {
      window.clearTimeout(timer);
      // Só marcar loaded quando o global existe — evita falso «No fue posible cargar…» no remount.
      if (window.JitsiMeetExternalAPI) {
        script.dataset.etholysApiState = 'loaded';
        succeed();
        return;
      }
      script.dataset.etholysApiState = 'error';
      script.remove();
      if (attempt < 2) startAttempt();
      else failFinal();
    };
    script.onerror = () => {
      window.clearTimeout(timer);
      script.dataset.etholysApiState = 'error';
      script.remove();
      if (attempt < 2) startAttempt();
      else failFinal();
    };
    document.head.appendChild(script);
  };

  startAttempt();
  return thisLoader;
}

function readParticipantCount(api: JitsiApi, opts?: { assumeLocalJoined?: boolean }): number {
  try {
    const info = api.getParticipantsInfo?.();
    if (Array.isArray(info) && info.length > 0) return info.length;
  } catch {
    /* ignore */
  }
  try {
    const n = api.getNumberOfParticipants?.();
    if (typeof n === 'number' && n > 0) return n;
  } catch {
    /* ignore */
  }
  // Alguns builds devolvem 0 até o roster estabilizar — após join há pelo menos o local.
  return opts?.assumeLocalJoined ? 1 : 0;
}

function sizeMeetIframe(parent: HTMLElement, iframe: HTMLIFrameElement) {
  const rect = parent.getBoundingClientRect();
  // Preferir a altura real do contentor (não o teto antigo de 640px).
  const w = Math.max(Math.floor(rect.width || parent.clientWidth), 320);
  const h = Math.max(Math.floor(rect.height || parent.clientHeight), 240);
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.style.minWidth = '100%';
  iframe.style.minHeight = '100%';
  iframe.style.maxWidth = '100%';
  iframe.style.maxHeight = '100%';
  // Jitsi External API também lê width/height em px no mount — manter valores úteis.
  if (w > 0 && h > 0) {
    iframe.setAttribute('width', String(w));
    iframe.setAttribute('height', String(h));
  }
  iframe.style.display = 'block';
}

export const MeetConferenceFrame = forwardRef<MeetConferenceHandle, Props>(
  function MeetConferenceFrame(
    {
      meetingUrl,
      title,
      locale,
      displayName,
      transcriptionLanguage,
      onReady,
      onTranscriptionChunk,
      onRecordingStatus,
      onParticipantJoined,
      onParticipantLeft,
      onParticipantCountChange,
      onDominantSpeakerChanged,
      onConferenceLeft,
      onTranscriptToolbarClick,
      onError,
      onRoomTranscription,
    },
    ref,
  ) {
    const parentRef = useRef<HTMLDivElement>(null);
    const apiRef = useRef<JitsiApi | null>(null);
    const filmstripHiddenRef = useRef(false);
    const joinedRef = useRef(false);
    // Props que mudam após o join (ex.: nome da sessão NextAuth) NÃO podem remountar a sala —
    // o cleanup fazia hangup e o jicofo registava join→leave em ~2s.
    const titleRef = useRef(title);
    const displayNameRef = useRef(displayName);
    const transcriptionLanguageRef = useRef(transcriptionLanguage);
    titleRef.current = title;
    displayNameRef.current = displayName;
    transcriptionLanguageRef.current = transcriptionLanguage;
    const callbacksRef = useRef({
      onReady,
      onTranscriptionChunk,
      onRecordingStatus,
      onParticipantJoined,
      onParticipantLeft,
      onParticipantCountChange,
      onDominantSpeakerChanged,
      onConferenceLeft,
      onTranscriptToolbarClick,
      onError,
      onRoomTranscription,
    });
    const [loading, setLoading] = useState(true);
    const [joinError, setJoinError] = useState<string | null>(null);
    const roomRecRef = useRef<{
      requestId: string;
      chunks: ArrayBuffer[];
      mime: string;
      resolveStart?: (ok: boolean) => void;
      resolveStop?: (blob: Blob) => void;
    } | null>(null);

    function postToRoom(payload: Record<string, unknown>) {
      const api = apiRef.current;
      if (!api) return;
      let origin = '';
      try {
        origin = new URL(meetingUrl).origin;
      } catch {
        return;
      }
      api.getIFrame().contentWindow?.postMessage({ source: 'etholys-chorus', ...payload }, origin);
    }

    callbacksRef.current = {
      onReady,
      onTranscriptionChunk,
      onRecordingStatus,
      onParticipantJoined,
      onParticipantLeft,
      onParticipantCountChange,
      onDominantSpeakerChanged,
      onConferenceLeft,
      onTranscriptToolbarClick,
      onError,
      onRoomTranscription,
    };

    useImperativeHandle(
      ref,
      () => ({
        startTranscription() {
          // Não chama startRecording: isso pede o gravador de ficheiro (ausente)
          // e abre o diálogo «o áudio não está a ser gravado».
          const preferred = transcriptionLanguageRef.current;
          const lang =
            preferred === 'pt' || preferred === 'en' || preferred === 'es'
              ? preferred
              : locale === 'pt'
                ? 'pt'
                : locale === 'en'
                  ? 'en'
                  : 'es';
          postToRoom({ action: 'start-transcription', language: lang });
        },
        stopTranscription() {
          postToRoom({ action: 'stop-transcription' });
        },
        startRoomRecording() {
          const requestId = `rec-${Date.now()}`;
          return new Promise<boolean>((resolve) => {
            const timer = window.setTimeout(() => {
              if (roomRecRef.current?.requestId === requestId) {
                roomRecRef.current.resolveStart = undefined;
              }
              postToRoom({ action: 'stop-recording', requestId });
              resolve(false);
            }, 1800);
            roomRecRef.current = {
              requestId,
              chunks: [],
              mime: 'video/webm',
              resolveStart: (ok) => {
                window.clearTimeout(timer);
                resolve(ok);
              },
            };
            postToRoom({ action: 'start-recording', requestId });
          });
        },
        stopRoomRecording() {
          const current = roomRecRef.current;
          if (!current) return Promise.resolve(new Blob());
          return new Promise<Blob>((resolve) => {
            const timer = window.setTimeout(() => {
              resolve(new Blob());
            }, 15000);
            current.resolveStop = (blob) => {
              window.clearTimeout(timer);
              resolve(blob);
            };
            postToRoom({ action: 'stop-recording', requestId: current.requestId });
          });
        },
        startRecording(_destination) {
          // Preferência: Jibri (gravação da chamada). Sem Jibri o cliente faz fallback local.
          try {
            apiRef.current?.executeCommand('startRecording', {
              mode: 'file',
              transcription: false,
            });
          } catch {
            /* o MeetRoomClient trata o fallback */
          }
        },
        stopRecording(_destination) {
          try {
            apiRef.current?.executeCommand('stopRecording', 'file');
          } catch {
            /* ignore */
          }
        },
        hangup() {
          try {
            apiRef.current?.executeCommand('hangup');
          } catch {
            /* ignore */
          }
        },
        dispose() {
          const api = apiRef.current;
          apiRef.current = null;
          try {
            api?.dispose();
          } catch {
            /* ignore */
          }
        },
        setLayoutMode(mode) {
          const api = apiRef.current;
          if (!api) return;
          const run = (cmd: string, ...args: unknown[]) => {
            try {
              api.executeCommand(cmd, ...args);
            } catch {
              /* ignore */
            }
          };
          const ensureFilmstrip = (hidden: boolean) => {
            if (filmstripHiddenRef.current === hidden) return;
            run('toggleFilmstrip');
            filmstripHiddenRef.current = hidden;
          };
          switch (mode) {
            case 'gallery':
            case 'crowded':
              ensureFilmstrip(false);
              run('setTileView', true);
              break;
            case 'presentation':
              run('setTileView', false);
              ensureFilmstrip(true);
              break;
            case 'stage':
            case 'speaker':
            default:
              ensureFilmstrip(false);
              run('setTileView', false);
              break;
          }
        },
      }),
      [locale, meetingUrl],
    );

    // Actualiza o nome visível sem destruir a conferência (evita hangup no hydrate da sessão).
    useEffect(() => {
      const name = (displayName || '').trim().slice(0, 80);
      if (!name || !apiRef.current || !joinedRef.current) return;
      try {
        apiRef.current.executeCommand('displayName', name);
      } catch {
        /* ignore */
      }
    }, [displayName]);

    useEffect(() => {
      if (!apiRef.current || !joinedRef.current) return;
      const next = (title || '').trim().slice(0, 200);
      if (!next) return;
      try {
        apiRef.current.executeCommand('subject', next);
      } catch {
        /* ignore */
      }
    }, [title]);

    useEffect(() => {
      let origin = '';
      try {
        origin = new URL(meetingUrl).origin;
      } catch {
        return;
      }
      const onMessage = (ev: MessageEvent) => {
        if (ev.origin !== origin) return;
        const data = ev.data as {
          source?: string;
          action?: string;
          requestId?: string;
          ok?: boolean;
          error?: string;
          index?: number;
          total?: number;
          mime?: string;
          buffer?: ArrayBuffer;
        };
        if (!data || data.source !== 'etholys-room') return;
        if (data.action === 'transcription') {
          callbacksRef.current.onRoomTranscription?.({
            ok: Boolean(data.ok),
            error: data.error,
          });
          return;
        }
        const session = roomRecRef.current;
        if (!session || (data.requestId && data.requestId !== session.requestId)) return;
        if (data.action === 'recording-started') {
          session.resolveStart?.(true);
          session.resolveStart = undefined;
          return;
        }
        if (data.action === 'recording-error') {
          session.resolveStart?.(false);
          session.resolveStart = undefined;
          session.resolveStop?.(new Blob());
          return;
        }
        if (data.action === 'recording-chunk' && data.buffer && typeof data.index === 'number') {
          session.chunks[data.index] = data.buffer;
          if (data.mime) session.mime = data.mime;
          return;
        }
        if (data.action === 'recording-stopped') {
          const parts = session.chunks.filter(Boolean);
          const blob = parts.length
            ? new Blob(parts, { type: data.mime || session.mime || 'video/webm' })
            : new Blob();
          roomRecRef.current = null;
          session.resolveStop?.(blob);
        }
      };
      window.addEventListener('message', onMessage);
      return () => window.removeEventListener('message', onMessage);
    }, [meetingUrl]);

    useEffect(() => {
      let disposed = false;
      let api: JitsiApi | null = null;
      let joinTimer: number | undefined;
      let countTimer: number | undefined;
      let resizeObserver: ResizeObserver | null = null;
      joinedRef.current = false;
      setLoading(true);
      setJoinError(null);

      const failJoin = (message: string) => {
        if (disposed) return;
        setLoading(false);
        setJoinError(message);
        callbacksRef.current.onError?.(message);
      };

      const emitCount = () => {
        if (!api) return;
        callbacksRef.current.onParticipantCountChange?.(
          readParticipantCount(api, { assumeLocalJoined: joinedRef.current }),
        );
      };

      async function mount() {
        try {
          const url = new URL(meetingUrl);
          const roomName = decodeURIComponent(url.pathname.replace(/^\/+/, '')).split('/')[0];
          if (!roomName || !parentRef.current) throw new Error(chorusRoomInvalidError(locale));

          await loadExternalApi(url.origin, locale);
          if (disposed || !parentRef.current || !window.JitsiMeetExternalAPI) return;

          // Limpar restos de um mount anterior (Strict Mode / remount).
          parentRef.current.replaceChildren();

          const parent = parentRef.current;
          const initialRect = parent.getBoundingClientRect();
          const initialW = Math.max(Math.floor(initialRect.width), 320);
          const initialH = Math.max(Math.floor(initialRect.height), 360);

          const userName = (displayNameRef.current || '').trim().slice(0, 80);
          const roomTitle = (titleRef.current || '').trim();
          const transcriptLang = transcriptionLanguageRef.current;

          api = new window.JitsiMeetExternalAPI(url.host, {
            roomName,
            parentNode: parent,
            width: initialW,
            height: initialH,
            lang: locale === 'pt' ? 'ptBR' : locale === 'en' ? 'en' : 'es',
            ...(userName
              ? {
                  userInfo: {
                    displayName: userName,
                  },
                }
              : {}),
            configOverwrite: {
              subject: roomTitle,
              disableDeepLinking: true,
              deeplinking: { disabled: true },
              // Hub já tem MeetJoinSetupDialog — pré-sala do motor deixa 0 participantes
              // e ecrã preto se o utilizador nunca clica «Entrar» / UI falha.
              prejoinConfig: {
                enabled: false,
              },
              prejoinPageEnabled: false,
              breakoutRooms: { hideAddRoomButton: false },
              startWithAudioMuted: false,
              startWithVideoMuted: false,
              startSilent: false,
              disableInitialGUM: false,
              enableNoAudioDetection: true,
              enableNoisyMicDetection: true,
              // Silenciar ringtone / dial / join (outgoingRinging.mp3) — não corta mic/altifalante.
              disableJoinLeaveSounds: true,
              disableIncomingMessageSound: true,
              disableRecordAudioNotification: true,
              disabledSounds: [
                'ASKED_TO_UNMUTE_SOUND',
                'E2EE_OFF_SOUND',
                'E2EE_ON_SOUND',
                'INCOMING_MSG_SOUND',
                'KNOCKING_PARTICIPANT_SOUND',
                'LIVE_STREAMING_OFF_SOUND',
                'LIVE_STREAMING_ON_SOUND',
                'NOISY_AUDIO_INPUT_SOUND',
                'NO_AUDIO_SIGNAL_SOUND',
                'OUTGOING_CALL_EXPIRED_SOUND',
                'OUTGOING_CALL_REJECTED_SOUND',
                'OUTGOING_CALL_RINGING_SOUND',
                'OUTGOING_CALL_START_SOUND',
                'PARTICIPANT_JOINED_SOUND',
                'PARTICIPANT_LEFT_SOUND',
                'RAISE_HAND_SOUND',
                'REACTION_SOUND',
                'RECORDING_AND_TRANSCRIPTION_OFF_SOUND',
                'RECORDING_AND_TRANSCRIPTION_ON_SOUND',
                'RECORDING_OFF_SOUND',
                'RECORDING_ON_SOUND',
                'TALK_WHILE_MUTED_SOUND',
                'TRANSCRIPTION_OFF_SOUND',
                'TRANSCRIPTION_ON_SOUND',
              ],
              hideConferenceSubject: true,
              hideConferenceTimer: true,
              disableResponsiveTiles: false,
              disableTileEnlargement: false,
              defaultLogoUrl: 'https://app.etholys.com/meet-brand/etholys-mark.svg',
              defaultRemoteDisplayName: 'Participante',
              // Gravação local do embed fica desligada (picker próprio do CHORUS).
              // O serviço tem de ficar activo para o botão Transcrever convidar o motor de texto.
              fileRecordingsEnabled: true,
              recordingService: {
                enabled: true,
                hideStorageWarning: true,
              },
              disabledNotifications: [
                'dialog.recording',
                'dialog.transcribing',
                'recording.failedToStart',
                'recording.unavailable',
                'transcribing.failedToStart',
              ],
              localRecording: {
                disable: true,
                disableSelfRecording: true,
                notifyAllParticipants: false,
              },
              liveStreamingEnabled: false,
              transcription: {
                enabled: true,
                autoCaptionOnTranscribe: true,
                useAppLanguage: false,
                preferredLanguage:
                  transcriptLang === 'pt' || transcriptLang === 'en' || transcriptLang === 'es'
                    ? transcriptLang
                    : locale === 'pt'
                      ? 'pt'
                      : locale === 'en'
                        ? 'en'
                        : 'es',
                disableStartForAll: false,
              },
              disableVirtualBackground: false,
              virtualBackgrounds: [
                {
                  id: 'etholys-ocean',
                  src: 'https://app.etholys.com/meet-brand/backgrounds/soft-ocean.svg',
                },
                {
                  id: 'etholys-studio',
                  src: 'https://app.etholys.com/meet-brand/backgrounds/warm-studio.svg',
                },
                {
                  id: 'etholys-forest',
                  src: 'https://app.etholys.com/meet-brand/backgrounds/forest-mist.svg',
                },
                {
                  id: 'etholys-office',
                  src: 'https://app.etholys.com/meet-brand/backgrounds/office-soft.svg',
                },
              ],
              customToolbarButtons: [
                {
                  id: ETHOLYS_TRANSCRIPT_BUTTON_ID,
                  text: locale === 'pt' ? 'Transcrição' : locale === 'en' ? 'Transcript' : 'Transcripción',
                  icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIyNCIgaGVpZ2h0PSIyNCIgdmlld0JveD0iMCAwIDI0IDI0IiBmaWxsPSJub25lIj48cmVjdCB4PSI0IiB5PSIzIiB3aWR0aD0iMTYiIGhlaWdodD0iMTgiIHJ4PSIyIiBzdHJva2U9IndoaXRlIiBzdHJva2Utd2lkdGg9IjEuNzUiLz48cGF0aCBkPSJNOCA4aDhNOCAxMmg4TTggMTZoNSIgc3Ryb2tlPSJ3aGl0ZSIgc3Ryb2tlLXdpZHRoPSIxLjc1IiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4=',
                },
              ],
              toolbarButtons: [...MEET_TOOLBAR_BUTTONS],
              filmstrip: {
                disableResizable: false,
                disableStageFilmstrip: false,
                stageFilmstripParticipants: 6,
                disableTopPanel: false,
              },
              tileView: {
                numberOfVisibleTiles: 25,
              },
              autoPinLatestScreenShare: 'remote-only',
              notifications: [
                'connection.CONNFAIL',
                'dialog.cameraNotSendingData',
                'dialog.kick',
                'dialog.liveStreaming',
                'dialog.lockTitle',
                'dialog.maxUsersLimitReached',
                'dialog.micNotSendingData',
                'dialog.passwordNotSupportedTitle',
                'dialog.remoteControlTitle',
                'dialog.reservationError',
                'dialog.serviceUnavailable',
                'dialog.sessTerminated',
                'dialog.sessionRestarted',
                'dialog.tokenAuthFailed',
                'notify.disconnected',
                'notify.grantedTo',
                'notify.invitedOneGuest',
                'notify.invitedGuests',
                'notify.kickParticipant',
                'notify.mutedRemotelyTitle',
                'notify.newDeviceAudioTitle',
                'notify.newDeviceCameraTitle',
                'notify.passwordRemovedRemotely',
                'notify.passwordSetRemotely',
                'notify.raisedHand',
                'notify.startSilentTitle',
                'notify.unmutedTitle',
                'toolbar.noAudioSignalTitle',
                'toolbar.noisyAudioInputTitle',
                'toolbar.talkWhileMutedPopup',
              ],
            },
            interfaceConfigOverwrite: {
              APP_NAME: 'CHORUS',
              NATIVE_APP_NAME: 'CHORUS',
              PROVIDER_NAME: 'Etholys',
              SHOW_JITSI_WATERMARK: false,
              SHOW_WATERMARK_FOR_GUESTS: false,
              SHOW_BRAND_WATERMARK: false,
              SHOW_POWERED_BY: false,
              SHOW_CHROME_EXTENSION_BANNER: false,
              MOBILE_APP_PROMO: false,
              DISABLE_JOIN_LEAVE_NOTIFICATIONS: true,
              DISABLE_PRESENCE_STATUS: false,
              HIDE_INVITE_MORE_HEADER: true,
              HIDE_DEEP_LINKING_LOGO: true,
              GENERATE_ROOMNAMES_ON_WELCOME_PAGE: false,
              DISPLAY_WELCOME_FOOTER: false,
              VERTICAL_FILMSTRIP: true,
              FILM_STRIP_MAX_HEIGHT: 140,
              TILE_VIEW_MAX_COLUMNS: 7,
              DEFAULT_BACKGROUND: '#0f172a',
              DEFAULT_LOCAL_DISPLAY_NAME: 'Eu',
              DEFAULT_REMOTE_DISPLAY_NAME: 'Participante',
              TOOLBAR_ALWAYS_VISIBLE: false,
              INITIAL_TOOLBAR_TIMEOUT: 20000,
              TOOLBAR_TIMEOUT: 4000,
              TOOLBAR_BUTTONS: [...MEET_TOOLBAR_BUTTONS],
              SETTINGS_SECTIONS: ['devices', 'language', 'moderator', 'profile', 'calendar', 'more'],
              VIDEO_LAYOUT_FIT: 'both',
              AUTO_PIN_LATEST_SCREEN_SHARE: true,
              JITSI_WATERMARK_LINK: 'https://app.etholys.com/hub/meet',
              BRAND_WATERMARK_LINK: 'https://app.etholys.com/hub/meet',
              SUPPORT_URL: 'https://app.etholys.com/hub/meet',
              DEFAULT_LOGO_URL: 'https://app.etholys.com/meet-brand/etholys-mark.svg',
              DEFAULT_WELCOME_PAGE_LOGO_URL: 'https://app.etholys.com/meet-brand/etholys-meet.svg',
            },
          });
          apiRef.current = api;
          const iframe = api.getIFrame();
          applyMeetIframeMediaPermissions(iframe);
          iframe.style.border = '0';
          iframe.style.borderRadius = '16px';
          iframe.style.background = '#202124';
          sizeMeetIframe(parent, iframe);

          resizeObserver = new ResizeObserver(() => {
            if (disposed || !apiRef.current || !parentRef.current) return;
            try {
              sizeMeetIframe(parentRef.current, apiRef.current.getIFrame());
            } catch {
              /* ignore */
            }
          });
          resizeObserver.observe(parent);

          const allowWatch = window.setInterval(() => {
            if (disposed || !apiRef.current) {
              window.clearInterval(allowWatch);
              return;
            }
            try {
              const frame = apiRef.current.getIFrame();
              if (frame.getAttribute('allow') !== MEET_IFRAME_ALLOW) {
                applyMeetIframeMediaPermissions(frame);
              }
            } catch {
              window.clearInterval(allowWatch);
            }
          }, 1500);
          window.setTimeout(() => window.clearInterval(allowWatch), 30_000);

          const resolveParticipantName = (id?: string | null): string | null => {
            if (!id || !api) return null;
            try {
              const info = api.getParticipantsInfo?.() || [];
              const match = info.find(
                (p: any) => p.participantId === id || p.id === id,
              );
              const name = (match?.displayName || match?.formattedDisplayName || '').trim();
              return name || null;
            } catch {
              return null;
            }
          };

          const markJoined = () => {
            if (disposed || joinedRef.current) return;
            joinedRef.current = true;
            if (joinTimer) window.clearTimeout(joinTimer);
            setLoading(false);
            setJoinError(null);
            emitCount();
            // Roster pode atrasar — reforçar contagem local.
            window.setTimeout(emitCount, 400);
            window.setTimeout(emitCount, 1500);
            callbacksRef.current.onReady?.();
            countTimer = window.setInterval(emitCount, 4000);
          };

          api.addListener('videoConferenceJoined', markJoined);
          api.addListener('videoAvailabilityChanged', () => {
            if (joinedRef.current) emitCount();
          });

          const emitTranscript = (raw: unknown) => {
            const chunk = normalizeChorusLiveTranscript(raw);
            if (!chunk) return;
            const pid = chunk.participant?.id;
            const resolved = resolveParticipantName(pid);
            if (resolved) {
              chunk.participant = {
                id: pid,
                name: resolved,
                ...(chunk.participant?.avatarUrl
                  ? { avatarUrl: chunk.participant.avatarUrl }
                  : {}),
              };
            }
            callbacksRef.current.onTranscriptionChunk?.(chunk);
          };
          api.addListener('transcriptionChunkReceived', emitTranscript);
          api.addListener('endpointTextMessageReceived', emitTranscript);
          api.addListener('incomingMessage', emitTranscript);
          api.addListener('transcribingStatusChanged', (state: { on?: boolean } | boolean) => {
            const on = typeof state === 'boolean' ? state : Boolean(state?.on);
            callbacksRef.current.onRecordingStatus?.({
              on,
              mode: 'file',
              transcription: true,
            });
          });
          api.addListener('recordingStatusChanged', (state: RecordingState) => {
            callbacksRef.current.onRecordingStatus?.({
              on: Boolean(state?.on),
              mode: state?.mode || 'file',
              transcription: Boolean(state?.transcription),
              error: state?.error ?? null,
            });
          });
          api.addListener('participantJoined', (participant) => {
            emitCount();
            callbacksRef.current.onParticipantJoined?.(participant);
          });
          api.addListener('participantLeft', (participant) => {
            emitCount();
            callbacksRef.current.onParticipantLeft?.(participant);
          });
          api.addListener('dominantSpeakerChanged', (payload: { id?: string }) => {
            if (!payload?.id || !api) {
              callbacksRef.current.onDominantSpeakerChanged?.(null);
              return;
            }
            const name = resolveParticipantName(payload.id);
            callbacksRef.current.onDominantSpeakerChanged?.(name);
          });
          api.addListener('toolbarButtonClicked', (payload: { key?: string; id?: string }) => {
            const key = payload?.key || payload?.id;
            if (key === ETHOLYS_TRANSCRIPT_BUTTON_ID) {
              callbacksRef.current.onTranscriptToolbarClick?.();
            }
          });

          const onFatal = (payload?: { error?: { message?: string; name?: string }; message?: string }) => {
            if (joinedRef.current) return;
            const detail =
              payload?.error?.message ||
              payload?.error?.name ||
              payload?.message ||
              chorusRoomConnectError(locale);
            failJoin(detail);
          };
          api.addListener('conferenceFailed', onFatal);
          api.addListener('connectionFailed', onFatal);
          api.addListener('errorOccurred', (payload: {
            error?: { message?: string; name?: string; isFatal?: boolean };
            message?: string;
          }) => {
            const msg = payload?.error?.message || payload?.error?.name || payload?.message || '';
            if (/gum|getUserMedia|microphone|camera|device|permission|NotAllowed|NotReadable|NotFound/i.test(msg)) {
              callbacksRef.current.onError?.(chorusAvDeviceError(locale, msg));
              return;
            }
            if (payload?.error?.isFatal) onFatal(payload);
          });

          let leftEmitted = false;
          const emitLeft = () => {
            if (leftEmitted || disposed) return;
            leftEmitted = true;
            callbacksRef.current.onConferenceLeft?.();
          };
          api.addListener('videoConferenceLeft', emitLeft);
          api.addListener('readyToClose', emitLeft);

          joinTimer = window.setTimeout(() => {
            if (disposed || joinedRef.current) return;
            failJoin(chorusRoomJoinTimeoutError(locale));
          }, JOIN_TIMEOUT_MS);
        } catch (error) {
          failJoin(error instanceof Error ? error.message : chorusRoomOpenError(locale));
        }
      }

      void mount();
      return () => {
        disposed = true;
        if (joinTimer) window.clearTimeout(joinTimer);
        if (countTimer) window.clearInterval(countTimer);
        resizeObserver?.disconnect();
        const current = apiRef.current;
        apiRef.current = null;
        // Evitar hangup durante remounts espúrios enquanto a aba está em background.
        const backgrounded =
          typeof document !== 'undefined' && document.visibilityState === 'hidden';
        if (!backgrounded) {
          try {
            current?.executeCommand('hangup');
          } catch {
            /* ignore */
          }
        }
        try {
          current?.dispose();
        } catch {
          /* ignore */
        }
      };
      // Só remount quando muda a URL da sala ou o idioma da UI — nunca no hydrate do displayName.
    }, [meetingUrl, locale]);

    return (
      <div className="relative h-full min-h-0 w-full overflow-hidden rounded-2xl bg-[#202124]">
        <div
          ref={parentRef}
          className="absolute inset-0 h-full w-full overflow-hidden rounded-2xl [&_iframe]:h-full [&_iframe]:w-full [&_iframe]:border-0"
        />
        {loading && !joinError && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-2xl bg-[#202124]">
            <Loader2 className="h-8 w-8 animate-spin text-white/70" />
            <p className="text-xs text-white/50">
              {locale === 'pt'
                ? 'A entrar na sala…'
                : locale === 'en'
                  ? 'Joining the room…'
                  : 'Entrando a la sala…'}
            </p>
          </div>
        )}
        {joinError && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 rounded-2xl bg-slate-950/95 px-6 text-center">
            <p className="max-w-md text-sm text-red-200">{joinError}</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-full bg-teal-400 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-teal-300"
              >
                {locale === 'pt' ? 'Atualizar' : locale === 'en' ? 'Refresh' : 'Actualizar'}
              </button>
              <a
                href={meetingUrl}
                target="_blank"
                rel="noreferrer"
                className="rounded-full bg-white/10 px-4 py-2 text-xs font-medium text-white hover:bg-white/15"
              >
                {locale === 'pt'
                  ? 'Abrir numa nova janela'
                  : locale === 'en'
                    ? 'Open in new window'
                    : 'Abrir en ventana nueva'}
              </a>
            </div>
          </div>
        )}
      </div>
    );
  },
);
