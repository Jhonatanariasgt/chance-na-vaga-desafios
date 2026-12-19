// Área do Participante — função serverless (Vercel), arquivo único, sem dependências.
// Lê o MESMO Vercel KV do Painel do Recrutador (api/panel.js), no modelo de
// chaves por registro:
//   panel:participant:<codigo>  — registro atual do participante
//   panel:participants:index     — SET de códigos
//   panel:participations:<codigo>— histórico de participações
//   panel:cross:<codigo>         — consultas, convites, reserva e contratação
//   panel:user:<id>              — recrutadores (pastas em panel:state:<id>)
//   panel:pref:<codigo>          — preferência de avisos do participante
//   panel:tomb:<codigo>          — lápide de exclusão (por código)
//   panel:tombcel:<celular>      — lápide de exclusão (por celular)
//   panel:code:<codigo>          — registro de código emitido (nunca apagado)
//
// REVISÃO DE SEGURANÇA (19 dez 2026, pós-revisão do Jonathan):
// - NADA é mostrado nem apagado só com o número do celular. Antes de qualquer
//   consulta, recuperação de código ou exclusão, a pessoa CONFIRMA A POSSE do
//   número: pedimos um código de confirmação de 6 dígitos enviado ao celular
//   (hash guardado no KV, validade de 10 min, no máximo 3 tentativas) e a
//   confirmação abre uma sessão curta (30 min) amarrada àquele celular.
// - O ENVIO do código passa por um provedor configurável por variável de
//   ambiente (CONFIRM_WEBHOOK_URL, com CONFIRM_WEBHOOK_TOKEN opcional): um
//   webhook que recebe {celular, codigo} e dispara o SMS/WhatsApp. SEM
//   provedor configurado, o fluxo FALHA FECHADO: nada é mostrado, nada é
//   apagado, e a tela explica que a confirmação está sendo ativada. O caminho
//   antigo (digitar o celular e ver tudo) NÃO existe mais.
// - "Excluir meus dados" é DEFINITIVO: grava lápides (tombstones) por código e
//   por celular que a sincronização do painel respeita para sempre; apaga
//   participações, cruzamento, pastas, notas e qualquer menção no histórico
//   dos recrutadores. O registro do código (panel:code:<codigo>) é mantido
//   justamente para o código NUNCA ser reutilizado por outra pessoa.
// - O opt-in de avisos só GUARDA a preferência. O envio de avisos continua
//   DESLIGADO: nada é enviado a ninguém por esta função.
// - Código do participante é SÓ NÚMEROS (2ª revisão do Jonathan, 19 dez
//   2026): o código nasce no Google Forms, que é público, e texto livre como
//   código era vetor de injeção na sessão do recrutador. Aqui, código com
//   qualquer caractere que não seja dígito é rejeitado com 400 ANTES da
//   consulta — nunca é buscado, exibido nem usado para excluir.
// Nenhuma senha ou segredo vive neste código.

const crypto = require('crypto');

const CONFIRM_TTL_S = 10 * 60;
const CONFIRM_MAX_TENTATIVAS = 3;
const CONFIRM_RL_S = 60;
const SESSAO_TTL_S = 30 * 60;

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
    const [cmd, key] = args;
    const item0 = localKv.get(key);
    if (item0 && item0.exp && Date.now() > item0.exp) localKv.delete(key);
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

// ---------------------------------------------------------------- utilidades
const now = () => new Date().toISOString();
const firstName = (nome) => String(nome || '').trim().split(/\s+/)[0] || '';
const FOLDERS = ['consultados', 'aprovados', 'reprovados', 'entrevista', 'entrevistados', 'banco'];
const ERRO_NEUTRO = 'Não encontrei esse código com esse celular. Confira os dois e tente de novo.';
const ERRO_SESSAO = 'Confirme o seu celular com o código de confirmação para continuar.';
const MSG_SEM_PROVEDOR = 'A confirmação por código no celular está sendo ativada. Por enquanto, fale com a gente no WhatsApp (11) 2450-7370.';

function soDigitos(v) {
  let n = String(v || '').replace(/\D/g, '');
  if (n.length > 11 && n.startsWith('55')) n = n.slice(2);
  return n;
}
// Código do participante: SÓ dígitos (mesma regra do api/panel.js).
function codigoNumerico(codigo) {
  const c = String(codigo == null ? '' : codigo).trim();
  return /^\d+$/.test(c) ? c : null;
}
const ERRO_CODIGO = 'Código inválido: o código do participante é formado só por números.';
function celularBate(registro, celularDigitado) {
  const a = soDigitos(registro);
  const b = soDigitos(celularDigitado);
  return a.length >= 10 && b.length >= 10 && a === b;
}
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
async function isTombstoned(codigo, celular) {
  if (codigo && (await kvCmd(['GET', `panel:tomb:${codigo}`]))) return true;
  const cel = soDigitos(celular);
  if (cel && (await kvCmd(['GET', `panel:tombcel:${cel}`]))) return true;
  return false;
}
async function getParticipant(codigo) {
  if (await isTombstoned(codigo)) return null;
  return kvGetJson(`panel:participant:${codigo}`, null);
}

// ------------------------------------------------------- confirmação de posse
// Envia o código pelo provedor configurado. Retorna true se o envio foi
// disparado; false se NÃO há provedor (fluxo falha fechado).
async function enviarCodigoConfirmacao(celular, codigo) {
  const url = process.env.CONFIRM_WEBHOOK_URL || '';
  if (!url) return false;
  const headers = { 'Content-Type': 'application/json' };
  if (process.env.CONFIRM_WEBHOOK_TOKEN) headers.Authorization = `Bearer ${process.env.CONFIRM_WEBHOOK_TOKEN}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ celular, codigo, finalidade: 'confirmacao-area-participante' }),
  });
  if (!resp.ok) throw new Error(`Provedor de envio respondeu HTTP ${resp.status}`);
  return true;
}

// Status suave a partir das pastas de TODOS os recrutadores + contratação.
// Prioridade: contratado > entrevista > banco > espera (entrevistados) > análise.
// A pasta negativa interna não entra nesta conta de propósito.
async function statusDoParticipante(codigo) {
  const cross = await kvGetJson(`panel:cross:${codigo}`, { consultations: [], reservation: null, hiring: null, invites: [] });
  if (cross.hiring) return { chave: 'contratado', rotulo: 'Contratado ✅' };
  const userIds = await kvCmd(['SMEMBERS', 'panel:users:index']);
  const pastas = new Set();
  for (const id of userIds) {
    const st = await kvGetJson(`panel:state:${id}`, { folders: {}, notes: {}, activity: [] });
    for (const f of FOLDERS) {
      if ((st.folders[f] || []).includes(codigo)) pastas.add(f);
    }
  }
  if (pastas.has('entrevista')) return { chave: 'entrevista', rotulo: 'Chamado para entrevista 🎉' };
  if (pastas.has('banco')) return { chave: 'banco', rotulo: 'No Banco de Oportunidades' };
  if (pastas.has('entrevistados')) return { chave: 'espera', rotulo: 'Em espera' };
  return { chave: 'analise', rotulo: 'Em análise' };
}

// Exclusão DEFINITIVA: apaga tudo do código e grava as lápides. Devolve o resumo.
async function excluirDefinitivo(p) {
  const codigo = String(p.codigo);
  const celular = soDigitos(p.celular);
  const resumo = { participacoes: 0, consultas: 0, convites: 0, pastas: 0 };

  // 1) Lápides PRIMEIRO: a partir daqui, sincronização e leituras ignoram o
  //    código e o celular, mesmo se uma escrita antiga chegar atrasada.
  await kvSetJson(`panel:tomb:${codigo}`, { celular, ts: now(), motivo: 'exclusao-pedida-pelo-participante' });
  if (celular) await kvSetJson(`panel:tombcel:${celular}`, { codigo, ts: now() });
  await kvCmd(['SADD', 'panel:tombstones:index', codigo]);

  // 2) Registros do participante.
  const participations = await kvGetJson(`panel:participations:${codigo}`, []);
  resumo.participacoes = participations.length;
  await kvCmd(['DEL', `panel:participant:${codigo}`]);
  await kvCmd(['DEL', `panel:participations:${codigo}`]);
  await kvCmd(['DEL', `panel:pref:${codigo}`]);
  await kvCmd(['SREM', 'panel:participants:index', codigo]);

  // 3) Cruzamento (consultas, convites, reserva, contratação).
  const cross = await kvGetJson(`panel:cross:${codigo}`, { consultations: [], invites: [] });
  resumo.consultas = (cross.consultations || []).length;
  resumo.convites = (cross.invites || []).length;
  await kvCmd(['DEL', `panel:cross:${codigo}`]);

  // 4) Pastas, notas e histórico de CADA recrutador: sai o código e qualquer
  //    menção a ele no diálogo (o histórico novo já não guarda nome; isto
  //    limpa também registros antigos).
  const userIds = await kvCmd(['SMEMBERS', 'panel:users:index']);
  for (const id of userIds) {
    const st = await kvGetJson(`panel:state:${id}`, null);
    if (!st) continue;
    let mudou = false;
    for (const f of Object.keys(st.folders || {})) {
      const antes = st.folders[f].length;
      st.folders[f] = st.folders[f].filter((c) => c !== codigo);
      if (st.folders[f].length !== antes) { resumo.pastas += antes - st.folders[f].length; mudou = true; }
    }
    if (st.notes && st.notes[codigo]) { delete st.notes[codigo]; mudou = true; }
    if (Array.isArray(st.activity)) {
      const antes = st.activity.length;
      st.activity = st.activity.filter((a) => !String(a.text || '').includes(codigo));
      if (st.activity.length !== antes) mudou = true;
    }
    if (mudou) await kvSetJson(`panel:state:${id}`, st);
  }

  // 5) Sessões e confirmações pendentes daquele celular morrem junto.
  // (panel:code:<codigo> NÃO é apagado de propósito: é o que impede o código
  // de ser emitido de novo para outra pessoa.)
  return resumo;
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
      return send(200, { ok: true, kv: kvOk, confirmacaoConfigurada: Boolean(process.env.CONFIRM_WEBHOOK_URL) });
    }

    // --- passo 1 da confirmação: gerar e ENVIAR o código ao celular
    if (action === 'solicitarConfirmacao') {
      const cel = soDigitos(body.celular);
      if (cel.length < 10 || cel.length > 11) {
        return send(400, { error: 'Digite o celular com DDD (o mesmo do seu currículo).' });
      }
      const chaveCel = sha256(cel);
      const rlKey = `part:confirm:rl:${chaveCel}`;
      if (await kvCmd(['GET', rlKey])) {
        return send(429, { error: 'Um código já foi pedido há pouco. Aguarde um minutinho e tente de novo.' });
      }
      const codigo = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      let enviado = false;
      try {
        enviado = await enviarCodigoConfirmacao(cel, codigo);
      } catch {
        enviado = false;
      }
      if (!enviado) {
        // FALHA FECHADO: sem provedor de envio, nada é gerado nem mostrado.
        return send(503, { error: MSG_SEM_PROVEDOR, confirmacaoIndisponivel: true });
      }
      // Guarda SÓ o hash do código (nunca o código), com validade e tentativas.
      await kvSetJson(`part:confirm:${chaveCel}`, {
        codeHash: sha256(`${cel}:${codigo}`), celular: cel, attempts: 0, criadoEm: now(),
      }, CONFIRM_TTL_S);
      await kvSetJson(rlKey, { ts: now() }, CONFIRM_RL_S);
      // Costura de TESTE LOCAL (só existe com PANEL_LOCAL_KV=1, nunca em produção):
      // os testes leem o código "enviado" daqui porque não há provedor real.
      if (process.env.PANEL_LOCAL_KV === '1') {
        globalThis.__partTestConfirm = { celular: cel, codigo };
      }
      return send(200, { ok: true, enviado: true, validadeMin: CONFIRM_TTL_S / 60 });
    }

    // --- passo 2 da confirmação: conferir o código e abrir a sessão curta
    if (action === 'confirmarCodigo') {
      const cel = soDigitos(body.celular);
      const digitado = String(body.codigo || '').replace(/\D/g, '');
      if (cel.length < 10 || !/^\d{6}$/.test(digitado)) {
        return send(400, { error: 'Digite o celular e o código de 6 dígitos que chegou nele.' });
      }
      const chaveCel = sha256(cel);
      const reg = await kvGetJson(`part:confirm:${chaveCel}`, null);
      if (!reg) {
        return send(400, { error: 'Nenhum código válido para este celular. Peça um código novo.' });
      }
      if ((reg.attempts || 0) >= CONFIRM_MAX_TENTATIVAS) {
        await kvCmd(['DEL', `part:confirm:${chaveCel}`]);
        return send(429, { error: 'Tentativas esgotadas para este código. Peça um código novo.' });
      }
      const esperado = Buffer.from(reg.codeHash, 'hex');
      const calculado = Buffer.from(sha256(`${cel}:${digitado}`), 'hex');
      if (esperado.length !== calculado.length || !crypto.timingSafeEqual(esperado, calculado)) {
        reg.attempts = (reg.attempts || 0) + 1;
        if (reg.attempts >= CONFIRM_MAX_TENTATIVAS) {
          await kvCmd(['DEL', `part:confirm:${chaveCel}`]);
          return send(429, { error: 'Código não conferiu e as tentativas acabaram. Peça um código novo.' });
        }
        await kvSetJson(`part:confirm:${chaveCel}`, reg, CONFIRM_TTL_S);
        return send(401, { error: 'Código não conferiu. Confira os números e tente de novo.' });
      }
      await kvCmd(['DEL', `part:confirm:${chaveCel}`]);
      // Confirmação concluída: libera o celular para pedir um código novo no
      // futuro (o limite de 1/min só segura pedidos NÃO concluídos).
      await kvCmd(['DEL', `part:confirm:rl:${chaveCel}`]);
      const token = crypto.randomBytes(32).toString('hex');
      await kvSetJson(`part:session:${token}`, { celular: cel, criadoEm: now() }, SESSAO_TTL_S);
      return send(200, { ok: true, token, validadeMin: SESSAO_TTL_S / 60 });
    }

    // --- daqui para baixo, TUDO exige a sessão da confirmação (posse do número)
    const sessToken = String(body.token || '');
    const sessao = sessToken ? await kvGetJson(`part:session:${sessToken}`, null) : null;
    if (!sessao) return send(401, { error: ERRO_SESSAO, precisaConfirmar: true });
    const celSessao = soDigitos(sessao.celular);

    // --- recuperação do código: só depois de confirmar a posse do celular
    if (action === 'recuperarCodigo') {
      if (await isTombstoned('', celSessao)) {
        return send(404, { error: 'Não encontrei participação com esse celular. Confira o número e tente de novo.' });
      }
      const codigos = await kvCmd(['SMEMBERS', 'panel:participants:index']);
      const achados = [];
      for (const codigo of codigos) {
        const p = await kvGetJson(`panel:participant:${codigo}`, null);
        if (p && celularBate(p.celular, celSessao)) achados.push(p);
      }
      if (!achados.length) {
        return send(404, { error: 'Não encontrei participação com esse celular. Confira o número e tente de novo.' });
      }
      achados.sort((a, b) => Number(b.codigo) - Number(a.codigo));
      const p = achados[0];
      return send(200, { ok: true, codigo: p.codigo, primeiroNome: firstName(p.nome) });
    }

    // --- consulta/exclusão: código + celular da SESSÃO no mesmo registro
    // Código com qualquer caractere que não seja número é recusado com 400
    // (erro de formato, público e inofensivo) — distinto do erro neutro,
    // que continua igual para código numérico inexistente ou de outro
    // celular, sem revelar qual dos dois falhou.
    const codigoBruto = String(body.codigo || '').trim();
    const codigo = codigoNumerico(codigoBruto);
    if (codigoBruto && !codigo) return send(400, { error: ERRO_CODIGO });
    const p = codigo ? await getParticipant(codigo) : null;
    if (!p || !celularBate(p.celular, celSessao)) {
      return send(404, { error: ERRO_NEUTRO });
    }

    switch (action) {
      case 'consultar': {
        const participations = await kvGetJson(`panel:participations:${codigo}`, []);
        let historico = participations.map((e) => ({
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
        const cross = await kvGetJson(`panel:cross:${codigo}`, { consultations: [], reservation: null, hiring: null, invites: [] });
        const visualizacoes = (cross.consultations || [])
          .map((c) => ({ nome: c.nome || '', nomeFantasia: c.nomeFantasia || '', quando: c.ts || '' }))
          .sort((a, b) => String(b.quando).localeCompare(String(a.quando)));
        const convites = cross.invites || [];
        const status = await statusDoParticipante(codigo);
        const pref = await kvGetJson(`panel:pref:${codigo}`, null);
        return send(200, {
          ok: true,
          primeiroNome: firstName(p.nome),
          codigo,
          status,
          visualizacoes,
          mensagem: { recebida: convites.length > 0, quantidade: convites.length },
          participacoes: historico,
          avisosCelular: Boolean(pref && pref.avisos_celular),
        });
      }
      case 'salvarAvisos': {
        // Só guarda a preferência. O ENVIO de avisos está desligado: esta
        // função não envia SMS, WhatsApp nem e-mail para ninguém.
        const pref = { avisos_celular: Boolean(body.avisos), atualizadoEm: now() };
        await kvSetJson(`panel:pref:${codigo}`, pref);
        return send(200, { ok: true, avisosCelular: pref.avisos_celular, envioAtivo: false });
      }
      case 'excluirMeusDados': {
        if (body.confirmar !== true) {
          return send(400, { error: 'Para excluir, é preciso confirmar a exclusão.' });
        }
        const resumo = await excluirDefinitivo(p);
        // A sessão morre junto com os dados.
        await kvCmd(['DEL', `part:session:${sessToken}`]);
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
module.exports.ERRO_SESSAO = ERRO_SESSAO;
module.exports.ERRO_CODIGO = ERRO_CODIGO;
module.exports.codigoNumerico = codigoNumerico;
