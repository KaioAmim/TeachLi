import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { connect as connectTcp } from 'node:net';
import test from 'node:test';
import WebSocket from 'ws';
import { createClassroomServer } from './classrooms.mjs';
import { createMicrosoftVerifier, microsoftTenantId } from './microsoft.mjs';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';

const origin = 'http://localhost:5173';
async function setup(t, env, options = {}) {
  let now = Date.now();
  const audit = [];
  const app = createClassroomServer({ ...(env ? { env } : {}), ...options, now: () => now, audit: event => audit.push(event), verifyIdentity: async token => {
    const identity = JSON.parse(token);
    return identity;
  } });
  app.server.listen(0, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const request = (path, token, body, requestOrigin = origin) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Origin: requestOrigin, ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const login = async (role, name = role) => {
    const idToken = JSON.stringify({ role, name, id: name, email: `${name}@unibarretos.com.br`, exp: Math.floor(now / 1000) + 3600 });
    const response = await request('/auth/microsoft/session', null, { idToken, role });
    assert.equal(response.status, 200); return (await response.json()).token;
  };
  const connect = async (token, room = 'laboratorio-c', requestOrigin = origin, query = '', expect) => {
    const ws = new WebSocket(base.replace('http', 'ws') + `/classroom?room=${room}${query}`, token ? ['teachli-session', token] : undefined, { origin: requestOrigin });
    const events = []; const waiters = [];
    ws.on('message', raw => { const event = JSON.parse(raw.toString()); events.push(event); for (const waiter of [...waiters]) if (waiter.type === event.type) { waiter.resolve(event); waiters.splice(waiters.indexOf(waiter), 1); } });
    const next = type => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Missing event ${type}: ${JSON.stringify(events)}`)), 2000);
      waiters.push({ type, resolve: value => { clearTimeout(timer); resolve(value); } });
    });
    const first = next(expect ?? (token && ['laboratorio-a', 'laboratorio-b', 'laboratorio-c', 'sala-01', 'sala-02'].includes(room) && requestOrigin === origin ? 'joined' : 'error'));
    await first;
    return { ws, events, next, send: data => ws.send(JSON.stringify(data)) };
  };
  return { base, audit, request, login, connect, advance: ms => { now += ms; } };
}

test('autenticação obrigatória, catálogo e origem', async t => {
  const { request, login, connect } = await setup(t);
  assert.equal((await request('/classrooms')).status, 401);
  const token = await login('aluno');
  assert.equal((await (await request('/classrooms', token)).json()).rooms.length, 5);
  assert.equal((await request('/classrooms', token, undefined, 'https://evil.test')).status, 403);
  await connect(null); await connect(token, 'nao-existe'); await connect(token, 'laboratorio-c', 'https://evil.test');
  assert.equal((await request('/auth/microsoft/session', null, { role: 'aluno' })).status, 401);
  assert.equal((await request('/auth/microsoft/session', null, { idToken: 'invalid', role: 'aluno' })).status, 401);
  assert.equal((await request('/auth/demo/login', null, {})).status, 401);
});

test('isola salas, autoria e papel; aluno espera professor e não fala com outra sala', async t => {
  const { login, connect } = await setup(t);
  const student = await connect(await login('aluno', 'Ana'), 'laboratorio-c', origin, '&role=professor&name=Forjado');
  assert.equal(student.events[0].role, 'aluno');
  let reply = student.next('message.rejected');
  student.send({ type: 'student.message', id: 'waiting', text: 'Olá' }); await reply;
  const teacher = await connect(await login('professor', 'Docente C'));
  const other = await connect(await login('professor', 'Docente A'), 'laboratorio-a');
  const studentB = await connect(await login('aluno', 'Bia'), 'laboratorio-b');
  const received = teacher.next('student.message'); const ack = student.next('message.ack');
  student.send({ type: 'student.message', id: 'message-1', text: 'Preciso de ajuda', roomId: 'laboratorio-a', author: 'Falso' });
  assert.equal((await received).author, 'Ana'); assert.equal((await ack).recipients, 1);
  reply = student.next('error'); student.send({ type: 'caption.final', id: 'fake', text: 'Invasão' }); await reply;
  const caption = student.next('caption.final');
  teacher.send({ type: 'caption.final', id: 'caption-1', text: 'Vamos começar.' }); await caption;
  student.send({ type: 'student.message', id: 'message-1', text: 'duplicado' });
  // A barrier event ensures previous sends have been processed before checking isolation.
  reply = student.next('error'); student.send({ type: 'student.message', id: 'too-long', text: 'x'.repeat(2001) }); await reply;
  assert.equal(teacher.events.filter(e => e.type === 'student.message').length, 1);
  assert.equal(other.events.filter(e => e.type === 'student.message').length, 0);
  assert.equal(studentB.events.filter(e => e.type === 'caption.final').length, 0);
  const left = student.next('presence'); teacher.ws.close(); assert.equal((await left).professor, false);
  reply = student.next('message.rejected'); student.send({ type: 'student.message', id: 'after-exit', text: 'Olá' }); await reply;
});

test('voz escolhida pelo aluno acompanha a mensagem e valores inválidos são descartados', async t => {
  const { login, connect } = await setup(t);
  const teacher = await connect(await login('professor', 'Docente C'));
  const student = await connect(await login('aluno', 'Ana'), 'laboratorio-c');
  let received = teacher.next('student.message');
  student.send({ type: 'student.message', id: 'voz-1', text: 'Olá', voice: 'felipe' });
  assert.equal((await received).voice, 'felipe');
  received = teacher.next('student.message');
  student.send({ type: 'student.message', id: 'voz-2', text: 'Oi', voice: 'robótica' });
  assert.equal('voice' in (await received), false);
  const caption = student.next('caption.final');
  teacher.send({ type: 'caption.final', id: 'voz-3', text: 'Bom dia', voice: 'lorena' });
  assert.equal('voice' in (await caption), false);
});

test('voz humanizada: exige sessão, usa a voz pedida, guarda em cache e responde 503 sem chave', async t => {
  const calls = [];
  const ttsFetch = async (url, init) => { calls.push(JSON.parse(init.body)); return new Response(Buffer.from('mp3-fake'), { status: 200, headers: { 'Content-Type': 'audio/mpeg' } }); };
  const { request, login } = await setup(t, { CARTESIA_API_KEY: 'test-key', MICROSOFT_TENANT_ID: 'x' }, { ttsFetch });
  assert.equal((await request('/tts', null, { text: 'Oi', voice: 'felipe' })).status, 401);
  const token = await login('professor', 'Docente T');
  const first = await request('/tts', token, { text: 'Posso perguntar?', voice: 'heitor' });
  assert.equal(first.status, 200); assert.equal(first.headers.get('content-type'), 'audio/mpeg');
  assert.equal(Buffer.from(await first.arrayBuffer()).toString(), 'mp3-fake');
  assert.equal(calls[0].voice.id, 'b0f46533-d4bb-493f-a26f-a99e1f2e86e3'); assert.equal(calls[0].language, 'pt');
  assert.equal((await request('/tts', token, { text: 'Posso perguntar?', voice: 'heitor' })).status, 200);
  assert.equal(calls.length, 1);
  await request('/tts', token, { text: 'Outra', voice: '__proto__' });
  assert.equal(calls[1].voice.id, 'a5b0fceb-cc32-4eef-8929-421f55d32e16');
  assert.equal((await request('/tts', token, { text: '', voice: 'lorena' })).status, 400);
  const off = await setup(t, { MICROSOFT_TENANT_ID: 'x' });
  assert.equal((await off.request('/tts', await off.login('aluno', 'Ana'), { text: 'Oi', voice: 'lorena' })).status, 503);
});

test('voz humanizada: cota diária, alerta, pausa quando o provedor recusa e status', async t => {
  let providerStatus = 200; let calls = 0;
  const ttsFetch = async () => { calls++; return new Response(Buffer.from('mp3'), { status: providerStatus }); };
  const { request, login, audit, advance } = await setup(t, { CARTESIA_API_KEY: 'k', MICROSOFT_TENANT_ID: 'x', TTS_DAILY_CHAR_LIMIT: '10' }, { ttsFetch });
  let token = await login('professor', 'Docente Q');
  assert.deepEqual(await (await request('/tts/status', token)).json(), { available: true });
  assert.equal((await request('/tts', token, { text: '12345678', voice: 'lorena' })).status, 200);
  assert.ok(audit.some(e => e.event === 'tts.quota.warning'));
  const over = await request('/tts', token, { text: 'abcde', voice: 'lorena' });
  assert.equal(over.status, 503); assert.equal((await over.json()).reason, 'quota');
  assert.ok(audit.some(e => e.event === 'tts.quota.exhausted'));
  assert.equal(calls, 1);
  assert.equal((await request('/tts', token, { text: '12345678', voice: 'lorena' })).status, 200); // cache não gasta cota
  assert.equal((await request('/tts', token, { text: '12', voice: 'lorena' })).status, 200);
  assert.equal((await (await request('/tts/status', token)).json()).reason, 'quota');
  advance(24 * 3600 * 1000);
  token = await login('professor', 'Docente Q');
  assert.deepEqual(await (await request('/tts/status', token)).json(), { available: true });
  providerStatus = 402;
  const refused = await request('/tts', token, { text: 'sem', voice: 'felipe' });
  assert.equal(refused.status, 503); assert.equal((await refused.json()).reason, 'provider');
  assert.ok(audit.some(e => e.event === 'tts.provider.limit'));
  providerStatus = 200; const before = calls;
  assert.equal((await request('/tts', token, { text: 'outra', voice: 'felipe' })).status, 503);
  assert.equal(calls, before);
  advance(600001);
  assert.equal((await request('/tts', token, { text: 'outra', voice: 'felipe' })).status, 200);
});

test('trocar sala revoga associação anterior; logout e expiração impedem novos envios', async t => {
  const { login, connect, request, advance } = await setup(t);
  const token = await login('aluno');
  const first = await connect(token);
  const closed = once(first.ws, 'close');
  const nextRoom = await connect(token, 'sala-01'); await closed;
  const logoutClose = once(nextRoom.ws, 'close');
  assert.equal((await request('/auth/logout', token, {})).status, 200); await logoutClose;
  assert.equal((await request('/classrooms', token)).status, 401);
  const expiring = await connect(await login('aluno', 'Expira'));
  advance(3600001);
  const denied = expiring.next('error'); expiring.send({ type: 'student.message', id: 'expired', text: 'x' }); await denied;
});

test('limita login, rejeita perfil forjado e segundo professor', async t => {
  const { login, connect, request } = await setup(t);
  await connect(await login('professor'));
  const token = await login('professor', 'Outro');
  // Connect manually because this connection must be refused despite a valid token.
  const catalogResponse = await request('/classrooms', token);
  const base = catalogResponse.url.replace('/classrooms', '').replace('http', 'ws');
  const ws = new WebSocket(base + '/classroom?room=laboratorio-c', ['teachli-session', token], { origin });
  const [raw] = await once(ws, 'message'); assert.match(JSON.parse(raw).message, /já tem um professor/); ws.close();
  assert.equal((await request('/auth/microsoft/session', null, { role: 'professor', idToken: JSON.stringify({ role: 'aluno' }) })).status, 403);
  for (let i = 0; i < 30; i++) await request('/auth/microsoft/session', null, {});
  assert.equal((await request('/auth/microsoft/session', null, {})).status, 429);
});

test('valida identidade Microsoft do tenant configurado e sem cadastro adicional de docente', async () => {
  const tenant = '12345678-1234-1234-1234-123456789abc';
  const issuerTemplate = 'https://login.microsoftonline.com/{tenantid}/v2.0';
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'test', issuer: issuerTemplate };
  const verify = createMicrosoftVerifier({ MICROSOFT_CLIENT_ID: 'client', MICROSOFT_TENANT_ID: tenant }, createLocalJWKSet({ keys: [jwk] }));
  const claims = { tid: tenant, oid: 'user-id', email: 'ana@alunos.unibarretos.com.br', iss: issuerTemplate.replace('{tenantid}', tenant), aud: 'client', sub: 'user', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
  const sign = patch => new SignJWT({ ...claims, ...patch }).setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(privateKey);
  const token = await sign({}); assert.equal((await verify(token)).role, 'aluno');
  assert.equal((await verify(await sign({ email: 'p@unibarretos.com.br' }))).role, 'professor');
  const otherTenant = '87654321-1234-1234-1234-123456789abc';
  await assert.rejects(verify(await sign({ tid: otherTenant, iss: issuerTemplate.replace('{tenantid}', otherTenant) })), /tenant institucional/);
  for (const patch of [{ aud: 'other' }, { iss: 'other' }, { exp: 1 }, { nbf: claims.exp + 1000 }, { email: 'a@external.test' }, { email: 'a@unibarretos.com.br.evil.test' }, { tid: '9188040d-6c67-4c5b-b112-36a304b66dad' }]) await assert.rejects(verify(await sign(patch)));
  const parts = token.split('.'); parts[1] = Buffer.from(JSON.stringify({ ...claims, email: 'p@unibarretos.com.br' })).toString('base64url');
  await assert.rejects(verify(parts.join('.')));
  const wrongKeyIssuer = createMicrosoftVerifier({ MICROSOFT_CLIENT_ID: 'client', MICROSOFT_TENANT_ID: tenant }, createLocalJWKSet({ keys: [{ ...jwk, issuer: 'https://evil.test' }] }));
  await assert.rejects(wrongKeyIssuer(token), /Emissor da chave/);
});

test('restringe a identidade ao Tenant ID institucional configurado', async () => {
  const tenant = '11111111-2222-4333-8444-555555555555';
  const otherTenant = '87654321-1234-1234-1234-123456789abc';
  const issuerTemplate = 'https://login.microsoftonline.com/{tenantid}/v2.0';
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'test', issuer: issuerTemplate };
  const keys = createLocalJWKSet({ keys: [jwk] });
  const verify = createMicrosoftVerifier({ MICROSOFT_CLIENT_ID: 'client', MICROSOFT_TENANT_ID: tenant.toUpperCase() }, keys);
  const claims = { tid: tenant, oid: 'user-id', email: 'testelibras@unibarretos.com.br', iss: issuerTemplate.replace('{tenantid}', tenant), aud: 'client', sub: 'user', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 };
  const sign = patch => new SignJWT({ ...claims, ...patch }).setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(privateKey);
  const identity = await verify(await sign({}));
  assert.equal(identity.role, 'professor');
  assert.equal(identity.id, `${tenant}:user-id`);
  // Conta organizacional válida, mas de outro tenant, é recusada mesmo com assinatura e emissor corretos.
  await assert.rejects(verify(await sign({ tid: otherTenant, iss: issuerTemplate.replace('{tenantid}', otherTenant) })), /tenant institucional/);
  // O tenant do token não pode ser forjado: o emissor precisa corresponder ao tenant configurado.
  await assert.rejects(verify(await sign({ iss: issuerTemplate.replace('{tenantid}', otherTenant) })));
});

test('lê e valida o Tenant ID da configuração', () => {
  const tenant = '11111111-2222-4333-8444-555555555555';
  assert.equal(microsoftTenantId({ MICROSOFT_TENANT_ID: tenant.toUpperCase() }), tenant);
  assert.equal(microsoftTenantId({ VITE_MICROSOFT_TENANT_ID: tenant }), tenant);
  assert.throws(() => microsoftTenantId({ MICROSOFT_TENANT_ID: 'organizations' }), /GUID/);
  assert.throws(() => microsoftTenantId({ MICROSOFT_TENANT_ID: 'nao-e-guid' }), /GUID/);
  assert.throws(() => createMicrosoftVerifier({ MICROSOFT_CLIENT_ID: 'client', MICROSOFT_TENANT_ID: 'nao-e-guid' }), /GUID/);
});

test('logout de sessão perdida é idempotente', async t => {
  const { request } = await setup(t);
  const response = await request('/auth/logout', 'lost-after-restart', {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal((await request('/classrooms', 'lost-after-restart')).status, 401);
});

test('URL malformada e frame inválido em socket recusado não derrubam o serviço', async t => {
  const { base, request } = await setup(t);
  const port = Number(new URL(base).port);
  const status = await new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path: '//%', headers: { Origin: origin } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 400);
  for (const path of ['/classroom?room=laboratorio-c', '//%']) {
    await new Promise((resolve, reject) => {
      const socket = connectTcp(port, '127.0.0.1');
      let upgraded = false;
      socket.setTimeout(2000, () => { socket.destroy(); reject(new Error('Socket não foi fechado.')); });
      socket.on('connect', () => socket.write([
        `GET ${path} HTTP/1.1`, `Host: localhost:${port}`, 'Connection: Upgrade', 'Upgrade: websocket',
        'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', `Origin: ${origin}`, '', '',
      ].join('\r\n')));
      socket.on('data', data => {
        if (!upgraded && data.toString().includes('101 Switching Protocols')) {
          upgraded = true;
          // Invalid client frame: no mandatory masking, during an auth/URL rejection.
          socket.write(Buffer.from([0x81, 0x01, 0x61]));
        }
      });
      socket.on('error', reject);
      socket.on('close', () => { assert.equal(upgraded, true); resolve(); });
    });
    assert.equal((await request('/classrooms')).status, 401);
  }
});

test('respostas HTTP trazem cabeçalhos de segurança', async t => {
  const { request } = await setup(t);
  const response = await request('/classrooms');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(response.headers.get('strict-transport-security'), /max-age=/);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await request('/classrooms', null, undefined, 'http://evil.test')).status, 403);
});

test('auditoria registra eventos sem token, e-mail ou nome', async t => {
  const { request, login, audit } = await setup(t);
  const token = await login('aluno', 'ana.silva');
  await request('/auth/logout', token, {});
  await request('/auth/microsoft/session', null, { idToken: 'x', role: 'aluno' }).catch(() => {});
  const events = audit.map(e => e.event);
  assert.ok(events.includes('login.ok') && events.includes('logout'));
  const dump = JSON.stringify(audit);
  assert.ok(!dump.includes(token) && !dump.includes('ana.silva') && !dump.includes('unibarretos'));
  assert.ok(audit.every(e => typeof e.ts === 'string'));
});

test('limita tentativas de login por endereço e não confia em X-Forwarded-For por padrão', async t => {
  const { base, audit } = await setup(t);
  const post = () => fetch(base + '/auth/microsoft/session', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Forwarded-For': `10.0.0.${Math.floor(Math.random() * 200)}` }, body: JSON.stringify({ idToken: 'x', role: 'aluno' }) });
  let last; for (let i = 0; i < 31; i++) last = await post();
  assert.equal(last.status, 429);
  assert.ok(audit.some(e => e.event === 'login.rate_limited'));
});

test('sinalização da chamada: só entre aluno e professor da mesma sala, com validação', async t => {
  const { login, connect } = await setup(t);
  const professor = await connect(await login('professor', 'prof'));
  const aluno = await connect(await login('aluno', 'ana'));
  const outroAluno = await connect(await login('aluno', 'bia'));
  const outraSala = await connect(await login('aluno', 'cai'), 'sala-01');
  const joinedAluno = aluno.events.find(e => e.type === 'joined');
  assert.ok(joinedAluno.selfId);
  // Cada perfil só conhece os IDs do perfil oposto.
  await new Promise(r => setTimeout(r, 100));
  const presAluno = [...aluno.events].reverse().find(e => e.type === 'presence');
  const presProf = [...professor.events].reverse().find(e => e.type === 'presence');
  assert.deepEqual(presAluno.peers.map(p => p.role), ['professor']);
  assert.equal(presProf.peers.length, 2);
  const profId = presAluno.peers[0].id;
  const alunoId = joinedAluno.selfId;
  // aluno -> professor e professor -> aluno chegam com o remetente correto
  aluno.send({ type: 'signal', to: profId, data: { kind: 'hello' } });
  const hello = await professor.next('signal');
  assert.equal(hello.from, alunoId); assert.equal(hello.data.kind, 'hello');
  professor.send({ type: 'signal', to: alunoId, data: { kind: 'offer', sdp: 'v=0' } });
  assert.equal((await aluno.next('signal')).data.kind, 'offer');
  // aluno -> aluno, outra sala, destino inexistente, tipo inválido e payload grande são recusados
  aluno.send({ type: 'signal', to: outroAluno.events.find(e => e.type === 'joined').selfId, data: { kind: 'hello' } });
  assert.equal((await aluno.next('signal.rejected')).type, 'signal.rejected');
  aluno.send({ type: 'signal', to: outraSala.events.find(e => e.type === 'joined').selfId, data: { kind: 'hello' } });
  await aluno.next('signal.rejected');
  aluno.send({ type: 'signal', to: 'inexistente', data: { kind: 'hello' } });
  await aluno.next('signal.rejected');
  aluno.send({ type: 'signal', to: profId, data: { kind: 'exec' } });
  await aluno.next('signal.rejected');
  aluno.send({ type: 'signal', to: profId, data: { kind: 'offer', sdp: 'x'.repeat(13000) } });
  await aluno.next('signal.rejected');
  assert.ok(!professor.events.some(e => e.type === 'signal' && e.data.kind !== 'hello'));
});

test('turma inteira no mesmo IP (laboratório atrás de NAT) entra e faz login', async t => {
  const { login, connect } = await setup(t);
  const professor = await connect(await login('professor', 'prof-lab'));
  // Todos os testes saem de 127.0.0.1: antes, o 21º socket e o 31º login por IP eram recusados.
  const tokens = []; for (let i = 0; i < 40; i++) tokens.push(await login('aluno', `aluno-${i}`));
  const students = []; for (const token of tokens) students.push(await connect(token));
  await new Promise(r => setTimeout(r, 200));
  const presence = [...professor.events].reverse().find(e => e.type === 'presence' && e.students === 40);
  assert.ok(presence, 'professor deveria ver os 40 alunos');
  assert.ok(students.every(s => s.ws.readyState === WebSocket.OPEN));
  // Sala cheia: o 41º aluno é recusado, mas pode entrar em outra sala.
  const extraToken = await login('aluno', 'aluno-41');
  const full = await connect(extraToken, 'laboratorio-c', origin, '', 'error');
  assert.match(full.events.find(e => e.type === 'error').message, /Sala cheia: o limite de 40 alunos/);
  await connect(extraToken, 'sala-01');
  // Quem já está na sala cheia pode reabrir em outra aba (substitui a própria conexão).
  const closed = once(students[0].ws, 'close');
  await connect(await login('aluno', 'aluno-0'));
  await closed;
});

test('limites por conta: um lugar por conta e logins por minuto', async t => {
  const { login, connect, request, advance } = await setup(t);
  // Um login novo (outro PC ou aba) encerra a sessão anterior e derruba a conexão dela.
  const firstToken = await login('aluno', 'mesma-conta');
  const first = await connect(firstToken);
  const closed = once(first.ws, 'close');
  const secondToken = await login('aluno', 'mesma-conta');
  await closed;
  assert.match(first.events.find(e => e.type === 'error').message, /outro dispositivo/);
  assert.equal((await request('/classrooms', firstToken)).status, 401);
  const second = await connect(secondToken, 'sala-01');
  assert.equal(second.ws.readyState, WebSocket.OPEN);
  // O professor que abre a sala em outro computador substitui a própria conexão (não é "outro professor").
  const profPc1 = await connect(await login('professor', 'prof-dois-pcs'));
  const profClosed = once(profPc1.ws, 'close');
  const profPc2 = await connect(await login('professor', 'prof-dois-pcs'));
  await profClosed;
  assert.equal(profPc2.events.find(e => e.type === 'joined').role, 'professor');
  // Até 10 logins por minuto por conta; outras contas no mesmo IP não são afetadas.
  for (let i = 0; i < 8; i++) await login('aluno', 'mesma-conta');
  const idToken = JSON.stringify({ role: 'aluno', name: 'mesma-conta', id: 'mesma-conta', email: 'mesma-conta@alunos.unibarretos.com.br', exp: Math.floor(Date.now() / 1000) + 7200 });
  assert.equal((await request('/auth/microsoft/session', null, { idToken, role: 'aluno' })).status, 429);
  await login('aluno', 'outra-conta');
  advance(60001);
  await login('aluno', 'mesma-conta');
});

test('materiais da aula: professor compartilha links e arquivos só com a própria sala', async t => {
  const { base, login, connect } = await setup(t);
  const upload = (token, name, body, requestOrigin = origin) => fetch(`${base}/materials?name=${encodeURIComponent(name)}`, {
    method: 'POST', headers: { Origin: requestOrigin, Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body,
  });
  const download = (token, id) => fetch(`${base}/materials/${id}`, { headers: { Origin: origin, Authorization: `Bearer ${token}` } });
  const professorToken = await login('professor', 'prof');
  const alunoToken = await login('aluno', 'ana');
  const professor = await connect(professorToken);
  const aluno = await connect(alunoToken);
  assert.deepEqual(aluno.events.find(e => e.type === 'material.history').materials, []);
  const outraSalaToken = await login('aluno', 'bia');
  const outraSala = await connect(outraSalaToken, 'sala-01');

  // Link: só http(s), título limpo, entregue a todos da sala (inclusive ao professor).
  let added = aluno.next('material.added');
  const professorAdded = professor.next('material.added');
  professor.send({ type: 'material.link', title: '  Slides\n da aula ', url: 'https://exemplo.edu/slides' });
  const link = (await added).material;
  assert.equal(link.kind, 'link'); assert.equal(link.title, 'Slides da aula'); assert.equal(link.author, 'prof');
  assert.equal((await professorAdded).material.id, link.id);
  for (const url of ['javascript:alert(1)', 'data:text/html,x', 'exemplo.edu', 'https://user:senha@exemplo.edu']) {
    const rejected = professor.next('material.rejected'); professor.send({ type: 'material.link', url }); await rejected;
  }
  let error = aluno.next('material.rejected'); aluno.send({ type: 'material.link', url: 'https://exemplo.edu' }); await error;

  // Arquivo: só o professor envia; o tipo servido vem da extensão permitida.
  assert.equal((await upload(alunoToken, 'nota.pdf', 'x')).status, 403);
  assert.equal((await upload(professorToken, 'script.html', '<script>')).status, 415);
  assert.equal((await upload(professorToken, 'semextensao', 'x')).status, 415);
  assert.equal((await upload(professorToken, 'vazio.pdf', '')).status, 400);
  assert.equal((await upload(professorToken, 'grande.pdf', Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413);
  added = aluno.next('material.added');
  const response = await upload(professorToken, 'Apostila ç.pdf', '%PDF-1.4 conteúdo');
  assert.equal(response.status, 201);
  const file = (await added).material;
  assert.equal(file.name, 'Apostila ç.pdf'); assert.equal(file.kind, 'file'); assert.ok(!('data' in file));
  const fileResponse = await download(alunoToken, file.id);
  assert.equal(fileResponse.status, 200);
  assert.equal(fileResponse.headers.get('content-type'), 'application/pdf');
  assert.match(fileResponse.headers.get('content-disposition'), /^attachment; .*filename\*=UTF-8''Apostila%20%C3%A7\.pdf$/);
  assert.equal(fileResponse.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await fileResponse.text(), '%PDF-1.4 conteúdo');
  assert.equal((await download(outraSalaToken, file.id)).status, 404);

  // Quem entra depois recebe a lista; outras salas não recebem nada.
  const lateToken = await login('aluno', 'cai');
  const late = await connect(lateToken);
  assert.deepEqual(late.events.find(e => e.type === 'material.history').materials.map(m => m.id), [link.id, file.id]);
  assert.ok(!outraSala.events.some(e => e.type === 'material.added'));

  // Remoção: só o professor; o arquivo deixa de ser servido.
  error = aluno.next('material.rejected'); aluno.send({ type: 'material.remove', id: file.id }); await error;
  const removed = aluno.next('material.removed');
  professor.send({ type: 'material.remove', id: file.id });
  assert.equal((await removed).id, file.id);
  assert.equal((await download(alunoToken, file.id)).status, 404);

  // Aula finalizada: materiais seguem visíveis, mas nada novo entra.
  professor.send({ type: 'lesson.end' }); await aluno.next('lesson.ended');
  const closed = professor.next('material.rejected');
  professor.send({ type: 'material.link', url: 'https://exemplo.edu/depois' }); await closed;
  assert.equal((await upload(professorToken, 'depois.pdf', 'x')).status, 409);

  // Sala vazia apaga os materiais.
  for (const c of [professor, aluno, late]) { const done = once(c.ws, 'close'); c.ws.close(); await done; }
  await new Promise(r => setTimeout(r, 50));
  const again = await connect(alunoToken);
  assert.deepEqual(again.events.find(e => e.type === 'material.history').materials, []);
});

test('lista de salas mostra a lotação e respeita a capacidade de cada sala', async t => {
  const TEACHLI_ROOMS = JSON.stringify([{ id: 'sala-01', name: 'Sala 01' }, { id: 'auditorio', name: 'Auditório', capacity: 2 }]);
  const { login, connect, request } = await setup(t, { TEACHLI_ROOMS });
  const rooms = async token => (await (await request('/classrooms', token)).json()).rooms;
  const professorToken = await login('professor', 'prof');
  assert.deepEqual(await rooms(professorToken), [
    { id: 'sala-01', name: 'Sala 01', capacity: 40, students: 0 },
    { id: 'auditorio', name: 'Auditório', capacity: 2, students: 0 },
  ]);
  // O professor não conta na lotação; só alunos.
  await connect(professorToken, 'auditorio', origin, '', 'joined');
  await connect(await login('aluno', 'ana'), 'auditorio', origin, '', 'joined');
  await connect(await login('aluno', 'bia'), 'auditorio', origin, '', 'joined');
  const caiToken = await login('aluno', 'cai');
  assert.deepEqual((await rooms(caiToken)).map(r => [r.id, r.students]), [['sala-01', 0], ['auditorio', 2]]);
  const full = await connect(caiToken, 'auditorio', origin, '', 'error');
  assert.match(full.events.find(e => e.type === 'error').message, /Sala cheia: o limite de 2 alunos/);
  // Capacidade inválida no catálogo impede o servidor de subir.
  for (const capacity of [0, 501, 1.5, '40']) {
    assert.throws(() => createClassroomServer({ env: { TEACHLI_ROOMS: JSON.stringify([{ id: 'sala-01', name: 'Sala 01', capacity }]) }, verifyIdentity: async () => ({}) }), /TEACHLI_ROOMS inválido/);
  }
});
