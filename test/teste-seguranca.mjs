// Teste de SEGURANÇA LOCAL (revisão de 19 dez 2026):
// - login do painel exige usuário + senha e TRAVA após tentativas erradas
//   (aqui: máximo de 3 falhas e trava de 2s, só para o teste ser rápido —
//   em produção os padrões são 5 falhas e 15 minutos);
// - a Área do Participante, SEM provedor de envio configurado, FALHA FECHADA:
//   não gera código utilizável, não mostra nada, não apaga nada.
// Usuários e senhas fictícios. Rode: node test/teste-seguranca.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

process.env.PANEL_LOCAL_KV = '1';
process.env.PANEL_API_KEY = 'chave-de-teste-local';
process.env.PANEL_LOGIN_MAX_FAILS = '3';
process.env.PANEL_LOGIN_LOCK_S = '2';
delete process.env.CONFIRM_WEBHOOK_URL; // sem provedor, de propósito

const require = createRequire(import.meta.url);
const panel = require('../api/panel.js');
const participante = require('../api/participante.js');

const USERS = [
  { id: 'danilo', label: 'Danilo', role: 'recruiter', senha: 'Teste!Danilo#2026' },
  { id: 'sueli', label: 'Sueli', role: 'recruiter', senha: 'Teste!Sueli#2026' },
];

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    req.body = raw ? JSON.parse(raw) : {};
    if (req.url.startsWith('/api/participante')) return participante(req, res);
    return panel(req, res);
  });
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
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
await painel('syncParticipants', {
  records: [{ codigo: '7002', nome: 'Participante Teste Dois', celular: '84988887777', desafio: 'Desafio das Profissões', area: '', origem: 'whatsapp', data_hora: '17/12/2026 16:41:38', salvou_pontuacao: 'sim', questoes_respondidas: '4', total_questoes: '5', acertos: '4', pontuacao: '529', vaga: 'Assistente de atendimento', nivel: '', detalhe: '' }],
}, process.env.PANEL_API_KEY);

// ---------- login: usuário + senha + trava ----------
let r = await painel('login', { password: USERS[0].senha });
check('login SEM usuário é recusado (400)', r.status === 400, `status=${r.status}`);
r = await painel('login', { username: 'ninguem', password: 'Qualquer!123' });
check('usuário inexistente recebe o erro genérico (não revela o motivo)', r.status === 401 && /não conferidos/i.test(r.data.error || ''), JSON.stringify(r.data));
r = await painel('login', { username: 'danilo', password: 'Errada!1' });
check('senha errada 1/3 é recusada', r.status === 401, `status=${r.status}`);
r = await painel('login', { username: 'danilo', password: 'Errada!2' });
check('senha errada 2/3 é recusada', r.status === 401, `status=${r.status}`);
r = await painel('login', { username: 'danilo', password: 'Errada!3' });
check('senha errada 3/3 é recusada e a trava liga', r.status === 401, `status=${r.status}`);
r = await painel('login', { username: 'danilo', password: USERS[0].senha });
check('TRAVADO: nem a senha CERTA entra durante a trava (429)', r.status === 429, `status=${r.status}`);
r = await painel('login', { username: 'sueli', password: USERS[1].senha });
check('a trava é por usuário: a Sueli entra normalmente', r.status === 200, `status=${r.status}`);
await new Promise((res) => setTimeout(res, 2300));
r = await painel('login', { username: 'danilo', password: USERS[0].senha });
check('passada a trava, a senha certa volta a entrar', r.status === 200, `status=${r.status}`);

// ---------- área do participante sem provedor: falha FECHADO ----------
r = await area('health');
check('health avisa que a confirmação NÃO está configurada', r.status === 200 && r.data.confirmacaoConfigurada === false, JSON.stringify(r.data));
r = await area('solicitarConfirmacao', { celular: '84988887777' });
check('sem provedor: pedir código falha fechado (503) explicando', r.status === 503 && r.data.confirmacaoIndisponivel === true, JSON.stringify(r.data));
r = await area('confirmarCodigo', { celular: '84988887777', codigo: '123456' });
check('sem provedor: nenhum código é aceito (nada foi gerado)', r.status === 400, `status=${r.status}`);
r = await area('consultar', { codigo: '7002', celular: '84988887777' });
check('sem provedor: consultar continua fechado (401)', r.status === 401 && !r.data.primeiroNome, JSON.stringify(r.data));
r = await area('excluirMeusDados', { codigo: '7002', celular: '84988887777', confirmar: true });
check('sem provedor: excluir continua fechado (401)', r.status === 401, `status=${r.status}`);

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
server.close();
process.exit(fail ? 1 : 0);
