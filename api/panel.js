// Painel do Recrutador — função serverless (Vercel) em arquivo único, sem dependências.
// Estado persistente em Vercel KV / Upstash Redis via REST (variáveis de ambiente
// KV_REST_API_URL e KV_REST_API_TOKEN, criadas automaticamente ao conectar um
// KV Store ao projeto na Vercel). NENHUMA senha ou segredo vive neste código:
// - senhas dos usuários: só hashes PBKDF2 gravados no KV pelo endpoint de seed;
// - seed e sincronização da base exigem o cabeçalho x-panel-key com o valor da
//   variável de ambiente PANEL_API_KEY.
// Para teste local: PANEL_LOCAL_KV=1 usa um KV em memória (nunca em produção).
//
// REVISÃO DE SEGURANÇA (19 dez 2026, pós-revisão do Jonathan):
// 1) Login com USUÁRIO + SENHA FORTE e bloqueio temporário após tentativas
//    erradas (padrão: 5 falhas -> trava de 15 min, por usuário+IP).
// 2) Estado em chaves POR REGISTRO (nada de um blob único): escritas
//    simultâneas em registros diferentes não se apagam; mutações no mesmo
//    registro passam por uma trava curta por código.
// 3) Exclusão é DEFINITIVA: toda exclusão grava uma lápide (tombstone) por
//    código e por celular; a sincronização consulta as lápides e NUNCA
//    ressuscita um excluído, e as leituras também filtram lápides.
// 4) O histórico (diálogo) do recrutador registra só o CÓDIGO do participante,
//    nunca o nome.
// 5) Todo código emitido/sincronizado é registrado em panel:code:<codigo>
//    (SET NX) — código de excluído nunca é reutilizado.
// 6) Código do participante é SÓ NÚMEROS (2ª revisão do Jonathan, 19 dez
//    2026): o código nasce no Google Forms, que é público, e o servidor
//    aceitava qualquer texto como código — um código falso/malicioso ainda
//    conseguia rodar script no botão "Ver cartão completo" na sessão do
//    recrutador. Agora código não numérico é rejeitado na porta (400) em
//    TODA ação que recebe código, ignorado na sincronização e nunca
//    renderizado (o front-end também valida antes de enviar/exibir).
// 7) TRAVA DA CONTRATAÇÃO (2ª revisão do Jonathan): contratação registrada
//    por um recrutador NÃO pode ser sobrescrita nem desfeita por outro —
//    só quem registrou, ou o admin (Augusto), pode alterar (recusa 409
//    nomeando quem registrou, no mesmo padrão da trava da reserva).
// 8) A pasta de guarda (chave interna 'banco') se chama "Banco de
//    Oportunidades" em toda a interface — renomeada a pedido do Augusto
//    para não confundir com o "Banco de Talentos VIP", produto PAGO do
//    site principal, que é outra coisa e mantém o nome dele.

const crypto = require('crypto');

const PBKDF2_ITER = 210000;
const SESSION_TTL_S = 12 * 60 * 60;
const LOGIN_MAX_FAILS = Number(process.env.PANEL_LOGIN_MAX_FAILS || 5);
const LOGIN_LOCK_S = Number(process.env.PANEL_LOGIN_LOCK_S || 900);
const LOGIN_FAIL_WINDOW_S = 15 * 60;
const FOLDERS = ['consultados', 'aprovados', 'reprovados', 'entrevista', 'entrevistados', 'banco'];
const FOLDER_LABELS = {
  consultados: 'Consultados',
  aprovados: 'Aprovados',
  reprovados: 'Reprovados',
  entrevista: 'Chamar para entrevista',
  entrevistados: 'Entrevistados',
  banco: 'Banco de Oportunidades',
};

// ---------------------------------------------------------------- KV adapter
// Em teste local, o mapa é compartilhado via globalThis para que api/panel.js,
// api/participante.js e api/codigo.js enxerguem o mesmo "KV" (em produção quem
// compartilha é o KV REST de verdade; este mapa só existe com PANEL_LOCAL_KV=1).
// Comandos usados: GET, SET (EX, NX), DEL, INCR, SADD, SMEMBERS, SREM.
const localKv = globalThis.__panelLocalKv || (globalThis.__panelLocalKv = new Map());
function localExpired(item) {
  if (item && item.exp && Date.now() > item.exp) { return true; }
  return false;
}
async function kvCmd(args) {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  if (url && token) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (!resp.ok) throw new Error(`KV HTTP ${resp.status}`);
    const data = await resp.json();
    if (data.error) throw new Error(`KV: ${data.error}`);
    return data.result;
  }
  if (process.env.PANEL_LOCAL_KV === '1') {
    const [cmd, key] = args;
    const item = localKv.get(key);
    if (item && localExpired(item)) localKv.delete(key);
    if (cmd === 'GET') {
      const it = localKv.get(key);
      if (!it || it.__set) return null;
      return it.value;
    }
    if (cmd === 'SET') {
      const value = args[2];
      const nx = args.includes('NX');
      const exIdx = args.indexOf('EX');
      const exp = exIdx >= 0 ? Date.now() + Number(args[exIdx + 1]) * 1000 : null;
      const atual = localKv.get(key);
      if (nx && atual && !atual.__set) return null;
      localKv.set(key, { value, exp });
      return 'OK';
    }
    if (cmd === 'DEL') { return localKv.delete(key) ? 1 : 0; }
    if (cmd === 'INCR') {
      const it = localKv.get(key);
      const n = (it && !it.__set ? Number(it.value) || 0 : 0) + 1;
      localKv.set(key, { value: String(n), exp: it ? it.exp : null });
      return n;
    }
    if (cmd === 'EXPIRE') {
      const it = localKv.get(key);
      if (!it) return 0;
      it.exp = Date.now() + Number(args[2]) * 1000;
      return 1;
    }
    if (cmd === 'SADD') {
      let it = localKv.get(key);
      if (!it || !it.__set) { it = { __set: true, members: new Set(), exp: null }; localKv.set(key, it); }
      const antes = it.members.size;
      for (const m of args.slice(2)) it.members.add(String(m));
      return it.members.size - antes;
    }
    if (cmd === 'SMEMBERS') {
      const it = localKv.get(key);
      if (!it || !it.__set) return [];
      return [...it.members];
    }
    if (cmd === 'SREM') {
      const it = localKv.get(key);
      if (!it || !it.__set) return 0;
      let n = 0;
      for (const m of args.slice(2)) if (it.members.delete(String(m))) n++;
      return n;
    }
    throw new Error(`KV local: comando não suportado ${cmd}`);
  }
  throw new Error('KV não configurado: conecte um KV Store ao projeto na Vercel (KV_REST_API_URL/KV_REST_API_TOKEN).');
}
async function kvGetJson(key, fallback) {
  const raw = await kvCmd(['GET', key]);
  if (raw == null) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
}
async function kvSetJson(key, value, ttlS) {
  const args = ['SET', key, JSON.stringify(value)];
  if (ttlS) args.push('EX', String(ttlS));
  return kvCmd(args);
}
async function kvIncrComJanela(key, janelaS) {
  const n = await kvCmd(['INCR', key]);
  if (n === 1) { try { await kvCmd(['EXPIRE', key, String(janelaS)]); } catch { /* sem TTL no pior caso */ } }
  return n;
}
// Trava curta por nome (SET NX com expiração): serializa mutações no MESMO
// registro sem bloquear registros diferentes.
async function withLock(nome, fn) {
  const key = `panel:lock:${nome}`;
  const token = crypto.randomBytes(8).toString('hex');
  for (let i = 0; i < 30; i++) {
    const ok = await kvCmd(['SET', key, token, 'NX', 'EX', '10']);
    if (ok === 'OK') {
      try { return await fn(); }
      finally {
        try {
          const cur = await kvCmd(['GET', key]);
          if (cur === token) await kvCmd(['DEL', key]);
        } catch { /* a trava expira sozinha */ }
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return fn(); // contenção extrema: segue sem trava em vez de travar o painel
}

// ---------------------------------------------------------------- senhas
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITER, 64, 'sha512').toString('hex');
  return `pbkdf2$${PBKDF2_ITER}$${salt}$${hash}`;
}
function verifyPassword(password, stored) {
  try {
    const [, iter, salt, hash] = String(stored).split('$');
    const calc = crypto.pbkdf2Sync(String(password), salt, Number(iter), 64, 'sha512');
    const expected = Buffer.from(hash, 'hex');
    return calc.length === expected.length && crypto.timingSafeEqual(calc, expected);
  } catch { return false; }
}

// ---------------------------------------------------------------- CNPJ
function cnpjValido(cnpj) {
  const n = String(cnpj || '').replace(/\D/g, '');
  if (n.length !== 14 || /^(\d)\1{13}$/.test(n)) return false;
  const digito = (base) => {
    let soma = 0;
    let peso = base.length + 1;
    for (const ch of base) soma += Number(ch) * peso--;
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return digito(n.slice(0, 12)) === Number(n[12]) && digito(n.slice(0, 13)) === Number(n[13]);
}

// ---------------------------------------------------------------- utilidades
const now = () => new Date().toISOString();
const firstName = (nome) => String(nome || '').trim().split(/\s+/)[0] || '';
function soDigitos(v) {
  let n = String(v || '').replace(/\D/g, '');
  if (n.length > 11 && n.startsWith('55')) n = n.slice(2);
  return n;
}
// Código do participante: SÓ dígitos, do primeiro ao último caractere.
// Devolve o código limpo, ou null se tiver qualquer outra coisa (letra,
// espaço, aspas, HTML...). Quem chama rejeita null com 400 — código falso
// nunca vira chave de KV, nunca entra em log renderizável, nunca é exibido.
function codigoNumerico(codigo) {
  const c = String(codigo == null ? '' : codigo).trim();
  return /^\d+$/.test(c) ? c : null;
}
const ERRO_CODIGO = 'Código inválido: o código do participante é formado só por números.';
function publicIdent(user) {
  if (!user || !user.ident) return null;
  return { nome: user.ident.nome, nomeFantasia: user.ident.nomeFantasia };
}
function completo(p) {
  return Boolean(p && p.nome && p.celular && (p.detalhe || p.pontuacao));
}
function cardResumo(p) {
  return {
    codigo: p.codigo, nome: p.nome || '', celular: p.celular || '', area: p.area || '',
    vaga: p.vaga || '', pontuacao: p.pontuacao || '', data_hora: p.data_hora || '',
    origem: p.origem || '', completo: completo(p),
  };
}
function ipDo(req) {
  const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  return xff || (req.socket && req.socket.remoteAddress) || 'local';
}

// ------------------------------------------------- modelo de dados (por registro)
// panel:user:<id>            usuário (hash PBKDF2, identificação, bloqueio)
// panel:users:index          SET de ids de usuário
// panel:participant:<codigo> registro atual do participante
// panel:participants:index   SET de códigos
// panel:participations:<cod> histórico de participações do código
// panel:cross:<codigo>       consultas/reserva/contratação/convites do código
// panel:state:<userId>       pastas, notas e diálogo do recrutador
// panel:pref:<codigo>        preferência de avisos do participante
// panel:session:<token>      sessão do painel (12h)
// panel:tomb:<codigo>        lápide da exclusão (por código)
// panel:tombcel:<celular>    lápide da exclusão (por celular) -> código
// panel:code:<codigo>        registro de código emitido (nunca apagado)
async function getUser(id) { return kvGetJson(`panel:user:${id}`, null); }
async function saveUser(user) {
  await kvSetJson(`panel:user:${user.id}`, user);
  await kvCmd(['SADD', 'panel:users:index', user.id]);
}
async function listUserIds() { return kvCmd(['SMEMBERS', 'panel:users:index']); }
async function getParticipant(codigo) { return kvGetJson(`panel:participant:${codigo}`, null); }
async function getCross(codigo) {
  return kvGetJson(`panel:cross:${codigo}`, { consultations: [], reservation: null, hiring: null, invites: [] });
}
async function saveCross(codigo, cross) { await kvSetJson(`panel:cross:${codigo}`, cross); }
async function isTombstoned(codigo, celular) {
  if (codigo && (await kvCmd(['GET', `panel:tomb:${codigo}`]))) return true;
  const cel = soDigitos(celular);
  if (cel && (await kvCmd(['GET', `panel:tombcel:${cel}`]))) return true;
  return false;
}
async function registrarCodigo(codigo, origem) {
  // SET NX: se o código já foi emitido alguma vez (mesmo excluído), não reemite.
  return kvCmd(['SET', `panel:code:${codigo}`, JSON.stringify({ issuedAt: now(), origem }), 'NX']);
}

// ---------------------------------------------------------------- handler
module.exports = async (req, res) => {
  const send = (status, obj) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(obj));
  };
  try {
    if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    if (!body || typeof body !== 'object') body = {};
    const action = String(body.action || '');

    if (action === 'health') {
      let kvOk = false;
      try { await kvCmd(['GET', 'panel:health']); kvOk = true; } catch { kvOk = false; }
      return send(200, { ok: true, kv: kvOk, apiKeyConfigured: Boolean(process.env.PANEL_API_KEY) });
    }

    // --- rotas de administração do sistema (seed/sync), protegidas pela PANEL_API_KEY
    if (action === 'seedUsers' || action === 'syncParticipants' || action === 'listTombstones') {
      const key = req.headers['x-panel-key'] || '';
      const expected = process.env.PANEL_API_KEY || '';
      if (!expected) return send(503, { error: 'PANEL_API_KEY não configurada na Vercel.' });
      const a = Buffer.from(String(key));
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return send(401, { error: 'Chave inválida.' });

      if (action === 'listTombstones') {
        const lista = await kvCmd(['SMEMBERS', 'panel:tombstones:index']);
        const out = [];
        for (const codigo of lista) {
          const t = await kvGetJson(`panel:tomb:${codigo}`, null);
          if (t) out.push({ codigo, celular: t.celular || '', ts: t.ts || '' });
        }
        return send(200, { ok: true, tombstones: out });
      }

      if (action === 'seedUsers') {
        let created = 0;
        let updated = 0;
        for (const u of body.users || []) {
          if (!u.id || !u.pwHash) continue;
          const atual = await getUser(u.id);
          if (!atual) {
            await saveUser({
              id: u.id, label: u.label || u.id, role: u.role === 'admin' ? 'admin' : 'recruiter',
              pwHash: u.pwHash, blocked: false, ident: null,
            });
            created++;
          } else {
            // Re-seed (ex.: troca de senhas) atualiza rótulo/papel/hash e
            // PRESERVA identificação e estado de bloqueio.
            atual.label = u.label || atual.label;
            atual.role = u.role === 'admin' ? 'admin' : 'recruiter';
            atual.pwHash = u.pwHash;
            await saveUser(atual);
            updated++;
          }
        }
        const total = (await listUserIds()).length;
        return send(200, { ok: true, created, updated, total });
      }

      // syncParticipants — respeita as lápides: excluído NUNCA volta.
      // Código não numérico vindo do Forms é IGNORADO (contado à parte):
      // a base é pública e texto livre ali é vetor de injeção no painel.
      let up = 0;
      let skipped = 0;
      let invalidos = 0;
      for (const r of body.records || []) {
        const bruto = String(r.codigo || '').trim();
        const codigo = codigoNumerico(bruto);
        if (!codigo) { if (bruto) invalidos++; continue; }
        if (await isTombstoned(codigo, r.celular)) { skipped++; continue; }
        await withLock(`sync:${codigo}`, async () => {
          if (await isTombstoned(codigo, r.celular)) { skipped++; return; }
          const atual = (await getParticipant(codigo)) || {};
          await kvSetJson(`panel:participant:${codigo}`, { ...atual, ...r, codigo });
          await kvCmd(['SADD', 'panel:participants:index', codigo]);
          await registrarCodigo(codigo, 'sync');
          // Histórico de participações do código (a Área do Participante mostra
          // todas as áreas/datas/pontuações, não só o registro mais recente).
          const entry = {
            desafio: r.desafio || '', area: r.area || '', vaga: r.vaga || '',
            data_hora: r.data_hora || '', pontuacao: r.pontuacao || '',
            acertos: r.acertos || '', questoes_respondidas: r.questoes_respondidas || '',
            total_questoes: r.total_questoes || '', nivel: r.nivel || '',
            detalhe: r.detalhe || '', origem: r.origem || '',
          };
          const lista = await kvGetJson(`panel:participations:${codigo}`, []);
          const chave = [entry.data_hora, entry.desafio, entry.area, entry.pontuacao].join('|');
          if (!lista.some((e) => [e.data_hora, e.desafio, e.area, e.pontuacao].join('|') === chave)) {
            lista.push(entry);
          }
          await kvSetJson(`panel:participations:${codigo}`, lista);
          up++;
        });
      }
      const total = (await kvCmd(['SMEMBERS', 'panel:participants:index'])).length;
      return send(200, { ok: true, upserted: up, skippedExcluidos: skipped, rejeitadosCodigoInvalido: invalidos, total });
    }

    // --- login: USUÁRIO + SENHA FORTE, com bloqueio após tentativas erradas
    if (action === 'login') {
      const username = String(body.username || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!username || !password) return send(400, { error: 'Digite seu usuário e sua senha.' });
      const ip = ipDo(req);
      const lockKey = `panel:loginlock:${username}:${ip}`;
      const failKey = `panel:loginfail:${username}:${ip}`;
      const travado = await kvCmd(['GET', lockKey]);
      if (travado) {
        return send(429, { error: 'Muitas tentativas erradas. Acesso travado por alguns minutos — tente de novo mais tarde.' });
      }
      const user = await getUser(username);
      const ok = user ? verifyPassword(password, user.pwHash) : false;
      if (!ok) {
        const fails = await kvIncrComJanela(failKey, LOGIN_FAIL_WINDOW_S);
        if (fails >= LOGIN_MAX_FAILS) {
          await kvSetJson(lockKey, { lockedAt: now(), username }, LOGIN_LOCK_S);
          await kvCmd(['DEL', failKey]);
        }
        // Erro genérico: não revela se foi o usuário ou a senha.
        return send(401, { error: 'Usuário ou senha não conferidos. Confira e tente de novo.' });
      }
      await kvCmd(['DEL', failKey]);
      if (user.blocked) return send(403, { error: 'Acesso bloqueado. Fale com o Augusto.' });
      const token = crypto.randomBytes(32).toString('hex');
      await kvSetJson(`panel:session:${token}`, { userId: user.id, createdAt: now() }, SESSION_TTL_S);
      return send(200, {
        ok: true, token, userId: user.id, label: user.label, role: user.role,
        needsIdentification: !user.ident, ident: publicIdent(user),
      });
    }

    // --- daqui para baixo, exige sessão
    const token = String(body.token || '');
    if (!token) return send(401, { error: 'Sessão ausente. Entre de novo.' });
    const session = await kvGetJson(`panel:session:${token}`, null);
    if (!session) return send(401, { error: 'Sessão vencida. Entre de novo.' });
    const user = await getUser(session.userId);
    if (!user) return send(401, { error: 'Usuário não encontrado.' });
    if (user.blocked) return send(403, { error: 'Acesso bloqueado. Fale com o Augusto.' });

    const loadState = async () => kvGetJson(`panel:state:${user.id}`, { folders: {}, notes: {}, activity: [] });
    const saveState = async (st) => kvSetJson(`panel:state:${user.id}`, st);
    const logActivity = async (st, text) => {
      st.activity.unshift({ ts: now(), text });
      st.activity = st.activity.slice(0, 200);
    };

    switch (action) {
      case 'logout': {
        await kvCmd(['DEL', `panel:session:${token}`]);
        return send(200, { ok: true });
      }
      case 'me': {
        return send(200, {
          ok: true, userId: user.id, label: user.label, role: user.role,
          needsIdentification: !user.ident,
          ident: user.ident ? { ...user.ident } : null,
        });
      }
      case 'saveIdentification': {
        const ident = {
          nome: String(body.nome || '').trim(),
          cargo: String(body.cargo || '').trim(),
          nomeFantasia: String(body.nomeFantasia || '').trim(),
          cnpj: String(body.cnpj || '').replace(/\D/g, ''),
          centroCusto: String(body.centroCusto || '').trim(),
        };
        if (!ident.nome || !ident.cargo || !ident.nomeFantasia || !ident.centroCusto) {
          return send(400, { error: 'Preencha nome, cargo, nome fantasia e centro de custo.' });
        }
        if (!cnpjValido(ident.cnpj)) return send(400, { error: 'CNPJ inválido. Confira os números e tente de novo.' });
        user.ident = ident;
        await saveUser(user);
        const st = await loadState();
        await logActivity(st, 'Salvou a identificação da empresa.');
        await saveState(st);
        return send(200, { ok: true, ident: publicIdent(user) });
      }
      default:
        break;
    }

    // --- daqui para baixo, exige identificação salva
    if (!user.ident) return send(403, { error: 'Falta salvar sua identificação.', needsIdentification: true });

    // --- TODA ação que recebe código de participante exige código SÓ
    // NUMÉRICO: a recusa (400) acontece aqui, antes de qualquer leitura ou
    // escrita, para nenhuma ação precisar repetir a checagem.
    const ACOES_COM_CODIGO = ['lookupParticipant', 'toggleFolder', 'saveNote', 'setReservation', 'registerHiring', 'removeHiring'];
    let codigoAcao = null;
    if (ACOES_COM_CODIGO.includes(action)) {
      codigoAcao = codigoNumerico(body.codigo);
      if (!codigoAcao) return send(400, { error: ERRO_CODIGO });
    }

    switch (action) {
      case 'listParticipants': {
        const codigos = await kvCmd(['SMEMBERS', 'panel:participants:index']);
        const all = [];
        for (const codigo of codigos) {
          if (await isTombstoned(codigo)) continue; // a exclusão sempre vence
          const p = await getParticipant(codigo);
          if (p) all.push(cardResumo(p));
        }
        all.sort((a, b) => Number(b.codigo) - Number(a.codigo));
        return send(200, {
          ok: true,
          completos: all.filter((p) => p.completo),
          outros: all.filter((p) => !p.completo),
        });
      }
      case 'lookupParticipant': {
        const codigo = codigoAcao;
        if (await isTombstoned(codigo)) return send(404, { error: 'Nenhum participante com esse código.' });
        const p = await getParticipant(codigo);
        if (!p) return send(404, { error: 'Nenhum participante com esse código.' });
        const resultado = await withLock(`cross:${codigo}`, async () => {
          const cross = await getCross(codigo);
          cross.consultations = cross.consultations || [];
          if (!cross.consultations.some((c) => c.userId === user.id)) {
            cross.consultations.push({
              userId: user.id, nome: firstName(user.ident.nome), nomeFantasia: user.ident.nomeFantasia, ts: now(),
            });
            await saveCross(codigo, cross);
          }
          return cross;
        });
        const cross = resultado;
        const st = await loadState();
        // Histórico SEM o nome do participante: só o código (regra LGPD).
        await logActivity(st, `Consultou o código ${codigo}.`);
        await saveState(st);
        const others = (cross.consultations || []).filter((c) => c.userId !== user.id);
        const dono = cross.reservation ? await getUser(cross.reservation) : null;
        return send(200, {
          ok: true,
          participant: { ...p, completo: completo(p) },
          cross: {
            consultedByMe: true,
            consultedByOthers: others,
            reservation: (() => {
              const donoId = cross.reservation;
              if (!donoId) return null;
              return {
                mine: donoId === user.id,
                byUserId: donoId,
                byNome: dono && dono.ident ? firstName(dono.ident.nome) : (dono ? dono.label : ''),
                byNomeFantasia: dono && dono.ident ? dono.ident.nomeFantasia : '',
                canRelease: donoId === user.id || user.role === 'admin',
              };
            })(),
            invites: (cross.invites || []).filter((i) => i.userId !== user.id),
            invitedByMe: (cross.invites || []).some((i) => i.userId === user.id),
            hiring: cross.hiring || null,
          },
          myNote: st.notes[codigo] || '',
          myFolders: FOLDERS.filter((f) => (st.folders[f] || []).includes(codigo)),
        });
      }
      case 'toggleFolder': {
        const codigo = codigoAcao;
        const folder = String(body.folder || '');
        if (!FOLDERS.includes(folder)) return send(400, { error: 'Pasta inválida.' });
        if (await isTombstoned(codigo)) return send(404, { error: 'Participante não encontrado.' });
        const p = await getParticipant(codigo);
        if (!p) return send(404, { error: 'Participante não encontrado.' });
        const st = await loadState();
        st.folders[folder] = st.folders[folder] || [];
        const idx = st.folders[folder].indexOf(codigo);
        let saved;
        if (idx >= 0) { st.folders[folder].splice(idx, 1); saved = false; }
        else { st.folders[folder].push(codigo); saved = true; }
        if (folder === 'entrevista') {
          await withLock(`cross:${codigo}`, async () => {
            const cross = await getCross(codigo);
            cross.invites = (cross.invites || []).filter((i) => i.userId !== user.id);
            if (saved) {
              cross.invites.push({
                userId: user.id, nome: firstName(user.ident.nome), nomeFantasia: user.ident.nomeFantasia, ts: now(),
              });
            }
            await saveCross(codigo, cross);
          });
        }
        await logActivity(st, `${saved ? 'Salvou' : 'Removeu'} o código ${codigo} ${saved ? 'em' : 'de'} "${FOLDER_LABELS[folder]}".`);
        await saveState(st);
        return send(200, { ok: true, saved });
      }
      case 'listMyFolders': {
        const st = await loadState();
        const out = {};
        for (const f of FOLDERS) {
          const lista = [];
          for (const c of st.folders[f] || []) {
            if (await isTombstoned(c)) continue;
            const p = await getParticipant(c);
            if (p) lista.push(cardResumo(p));
          }
          out[f] = lista;
        }
        return send(200, { ok: true, folders: out, labels: FOLDER_LABELS });
      }
      case 'saveNote': {
        const codigo = codigoAcao;
        const st = await loadState();
        st.notes[codigo] = String(body.texto || '').slice(0, 1000);
        await logActivity(st, `Salvou observação privada no código ${codigo}.`);
        await saveState(st);
        return send(200, { ok: true });
      }
      case 'setReservation': {
        const codigo = codigoAcao;
        if (await isTombstoned(codigo)) return send(404, { error: 'Participante não encontrado.' });
        const p = await getParticipant(codigo);
        if (!p) return send(404, { error: 'Participante não encontrado.' });
        // A checagem e a escrita acontecem dentro da trava do código: duas
        // reservas simultâneas no mesmo candidato não se atropelam.
        const resultado = await withLock(`cross:${codigo}`, async () => {
          const cross = await getCross(codigo);
          const donoId = cross.reservation || null;
          // Nome público de quem detém a reserva (1º nome + nome fantasia da
          // identificação salva), para nomear na recusa: "Danilo · Empresa X".
          const dono = donoId ? await getUser(donoId) : null;
          const donoNome = dono && dono.ident ? firstName(dono.ident.nome) : (dono ? dono.label : '');
          const donoFantasia = dono && dono.ident ? dono.ident.nomeFantasia : '';
          const donoRotulo = donoFantasia ? `${donoNome} · ${donoFantasia}` : donoNome;
          if (body.on) {
            // TRAVA DA RESERVA: candidato já reservado por OUTRO não pode ser
            // roubado em silêncio — recusa nomeando quem detém a reserva.
            if (donoId && donoId !== user.id) {
              return { status: 409, error: `Candidato já reservado para ${donoRotulo}. Só quem reservou (ou o Augusto, admin) pode liberar.` };
            }
            cross.reservation = user.id;
          } else {
            if (!donoId) return { status: 404, error: 'Esse candidato não está reservado.' };
            // Liberar: só quem reservou OU o admin (Augusto). A liberação apaga
            // a reserva e o candidato volta à base normal.
            if (donoId !== user.id && user.role !== 'admin') {
              return { status: 403, error: `Só quem reservou pode liberar esta reserva — ela é de ${donoRotulo}.` };
            }
            cross.reservation = null;
          }
          await saveCross(codigo, cross);
          return { status: 200, donoId, donoRotulo };
        });
        if (resultado.status !== 200) return send(resultado.status, { error: resultado.error });
        const st = await loadState();
        await logActivity(st, body.on
          ? `Reservou o código ${codigo} para o seu departamento.`
          : (resultado.donoId !== user.id
            ? `Liberou a reserva do código ${codigo} (era de ${resultado.donoRotulo}).`
            : `Liberou a reserva do código ${codigo}.`));
        await saveState(st);
        return send(200, { ok: true });
      }
      case 'registerHiring': {
        const codigo = codigoAcao;
        const hiring = {
          regime: String(body.regime || '').trim(),
          unidade: String(body.unidade || '').trim(),
          equipe: String(body.equipe || '').trim(),
          setor: String(body.setor || '').trim(),
        };
        if (!['CLT', 'PJ'].includes(hiring.regime) || !hiring.unidade || !hiring.equipe || !hiring.setor) {
          return send(400, { error: 'Preencha regime (CLT ou PJ), unidade, equipe e setor/cargo.' });
        }
        // Checagem e escrita dentro da trava do código (mesmo padrão da
        // reserva): duas contratações simultâneas não se atropelam.
        const gravado = await withLock(`cross:${codigo}`, async () => {
          const cross = await getCross(codigo);
          const atual = cross.hiring || null;
          // TRAVA DA CONTRATAÇÃO: já registrada por OUTRO recrutador, não
          // pode ser sobrescrita — recusa 409 nomeando quem registrou.
          // Só o próprio registrador, ou o admin (Augusto), pode alterar.
          if (atual && atual.userId !== user.id && user.role !== 'admin') {
            const dono = await getUser(atual.userId);
            const donoNome = atual.nome || (dono && dono.ident ? firstName(dono.ident.nome) : (dono ? dono.label : ''));
            const donoFantasia = atual.nomeFantasia || (dono && dono.ident ? dono.ident.nomeFantasia : '');
            const donoRotulo = donoFantasia ? `${donoNome} · ${donoFantasia}` : donoNome;
            return { recusado: `Contratação já registrada por ${donoRotulo}. Só quem registrou (ou o Augusto, admin) pode alterar.` };
          }
          cross.hiring = {
            ...hiring, userId: user.id, nome: firstName(user.ident.nome),
            nomeFantasia: user.ident.nomeFantasia, ts: now(),
          };
          await saveCross(codigo, cross);
          return { hiring: cross.hiring };
        });
        if (gravado.recusado) return send(409, { error: gravado.recusado });
        const st = await loadState();
        await logActivity(st, `Registrou contratação do código ${codigo} (${hiring.regime}).`);
        await saveState(st);
        return send(200, { ok: true, hiring: gravado.hiring });
      }
      case 'removeHiring': {
        const codigo = codigoAcao;
        const resultado = await withLock(`cross:${codigo}`, async () => {
          const cross = await getCross(codigo);
          const h = cross.hiring;
          if (!h) return { status: 404, error: 'Não há contratação registrada para esse código.' };
          // Desfazer segue a mesma trava: só quem registrou, ou o admin.
          if (h.userId !== user.id && user.role !== 'admin') return { status: 403, error: 'Só quem registrou a contratação (ou o Augusto, admin) pode desfazer.' };
          cross.hiring = null;
          await saveCross(codigo, cross);
          return { status: 200 };
        });
        if (resultado.status !== 200) return send(resultado.status, { error: resultado.error });
        const st = await loadState();
        await logActivity(st, `Desfez o registro de contratação do código ${codigo}.`);
        await saveState(st);
        return send(200, { ok: true });
      }
      case 'listMyActivity': {
        const st = await loadState();
        return send(200, { ok: true, activity: st.activity });
      }
      case 'adminListUsers': {
        if (user.role !== 'admin') return send(403, { error: 'Só o Augusto (admin).' });
        const ids = await listUserIds();
        const list = [];
        for (const id of ids) {
          const u = await getUser(id);
          if (!u) continue;
          list.push({
            id: u.id, label: u.label, role: u.role, blocked: Boolean(u.blocked),
            ident: u.ident ? { nome: u.ident.nome, nomeFantasia: u.ident.nomeFantasia } : null,
          });
        }
        return send(200, { ok: true, users: list });
      }
      case 'adminSetBlocked': {
        if (user.role !== 'admin') return send(403, { error: 'Só o Augusto (admin).' });
        const target = await getUser(String(body.userId || ''));
        if (!target) return send(404, { error: 'Usuário não encontrado.' });
        if (target.role === 'admin') return send(400, { error: 'Não dá para bloquear o admin.' });
        target.blocked = Boolean(body.blocked);
        await saveUser(target);
        const st = await loadState();
        await logActivity(st, `${target.blocked ? 'Bloqueou' : 'Desbloqueou'} o usuário ${target.label}.`);
        await saveState(st);
        return send(200, { ok: true, userId: target.id, blocked: target.blocked });
      }
      default:
        return send(400, { error: `Ação desconhecida: ${action}` });
    }
  } catch (err) {
    return send(500, { error: String(err && err.message ? err.message : err).slice(0, 300) });
  }
};

// Exposto só para os testes locais (não usado pela Vercel).
module.exports.hashPassword = hashPassword;
module.exports.cnpjValido = cnpjValido;
module.exports.codigoNumerico = codigoNumerico;
module.exports.ERRO_CODIGO = ERRO_CODIGO;
