// Teste de ponta a ponta LOCAL do Painel do Recrutador (api/panel.js).
// Sobe a função serverless num servidor HTTP de verdade, com KV em memória
// (PANEL_LOCAL_KV=1) e a PANEL_API_KEY de teste.
// SEGURANÇA: esta bateria é AUTOSSUFICIENTE — usuários, senhas e participantes
// são TODOS fictícios, criados aqui (nada de senha real, nada de dado real de
// candidato). As senhas de produção vivem fora do repositório.
// Rode: node test/teste-local.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

process.env.PANEL_LOCAL_KV = '1';
process.env.PANEL_API_KEY = 'chave-de-teste-local';

const require = createRequire(import.meta.url);
const handler = require('../api/panel.js');

// ---------- usuários fictícios (usuário + senha forte de TESTE) ----------
const USERS = [
  { id: 'danilo', label: 'Danilo', role: 'recruiter', senha: 'Teste!Danilo#2026' },
  { id: 'fernanda', label: 'Fernanda', role: 'recruiter', senha: 'Teste!Fernanda#2026' },
  { id: 'sueli', label: 'Sueli', role: 'recruiter', senha: 'Teste!Sueli#2026' },
  { id: 'aline', label: 'Aline', role: 'recruiter', senha: 'Teste!Aline#2026' },
  { id: 'gustavo', label: 'Gustavo', role: 'recruiter', senha: 'Teste!Gustavo#2026' },
  { id: 'augusto', label: 'Augusto (admin)', role: 'admin', senha: 'Teste!Augusto#2026' },
];

// ---------- participantes fictícios ----------
const DETALHE = '1) [FÁCIL] ✔ acertou — Pergunta de teste um sobre currículo · 2) [MÉDIA] ✘ errou (respondeu: B) — Pergunta de teste dois sobre entrevista · 3) [DIFÍCIL] ✔ acertou — Pergunta de teste três';
const records = [
  { codigo: '7001', nome: 'Participante Teste Um', celular: '11999990001', desafio: 'Desafio das Profissões',
    area: 'Vendas', origem: 'whatsapp', data_hora: '18/12/2026 15:53:00', salvou_pontuacao: 'sim',
    questoes_respondidas: '5', total_questoes: '5', acertos: '5', pontuacao: '830',
    vaga: 'Vendedor externo', nivel: 'fáceis 2 · médias 2 · difíceis 1', detalhe: DETALHE },
  { codigo: '7002', nome: 'Participante Teste Dois', celular: '84988887777', desafio: 'Desafio das Profissões',
    area: '', origem: 'whatsapp', data_hora: '17/12/2026 16:41:38', salvou_pontuacao: 'sim',
    questoes_respondidas: '4', total_questoes: '5', acertos: '4', pontuacao: '529',
    vaga: 'Assistente de atendimento', nivel: '', detalhe: '' },
];

// ---------- CNPJ válido gerado pelo algoritmo oficial ----------
function cnpjTeste(base12) {
  const dig = (b) => { let s = 0, p = b.length + 1; for (const c of b) s += Number(c) * p--; const r = s % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dig(base12); const d2 = dig(base12 + d1);
  return base12 + String(d1) + String(d2);
}
const CNPJ_DANILO = cnpjTeste('112223330001');
const CNPJ_SUELI = cnpjTeste('445556660001');

// ---------- servidor + cliente ----------
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    req.body = raw ? JSON.parse(raw) : {};
    handler(req, res);
  });
});
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
async function call(action, extra = {}, key = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers['x-panel-key'] = key;
  const resp = await fetch(`${base}/api/panel`, { method: 'POST', headers, body: JSON.stringify({ action, ...extra }) });
  return { status: resp.status, data: await resp.json().catch(() => ({})) };
}
const login = (u) => call('login', { username: u.id, password: u.senha });

// ---------- bateria ----------
let pass = 0, fail = 0;
function check(nome, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${nome}`); }
  else { fail++; console.log(`FAIL  ${nome} ${extra}`); }
}

let r = await call('health');
check('health responde com KV ok', r.status === 200 && r.data.kv === true, JSON.stringify(r.data));

r = await call('seedUsers', { users: USERS.map((u) => ({ id: u.id, label: u.label, role: u.role, pwHash: handler.hashPassword(u.senha) })) }, 'chave-errada');
check('seed com chave errada é recusado', r.status === 401, `status=${r.status}`);
r = await call('seedUsers', { users: USERS.map((u) => ({ id: u.id, label: u.label, role: u.role, pwHash: handler.hashPassword(u.senha) })) }, process.env.PANEL_API_KEY);
check('seed cria os 6 usuários', r.status === 200 && r.data.created === 6, JSON.stringify(r.data));

r = await call('syncParticipants', { records }, process.env.PANEL_API_KEY);
check('sync importa 7001 e 7002', r.status === 200 && r.data.upserted === 2, JSON.stringify(r.data));

r = await call('login', { username: 'danilo', password: 'SenhaErrada!999' });
check('login com senha errada é rejeitado', r.status === 401, `status=${r.status}`);

r = await login(USERS[0]);
check('login do Danilo (usuário + senha) é aceito', r.status === 200 && r.data.userId === 'danilo', `status=${r.status}`);
check('Danilo entra pedindo identificação', r.data.needsIdentification === true);
const tokDanilo = r.data.token;

r = await call('lookupParticipant', { token: tokDanilo, codigo: '7001' });
check('consulta antes da identificação é barrada', r.status === 403 && r.data.needsIdentification === true, `status=${r.status}`);

r = await call('saveIdentification', { token: tokDanilo, nome: 'Danilo Teste', cargo: 'Recrutador', nomeFantasia: 'Empresa Teste', cnpj: '11111111111111', centroCusto: 'Matriz' });
check('CNPJ inválido é rejeitado no servidor', r.status === 400, `status=${r.status}`);
r = await call('saveIdentification', { token: tokDanilo, nome: 'Danilo Teste', cargo: 'Recrutador', nomeFantasia: 'Empresa Teste', cnpj: CNPJ_DANILO, centroCusto: 'Matriz' });
check('CNPJ válido é aceito', r.status === 200, JSON.stringify(r.data));

r = await call('lookupParticipant', { token: tokDanilo, codigo: '7001' });
check('consulta 7001 devolve o cartão com detalhe por questão', r.status === 200 && r.data.participant.nome === 'Participante Teste Um' && String(r.data.participant.pontuacao) === '830' && (r.data.participant.detalhe || '').length > 50, `status=${r.status}`);
r = await call('lookupParticipant', { token: tokDanilo, codigo: '7002' });
check('consulta 7002 devolve o cartão', r.status === 200 && r.data.participant.nome === 'Participante Teste Dois' && String(r.data.participant.pontuacao) === '529', `status=${r.status}`);
r = await call('lookupParticipant', { token: tokDanilo, codigo: '7777' });
check('código inexistente devolve 404', r.status === 404, `status=${r.status}`);

r = await call('toggleFolder', { token: tokDanilo, codigo: '7002', folder: 'entrevista' });
check('Danilo salva 7002 em Chamar para entrevista', r.status === 200 && r.data.saved === true, JSON.stringify(r.data));
await call('saveNote', { token: tokDanilo, codigo: '7002', texto: 'nota secreta do Danilo' });
await call('setReservation', { token: tokDanilo, codigo: '7002', on: true });

// --- "outro aparelho": sessão nova, outro usuário
r = await login(USERS[2]);
const tokSueli = r.data.token;
await call('saveIdentification', { token: tokSueli, nome: 'Sueli Teste', cargo: 'Recrutadora', nomeFantasia: 'Outra Empresa', cnpj: CNPJ_SUELI, centroCusto: 'Filial' });
r = await call('lookupParticipant', { token: tokSueli, codigo: '7002' });
check('cruzamento: Sueli vê que Danilo consultou', r.status === 200 && (r.data.cross.consultedByOthers || []).some((c) => c.nomeFantasia === 'Empresa Teste'), JSON.stringify(r.data.cross));
check('cruzamento: Sueli vê o convite do Danilo', (r.data.cross.invites || []).some((i) => i.nomeFantasia === 'Empresa Teste'));
check('cruzamento: Sueli vê a reserva (sem ser dela)', r.data.cross.reservation && r.data.cross.reservation.mine === false);
check('privacidade: observação do Danilo NÃO aparece para Sueli', r.data.myNote === '', `myNote=${JSON.stringify(r.data.myNote)}`);
r = await call('listMyFolders', { token: tokSueli });
check('pastas são por usuário: entrevista da Sueli está vazia', (r.data.folders.entrevista || []).length === 0);
r = await call('listMyFolders', { token: tokDanilo });
check('pasta do Danilo (outra sessão de leitura) mantém 7002', (r.data.folders.entrevista || []).some((p) => p.codigo === '7002'));

r = await call('registerHiring', { token: tokSueli, codigo: '7002', regime: 'PJ', unidade: 'Pinheiros', equipe: 'Cobrança' });
check('contratação sem setor/cargo é recusada', r.status === 400, `status=${r.status}`);
r = await call('registerHiring', { token: tokSueli, codigo: '7002', regime: 'PJ', unidade: 'Pinheiros', equipe: 'Cobrança', setor: 'Negociador' });
check('contratação completa é registrada', r.status === 200 && r.data.hiring.regime === 'PJ', JSON.stringify(r.data));
r = await call('removeHiring', { token: tokDanilo, codigo: '7002' });
check('quem não registrou NÃO desfaz a contratação', r.status === 403, `status=${r.status}`);
r = await call('lookupParticipant', { token: tokDanilo, codigo: '7002' });
check('Danilo vê o selo de contratado da Sueli', Boolean(r.data.cross.hiring) && r.data.cross.hiring.nomeFantasia === 'Outra Empresa');

r = await call('listMyActivity', { token: tokSueli });
check('diálogo da Sueli só tem ações dela', r.data.activity.every((a) => !a.text.includes('código 7001')) && r.data.activity.length > 0, JSON.stringify(r.data.activity).slice(0, 200));
r = await call('adminListUsers', { token: tokDanilo });
check('recrutador comum NÃO acessa o admin', r.status === 403, `status=${r.status}`);

r = await login(USERS[5]);
const tokAdmin = r.data.token;
await call('saveIdentification', { token: tokAdmin, nome: 'Luis Augusto', cargo: 'Admin', nomeFantasia: 'Chance na Vaga', cnpj: CNPJ_DANILO, centroCusto: 'Matriz' });
r = await call('adminListUsers', { token: tokAdmin });
check('admin lista os 6 usuários', r.status === 200 && r.data.users.length === 6, JSON.stringify(r.data).slice(0, 200));
r = await call('adminSetBlocked', { token: tokAdmin, userId: 'gustavo', blocked: true });
check('admin bloqueia o Gustavo', r.status === 200 && r.data.blocked === true);
r = await login(USERS[4]);
check('usuário bloqueado não entra', r.status === 403, `status=${r.status}`);
await call('adminSetBlocked', { token: tokAdmin, userId: 'gustavo', blocked: false });
r = await login(USERS[4]);
check('desbloqueado volta a entrar', r.status === 200, `status=${r.status}`);

// ---------- TRAVA DA RESERVA (um não rouba a reserva do outro) ----------
// Usa o 7001, que ninguém reservou no restante da bateria. Danilo = A,
// Sueli = B, admin = Augusto. Identificações: Danilo · Empresa Teste.
r = await call('setReservation', { token: tokDanilo, codigo: '7001', on: true });
check('TRAVA: Danilo (A) reserva o 7001', r.status === 200, `status=${r.status}`);
r = await call('setReservation', { token: tokSueli, codigo: '7001', on: true });
check('TRAVA: Sueli (B) NÃO rouba a reserva de A', r.status === 409, `status=${r.status}`);
check('TRAVA: a recusa nomeia quem detém (Danilo · Empresa Teste)',
  (r.data.error || '').includes('Danilo') && (r.data.error || '').includes('Empresa Teste'), r.data.error || '');
r = await call('lookupParticipant', { token: tokSueli, codigo: '7001' });
check('TRAVA: consulta da Sueli mostra a reserva com nome e empresa do dono',
  r.data.cross.reservation && r.data.cross.reservation.mine === false
  && r.data.cross.reservation.byNome === 'Danilo'
  && r.data.cross.reservation.byNomeFantasia === 'Empresa Teste'
  && r.data.cross.reservation.canRelease === false, JSON.stringify(r.data.cross.reservation));
r = await call('setReservation', { token: tokSueli, codigo: '7001', on: false });
check('TRAVA: Sueli NÃO libera a reserva de A', r.status === 403, `status=${r.status}`);
r = await call('lookupParticipant', { token: tokDanilo, codigo: '7001' });
check('TRAVA: a reserva de A sobreviveu às tentativas de B', r.data.cross.reservation && r.data.cross.reservation.mine === true);
r = await call('setReservation', { token: tokDanilo, codigo: '7001', on: false });
check('TRAVA: A libera a própria reserva', r.status === 200, `status=${r.status}`);
r = await call('lookupParticipant', { token: tokSueli, codigo: '7001' });
check('TRAVA: liberado, o candidato volta à base normal (sem reserva)', r.data.cross.reservation === null, JSON.stringify(r.data.cross.reservation));
r = await call('setReservation', { token: tokSueli, codigo: '7001', on: true });
check('TRAVA: livre, Sueli (B) reserva', r.status === 200, `status=${r.status}`);
r = await call('lookupParticipant', { token: tokSueli, codigo: '7001' });
check('TRAVA: a reserva agora é da Sueli', r.data.cross.reservation && r.data.cross.reservation.mine === true);
r = await call('setReservation', { token: tokAdmin, codigo: '7001', on: false });
check('TRAVA: o admin (Augusto) libera a reserva de B', r.status === 200, `status=${r.status}`);
r = await call('lookupParticipant', { token: tokSueli, codigo: '7001' });
check('TRAVA: depois da liberação do admin, sem reserva', r.data.cross.reservation === null, JSON.stringify(r.data.cross.reservation));
r = await call('setReservation', { token: tokSueli, codigo: '7001', on: false });
check('TRAVA: liberar sem reserva nenhuma devolve 404', r.status === 404, `status=${r.status}`);

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
server.close();
process.exit(fail ? 1 : 0);
