// Painel do Recrutador — função serverless (Vercel) em arquivo único, sem dependências.
// Estado persistente em Vercel KV / Upstash Redis via REST (variáveis de ambiente
// KV_REST_API_URL e KV_REST_API_TOKEN, criadas automaticamente ao conectar um
// KV Store ao projeto na Vercel). NENHUMA senha ou segredo vive neste código:
// - senhas dos usuários: só hashes PBKDF2 gravados no KV pelo endpoint de seed;
// - seed e sincronização da base exigem o cabeçalho x-panel-key com o valor da
//   variável de ambiente PANEL_API_KEY.
// Para teste local: PANEL_LOCAL_KV=1 usa um KV em memória (nunca em produção).

const crypto = require('crypto');

const PBKDF2_ITER = 210000;
const SESSION_TTL_S = 12 * 60 * 60;
const FOLDERS = ['consultados', 'aprovados', 'reprovados', 'entrevista', 'entrevistados', 'banco'];
const FOLDER_LABELS = {
  consultados: 'Consultados',
  aprovados: 'Aprovados',
  reprovados: 'Reprovados',
  entrevista: 'Chamar para entrevista',
  entrevistados: 'Entrevistados',
  banco: 'Banco de talentos',
};

// ---------------------------------------------------------------- KV adapter
// Em teste local, o mapa é compartilhado via globalThis para que api/panel.js e
// api/participante.js enxerguem o mesmo "KV" (em produção quem compartilha é o
// KV REST de verdade; este mapa só existe com PANEL_LOCAL_KV=1).
const localKv = globalThis.__panelLocalKv || (globalThis.__panelLocalKv = new Map());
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
    const [cmd, key, value] = args;
    if (cmd === 'GET') {
      const item = localKv.get(key);
      if (!item) return null;
      if (item.exp && Date.now() > item.exp) { localKv.delete(key); return null; }
      return item.value;
    }
    if (cmd === 'SET') {
      const exIdx = args.indexOf('EX');
      const exp = exIdx >= 0 ? Date.now() + Number(args[exIdx + 1]) * 1000 : null;
      localKv.set(key, { value, exp });
      return 'OK';
    }
    if (cmd === 'DEL') { localKv.delete(key); return 1; }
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
    if (action === 'seedUsers' || action === 'syncParticipants') {
      const key = req.headers['x-panel-key'] || '';
      const expected = process.env.PANEL_API_KEY || '';
      if (!expected) return send(503, { error: 'PANEL_API_KEY não configurada na Vercel.' });
      const a = Buffer.from(String(key));
      const b = Buffer.from(expected);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return send(401, { error: 'Chave inválida.' });

      if (action === 'seedUsers') {
        const users = await kvGetJson('panel:users', {});
        let created = 0;
        for (const u of body.users || []) {
          if (!u.id || !u.pwHash) continue;
          if (!users[u.id]) {
            users[u.id] = {
              id: u.id, label: u.label || u.id, role: u.role === 'admin' ? 'admin' : 'recruiter',
              pwHash: u.pwHash, blocked: false, ident: null,
            };
            created++;
          }
        }
        await kvSetJson('panel:users', users);
        return send(200, { ok: true, created, total: Object.keys(users).length });
      }
      // syncParticipants
      const participants = await kvGetJson('panel:participants', {});
      const participations = await kvGetJson('panel:participations', {});
      let up = 0;
      for (const r of body.records || []) {
        const codigo = String(r.codigo || '').trim();
        if (!codigo) continue;
        participants[codigo] = { ...(participants[codigo] || {}), ...r, codigo };
        // Histórico de participações do código (a Área do Participante mostra
        // todas as áreas/datas/pontuações, não só o registro mais recente).
        const entry = {
          desafio: r.desafio || '', area: r.area || '', vaga: r.vaga || '',
          data_hora: r.data_hora || '', pontuacao: r.pontuacao || '',
          acertos: r.acertos || '', questoes_respondidas: r.questoes_respondidas || '',
          total_questoes: r.total_questoes || '', nivel: r.nivel || '',
          detalhe: r.detalhe || '', origem: r.origem || '',
        };
        const lista = participations[codigo] || [];
        const chave = [entry.data_hora, entry.desafio, entry.area, entry.pontuacao].join('|');
        if (!lista.some((e) => [e.data_hora, e.desafio, e.area, e.pontuacao].join('|') === chave)) {
          lista.push(entry);
        }
        participations[codigo] = lista;
        up++;
      }
      await kvSetJson('panel:participants', participants);
      await kvSetJson('panel:participations', participations);
      return send(200, { ok: true, upserted: up, total: Object.keys(participants).length });
    }

    // --- login (só a senha de 6 dígitos, como no painel atual)
    if (action === 'login') {
      const password = String(body.password || '');
      if (!/^\d{6}$/.test(password)) return send(400, { error: 'Digite a senha de 6 dígitos.' });
      const users = await kvGetJson('panel:users', {});
      const user = Object.values(users).find((u) => verifyPassword(password, u.pwHash));
      if (!user) return send(401, { error: 'Senha não reconhecida.' });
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
    const users = await kvGetJson('panel:users', {});
    const user = users[session.userId];
    if (!user) return send(401, { error: 'Usuário não encontrado.' });
    if (user.blocked) return send(403, { error: 'Acesso bloqueado. Fale com o Augusto.' });

    const loadState = async () => kvGetJson(`panel:state:${user.id}`, { folders: {}, notes: {}, activity: [] });
    const saveState = async (st) => kvSetJson(`panel:state:${user.id}`, st);
    const loadCross = async () => kvGetJson('panel:cross', { consultations: {}, reservations: {}, hirings: {}, invites: {} });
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
        users[user.id] = user;
        await kvSetJson('panel:users', users);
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

    switch (action) {
      case 'listParticipants': {
        const participants = await kvGetJson('panel:participants', {});
        const all = Object.values(participants).map(cardResumo);
        all.sort((a, b) => Number(b.codigo) - Number(a.codigo));
        return send(200, {
          ok: true,
          completos: all.filter((p) => p.completo),
          outros: all.filter((p) => !p.completo),
        });
      }
      case 'lookupParticipant': {
        const codigo = String(body.codigo || '').trim();
        const participants = await kvGetJson('panel:participants', {});
        const p = participants[codigo];
        if (!p) return send(404, { error: 'Nenhum participante com esse código.' });
        const cross = await loadCross();
        cross.consultations[codigo] = cross.consultations[codigo] || [];
        if (!cross.consultations[codigo].some((c) => c.userId === user.id)) {
          cross.consultations[codigo].push({
            userId: user.id, nome: firstName(user.ident.nome), nomeFantasia: user.ident.nomeFantasia, ts: now(),
          });
        }
        await kvSetJson('panel:cross', cross);
        const st = await loadState();
        await logActivity(st, `Consultou o código ${codigo} (${p.nome || 'sem nome'}).`);
        await saveState(st);
        const others = (cross.consultations[codigo] || []).filter((c) => c.userId !== user.id);
        return send(200, {
          ok: true,
          participant: { ...p, completo: completo(p) },
          cross: {
            consultedByMe: true,
            consultedByOthers: others,
            reservation: (() => {
              const donoId = cross.reservations[codigo];
              if (!donoId) return null;
              const dono = users[donoId];
              return {
                mine: donoId === user.id,
                byUserId: donoId,
                byNome: dono && dono.ident ? firstName(dono.ident.nome) : (dono ? dono.label : ''),
                byNomeFantasia: dono && dono.ident ? dono.ident.nomeFantasia : '',
                canRelease: donoId === user.id || user.role === 'admin',
              };
            })(),
            invites: (cross.invites[codigo] || []).filter((i) => i.userId !== user.id),
            invitedByMe: (cross.invites[codigo] || []).some((i) => i.userId === user.id),
            hiring: cross.hirings[codigo] || null,
          },
          myNote: st.notes[codigo] || '',
          myFolders: FOLDERS.filter((f) => (st.folders[f] || []).includes(codigo)),
        });
      }
      case 'toggleFolder': {
        const codigo = String(body.codigo || '').trim();
        const folder = String(body.folder || '');
        if (!FOLDERS.includes(folder)) return send(400, { error: 'Pasta inválida.' });
        const participants = await kvGetJson('panel:participants', {});
        if (!participants[codigo]) return send(404, { error: 'Participante não encontrado.' });
        const st = await loadState();
        st.folders[folder] = st.folders[folder] || [];
        const idx = st.folders[folder].indexOf(codigo);
        let saved;
        if (idx >= 0) { st.folders[folder].splice(idx, 1); saved = false; }
        else { st.folders[folder].push(codigo); saved = true; }
        if (folder === 'entrevista') {
          const cross = await loadCross();
          cross.invites[codigo] = (cross.invites[codigo] || []).filter((i) => i.userId !== user.id);
          if (saved) {
            cross.invites[codigo].push({
              userId: user.id, nome: firstName(user.ident.nome), nomeFantasia: user.ident.nomeFantasia, ts: now(),
            });
          }
          await kvSetJson('panel:cross', cross);
        }
        await logActivity(st, `${saved ? 'Salvou' : 'Removeu'} o código ${codigo} ${saved ? 'em' : 'de'} "${FOLDER_LABELS[folder]}".`);
        await saveState(st);
        return send(200, { ok: true, saved });
      }
      case 'listMyFolders': {
        const st = await loadState();
        const participants = await kvGetJson('panel:participants', {});
        const out = {};
        for (const f of FOLDERS) {
          out[f] = (st.folders[f] || []).map((c) => participants[c]).filter(Boolean).map(cardResumo);
        }
        return send(200, { ok: true, folders: out, labels: FOLDER_LABELS });
      }
      case 'saveNote': {
        const codigo = String(body.codigo || '').trim();
        const st = await loadState();
        st.notes[codigo] = String(body.texto || '').slice(0, 1000);
        await logActivity(st, `Salvou observação privada no código ${codigo}.`);
        await saveState(st);
        return send(200, { ok: true });
      }
      case 'setReservation': {
        const codigo = String(body.codigo || '').trim();
        const participants = await kvGetJson('panel:participants', {});
        if (!participants[codigo]) return send(404, { error: 'Participante não encontrado.' });
        const cross = await loadCross();
        const donoId = cross.reservations[codigo] || null;
        // Nome público de quem detém a reserva (1º nome + nome fantasia da
        // identificação salva), para nomear na recusa: "Danilo · Empresa X".
        const dono = donoId ? users[donoId] : null;
        const donoNome = dono && dono.ident ? firstName(dono.ident.nome) : (dono ? dono.label : '');
        const donoFantasia = dono && dono.ident ? dono.ident.nomeFantasia : '';
        const donoRotulo = donoFantasia ? `${donoNome} · ${donoFantasia}` : donoNome;
        if (body.on) {
          // TRAVA DA RESERVA: candidato já reservado por OUTRO não pode ser
          // roubado em silêncio — recusa nomeando quem detém a reserva.
          if (donoId && donoId !== user.id) {
            return send(409, { error: `Candidato já reservado para ${donoRotulo}. Só quem reservou (ou o Augusto, admin) pode liberar.` });
          }
          cross.reservations[codigo] = user.id;
        } else {
          if (!donoId) return send(404, { error: 'Esse candidato não está reservado.' });
          // Liberar: só quem reservou OU o admin (Augusto). A liberação apaga
          // a reserva e o candidato volta à base normal.
          if (donoId !== user.id && user.role !== 'admin') {
            return send(403, { error: `Só quem reservou pode liberar esta reserva — ela é de ${donoRotulo}.` });
          }
          delete cross.reservations[codigo];
        }
        await kvSetJson('panel:cross', cross);
        const st = await loadState();
        await logActivity(st, body.on
          ? `Reservou o código ${codigo} para o seu departamento.`
          : (donoId !== user.id
            ? `Liberou a reserva do código ${codigo} (era de ${donoRotulo}).`
            : `Liberou a reserva do código ${codigo}.`));
        await saveState(st);
        return send(200, { ok: true });
      }
      case 'registerHiring': {
        const codigo = String(body.codigo || '').trim();
        const hiring = {
          regime: String(body.regime || '').trim(),
          unidade: String(body.unidade || '').trim(),
          equipe: String(body.equipe || '').trim(),
          setor: String(body.setor || '').trim(),
        };
        if (!['CLT', 'PJ'].includes(hiring.regime) || !hiring.unidade || !hiring.equipe || !hiring.setor) {
          return send(400, { error: 'Preencha regime (CLT ou PJ), unidade, equipe e setor/cargo.' });
        }
        const cross = await loadCross();
        cross.hirings[codigo] = {
          ...hiring, userId: user.id, nome: firstName(user.ident.nome),
          nomeFantasia: user.ident.nomeFantasia, ts: now(),
        };
        await kvSetJson('panel:cross', cross);
        const st = await loadState();
        await logActivity(st, `Registrou contratação do código ${codigo} (${hiring.regime}).`);
        await saveState(st);
        return send(200, { ok: true, hiring: cross.hirings[codigo] });
      }
      case 'removeHiring': {
        const codigo = String(body.codigo || '').trim();
        const cross = await loadCross();
        const h = cross.hirings[codigo];
        if (!h) return send(404, { error: 'Não há contratação registrada para esse código.' });
        if (h.userId !== user.id) return send(403, { error: 'Só quem registrou a contratação pode desfazer.' });
        delete cross.hirings[codigo];
        await kvSetJson('panel:cross', cross);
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
        const list = Object.values(users).map((u) => ({
          id: u.id, label: u.label, role: u.role, blocked: Boolean(u.blocked),
          ident: u.ident ? { nome: u.ident.nome, nomeFantasia: u.ident.nomeFantasia } : null,
        }));
        return send(200, { ok: true, users: list });
      }
      case 'adminSetBlocked': {
        if (user.role !== 'admin') return send(403, { error: 'Só o Augusto (admin).' });
        const target = users[String(body.userId || '')];
        if (!target) return send(404, { error: 'Usuário não encontrado.' });
        if (target.role === 'admin') return send(400, { error: 'Não dá para bloquear o admin.' });
        target.blocked = Boolean(body.blocked);
        users[target.id] = target;
        await kvSetJson('panel:users', users);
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
