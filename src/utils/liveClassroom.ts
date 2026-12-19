import type { LayoutMode } from '../types/studio';

export const CLASSROOM_WS_PATH = '/ws/classroom';
export const CLASSROOM_QUERY_PARAM = 'classroom';
export const CLASSROOM_PROTOCOL_VERSION = 1;

export function isSupportedProtocolVersion(version: unknown): boolean {
  return version === undefined || version === null || version === CLASSROOM_PROTOCOL_VERSION;
}

export function stampProtocolVersion<T extends Record<string, unknown>>(
  payload: T
): T & { protocolVersion: number } {
  return {
    protocolVersion: CLASSROOM_PROTOCOL_VERSION,
    ...payload,
  };
}

export type ClassroomConnectionStatus =
  | 'idle'
  | 'connecting'
  | 'live'
  | 'reconnecting'
  | 'ended'
  | 'error';

export type CoPilotActionType = 'prev-slide' | 'next-slide' | 'goto-slide' | 'toggle-face';

export interface CoPilotActionEvent {
  fromId: string;
  fromName: string;
  action: CoPilotActionType;
  slideIndex?: number;
}

export function isValidCoPilotAction(action: unknown): action is CoPilotActionType {
  return (
    action === 'prev-slide' ||
    action === 'next-slide' ||
    action === 'goto-slide' ||
    action === 'toggle-face'
  );
}

export interface ClassroomParticipant {
  clientId: string;
  name: string;
  role: 'host' | 'student';
  joinedAt: number;
  handRaised: boolean;
  handRaisedAt: number | null;
  isCoPilot?: boolean;
}

export interface ClassroomChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: 'host' | 'student';
  text: string;
  isQuestion: boolean;
  answered: boolean;
  createdAt: number;
}

export interface ClassroomPollOption {
  id: string;
  label: string;
  votes: number;
}

export interface ClassroomPoll {
  id: string;
  question: string;
  options: ClassroomPollOption[];
  isOpen: boolean;
  createdAt: number;
  totalVotes: number;
  /** Map of voter clientId -> optionId (kept server-side and optional in snapshots for own-vote highlight) */
  voterChoices?: Record<string, string>;
}

export interface ClassroomStageSync {
  slideIndex: number;
  slideCount: number;
  slideTitle: string;
  slideNotes: string;
  layout: LayoutMode;
  faceVisible: boolean;
  sourceMode: 'slides' | 'screen';
  /** Optional compressed JPEG/WebP preview frame so students always see synced slides even before WebRTC connects */
  previewDataUrl: string | null;
  updatedAt: number;
}

export interface ClassroomSettings {
  title: string;
  hostName: string;
  locked: boolean;
  chatEnabled: boolean;
  shareNotes: boolean;
}

export interface ClassroomPublicState {
  code: string;
  isLive: boolean;
  startedAt: number;
  settings: ClassroomSettings;
  viewerCount: number;
  participants: ClassroomParticipant[];
  raisedHands: ClassroomParticipant[];
  messages: ClassroomChatMessage[];
  activePoll: ClassroomPoll | null;
  stage: ClassroomStageSync;
}

export interface ClassroomReactionEvent {
  id: string;
  emoji: string;
  senderId: string;
  senderName: string;
  createdAt: number;
}

export interface ClassroomSummaryResponse {
  protocolVersion?: number;
  exists: boolean;
  code: string;
  isLive: boolean;
  title: string;
  hostName: string;
  viewerCount: number;
  locked: boolean;
}

export const ALLOWED_CLASSROOM_REACTIONS = ['👏', '🔥', '💡', '❤️', '👍', '❓'] as const;

export const POLL_PRESETS: Array<{ label: string; question: string; options: string[] }> = [
  {
    label: 'Pace Check',
    question: 'How is the pacing right now?',
    options: ['Following along', 'A bit fast — slow down', 'Can we repeat that?'],
  },
  {
    label: 'Understanding',
    question: 'Does this concept make sense so far?',
    options: ['Crystal clear', 'Mostly got it', 'Need another example'],
  },
  {
    label: 'Ready to Move On',
    question: 'Ready to jump to the next topic?',
    options: ['Yes, let’s go!', 'Hold on — I have a question'],
  },
];

// Exclude visually ambiguous characters (0/O, 1/I/L)
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/**
 * Generates a human-readable 6-character classroom code formatted as `ABC-DEF`.
 */
export function generateClassroomCode(randomFn: () => number = Math.random): string {
  let raw = '';
  for (let i = 0; i < 6; i += 1) {
    const idx = Math.floor(randomFn() * ROOM_CODE_ALPHABET.length);
    raw += ROOM_CODE_ALPHABET[Math.max(0, Math.min(ROOM_CODE_ALPHABET.length - 1, idx))];
  }
  return `${raw.slice(0, 3)}-${raw.slice(3, 6)}`;
}

/**
 * Normalizes any user input (e.g. "ab3k9p", "AB3-K9P", or a full classroom URL)
 * into canonical `XXX-XXX` uppercase format, or returns null if invalid.
 */
export function normalizeClassroomCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  // If the user pasted a full share URL, extract the query parameter first
  if (trimmed.includes('?') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    const extracted = parseClassroomCodeFromUrl(trimmed);
    if (extracted) return extracted;
  }

  const cleaned = trimmed.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== 6) return null;
  return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 6)}`;
}

export function isValidClassroomCode(input: string): boolean {
  return normalizeClassroomCode(input) !== null;
}

/**
 * Builds the zero-login student join link for a classroom code.
 */
export function buildClassroomJoinUrl(code: string, origin: string, pathname = '/'): string {
  const normalized = normalizeClassroomCode(code) ?? code.trim().toUpperCase();
  const base = origin.replace(/\/+$/, '');
  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const url = new URL(`${base}${cleanPath}`);
  url.searchParams.set(CLASSROOM_QUERY_PARAM, normalized);
  return url.toString();
}

/**
 * Extracts a normalized classroom code from a full URL or search string (`?classroom=ABC-DEF`).
 */
export function parseClassroomCodeFromUrl(urlOrSearch: string): string | null {
  if (!urlOrSearch) return null;
  try {
    let search = urlOrSearch;
    if (urlOrSearch.includes('://')) {
      search = new URL(urlOrSearch).search;
    } else if (urlOrSearch.includes('?')) {
      search = urlOrSearch.slice(urlOrSearch.indexOf('?'));
    }
    const params = new URLSearchParams(search);
    const raw = params.get(CLASSROOM_QUERY_PARAM) ?? params.get('join') ?? params.get('room');
    if (!raw) return null;
    const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (cleaned.length !== 6) return null;
    return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 6)}`;
  } catch {
    return null;
  }
}

/**
 * Computes WebSocket URL (`ws://` or `wss://`) for the live classroom endpoint.
 */
export function buildClassroomWsUrl(locationLike: {
  protocol: string;
  host: string;
}): string {
  if (!['http:', 'https:'].includes(locationLike.protocol) || !locationLike.host) {
    throw new Error('Online Classroom needs the web edition running on its classroom server.');
  }
  const wsProto = locationLike.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProto}//${locationLike.host}${CLASSROOM_WS_PATH}`;
}

export function sanitizeDisplayName(name: string, fallback = 'Student'): string {
  const cleaned = name.replace(/\s+/g, ' ').trim().slice(0, 36);
  return cleaned || fallback;
}

export function sanitizeChatText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 420);
}

export function sanitizeReactionEmoji(emoji: string): string | null {
  const trimmed = emoji.trim();
  if ((ALLOWED_CLASSROOM_REACTIONS as readonly string[]).includes(trimmed)) {
    return trimmed;
  }
  return null;
}

/**
 * Idempotently appends a chat message (deduping by `id`) and keeps the latest `maxMessages`.
 */
export function upsertChatMessage(
  messages: ClassroomChatMessage[],
  incoming: ClassroomChatMessage,
  maxMessages = 120
): ClassroomChatMessage[] {
  const existsIdx = messages.findIndex((m) => m.id === incoming.id);
  if (existsIdx >= 0) {
    const next = [...messages];
    next[existsIdx] = incoming;
    return next;
  }
  const next = [...messages, incoming];
  return next.length > maxMessages ? next.slice(next.length - maxMessages) : next;
}

export function markQuestionAnsweredInList(
  messages: ClassroomChatMessage[],
  messageId: string,
  answered = true
): ClassroomChatMessage[] {
  return messages.map((m) => (m.id === messageId ? { ...m, answered } : m));
}

/**
 * Returns students with raised hands ordered oldest-first (fair FIFO tutor queue).
 */
export function getOrderedRaisedHands(
  participants: ClassroomParticipant[]
): ClassroomParticipant[] {
  return participants
    .filter((p) => p.role === 'student' && p.handRaised)
    .sort((a, b) => (a.handRaisedAt ?? 0) - (b.handRaisedAt ?? 0));
}

/**
 * Creates a clean Live Poll object from a question and 2-5 option labels.
 */
export function createClassroomPoll(
  id: string,
  question: string,
  optionLabels: string[],
  now = Date.now()
): ClassroomPoll | null {
  const cleanQuestion = question.replace(/\s+/g, ' ').trim().slice(0, 140);
  const cleanOptions = optionLabels
    .map((o) => o.replace(/\s+/g, ' ').trim().slice(0, 80))
    .filter((o) => o.length > 0)
    .slice(0, 5);
  if (!cleanQuestion || cleanOptions.length < 2) return null;

  return {
    id,
    question: cleanQuestion,
    options: cleanOptions.map((label, idx) => ({
      id: `opt-${idx + 1}`,
      label,
      votes: 0,
    })),
    isOpen: true,
    createdAt: now,
    totalVotes: 0,
    voterChoices: {},
  };
}

/**
 * Records or updates a single vote per `clientId` on an open poll and recalculates counts.
 */
export function castPollVote(
  poll: ClassroomPoll,
  clientId: string,
  optionId: string
): ClassroomPoll {
  if (!poll.isOpen) return poll;
  if (!poll.options.some((o) => o.id === optionId)) return poll;

  const prevChoices = poll.voterChoices ?? {};
  if (prevChoices[clientId] === optionId) return poll;

  const nextChoices: Record<string, string> = {
    ...prevChoices,
    [clientId]: optionId,
  };

  const tally = new Map<string, number>();
  for (const chosen of Object.values(nextChoices)) {
    tally.set(chosen, (tally.get(chosen) ?? 0) + 1);
  }

  const nextOptions = poll.options.map((o) => ({
    ...o,
    votes: tally.get(o.id) ?? 0,
  }));

  return {
    ...poll,
    options: nextOptions,
    totalVotes: Object.keys(nextChoices).length,
    voterChoices: nextChoices,
  };
}

export function getPollOptionPercent(votes: number, totalVotes: number): number {
  if (totalVotes <= 0 || votes <= 0) return 0;
  return Math.round((votes / totalVotes) * 100);
}

/**
 * Formats shared class notes and Q&A recap into a clean plain-text handout students can download.
 */
export function formatStudentHandoutText(params: {
  classTitle: string;
  hostName: string;
  code: string;
  stage: ClassroomStageSync;
  messages: ClassroomChatMessage[];
}): string {
  const lines: string[] = [
    `NTK Cam Studio — Live Class Notes`,
    `Class: ${params.classTitle}`,
    `Instructor: ${params.hostName}`,
    `Room Code: ${params.code}`,
    `Exported: ${new Date().toLocaleString()}`,
    '',
    `Current Slide (${params.stage.slideIndex + 1}/${Math.max(1, params.stage.slideCount)}): ${params.stage.slideTitle}`,
    '----------------------------------------',
    params.stage.slideNotes.trim() || '(No speaker notes shared for this slide.)',
  ];

  const questions = params.messages.filter((m) => m.isQuestion);
  if (questions.length > 0) {
    lines.push('', 'Class Q&A', '----------------------------------------');
    for (const q of questions) {
      const status = q.answered ? '[Answered]' : '[Open]';
      lines.push(`${status} ${q.senderName}: ${q.text}`);
    }
  }

  return lines.join('\n');
}
