import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const server = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
  cwd: process.cwd(),
  env: { ...process.env, CAM_STUDIO_BIND: '127.0.0.1', PORT: '0', NODE_ENV: 'production' },
  stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
});
let stderr = '';
server.stderr.on('data', (piece) => { stderr += piece; });
const children = [];
function untilTextPort() {
  return new Promise((resolve, reject) => {
    let stdout = '';
    const timer = setTimeout(() => reject(new Error('Timed out starting the private classroom')), 20000);
    server.once('error', err => { clearTimeout(timer); reject(err); });
    server.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited ${code}`)); });
    server.stdout.on('data', piece => {
      stdout += piece;
      const port = stdout.match(/listening on http:\/\/127\.0\.0\.1:(\d+)/)?.[1];
      if (port) { clearTimeout(timer); resolve(Number(port)); }
    });
  });
}
async function connect(url) {
  const socket = new WebSocket(url);
  children.push(socket);
  const messages = [];
  const waiting = new Set();
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data);
    messages.push(msg);
    for (const visitor of waiting) visitor();
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Socket connect timed out')), 5000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Socket failed to connect')); }, { once: true });
  });
  return {
    send(msg) { socket.send(JSON.stringify({ ...msg, protocolVersion: 1 })); },
    next(type) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.delete(check); reject(new Error(`Missing ${type}`)); }, 6000);
        const check = () => {
          const i = messages.findIndex(m => m.type === type);
          if (i < 0) return;
          const [m] = messages.splice(i, 1);
          waiting.delete(check); clearTimeout(timer); resolve(m);
        };
        waiting.add(check);
        check();
      });
    },
  };
}
try {
  const port = await untilTextPort();
  const http = `http://127.0.0.1:${port}`;
  const address = `ws://127.0.0.1:${port}/ws/classroom`;
  assert.equal((await (await fetch(http + '/api/health')).json()).protocolVersion, 1);
  const host = await connect(address);
  const student = await connect(address);
  host.send({ type: 'host:create', title: 'Private integration test', hostName: 'Test tutor', stage: { slideCount: 2, slideTitle: 'First slide' } });
  const room = await host.next('host:created');
  assert.match(room.code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  student.send({ type: 'student:join', code: room.code, name: 'Test student' });
  const joined = await student.next('student:joined_ack');
  assert.equal(joined.code, room.code);
  assert.equal(joined.hostToken, undefined);
  assert.ok((await host.next('student:joined')).student);
  host.send({ type: 'host:stage_sync', stage: { slideIndex: 1, slideCount: 2, slideTitle: 'Second slide' } });
  assert.equal((await student.next('stage:sync')).stage.slideTitle, 'Second slide');
  host.send({ type: 'host:end' });
  await student.next('room:ended');
  assert.equal((await fetch(http + '/api/classroom/' + room.code)).status, 404);
  console.log('Private classroom passed: create, second client join, slide sync and host end.');
} catch (error) {
  console.error(error, stderr);
  process.exitCode = 1;
} finally {
  for (const socket of children) socket.close();
  if (server.exitCode === null) server.kill();
}