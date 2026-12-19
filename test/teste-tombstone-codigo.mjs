// Teste LOCAL de EXCLUSÃO DEFINITIVA + CÓDIGO ÚNICO NÃO SEQUENCIAL
// (revisão de segurança de 19 dez 2026):
// - quem exclui NÃO volta na sincronização seguinte (lápide/tombstone);
// - o histórico do recrutador não guarda o nome do participante;
// - o endpoint api/codigo.js emite código único de faixa ampla, sem repetir,
//   e NUNCA devolve o código de quem excluiu os dados.
// A faixa do endpoint é reduzida de propósito (300000–300002) para o teste ser
// determinístico. Dados fictícios. Rode: node test/teste-tombstone-codigo.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

process.env.PANEL_LOCAL_KV = '1';
process.env.PANEL_API_KEY = 'chave-de-teste-local';
process.env.CODIGO_MIN = '300000';
process.env.CODIGO_MAX = '300002';

const require = createRequire(import.meta.url);
const panel = require('../api/panel.js');
const participante = require('../api/participante.js');
const codigoApi = require('../api/codigo.js');

const USERS = [
  { id: 'danilo', label: 'Danilo', role: 'recruiter', senha: 'Teste!Danilo#2026' },
  { id: 'augusto', label: 'Augusto (admin)', role: 'admin', senha: 'Teste!Augusto#2026' },
];
const REG = { codigo: '300001', nome: 'Participante Vai Excluir', celular: '11966665555', desafio: 'Desafio das Profissões', area: 'Vendas', origem: 'whatsapp', data_hora: '18/12/2026 10:00:00', salvou_pontuacao: 'sim', questoes_respondidas: '5', total_questoes: '5', acertos: '4', pontuacao: '700', vaga: 'Vendedor', nivel: '', detalhe: 'detalhe de teste' };

function cnpjTeste(base12) {
  const dig = (b) => { let s = 0, p = b.length + 1; for (const c of b) s += Number(c) * p--; const r = s % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dig(base12); const d2 = dig(base12 + d1);
  return base12 + String(d1) + String(d2);
}

const enviados = new Map();
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    req.body = raw ? JSON.parse(raw) : {};
    if (req.url.startsWith('/fake-send')) {
      enviados.set(String(req.body.celular), String(req.body.codigo));
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      return res.end('{"ok":true}');
    }
    if (req.url.startsWith('/api/participante')) return participante(req, res);
    if (req.url.startsWith('/api/codigo')) return codigoApi(req, res);
    return panel(req, res);
  });
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.CONFIRM_WEBHOOK_URL = `${base}/fake-send`;

async function call(rota, action, extra = {}, key = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers['x-panel-key'] = key;
  const resp = await fetch(`${base}${rota}`, { method: 'POST', headers, body: JSON.stringify({ action, ...extra }) });
  return { status: resp.status, data: await resp.json().catch(() => ({})) };
}
const painel = (action, extra, key) => call('/api/panel', action, extra, key);
const area = (action, extra) => call('/api/participante', action, extra);

let pass = 0, fail = 0;
function check(nome, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${nome}`); }
  else { fail++; console.log(`FAIL  ${nome} ${extra}`); }
}

await painel('seedUsers', { users: USERS.map((u) => ({ id: u.id, label: u.label, role: u.role, pwHash: panel.hashPassword(u.senha) })) }, process.env.PANEL_API_KEY);
let r = await painel('syncParticipants', { records: [REG] }, process.env.PANEL_API_KEY);
check('sync importa o participante 300001', r.status === 200 && r.data.upserted === 1, JSON.stringify(r.data));

r = await painel('login', { username: 'danilo', password: USERS[0].senha });
const tokDanilo = r.data.token;
await painel('saveIdentification', { token: tokDanilo, nome: 'Danilo Teste', cargo: 'Recrutador', nomeFantasia: 'Empresa Teste', cnpj: cnpjTeste('112223330001'), centroCusto: 'Matriz' });
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '300001' });
check('Danilo consulta o 300001 antes da exclusão', r.status === 200, `status=${r.status}`);
r = await painel('listMyActivity', { token: tokDanilo });
check('histórico do recrutador NÃO guarda o nome do participante (só o código)',
  r.data.activity.length > 0 && r.data.activity.every((a) => !String(a.text).includes('Participante Vai Excluir') && !String(a.text).includes('Vai Excluir')),
  JSON.stringify(r.data.activity));

// participante confirma a posse do celular e exclui
r = await area('solicitarConfirmacao', { celular: REG.celular });
const codConf = enviados.get(REG.celular);
r = await area('confirmarCodigo', { celular: REG.celular, codigo: codConf });
const tokPart = r.data.token;
r = await area('excluirMeusDados', { token: tokPart, codigo: '300001', confirmar: true });
check('exclusão do participante é aceita', r.status === 200 && r.data.excluido === true, JSON.stringify(r.data));

// a MESMA sincronização de novo: a lápide segura o excluído fora da base
r = await painel('syncParticipants', { records: [REG] }, process.env.PANEL_API_KEY);
check('sync NÃO ressuscita o excluído (skippedExcluidos >= 1, upserted = 0)',
  r.status === 200 && r.data.skippedExcluidos >= 1 && r.data.upserted === 0, JSON.stringify(r.data));
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '300001' });
check('painel segue sem encontrar o excluído', r.status === 404, `status=${r.status}`);
r = await painel('listParticipants', { token: tokDanilo });
check('a lista do painel não traz o código excluído',
  ![...(r.data.completos || []), ...(r.data.outros || [])].some((p) => p.codigo === '300001'), JSON.stringify(r.data).slice(0, 200));
r = await painel('listTombstones', {}, process.env.PANEL_API_KEY);
check('a lápide do 300001 está registrada para a sincronização',
  r.status === 200 && (r.data.tombstones || []).some((t) => t.codigo === '300001'), JSON.stringify(r.data));

// endpoint de código: faixa 300000–300002, com 300001 tombstonado/registrado
const emitidos = [];
for (let i = 0; i < 6; i++) {
  const e = await call('/api/codigo', 'emitir', {});
  if (e.status === 200) emitidos.push(String(e.data.codigo));
  else break;
}
check('endpoint emite os códigos livres da faixa, sem repetir',
  emitidos.length === 2 && new Set(emitidos).size === 2 && emitidos.every((c) => c === '300000' || c === '300002'),
  JSON.stringify(emitidos));
check('o código do excluído (300001) NUNCA é emitido', !emitidos.includes('300001'), JSON.stringify(emitidos));
r = await call('/api/codigo', 'emitir', {});
check('faixa esgotada: o endpoint recusa (503) em vez de repetir código', r.status === 503, `status=${r.status}`);

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
server.close();
process.exit(fail ? 1 : 0);
