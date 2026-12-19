// Emissão de código de participação — função serverless (Vercel), arquivo único.
// REVISÃO DE SEGURANÇA (19 dez 2026, pós-revisão do Jonathan):
// - O código NÃO é mais sequencial nem sorteado no navegador. Quem emite é o
//   servidor: sorteia um número de uma faixa ampla e garante a unicidade no KV
//   com SET NX na chave panel:code:<codigo> (a mesma chave que a sincronização
//   do painel alimenta). Se o número já foi emitido alguma vez — inclusive para
//   alguém que depois excluiu os dados (lápide) — ele NUNCA é reutilizado.
// - A página do desafio chama esta função; se ela estiver indisponível, a
//   página cai para o contador antigo; se tudo falhar, a página mostra uma
//   mensagem amigável para tentar de novo. Sorteio local, nunca mais.
// - Limite por IP para não virar fábrica de códigos (padrão: 30/hora).
// - Este endpoint NÃO recebe código de participante: ele só EMITE, e o
//   código emitido é sempre numérico por construção (sorteio de inteiro na
//   faixa). A regra "código é só números" (2ª revisão do Jonathan, 19 dez
//   2026) é aplicada na entrada em api/panel.js e api/participante.js.

const crypto = require('crypto');

const CODIGO_MIN = Number(process.env.CODIGO_MIN || 100000);
const CODIGO_MAX = Number(process.env.CODIGO_MAX || 99999999);
const MAX_TENTATIVAS = 60;
const RL_POR_IP_HORA = Number(process.env.CODIGO_RL_HORA || 30);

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
    throw new Error(`KV local: comando não suportado ${cmd}`);
  }
  throw new Error('KV não configurado: conecte um KV Store ao projeto na Vercel (KV_REST_API_URL/KV_REST_API_TOKEN).');
}

const now = () => new Date().toISOString();
function ipDo(req) {
  const xff = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim();
  return xff || (req.socket && req.socket.remoteAddress) || 'local';
}

async function emitirCodigo() {
  for (let i = 0; i < MAX_TENTATIVAS; i++) {
    const candidato = String(crypto.randomInt(CODIGO_MIN, CODIGO_MAX + 1));
    // Lápide: código de quem excluiu os dados nunca volta.
    if (await kvCmd(['GET', `panel:tomb:${candidato}`])) continue;
    // Unicidade atômica: SET NX só grava se o código nunca foi emitido.
    const ok = await kvCmd(['SET', `panel:code:${candidato}`, JSON.stringify({ issuedAt: now(), origem: 'endpoint' }), 'NX']);
    if (ok !== 'OK') continue;
    // Código antigo (da época sequencial) pode existir na base sem registro:
    // se já há participante com ele, sorteia outro (o registro fica, por
    // segurança, e o número não é entregue a ninguém).
    const existente = await kvCmd(['GET', `panel:participant:${candidato}`]);
    if (existente) continue;
    return candidato;
  }
  return null;
}

module.exports = async (req, res) => {
  const send = (status, obj) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(obj));
  };
  try {
    let body = req.body;
    if (typeof body === 'string') body = JSON.parse(body || '{}');
    if (!body || typeof body !== 'object') body = {};
    const action = String(body.action || 'emitir');

    if (action === 'health') {
      let kvOk = false;
      try { await kvCmd(['GET', 'panel:health']); kvOk = true; } catch { kvOk = false; }
      return send(200, { ok: true, kv: kvOk });
    }
    if (req.method !== 'POST') return send(405, { error: 'Use POST.' });
    if (action !== 'emitir') return send(400, { error: `Ação desconhecida: ${action}` });

    const rlKey = `panel:codigo:rl:${ipDo(req)}`;
    const n = await kvCmd(['INCR', rlKey]);
    if (n === 1) { try { await kvCmd(['EXPIRE', rlKey, '3600']); } catch { /* segue */ } }
    if (n > RL_POR_IP_HORA) {
      return send(429, { error: 'Muitos códigos pedidos em pouco tempo. Aguarde um pouco e tente de novo.' });
    }

    const codigo = await emitirCodigo();
    if (!codigo) return send(503, { error: 'Não consegui gerar um código agora. Tente de novo em instantes.' });
    return send(200, { ok: true, codigo });
  } catch (err) {
    return send(500, { error: String(err && err.message ? err.message : err).slice(0, 300) });
  }
};

module.exports.emitirCodigo = emitirCodigo;
