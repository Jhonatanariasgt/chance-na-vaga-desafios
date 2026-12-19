// Área do Participante — função serverless (Vercel), arquivo único, sem dependências.
// Lê o MESMO Vercel KV do Painel do Recrutador (api/panel.js):
//   panel:participants    — base sincronizada (código -> registro atual)
//   panel:participations  — histórico de participações por código
//   panel:cross           — consultas, convites, reservas e contratações
//   panel:users           — recrutadores (para ler as pastas de cada um)
//   panel:state:<userId>  — pastas e observações de cada recrutador
//   panel:prefs           — preferências do participante (avisos no celular)
//
// Regras da spec (AREA-DO-PARTICIPANTE-SPEC.md):
// - O andamento só abre se código E celular baterem no MESMO registro; o erro é
//   único e neutro (não revela qual dos dois falhou).
// - SOMENTE LEITURA: o candidato não manda mensagem a empresa nenhuma por aqui.
// - Status suave, com prioridade Contratado > Chamado para entrevista >
//   Banco de talentos > Em espera > Em análise. A pasta interna negativa do
//   painel NUNCA vira status aqui — ela é simplesmente ignorada.
// - "Excluir meus dados" apaga participações e todos os rastros do painel.
// - O opt-in de avisos só GUARDA a preferência (avisos_celular). O envio está
//   DESLIGADO: nada é enviado a ninguém por esta função.
// Nenhuma senha ou segredo vive neste código.

const crypto = require('crypto');

// ---------------------------------------------------------------- KV adapter
// (mesmo padrão do panel.js; em teste local o mapa é compartilhado via globalThis)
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

// ---------------------------------------------------------------- utilidades
const now = () => new Date().toISOString();
const firstName = (nome) => String(nome || '').trim().split(/\s+/)[0] || '';
const FOLDERS = ['consultados', 'aprovados', 'reprovados', 'entrevista', 'entrevistados', 'banco'];
const ERRO_NEUTRO = 'Não encontrei esse código com esse celular. Confira os dois e tente de novo.';

function soDigitos(v) {
  let n = String(v || '').replace(/\D/g, '');
  if (n.length > 11 && n.startsWith('55')) n = n.slice(2);
  return n;
}
function celularBate(registro, celularDigitado) {
  const a = soDigitos(registro);
  const b = soDigitos(celularDigitado);
  return a.length >= 10 && b.length >= 10 && a === b;
}

// Confere código + celular no mesmo registro. Devolve o registro ou null.
async function conferir(codigoBruto, celularBruto) {
  const codigo = String(codigoBruto || '').trim();
  if (!codigo) return null;
  const participants = await kvGetJson('panel:participants', {});
  const p = participants[codigo];
  if (!p) return null;
  if (!celularBate(p.celular, celularBruto)) return null;
  return p;
}

// Status suave a partir das pastas de TODOS os recrutadores + contratação.
// Prioridade: contratado > entrevista > banco > espera (entrevistados) > análise.
// A pasta negativa interna não entra nesta conta de propósito.
async function statusDoParticipante(codigo) {
  const cross = await kvGetJson('panel:cross', { consultations: {}, reservations: {}, hirings: {}, invites: {} });
  if (cross.hirings[codigo]) return { chave: 'contratado', rotulo: 'Contratado ✅' };
  const users = await kvGetJson('panel:users', {});
  const pastas = new Set();
  for (const id of Object.keys(users)) {
    const st = await kvGetJson(`panel:state:${id}`, { folders: {}, notes: {}, activity: [] });
    for (const f of FOLDERS) {
      if ((st.folders[f] || []).includes(codigo)) pastas.add(f);
    }
  }
  if (pastas.has('entrevista')) return { chave: 'entrevista', rotulo: 'Chamado para entrevista 🎉' };
  if (pastas.has('banco')) return { chave: 'banco', rotulo: 'No banco de talentos' };
  if (pastas.has('entrevistados')) return { chave: 'espera', rotulo: 'Em espera' };
  return { chave: 'analise', rotulo: 'Em análise' };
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
      return send(200, { ok: true, kv: kvOk });
    }

    // --- recuperação do código pelo celular cadastrado (spec seção 8)
    if (action === 'recuperarCodigo') {
      const cel = soDigitos(body.celular);
      if (cel.length < 10) return send(400, { error: 'Digite o celular com DDD (o mesmo do seu currículo).' });
      const participants = await kvGetJson('panel:participants', {});
      const achados = Object.values(participants).filter((p) => celularBate(p.celular, cel));
      if (!achados.length) {
        return send(404, { error: 'Não encontrei participação com esse celular. Confira o número e tente de novo.' });
      }
      achados.sort((a, b) => Number(b.codigo) - Number(a.codigo));
      const p = achados[0];
      return send(200, { ok: true, codigo: p.codigo, primeiroNome: firstName(p.nome) });
    }

    // --- daqui para baixo, tudo exige código + celular batendo no mesmo registro
    const p = await conferir(body.codigo, body.celular);
    if (!p) return send(404, { error: ERRO_NEUTRO });
    const codigo = p.codigo;

    switch (action) {
      case 'consultar': {
        const participations = await kvGetJson('panel:participations', {});
        let historico = (participations[codigo] || []).map((e) => ({
          desafio: e.desafio || '', area: e.area || '', vaga: e.vaga || '',
          data_hora: e.data_hora || '', pontuacao: e.pontuacao || '',
          acertos: e.acertos || '', questoes_respondidas: e.questoes_respondidas || '',
          total_questoes: e.total_questoes || '', nivel: e.nivel || '',
        }));
        if (!historico.length) {
          historico = [{
            desafio: p.desafio || '', area: p.area || '', vaga: p.vaga || '',
            data_hora: p.data_hora || '', pontuacao: p.pontuacao || '',
            acertos: p.acertos || '', questoes_respondidas: p.questoes_respondidas || '',
            total_questoes: p.total_questoes || '', nivel: p.nivel || '',
          }];
        }
        const cross = await kvGetJson('panel:cross', { consultations: {}, reservations: {}, hirings: {}, invites: {} });
        const visualizacoes = (cross.consultations[codigo] || [])
          .map((c) => ({ nome: c.nome || '', nomeFantasia: c.nomeFantasia || '', quando: c.ts || '' }))
          .sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
        const convites = cross.invites[codigo] || [];
        const status = await statusDoParticipante(codigo);
        const prefs = await kvGetJson('panel:prefs', {});
        return send(200, {
          ok: true,
          primeiroNome: firstName(p.nome),
          codigo,
          status,
          visualizacoes,
          mensagem: { recebida: convites.length > 0, quantidade: convites.length },
          participacoes: historico,
          avisosCelular: Boolean(prefs[codigo] && prefs[codigo].avisos_celular),
        });
      }
      case 'salvarAvisos': {
        // Só guarda a preferência. O ENVIO de avisos está desligado (spec seção 8):
        // esta função não envia SMS, WhatsApp nem e-mail para ninguém.
        const prefs = await kvGetJson('panel:prefs', {});
        prefs[codigo] = { avisos_celular: Boolean(body.avisos), atualizadoEm: now() };
        await kvSetJson('panel:prefs', prefs);
        return send(200, { ok: true, avisosCelular: prefs[codigo].avisos_celular, envioAtivo: false });
      }
      case 'excluirMeusDados': {
        if (body.confirmar !== true) {
          return send(400, { error: 'Para excluir, é preciso confirmar a exclusão.' });
        }
        const resumo = { participacoes: 0, consultas: 0, convites: 0, pastas: 0 };
        const participants = await kvGetJson('panel:participants', {});
        const participations = await kvGetJson('panel:participations', {});
        resumo.participacoes = (participations[codigo] || []).length;
        delete participants[codigo];
        delete participations[codigo];
        await kvSetJson('panel:participants', participants);
        await kvSetJson('panel:participations', participations);

        const prefs = await kvGetJson('panel:prefs', {});
        if (prefs[codigo]) { delete prefs[codigo]; await kvSetJson('panel:prefs', prefs); }

        const cross = await kvGetJson('panel:cross', { consultations: {}, reservations: {}, hirings: {}, invites: {} });
        resumo.consultas = (cross.consultations[codigo] || []).length;
        resumo.convites = (cross.invites[codigo] || []).length;
        delete cross.consultations[codigo];
        delete cross.invites[codigo];
        delete cross.reservations[codigo];
        delete cross.hirings[codigo];
        await kvSetJson('panel:cross', cross);

        const users = await kvGetJson('panel:users', {});
        for (const id of Object.keys(users)) {
          const st = await kvGetJson(`panel:state:${id}`, null);
          if (!st) continue;
          let mudou = false;
          for (const f of Object.keys(st.folders || {})) {
            const antes = st.folders[f].length;
            st.folders[f] = st.folders[f].filter((c) => c !== codigo);
            if (st.folders[f].length !== antes) { resumo.pastas += antes - st.folders[f].length; mudou = true; }
          }
          if (st.notes && st.notes[codigo]) { delete st.notes[codigo]; mudou = true; }
          if (mudou) await kvSetJson(`panel:state:${id}`, st);
        }
        return send(200, { ok: true, excluido: true, resumo });
      }
      default:
        return send(400, { error: `Ação desconhecida: ${action}` });
    }
  } catch (err) {
    return send(500, { error: String(err && err.message ? err.message : err).slice(0, 300) });
  }
};

module.exports.ERRO_NEUTRO = ERRO_NEUTRO;
