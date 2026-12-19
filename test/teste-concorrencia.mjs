// Teste LOCAL de CONCORRÊNCIA (revisão de segurança de 19 dez 2026):
// escritas simultâneas não podem apagar uma à outra nem desfazer uma exclusão.
// O modelo novo guarda cada registro na sua própria chave do KV e serializa
// mutações no MESMO código com uma trava curta — esta bateria dispara as
// escritas AO MESMO TEMPO (Promise.all) e confere o estado final.
// Dados fictícios. Rode: node test/teste-concorrencia.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

process.env.PANEL_LOCAL_KV = '1';
process.env.PANEL_API_KEY = 'chave-de-teste-local';

const require = createRequire(import.meta.url);
const panel = require('../api/panel.js');
const participante = require('../api/participante.js');

const USERS = [
  { id: 'danilo', label: 'Danilo', role: 'recruiter', senha: 'Teste!Danilo#2026' },
  { id: 'sueli', label: 'Sueli', role: 'recruiter', senha: 'Teste!Sueli#2026' },
];
const REG1 = { codigo: '8001', nome: 'Participante Concorrente Um', celular: '11911110001', desafio: 'Desafio das Profissões', area: 'Vendas', origem: 'whatsapp', data_hora: '18/12/2026 10:00:00', salvou_pontuacao: 'sim', questoes_respondidas: '5', total_questoes: '5', acertos: '4', pontuacao: '700', vaga: 'Vendedor', nivel: '', detalhe: 'detalhe de teste' };
const REG2 = { codigo: '8002', nome: 'Participante Concorrente Dois', celular: '11911110002', desafio: 'Desafio das Profissões', area: 'RH', origem: 'whatsapp', data_hora: '18/12/2026 10:05:00', salvou_pontuacao: 'sim', questoes_respondidas: '5', total_questoes: '5', acertos: '3', pontuacao: '610', vaga: 'Analista', nivel: '', detalhe: 'detalhe de teste' };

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
let r = await painel('login', { username: 'danilo', password: USERS[0].senha });
const tokDanilo = r.data.token;
await painel('saveIdentification', { token: tokDanilo, nome: 'Danilo Teste', cargo: 'Recrutador', nomeFantasia: 'Empresa Teste', cnpj: cnpjTeste('112223330001'), centroCusto: 'Matriz' });
r = await painel('login', { username: 'sueli', password: USERS[1].senha });
const tokSueli = r.data.token;
await painel('saveIdentification', { token: tokSueli, nome: 'Sueli Teste', cargo: 'Recrutadora', nomeFantasia: 'Outra Empresa', cnpj: cnpjTeste('445556660001'), centroCusto: 'Filial' });

// 1) duas sincronizações AO MESMO TEMPO, registros diferentes: ninguém se perde
const [s1, s2] = await Promise.all([
  painel('syncParticipants', { records: [REG1] }, process.env.PANEL_API_KEY),
  painel('syncParticipants', { records: [REG2] }, process.env.PANEL_API_KEY),
]);
r = await painel('listParticipants', { token: tokDanilo });
const codigosLista = [...(r.data.completos || []), ...(r.data.outros || [])].map((p) => p.codigo);
check('syncs simultâneas: os DOIS registros entraram (sem perda)',
  s1.data.upserted === 1 && s2.data.upserted === 1 && codigosLista.includes('8001') && codigosLista.includes('8002'),
  JSON.stringify(codigosLista));

// 2) reserva simultânea no MESMO código: exatamente um vence, o outro ouve 409
const [rd, rs] = await Promise.all([
  painel('setReservation', { token: tokDanilo, codigo: '8001', on: true }),
  painel('setReservation', { token: tokSueli, codigo: '8001', on: true }),
]);
const statuses = [rd.status, rs.status].sort();
check('reserva simultânea: um 200 e um 409 (ninguém rouba em silêncio)',
  statuses[0] === 200 && statuses[1] === 409, JSON.stringify(statuses));
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '8001' });
check('a reserva final é de exatamente um dos dois', Boolean(r.data.cross.reservation) && typeof r.data.cross.reservation.byUserId === 'string', JSON.stringify(r.data.cross.reservation));

// 3) escritas simultâneas no cruzamento do mesmo código: contratação + convite
const [h1, f1] = await Promise.all([
  painel('registerHiring', { token: tokSueli, codigo: '8001', regime: 'CLT', unidade: 'Matriz', equipe: 'Vendas', setor: 'Vendedor' }),
  painel('toggleFolder', { token: tokDanilo, codigo: '8001', folder: 'entrevista' }),
]);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '8001' });
check('contratação e convite simultâneos: os DOIS ficaram gravados',
  h1.status === 200 && f1.status === 200 && Boolean(r.data.cross.hiring) && r.data.cross.invitedByMe === true,
  JSON.stringify(r.data.cross).slice(0, 250));

// 4) exclusão concorrente com a sincronização do mesmo registro: a exclusão vence
await area('solicitarConfirmacao', { celular: REG2.celular });
r = await area('confirmarCodigo', { celular: REG2.celular, codigo: enviados.get(REG2.celular) });
const tokPart2 = r.data.token;
await Promise.all([
  painel('syncParticipants', { records: [REG2] }, process.env.PANEL_API_KEY),
  area('excluirMeusDados', { token: tokPart2, codigo: '8002', confirmar: true }),
]);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '8002' });
check('exclusão simultânea à sync: no fim, o participante NÃO está na base', r.status === 404, `status=${r.status}`);
r = await painel('syncParticipants', { records: [REG2] }, process.env.PANEL_API_KEY);
check('sync seguinte continua barrada pela lápide', r.status === 200 && r.data.skippedExcluidos >= 1 && r.data.upserted === 0, JSON.stringify(r.data));

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
server.close();
process.exit(fail ? 1 : 0);
