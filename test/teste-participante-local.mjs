// Teste de ponta a ponta LOCAL da Área do Participante (api/participante.js),
// rodando JUNTO com o Painel (api/panel.js) no mesmo servidor HTTP e no mesmo
// KV em memória — é o painel que alimenta consultas, pastas e contratações, e
// a área do participante que lê tudo isso.
// REVISÃO DE SEGURANÇA (19 dez 2026): a área agora exige CONFIRMAÇÃO DE POSSE
// do celular. O teste configura um provedor de envio FALSO (webhook local que
// só captura o código) e faz o fluxo real: pedir o código -> confirmar ->
// sessão curta -> consultar/recuperar/excluir. Sem a confirmação, NADA abre.
// SEGURANÇA: usuários, senhas e participantes são TODOS fictícios.
// Rode: node test/teste-participante-local.mjs
import http from 'node:http';
import { createRequire } from 'node:module';

process.env.PANEL_LOCAL_KV = '1';
process.env.PANEL_API_KEY = 'chave-de-teste-local';

const require = createRequire(import.meta.url);
const panel = require('../api/panel.js');
const participante = require('../api/participante.js');

// ---------- usuários fictícios ----------
const USERS = [
  { id: 'danilo', label: 'Danilo', role: 'recruiter', senha: 'Teste!Danilo#2026' },
  { id: 'fernanda', label: 'Fernanda', role: 'recruiter', senha: 'Teste!Fernanda#2026' },
  { id: 'sueli', label: 'Sueli', role: 'recruiter', senha: 'Teste!Sueli#2026' },
  { id: 'aline', label: 'Aline', role: 'recruiter', senha: 'Teste!Aline#2026' },
  { id: 'gustavo', label: 'Gustavo', role: 'recruiter', senha: 'Teste!Gustavo#2026' },
  { id: 'augusto', label: 'Augusto (admin)', role: 'admin', senha: 'Teste!Augusto#2026' },
];

// ---------- participantes fictícios ----------
const records = [
  { codigo: '7001', nome: 'Participante Teste Um', celular: '11999990001', desafio: 'Desafio das Profissões',
    area: 'Vendas', origem: 'whatsapp', data_hora: '18/12/2026 15:53:00', salvou_pontuacao: 'sim',
    questoes_respondidas: '5', total_questoes: '5', acertos: '5', pontuacao: '830',
    vaga: 'Vendedor externo', nivel: 'fáceis 2 · médias 2 · difíceis 1', detalhe: 'detalhe de teste' },
  { codigo: '7002', nome: 'Participante Teste Dois', celular: '84988887777', desafio: 'Desafio das Profissões',
    area: '', origem: 'whatsapp', data_hora: '17/12/2026 16:41:38', salvou_pontuacao: 'sim',
    questoes_respondidas: '4', total_questoes: '5', acertos: '4', pontuacao: '529',
    vaga: 'Assistente de atendimento', nivel: '', detalhe: '' },
];
const CEL_DOIS = '84988887777';
const CEL_UM = '11999990001';
const CEL_SEM_PARTICIPACAO = '11977776666';

// ---------- CNPJ válido gerado pelo algoritmo oficial ----------
function cnpjTeste(base12) {
  const dig = (b) => { let s = 0, p = b.length + 1; for (const c of b) s += Number(c) * p--; const r = s % 11; return r < 2 ? 0 : 11 - r; };
  const d1 = dig(base12); const d2 = dig(base12 + d1);
  return base12 + String(d1) + String(d2);
}
const CNPJ_DANILO = cnpjTeste('112223330001');
const CNPJ_SUELI = cnpjTeste('445556660001');

// ---------- servidor com as duas funções + provedor de envio falso ----------
const enviados = new Map(); // celular -> código "enviado" (capturado pelo webhook falso)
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
const login = (u) => painel('login', { username: u.id, password: u.senha });

// Fluxo real de confirmação: pede o código, lê o que o "provedor" capturou,
// confirma e devolve o token da sessão curta.
async function confirmar(celular) {
  const r1 = await area('solicitarConfirmacao', { celular });
  if (r1.status !== 200) throw new Error(`solicitarConfirmacao falhou: ${r1.status} ${JSON.stringify(r1.data)}`);
  const codigo = enviados.get(celular);
  if (!codigo) throw new Error('provedor falso não capturou o código');
  const r2 = await area('confirmarCodigo', { celular, codigo });
  if (r2.status !== 200 || !r2.data.token) throw new Error(`confirmarCodigo falhou: ${r2.status} ${JSON.stringify(r2.data)}`);
  return r2.data.token;
}

// ---------- bateria ----------
let pass = 0, fail = 0;
function check(nome, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${nome}`); }
  else { fail++; console.log(`FAIL  ${nome} ${extra}`); }
}

// preparação: usuários + base sincronizada
let r = await area('health');
check('health da área responde com KV ok e confirmação configurada', r.status === 200 && r.data.kv === true && r.data.confirmacaoConfigurada === true, JSON.stringify(r.data));
await painel('seedUsers', { users: USERS.map((u) => ({ id: u.id, label: u.label, role: u.role, pwHash: panel.hashPassword(u.senha) })) }, process.env.PANEL_API_KEY);
await painel('syncParticipants', { records }, process.env.PANEL_API_KEY);

// preparação: Danilo e Sueli entram, se identificam e consultam os códigos
r = await login(USERS[0]);
const tokDanilo = r.data.token;
await painel('saveIdentification', { token: tokDanilo, nome: 'Danilo Teste', cargo: 'Recrutador', nomeFantasia: 'Empresa Teste', cnpj: CNPJ_DANILO, centroCusto: 'Matriz' });
r = await login(USERS[2]);
const tokSueli = r.data.token;
await painel('saveIdentification', { token: tokSueli, nome: 'Sueli Teste', cargo: 'Recrutadora', nomeFantasia: 'Outra Empresa', cnpj: CNPJ_SUELI, centroCusto: 'Filial' });
await painel('lookupParticipant', { token: tokDanilo, codigo: '7002' });
await painel('lookupParticipant', { token: tokDanilo, codigo: '7001' });
await painel('lookupParticipant', { token: tokSueli, codigo: '7002' });

// --- sem confirmação de posse, NADA abre (o caminho antigo morreu)
r = await area('consultar', { codigo: '7002', celular: CEL_DOIS });
check('SEM confirmação: consultar é recusado e nada vaza', r.status === 401 && r.data.precisaConfirmar === true && !r.data.primeiroNome && !r.data.status, JSON.stringify(r.data));
r = await area('recuperarCodigo', { celular: CEL_DOIS });
check('SEM confirmação: recuperar código pelo celular é recusado', r.status === 401 && !r.data.codigo, JSON.stringify(r.data));
r = await area('excluirMeusDados', { codigo: '7002', celular: CEL_DOIS, confirmar: true });
check('SEM confirmação: excluir é recusado', r.status === 401, `status=${r.status}`);

// --- o fluxo de confirmação em si
r = await area('solicitarConfirmacao', { celular: CEL_DOIS });
check('pedir o código: provedor recebe e a resposta não mostra o código', r.status === 200 && r.data.enviado === true && !JSON.stringify(r.data).includes(enviados.get(CEL_DOIS) || '######'), JSON.stringify(r.data));
const codigoCerto = enviados.get(CEL_DOIS);
const codigoErrado = codigoCerto === '000000' ? '000001' : '000000';
r = await area('confirmarCodigo', { celular: CEL_DOIS, codigo: codigoErrado });
check('código de confirmação errado é recusado', r.status === 401, `status=${r.status}`);
r = await area('confirmarCodigo', { celular: CEL_DOIS, codigo: codigoCerto });
check('código certo abre a sessão curta', r.status === 200 && Boolean(r.data.token), JSON.stringify(r.data));
const tokDois = r.data.token;

// --- recuperação de código SÓ com a posse confirmada
r = await area('recuperarCodigo', { token: tokDois });
check('recuperação com posse confirmada devolve o código 7002', r.status === 200 && r.data.codigo === '7002' && r.data.primeiroNome === 'Participante', JSON.stringify(r.data));
const tokSem = await confirmar(CEL_SEM_PARTICIPACAO);
r = await area('recuperarCodigo', { token: tokSem });
check('celular confirmado sem participação: recuperação devolve 404 sem código', r.status === 404 && !r.data.codigo, JSON.stringify(r.data));

// --- consulta: código precisa ser DO celular da sessão
const tokUm = await confirmar(CEL_UM);
r = await area('consultar', { token: tokUm, codigo: '7002' });
check('código de OUTRO celular é recusado com o erro neutro', r.status === 404 && r.data.error === participante.ERRO_NEUTRO && !r.data.primeiroNome, JSON.stringify(r.data));
r = await area('consultar', { token: tokDois, codigo: '7777' });
check('código inexistente recebe EXATAMENTE o mesmo erro neutro', r.status === 404 && r.data.error === participante.ERRO_NEUTRO, JSON.stringify(r.data));

// --- consulta certa: visualizações com nome + empresa + quando
r = await area('consultar', { token: tokDois, codigo: '7002' });
check('consulta certa abre o andamento', r.status === 200 && r.data.primeiroNome === 'Participante', JSON.stringify(r.data).slice(0, 200));
check('visualizado por: Danilo · Empresa Teste, com data/hora', (r.data.visualizacoes || []).some((v) => v.nome === 'Danilo' && v.nomeFantasia === 'Empresa Teste' && v.quando), JSON.stringify(r.data.visualizacoes));
check('visualizado por: Sueli · Outra Empresa também aparece', (r.data.visualizacoes || []).some((v) => v.nome === 'Sueli' && v.nomeFantasia === 'Outra Empresa'), JSON.stringify(r.data.visualizacoes));
check('status inicial é Em análise', r.data.status && r.data.status.rotulo === 'Em análise', JSON.stringify(r.data.status));
check('sem convite ainda: mensagem.recebida = false', r.data.mensagem && r.data.mensagem.recebida === false, JSON.stringify(r.data.mensagem));
check('participações trazem a pontuação 529', (r.data.participacoes || []).some((p) => String(p.pontuacao) === '529'), JSON.stringify(r.data.participacoes));

// --- a pasta negativa interna NUNCA aparece pro participante
await painel('toggleFolder', { token: tokDanilo, codigo: '7002', folder: 'reprovados' });
r = await area('consultar', { token: tokDois, codigo: '7002' });
check('só na pasta negativa: status continua Em análise', r.data.status && r.data.status.rotulo === 'Em análise', JSON.stringify(r.data.status));
check('a palavra proibida NÃO aparece em nada da resposta', !/reprovad/i.test(JSON.stringify(r.data)), JSON.stringify(r.data).slice(0, 300));

// --- prioridade de status: banco > espera; entrevista > banco; contratado > tudo
await painel('toggleFolder', { token: tokDanilo, codigo: '7002', folder: 'banco' });
r = await area('consultar', { token: tokDois, codigo: '7002' });
check('Banco de Oportunidades vira o status (rótulo novo, sem confundir com o VIP pago)', r.data.status && r.data.status.chave === 'banco' && r.data.status.rotulo === 'No Banco de Oportunidades', JSON.stringify(r.data.status));

await painel('toggleFolder', { token: tokSueli, codigo: '7001', folder: 'entrevistados' });
r = await area('consultar', { token: tokUm, codigo: '7001' });
check('entrevistados vira Em espera (7001)', r.data.status && r.data.status.chave === 'espera', JSON.stringify(r.data.status));
await painel('toggleFolder', { token: tokDanilo, codigo: '7001', folder: 'banco' });
r = await area('consultar', { token: tokUm, codigo: '7001' });
check('Banco de Oportunidades ganha de Em espera (7001)', r.data.status && r.data.status.chave === 'banco', JSON.stringify(r.data.status));
check('participações do 7001: 1 registro, 830 pontos, área Vendas', (r.data.participacoes || []).length === 1 && String(r.data.participacoes[0].pontuacao) === '830' && r.data.participacoes[0].area === 'Vendas', JSON.stringify(r.data.participacoes));

await painel('toggleFolder', { token: tokSueli, codigo: '7002', folder: 'entrevista' });
r = await area('consultar', { token: tokDois, codigo: '7002' });
check('chamado para entrevista ganha do Banco de Oportunidades', r.data.status && r.data.status.chave === 'entrevista', JSON.stringify(r.data.status));
check('convite registrado: mensagem.recebida = true', r.data.mensagem && r.data.mensagem.recebida === true, JSON.stringify(r.data.mensagem));

await painel('registerHiring', { token: tokSueli, codigo: '7002', regime: 'PJ', unidade: 'Pinheiros', equipe: 'Cobrança', setor: 'Negociador' });
r = await area('consultar', { token: tokDois, codigo: '7002' });
check('contratação registrada ganha de tudo: status Contratado', r.data.status && r.data.status.chave === 'contratado', JSON.stringify(r.data.status));

// --- opt-in de avisos: guarda a preferência, não envia nada
r = await area('salvarAvisos', { token: tokDois, codigo: '7001', avisos: true });
check('avisos em código de outro celular é recusado', r.status === 404, `status=${r.status}`);
r = await area('salvarAvisos', { token: tokUm, codigo: '7001', avisos: true });
check('avisos: preferência salva e envio segue DESLIGADO', r.status === 200 && r.data.avisosCelular === true && r.data.envioAtivo === false, JSON.stringify(r.data));
r = await area('consultar', { token: tokUm, codigo: '7001' });
check('consulta seguinte mostra a preferência guardada', r.data.avisosCelular === true, JSON.stringify(r.data.avisosCelular));

// --- excluir meus dados: apaga participações e rastros do painel
r = await area('excluirMeusDados', { token: tokDois, codigo: '7002' });
check('excluir sem confirmar é recusado', r.status === 400, `status=${r.status}`);
r = await area('excluirMeusDados', { token: tokDois, codigo: '7002', confirmar: true });
check('exclusão confirmada apaga (consultas e participações no resumo)', r.status === 200 && r.data.excluido === true && r.data.resumo.consultas >= 2 && r.data.resumo.participacoes >= 1, JSON.stringify(r.data));
const tokDois2 = await confirmar(CEL_DOIS);
r = await area('consultar', { token: tokDois2, codigo: '7002' });
check('depois de excluir, nova consulta volta o erro neutro', r.status === 404 && r.data.error === participante.ERRO_NEUTRO, JSON.stringify(r.data));
r = await area('recuperarCodigo', { token: tokDois2 });
check('depois de excluir, o celular não recupera mais código', r.status === 404, `status=${r.status}`);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '7002' });
check('painel não encontra mais o participante excluído', r.status === 404, `status=${r.status}`);
r = await painel('listMyFolders', { token: tokDanilo });
check('pastas do Danilo ficaram sem o código excluído', Object.values(r.data.folders).every((lista) => !lista.some((p) => p.codigo === '7002')), JSON.stringify(r.data.folders).slice(0, 200));
r = await area('consultar', { token: tokUm, codigo: '7001' });
check('o outro participante (7001) segue intacto', r.status === 200 && r.data.primeiroNome === 'Participante', JSON.stringify(r.data).slice(0, 150));

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
server.close();
process.exit(fail ? 1 : 0);
