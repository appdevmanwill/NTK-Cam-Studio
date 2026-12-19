import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClassroomJoinUrl,
  buildClassroomWsUrl,
  castPollVote,
  CLASSROOM_PROTOCOL_VERSION,
  createClassroomPoll,
  formatStudentHandoutText,
  generateClassroomCode,
  getOrderedRaisedHands,
  getPollOptionPercent,
  isSupportedProtocolVersion,
  isValidClassroomCode,
  markQuestionAnsweredInList,
  normalizeClassroomCode,
  parseClassroomCodeFromUrl,
  sanitizeChatText,
  sanitizeDisplayName,
  sanitizeReactionEmoji,
  stampProtocolVersion,
  upsertChatMessage,
  type ClassroomChatMessage,
  type ClassroomParticipant,
} from './liveClassroom';

test('protocol version helpers stamp v1 and reject unsupported versions', () => {
  assert.equal(CLASSROOM_PROTOCOL_VERSION, 1);
  assert.equal(isSupportedProtocolVersion(1), true);
  assert.equal(isSupportedProtocolVersion(undefined), true);
  assert.equal(isSupportedProtocolVersion(2), false);
  const stamped = stampProtocolVersion({ type: 'ping' });
  assert.equal(stamped.protocolVersion, 1);
  assert.equal(stamped.type, 'ping');
});

test('generateClassroomCode returns canonical XXX-XXX format without ambiguous chars', () => {
  const code = generateClassroomCode(() => 0.42);
  assert.match(code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  assert.equal(isValidClassroomCode(code), true);
  assert.equal(/[01OIL]/.test(code), false);
});

test('normalizeClassroomCode handles lowercase, spaces, hyphens, and pasted URLs', () => {
  assert.equal(normalizeClassroomCode('ab3k9p'), 'AB3-K9P');
  assert.equal(normalizeClassroomCode('  ab3-k9p  '), 'AB3-K9P');
  assert.equal(
    normalizeClassroomCode('https://studio.example.com/?classroom=xy7m4n'),
    'XY7-M4N'
  );
  assert.equal(normalizeClassroomCode('short'), null);
  assert.equal(normalizeClassroomCode(''), null);
});

test('buildClassroomJoinUrl and parseClassroomCodeFromUrl round-trip cleanly', () => {
  const url = buildClassroomJoinUrl('k9p-2m4', 'https://ntk.app', '/');
  assert.equal(url, 'https://ntk.app/?classroom=K9P-2M4');
  assert.equal(parseClassroomCodeFromUrl(url), 'K9P-2M4');
  assert.equal(parseClassroomCodeFromUrl('?classroom=abc123'), 'ABC-123');
  assert.equal(parseClassroomCodeFromUrl('?room=xyz789'), 'XYZ-789');
  assert.equal(parseClassroomCodeFromUrl('?other=123'), null);
});

test('buildClassroomWsUrl selects ws or wss based on protocol', () => {
  assert.equal(
    buildClassroomWsUrl({ protocol: 'http:', host: 'localhost:3000' }),
    'ws://localhost:3000/ws/classroom'
  );
  assert.equal(
    buildClassroomWsUrl({ protocol: 'https:', host: 'live.ntk.app' }),
    'wss://live.ntk.app/ws/classroom'
  );
});

test('sanitizers clamp names, chat text, and allowlisted reactions', () => {
  assert.equal(sanitizeDisplayName('   '), 'Student');
  assert.equal(sanitizeDisplayName('  Maya   Lin  '), 'Maya Lin');
  assert.equal(sanitizeChatText('  Hello   world  '), 'Hello world');
  assert.equal(sanitizeReactionEmoji('🔥'), '🔥');
  assert.equal(sanitizeReactionEmoji('<script>'), null);
});

test('upsertChatMessage is idempotent by id and supports marking questions answered', () => {
  const m1: ClassroomChatMessage = {
    id: 'msg-1',
    senderId: 's-1',
    senderName: 'Maya',
    senderRole: 'student',
    text: 'Can we repeat slide 2?',
    isQuestion: true,
    answered: false,
    createdAt: 1000,
  };
  let list = upsertChatMessage([], m1);
  list = upsertChatMessage(list, m1); // duplicate ignored/upserted
  assert.equal(list.length, 1);

  list = markQuestionAnsweredInList(list, 'msg-1', true);
  assert.equal(list[0].answered, true);
});

test('getOrderedRaisedHands returns students in FIFO hand-raise order', () => {
  const participants: ClassroomParticipant[] = [
    {
      clientId: 'host',
      name: 'Tutor',
      role: 'host',
      joinedAt: 1,
      handRaised: true,
      handRaisedAt: 5,
    },
    {
      clientId: 's2',
      name: 'Sam',
      role: 'student',
      joinedAt: 2,
      handRaised: true,
      handRaisedAt: 200,
    },
    {
      clientId: 's1',
      name: 'Maya',
      role: 'student',
      joinedAt: 3,
      handRaised: true,
      handRaisedAt: 100,
    },
    {
      clientId: 's3',
      name: 'Leo',
      role: 'student',
      joinedAt: 4,
      handRaised: false,
      handRaisedAt: null,
    },
  ];

  const hands = getOrderedRaisedHands(participants);
  assert.deepEqual(
    hands.map((h) => h.name),
    ['Maya', 'Sam']
  );
});

test('createClassroomPoll and castPollVote enforce single vote per student and calculate percentages', () => {
  const poll = createClassroomPoll('poll-1', 'Following along?', ['Yes', 'Slow down'], 1000);
  assert.ok(poll);
  assert.equal(poll.options.length, 2);

  let updated = castPollVote(poll, 'student-1', 'opt-1');
  assert.equal(updated.totalVotes, 1);
  assert.equal(updated.options[0].votes, 1);
  assert.equal(getPollOptionPercent(updated.options[0].votes, updated.totalVotes), 100);

  // Student-1 changes their mind -> still 1 total vote, moved to opt-2
  updated = castPollVote(updated, 'student-1', 'opt-2');
  assert.equal(updated.totalVotes, 1);
  assert.equal(updated.options[0].votes, 0);
  assert.equal(updated.options[1].votes, 1);

  // Student-2 votes opt-1 -> 50/50 split
  updated = castPollVote(updated, 'student-2', 'opt-1');
  assert.equal(updated.totalVotes, 2);
  assert.equal(getPollOptionPercent(updated.options[0].votes, updated.totalVotes), 50);
  assert.equal(getPollOptionPercent(updated.options[1].votes, updated.totalVotes), 50);

  // Closed poll ignores votes
  const closed = castPollVote({ ...updated, isOpen: false }, 'student-3', 'opt-1');
  assert.equal(closed.totalVotes, 2);
});

test('formatStudentHandoutText includes slide title, notes, and Q&A summary', () => {
  const txt = formatStudentHandoutText({
    classTitle: 'Algebra 101',
    hostName: 'Prof. Ntk',
    code: 'ABC-123',
    stage: {
      slideIndex: 1,
      slideCount: 5,
      slideTitle: 'Quadratic Formula',
      slideNotes: 'Remember the discriminant b^2 - 4ac.',
      layout: 'pip',
      faceVisible: true,
      sourceMode: 'slides',
      previewDataUrl: null,
      updatedAt: 1000,
    },
    messages: [
      {
        id: 'q1',
        senderId: 's1',
        senderName: 'Maya',
        senderRole: 'student',
        text: 'What if the discriminant is negative?',
        isQuestion: true,
        answered: true,
        createdAt: 1001,
      },
    ],
  });

  assert.match(txt, /Algebra 101/);
  assert.match(txt, /Slide \(2\/5\): Quadratic Formula/);
  assert.match(txt, /discriminant b\^2 - 4ac/);
  assert.match(txt, /\[Answered\] Maya: What if the discriminant is negative\?/);
});


test('offline desktop asks for the web classroom', () => {
  assert.throws(() => buildClassroomWsUrl({protocol: 'ntkcam:', host: 'studio'}), /web edition/);
});
