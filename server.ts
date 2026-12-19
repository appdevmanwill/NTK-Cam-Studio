import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.CAM_STUDIO_BIND || '0.0.0.0';
const WS_PATH = '/ws/classroom';
const PROTOCOL_VERSION = 1;

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const ALLOWED_REACTIONS = new Set(['👏', '🔥', '💡', '❤️', '👍', '❓']);
const MAX_CHAT_MESSAGES = 120;
const MAX_PREVIEW_DATA_URL_LEN = 220_000;
const HOST_GRACE_MS = 45_000;

interface ServerParticipant {
  clientId: string;
  name: string;
  role: 'host' | 'student';
  joinedAt: number;
  handRaised: boolean;
  handRaisedAt: number | null;
  isCoPilot: boolean;
}

interface ServerChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  senderRole: 'host' | 'student';
  text: string;
  isQuestion: boolean;
  answered: boolean;
  createdAt: number;
}

interface ServerPollOption {
  id: string;
  label: string;
  votes: number;
}

interface ServerPoll {
  id: string;
  question: string;
  options: ServerPollOption[];
  isOpen: boolean;
  createdAt: number;
  totalVotes: number;
  voterChoices: Record<string, string>;
}

interface ServerStageSync {
  slideIndex: number;
  slideCount: number;
  slideTitle: string;
  slideNotes: string;
  layout: 'pip' | 'side-by-side' | 'screen-only' | 'camera-only';
  faceVisible: boolean;
  sourceMode: 'slides' | 'screen';
  previewDataUrl: string | null;
  updatedAt: number;
}

interface ServerRoomSettings {
  title: string;
  hostName: string;
  locked: boolean;
  chatEnabled: boolean;
  shareNotes: boolean;
}

interface ClassroomRoom {
  code: string;
  hostToken: string;
  isLive: boolean;
  startedAt: number;
  settings: ServerRoomSettings;
  hostSocket: WebSocket | null;
  hostClientId: string;
  hostGraceTimer: ReturnType<typeof setTimeout> | null;
  students: Map<string, { ws: WebSocket; participant: ServerParticipant }>;
  messages: ServerChatMessage[];
  activePoll: ServerPoll | null;
  stage: ServerStageSync;
}

interface SocketMeta {
  clientId: string;
  role: 'host' | 'student' | null;
  roomCode: string | null;
  isAlive: boolean;
}

const rooms = new Map<string, ClassroomRoom>();
const socketMeta = new WeakMap<WebSocket, SocketMeta>();

function generateCode(): string {
  for (let attempt = 0; attempt < 24; attempt += 1) {
    let raw = '';
    const bytes = crypto.randomBytes(6);
    for (let i = 0; i < 6; i += 1) {
      raw += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    const formatted = `${raw.slice(0, 3)}-${raw.slice(3, 6)}`;
    if (!rooms.has(formatted)) return formatted;
  }
  return `NTK-${crypto.randomBytes(2).toString('hex').toUpperCase().slice(0, 3)}`;
}

function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (cleaned.length !== 6) return null;
  return `${cleaned.slice(0, 3)}-${cleaned.slice(3, 6)}`;
}

function sanitizeText(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return clean || fallback;
}

function sanitizeNotes(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.slice(0, 6000);
}

function safeSend(ws: WebSocket | null | undefined, payload: Record<string, unknown>): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify({ protocolVersion: PROTOCOL_VERSION, ...payload }));
  } catch {
    // Ignore closed/broken socket writes; heartbeat will clean up.
  }
}

function buildPublicRoomState(room: ClassroomRoom, includeNotesForStudent: boolean) {
  const studentList: ServerParticipant[] = Array.from(room.students.values()).map(
    (entry) => entry.participant
  );
  const raisedHands = studentList
    .filter((p) => p.handRaised)
    .sort((a, b) => (a.handRaisedAt ?? 0) - (b.handRaisedAt ?? 0));

  const stage = includeNotesForStudent || room.settings.shareNotes
    ? room.stage
    : { ...room.stage, slideNotes: '' };

  return {
    code: room.code,
    isLive: room.isLive,
    startedAt: room.startedAt,
    settings: room.settings,
    viewerCount: studentList.length,
    participants: studentList,
    raisedHands,
    messages: room.messages,
    activePoll: room.activePoll,
    stage,
  };
}

function broadcastRoomState(room: ClassroomRoom): void {
  const hostState = buildPublicRoomState(room, true);
  safeSend(room.hostSocket, { type: 'room:state', state: hostState });

  const studentState = buildPublicRoomState(room, false);
  for (const entry of room.students.values()) {
    safeSend(entry.ws, { type: 'room:state', state: studentState });
  }
}

function broadcastToAll(room: ClassroomRoom, payload: Record<string, unknown>): void {
  safeSend(room.hostSocket, payload);
  for (const entry of room.students.values()) {
    safeSend(entry.ws, payload);
  }
}

function endClassroomRoom(room: ClassroomRoom, reason: string): void {
  if (room.hostGraceTimer) {
    clearTimeout(room.hostGraceTimer);
    room.hostGraceTimer = null;
  }
  room.isLive = false;
  for (const entry of room.students.values()) {
    safeSend(entry.ws, { type: 'room:ended', code: room.code, reason });
  }
  safeSend(room.hostSocket, { type: 'room:ended', code: room.code, reason });
  room.students.clear();
  rooms.delete(room.code);
}

function handleSocketDisconnect(ws: WebSocket): void {
  const meta = socketMeta.get(ws);
  if (!meta || !meta.roomCode) return;

  const room = rooms.get(meta.roomCode);
  if (!room) return;

  if (meta.role === 'student') {
    if (room.students.delete(meta.clientId)) {
      safeSend(room.hostSocket, {
        type: 'student:left',
        clientId: meta.clientId,
      });
      broadcastRoomState(room);
    }
    return;
  }

  if (meta.role === 'host' && room.hostSocket === ws) {
    room.hostSocket = null;
    if (room.hostGraceTimer) clearTimeout(room.hostGraceTimer);
    room.hostGraceTimer = setTimeout(() => {
      const current = rooms.get(room.code);
      if (current && !current.hostSocket) {
        endClassroomRoom(current, 'Instructor disconnected.');
      }
    }, HOST_GRACE_MS);
  }
}

function handleClientMessage(ws: WebSocket, raw: string): void {
  let msg: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return;
    msg = parsed as Record<string, unknown>;
  } catch {
    return;
  }

  const meta = socketMeta.get(ws);
  if (!meta) return;

  if (
    msg.protocolVersion !== undefined &&
    msg.protocolVersion !== null &&
    msg.protocolVersion !== PROTOCOL_VERSION
  ) {
    safeSend(ws, {
      type: 'classroom:error',
      code: 'UNSUPPORTED_PROTOCOL_VERSION',
      supportedVersion: PROTOCOL_VERSION,
      message: `Client protocol v${String(msg.protocolVersion)} is not supported by this server (expects v${PROTOCOL_VERSION}).`,
    });
    return;
  }

  const type = typeof msg.type === 'string' ? msg.type : '';

  if (type === 'ping') {
    safeSend(ws, { type: 'pong', ts: Date.now() });
    return;
  }

  // 1. Host creates a new Live Classroom room
  if (type === 'host:create') {
    // Clean up any previous room owned by this socket
    if (meta.role === 'host' && meta.roomCode) {
      const prev = rooms.get(meta.roomCode);
      if (prev && prev.hostSocket === ws) {
        endClassroomRoom(prev, 'Instructor started a new session.');
      }
    }

    const requested = normalizeCode(msg.preferredCode);
    const code = requested && !rooms.has(requested) ? requested : generateCode();
    const hostToken = crypto.randomBytes(16).toString('hex');

    const initialStageRaw = (msg.stage && typeof msg.stage === 'object'
      ? msg.stage
      : {}) as Record<string, unknown>;

    const room: ClassroomRoom = {
      code,
      hostToken,
      isLive: true,
      startedAt: Date.now(),
      settings: {
        title: sanitizeText(msg.title, 72, 'Live Tutoring Session'),
        hostName: sanitizeText(msg.hostName, 40, 'Instructor'),
        locked: false,
        chatEnabled: true,
        shareNotes: Boolean(msg.shareNotes),
      },
      hostSocket: ws,
      hostClientId: meta.clientId,
      hostGraceTimer: null,
      students: new Map(),
      messages: [],
      activePoll: null,
      stage: {
        slideIndex: Number(initialStageRaw.slideIndex) || 0,
        slideCount: Math.max(1, Number(initialStageRaw.slideCount) || 1),
        slideTitle: sanitizeText(initialStageRaw.slideTitle, 120, 'Live Stage'),
        slideNotes: sanitizeNotes(initialStageRaw.slideNotes),
        layout:
          initialStageRaw.layout === 'side-by-side' ||
          initialStageRaw.layout === 'screen-only' ||
          initialStageRaw.layout === 'camera-only'
            ? initialStageRaw.layout
            : 'pip',
        faceVisible: initialStageRaw.faceVisible !== false,
        sourceMode: initialStageRaw.sourceMode === 'screen' ? 'screen' : 'slides',
        previewDataUrl:
          typeof initialStageRaw.previewDataUrl === 'string' &&
          initialStageRaw.previewDataUrl.startsWith('data:image/') &&
          initialStageRaw.previewDataUrl.length <= MAX_PREVIEW_DATA_URL_LEN
            ? initialStageRaw.previewDataUrl
            : null,
        updatedAt: Date.now(),
      },
    };

    rooms.set(code, room);
    meta.role = 'host';
    meta.roomCode = code;

    safeSend(ws, {
      type: 'host:created',
      code,
      hostToken,
      clientId: meta.clientId,
      state: buildPublicRoomState(room, true),
    });
    return;
  }

  // 2. Host reconnects with code + hostToken
  if (type === 'host:reconnect') {
    const code = normalizeCode(msg.code);
    const token = typeof msg.hostToken === 'string' ? msg.hostToken : '';
    const room = code ? rooms.get(code) : undefined;
    if (!room || !token || room.hostToken !== token) {
      safeSend(ws, {
        type: 'classroom:error',
        code: 'RECONNECT_FAILED',
        message: 'Live classroom session expired. Start a new broadcast to get a fresh link.',
      });
      return;
    }

    if (room.hostGraceTimer) {
      clearTimeout(room.hostGraceTimer);
      room.hostGraceTimer = null;
    }

    room.hostSocket = ws;
    room.hostClientId = meta.clientId;
    meta.role = 'host';
    meta.roomCode = room.code;

    safeSend(ws, {
      type: 'host:created',
      code: room.code,
      hostToken: room.hostToken,
      clientId: meta.clientId,
      state: buildPublicRoomState(room, true),
    });

    // Prompt host to re-establish WebRTC offers for currently connected students
    for (const entry of room.students.values()) {
      safeSend(ws, {
        type: 'student:joined',
        student: entry.participant,
      });
    }
    return;
  }

  // 3. Zero-login Student join
  if (type === 'student:join') {
    const code = normalizeCode(msg.code);
    const room = code ? rooms.get(code) : undefined;
    if (!room || !room.isLive) {
      safeSend(ws, {
        type: 'classroom:error',
        code: 'ROOM_NOT_FOUND',
        message: 'This live classroom is not active right now. Ask your tutor for a fresh link.',
      });
      return;
    }

    if (room.settings.locked) {
      safeSend(ws, {
        type: 'classroom:error',
        code: 'ROOM_LOCKED',
        message: 'This classroom is currently locked by the instructor.',
      });
      return;
    }

    const participant: ServerParticipant = {
      clientId: meta.clientId,
      name: sanitizeText(msg.name, 36, 'Student'),
      role: 'student',
      joinedAt: Date.now(),
      handRaised: false,
      handRaisedAt: null,
      isCoPilot: false,
    };

    room.students.set(meta.clientId, { ws, participant });
    meta.role = 'student';
    meta.roomCode = room.code;

    safeSend(ws, {
      type: 'student:joined_ack',
      clientId: meta.clientId,
      code: room.code,
      state: buildPublicRoomState(room, false),
    });

    // Notify host immediately so host initiates a direct WebRTC video/audio offer
    safeSend(room.hostSocket, {
      type: 'student:joined',
      student: participant,
    });

    broadcastRoomState(room);
    return;
  }

  // All remaining messages require an active room membership
  if (!meta.roomCode || !meta.role) return;
  const room = rooms.get(meta.roomCode);
  if (!room || !room.isLive) return;

  // 4. WebRTC Signaling Relay
  if (type === 'webrtc:offer' && meta.role === 'host') {
    const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
    const student = room.students.get(targetId);
    if (student && msg.sdp) {
      safeSend(student.ws, {
        type: 'webrtc:offer',
        fromId: meta.clientId,
        sdp: msg.sdp,
      });
    }
    return;
  }

  if (type === 'webrtc:answer' && meta.role === 'student') {
    if (msg.sdp) {
      safeSend(room.hostSocket, {
        type: 'webrtc:answer',
        fromId: meta.clientId,
        sdp: msg.sdp,
      });
    }
    return;
  }

  if (type === 'webrtc:ice') {
    if (meta.role === 'host') {
      const targetId = typeof msg.targetId === 'string' ? msg.targetId : '';
      const student = room.students.get(targetId);
      if (student && msg.candidate) {
        safeSend(student.ws, {
          type: 'webrtc:ice',
          fromId: meta.clientId,
          candidate: msg.candidate,
        });
      }
    } else if (meta.role === 'student' && msg.candidate) {
      safeSend(room.hostSocket, {
        type: 'webrtc:ice',
        fromId: meta.clientId,
        candidate: msg.candidate,
      });
    }
    return;
  }

  if (type === 'webrtc:request_offer' && meta.role === 'student') {
    const student = room.students.get(meta.clientId);
    if (student) {
      safeSend(room.hostSocket, {
        type: 'student:joined',
        student: student.participant,
      });
    }
    return;
  }

  // 5. Host Stage Sync (slide info, notes, layout, face visibility, preview snapshot)
  if (type === 'host:stage_sync' && meta.role === 'host') {
    const payload = (msg.stage && typeof msg.stage === 'object' ? msg.stage : msg) as Record<
      string,
      unknown
    >;

    const nextPreview =
      typeof payload.previewDataUrl === 'string' &&
      payload.previewDataUrl.startsWith('data:image/') &&
      payload.previewDataUrl.length <= MAX_PREVIEW_DATA_URL_LEN
        ? payload.previewDataUrl
        : payload.previewDataUrl === null
          ? null
          : room.stage.previewDataUrl;

    room.stage = {
      slideIndex:
        typeof payload.slideIndex === 'number' ? Math.max(0, payload.slideIndex) : room.stage.slideIndex,
      slideCount:
        typeof payload.slideCount === 'number'
          ? Math.max(1, payload.slideCount)
          : room.stage.slideCount,
      slideTitle:
        typeof payload.slideTitle === 'string'
          ? sanitizeText(payload.slideTitle, 120, room.stage.slideTitle)
          : room.stage.slideTitle,
      slideNotes:
        typeof payload.slideNotes === 'string'
          ? sanitizeNotes(payload.slideNotes)
          : room.stage.slideNotes,
      layout:
        payload.layout === 'pip' ||
        payload.layout === 'side-by-side' ||
        payload.layout === 'screen-only' ||
        payload.layout === 'camera-only'
          ? payload.layout
          : room.stage.layout,
      faceVisible:
        typeof payload.faceVisible === 'boolean' ? payload.faceVisible : room.stage.faceVisible,
      sourceMode:
        payload.sourceMode === 'screen' || payload.sourceMode === 'slides'
          ? payload.sourceMode
          : room.stage.sourceMode,
      previewDataUrl: nextPreview,
      updatedAt: Date.now(),
    };

    const studentStage = room.settings.shareNotes
      ? room.stage
      : { ...room.stage, slideNotes: '' };

    for (const entry of room.students.values()) {
      safeSend(entry.ws, { type: 'stage:sync', stage: studentStage });
    }
    return;
  }

  // 6. Host Settings Update
  if (type === 'host:update_settings' && meta.role === 'host') {
    if (typeof msg.title === 'string') {
      room.settings.title = sanitizeText(msg.title, 72, room.settings.title);
    }
    if (typeof msg.hostName === 'string') {
      room.settings.hostName = sanitizeText(msg.hostName, 40, room.settings.hostName);
    }
    if (typeof msg.locked === 'boolean') {
      room.settings.locked = msg.locked;
    }
    if (typeof msg.chatEnabled === 'boolean') {
      room.settings.chatEnabled = msg.chatEnabled;
    }
    if (typeof msg.shareNotes === 'boolean') {
      room.settings.shareNotes = msg.shareNotes;
    }
    broadcastRoomState(room);
    return;
  }

  // 7. Host Ends Broadcast
  if (type === 'host:end' && meta.role === 'host') {
    endClassroomRoom(room, 'The instructor ended this live class.');
    return;
  }

  // 8. Chat & Q&A
  if (type === 'chat:send') {
    if (meta.role === 'student' && !room.settings.chatEnabled) return;
    const text = sanitizeText(msg.text, 420);
    if (!text) return;

    const messageId =
      typeof msg.messageId === 'string' && msg.messageId.trim().length > 0
        ? msg.messageId.trim().slice(0, 64)
        : `msg-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

    const senderName =
      meta.role === 'host'
        ? room.settings.hostName
        : room.students.get(meta.clientId)?.participant.name ?? 'Student';

    const chatMessage: ServerChatMessage = {
      id: messageId,
      senderId: meta.clientId,
      senderName,
      senderRole: meta.role,
      text,
      isQuestion: meta.role === 'student' && Boolean(msg.isQuestion),
      answered: false,
      createdAt: Date.now(),
    };

    const existingIdx = room.messages.findIndex((m) => m.id === messageId);
    if (existingIdx >= 0) {
      room.messages[existingIdx] = chatMessage;
    } else {
      room.messages.push(chatMessage);
      if (room.messages.length > MAX_CHAT_MESSAGES) {
        room.messages = room.messages.slice(room.messages.length - MAX_CHAT_MESSAGES);
      }
    }

    broadcastToAll(room, { type: 'chat:message', message: chatMessage });
    return;
  }

  if (type === 'chat:mark_answered' && meta.role === 'host') {
    const messageId = typeof msg.messageId === 'string' ? msg.messageId : '';
    const answered = msg.answered !== false;
    const found = room.messages.find((m) => m.id === messageId);
    if (found) {
      found.answered = answered;
      broadcastToAll(room, { type: 'chat:updated', message: found });
    }
    return;
  }

  // 9. Raise Hand Queue
  if (type === 'hand:toggle' && meta.role === 'student') {
    const student = room.students.get(meta.clientId);
    if (!student) return;
    const nextRaised =
      typeof msg.raised === 'boolean' ? msg.raised : !student.participant.handRaised;
    student.participant.handRaised = nextRaised;
    student.participant.handRaisedAt = nextRaised ? Date.now() : null;
    broadcastRoomState(room);
    return;
  }

  if (type === 'hand:lower_student' && meta.role === 'host') {
    const targetId = typeof msg.clientId === 'string' ? msg.clientId : '';
    const student = room.students.get(targetId);
    if (student) {
      student.participant.handRaised = false;
      student.participant.handRaisedAt = null;
      broadcastRoomState(room);
    }
    return;
  }

  if (type === 'hand:clear_all' && meta.role === 'host') {
    for (const student of room.students.values()) {
      student.participant.handRaised = false;
      student.participant.handRaisedAt = null;
    }
    broadcastRoomState(room);
    return;
  }

  // 10. Live Polls
  if (type === 'poll:create' && meta.role === 'host') {
    const question = sanitizeText(msg.question, 140);
    const rawOptions = Array.isArray(msg.options) ? msg.options : [];
    const options = rawOptions
      .map((o) => sanitizeText(o, 80))
      .filter((o) => o.length > 0)
      .slice(0, 5);

    if (!question || options.length < 2) return;

    room.activePoll = {
      id: `poll-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      question,
      options: options.map((label, idx) => ({
        id: `opt-${idx + 1}`,
        label,
        votes: 0,
      })),
      isOpen: true,
      createdAt: Date.now(),
      totalVotes: 0,
      voterChoices: {},
    };
    broadcastRoomState(room);
    return;
  }

  if (type === 'poll:vote' && meta.role === 'student') {
    const poll = room.activePoll;
    if (!poll || !poll.isOpen) return;
    const optionId = typeof msg.optionId === 'string' ? msg.optionId : '';
    if (!poll.options.some((o) => o.id === optionId)) return;

    poll.voterChoices[meta.clientId] = optionId;
    const tally = new Map<string, number>();
    for (const chosen of Object.values(poll.voterChoices)) {
      tally.set(chosen, (tally.get(chosen) ?? 0) + 1);
    }
    poll.options = poll.options.map((o) => ({
      ...o,
      votes: tally.get(o.id) ?? 0,
    }));
    poll.totalVotes = Object.keys(poll.voterChoices).length;
    broadcastRoomState(room);
    return;
  }

  if (type === 'poll:close' && meta.role === 'host') {
    if (room.activePoll) {
      room.activePoll.isOpen = false;
      broadcastRoomState(room);
    }
    return;
  }

  if (type === 'poll:clear' && meta.role === 'host') {
    room.activePoll = null;
    broadcastRoomState(room);
    return;
  }

  // 11. Live Emoji Reactions
  if (type === 'reaction:send') {
    const emoji = typeof msg.emoji === 'string' ? msg.emoji.trim() : '';
    if (!ALLOWED_REACTIONS.has(emoji)) return;
    const senderName =
      meta.role === 'host'
        ? room.settings.hostName
        : room.students.get(meta.clientId)?.participant.name ?? 'Student';

    broadcastToAll(room, {
      type: 'reaction:event',
      reaction: {
        id: `rx-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        emoji,
        senderId: meta.clientId,
        senderName,
        createdAt: Date.now(),
      },
    });
    return;
  }

  // 12. Co-Presenter / Co-Pilot Role Management & Server-Authorized Stage Actions
  if (type === 'host:set_copilot' && meta.role === 'host') {
    const targetId = typeof msg.clientId === 'string' ? msg.clientId : '';
    const enabled = Boolean(msg.isCoPilot);
    const student = room.students.get(targetId);
    if (student) {
      student.participant.isCoPilot = enabled;
      broadcastRoomState(room);
    }
    return;
  }

  if (type === 'copilot:action' && meta.role === 'student') {
    const student = room.students.get(meta.clientId);
    if (!student || !student.participant.isCoPilot) return;
    const action = msg.action;
    if (
      action !== 'prev-slide' &&
      action !== 'next-slide' &&
      action !== 'goto-slide' &&
      action !== 'toggle-face'
    ) {
      return;
    }
    const slideIndex =
      action === 'goto-slide' && typeof msg.slideIndex === 'number' && Number.isFinite(msg.slideIndex)
        ? Math.max(0, Math.round(msg.slideIndex))
        : undefined;

    safeSend(room.hostSocket, {
      type: 'copilot:action',
      fromId: student.participant.clientId,
      fromName: student.participant.name,
      action,
      ...(slideIndex !== undefined ? { slideIndex } : {}),
    });
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, protocolVersion: PROTOCOL_VERSION, activeClassrooms: rooms.size });
  });

  app.get('/api/classroom/:code', (req, res) => {
    const code = normalizeCode(req.params.code);
    const room = code ? rooms.get(code) : undefined;
    if (!room || !room.isLive) {
      res.status(404).json({
        protocolVersion: PROTOCOL_VERSION,
        exists: false,
        code: code ?? req.params.code,
        isLive: false,
        title: '',
        hostName: '',
        viewerCount: 0,
        locked: false,
      });
      return;
    }

    res.json({
      protocolVersion: PROTOCOL_VERSION,
      exists: true,
      code: room.code,
      isLive: room.isLive,
      title: room.settings.title,
      hostName: room.settings.hostName,
      viewerCount: room.students.size,
      locked: room.settings.locked,
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

  server.on('upgrade', (request, socket, head) => {
    const reqUrl = request.url || '';
    const pathname = reqUrl.split('?')[0];
    if (pathname === WS_PATH) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server },
        hmr: hmrDisabled ? false : { server },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  wss.on('connection', (ws: WebSocket) => {
    const clientId = `c-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    socketMeta.set(ws, {
      clientId,
      role: null,
      roomCode: null,
      isAlive: true,
    });

    ws.on('pong', () => {
      const meta = socketMeta.get(ws);
      if (meta) meta.isAlive = true;
    });

    ws.on('message', (data) => {
      const text = typeof data === 'string' ? data : data.toString('utf8');
      handleClientMessage(ws, text);
    });

    ws.on('close', () => {
      handleSocketDisconnect(ws);
    });

    ws.on('error', () => {
      handleSocketDisconnect(ws);
    });
  });

  // Server-side heartbeat keeps sockets healthy behind proxies and prunes stale clients
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const meta = socketMeta.get(ws);
      if (!meta) continue;
      if (!meta.isAlive) {
        ws.terminate();
        continue;
      }
      meta.isAlive = false;
      ws.ping();
    }
  }, 25_000);

  wss.on('close', () => {
    clearInterval(heartbeat);
  });

  server.listen(PORT, HOST, () => {
    const bound = server.address();
    const actualPort = typeof bound === 'object' && bound ? bound.port : PORT;
    console.log(`NTK Cam Studio server listening on http://${HOST}:${actualPort}`);
  });
}

void startServer();
