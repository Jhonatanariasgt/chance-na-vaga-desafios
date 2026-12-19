// Teste LOCAL da 2ª revisão do Jonathan (19 dez 2026):
// 1) CÓDIGO SÓ NUMÉRICO: o código do participante nasce no Google Forms
//    (público) e o servidor aceitava qualquer texto — um código falso com
//    HTML/script ainda conseguia rodar script no botão "Ver cartão completo"
//    na sessão do recrutador. Agora: código não numérico é recusado com 400
//    em TODA ação do painel e da área, ignorado na sincronização e nunca
//    renderizado como botão no front-end.
// 2) TRAVA DA CONTRATAÇÃO: contratação registrada por um recrutador NÃO
//    pode ser sobrescrita nem desfeita por outro — só quem registrou, ou o
//    admin (Augusto), pode alterar (409 nomeando quem registrou).
// Dados fictícios. Rode: node test/teste-codigo-numerico.mjs
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

process.env.PANEL_LOCAL_KV = '1';
process.env.PANEL_API_KEY = 'chave-de-teste-local';

const require = createRequire(import.meta.url);
const panel = require('../api/panel.js');
const participante = require('../api/participante.js');

const USERS = [
  { id: 'danilo', label: 'Danilo', role: 'recruiter', senha: 'Teste!Danilo#2026' },
  { id: 'sueli', label: 'Sueli', role: 'recruiter', senha: 'Teste!Sueli#2026' },
  { id: 'augusto', label: 'Augusto (admin)', role: 'admin', senha: 'Teste!Augusto#2026' },
];
const VALIDO = { codigo: '9001', nome: 'Participante Código Teste', celular: '11911119001', desafio: 'Desafio das Profissões', area: 'Vendas', origem: 'whatsapp', data_hora: '19/12/2026 09:00:00', salvou_pontuacao: 'sim', questoes_respondidas: '5', total_questoes: '5', acertos: '4', pontuacao: '700', vaga: 'Vendedor', nivel: '', detalhe: 'detalhe de teste' };
// Códigos falsos/maliciosos como viriam digitados no Google Forms público:
const COD_ONCLICK = "9002');window.__xssCod=1;//"; // mira o onclick do "Ver cartão completo"
const COD_SCRIPT = '<script>window.__xssCod=1</' + 'script>';
const COD_ESPACO = '90 01';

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

// ---------- preparação ----------
await painel('seedUsers', { users: USERS.map((u) => ({ id: u.id, label: u.label, role: u.role, pwHash: panel.hashPassword(u.senha) })) }, process.env.PANEL_API_KEY);
async function entrar(u, nome, fantasia, cnpj) {
  const r = await painel('login', { username: u.id, password: u.senha });
  await painel('saveIdentification', { token: r.data.token, nome, cargo: 'Recrutador(a)', nomeFantasia: fantasia, cnpj, centroCusto: 'Matriz' });
  return r.data.token;
}
const tokDanilo = await entrar(USERS[0], 'Danilo Teste', 'Empresa Teste', cnpjTeste('112223330001'));
const tokSueli = await entrar(USERS[1], 'Sueli Teste', 'Outra Empresa', cnpjTeste('445556660001'));
const tokAdmin = await entrar(USERS[2], 'Luis Augusto', 'Chance na Vaga', cnpjTeste('112223330001'));

// ---------- 1) sincronização: código falso NÃO entra na base ----------
let r = await painel('syncParticipants', { records: [{ ...VALIDO, codigo: COD_ONCLICK, celular: '11911119002' }] }, process.env.PANEL_API_KEY);
check('SYNC: código com script (onclick) é ignorado e contado como inválido',
  r.status === 200 && r.data.upserted === 0 && r.data.rejeitadosCodigoInvalido === 1, JSON.stringify(r.data));
r = await painel('syncParticipants', { records: [VALIDO, { ...VALIDO, codigo: COD_SCRIPT, celular: '11911119003' }] }, process.env.PANEL_API_KEY);
check('SYNC mista: o válido entra, o <script> fica de fora',
  r.status === 200 && r.data.upserted === 1 && r.data.rejeitadosCodigoInvalido === 1, JSON.stringify(r.data));
r = await painel('listParticipants', { token: tokDanilo });
check('a lista do painel NÃO contém nenhum código falso',
  ![...(r.data.completos || []), ...(r.data.outros || [])].some((p) => !/^\d+$/.test(String(p.codigo))), JSON.stringify(r.data).slice(0, 200));

// ---------- 2) painel: TODA ação com código falso recebe 400 ----------
r = await painel('lookupParticipant', { token: tokDanilo, codigo: COD_ONCLICK });
check('lookup com código-onclick falso: 400 com o erro claro', r.status === 400 && r.data.error === panel.ERRO_CODIGO, `status=${r.status} ${JSON.stringify(r.data)}`);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: COD_SCRIPT });
check('lookup com código <script>: 400', r.status === 400 && r.data.error === panel.ERRO_CODIGO, `status=${r.status}`);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: COD_ESPACO });
check('lookup com código com espaço no meio: 400', r.status === 400, `status=${r.status}`);
r = await painel('toggleFolder', { token: tokDanilo, codigo: COD_ONCLICK, folder: 'banco' });
check('pasta com código falso: 400', r.status === 400, `status=${r.status}`);
r = await painel('saveNote', { token: tokDanilo, codigo: COD_ONCLICK, texto: 'x' });
check('observação com código falso: 400', r.status === 400, `status=${r.status}`);
r = await painel('setReservation', { token: tokDanilo, codigo: COD_ONCLICK, on: true });
check('reserva com código falso: 400', r.status === 400, `status=${r.status}`);
r = await painel('registerHiring', { token: tokDanilo, codigo: COD_ONCLICK, regime: 'CLT', unidade: 'Matriz', equipe: 'Vendas', setor: 'Vendedor' });
check('contratação com código falso: 400', r.status === 400, `status=${r.status}`);
r = await painel('removeHiring', { token: tokDanilo, codigo: COD_ONCLICK });
check('desfazer contratação com código falso: 400', r.status === 400, `status=${r.status}`);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '9001' });
check('código numérico válido continua consultando normal (200)', r.status === 200 && r.data.participant.codigo === '9001', `status=${r.status}`);

// ---------- 3) área do participante: código falso recebe 400, nada vaza ----------
r = await area('solicitarConfirmacao', { celular: VALIDO.celular });
const codConf = enviados.get(VALIDO.celular);
r = await area('confirmarCodigo', { celular: VALIDO.celular, codigo: codConf });
const tokPart = r.data.token;
check('área: sessão do participante 9001 aberta para os testes', Boolean(tokPart), JSON.stringify(r.data));
r = await area('consultar', { token: tokPart, codigo: COD_ONCLICK });
check('área consultar com código falso: 400 e NENHUM dado vaza',
  r.status === 400 && r.data.error === participante.ERRO_CODIGO && !r.data.primeiroNome && !r.data.status, `status=${r.status} ${JSON.stringify(r.data)}`);
r = await area('salvarAvisos', { token: tokPart, codigo: COD_SCRIPT, avisos: true });
check('área avisos com código falso: 400', r.status === 400, `status=${r.status}`);
r = await area('excluirMeusDados', { token: tokPart, codigo: COD_ONCLICK, confirmar: true });
check('área excluir com código falso: 400 (não exclui nada)', r.status === 400, `status=${r.status}`);
r = await painel('lookupParticipant', { token: tokDanilo, codigo: '9001' });
check('depois das tentativas com código falso, o 9001 segue intacto na base', r.status === 200, `status=${r.status}`);
r = await area('consultar', { token: tokPart, codigo: '9001' });
check('área consultar com o código certo segue funcionando', r.status === 200 && r.data.primeiroNome === 'Participante', `status=${r.status}`);

// ---------- 4) TRAVA DA CONTRATAÇÃO ----------
r = await painel('registerHiring', { token: tokDanilo, codigo: '9001', regime: 'CLT', unidade: 'Matriz', equipe: 'Vendas', setor: 'Vendedor' });
check('TRAVA-CT: Danilo (A) registra a contratação do 9001', r.status === 200 && r.data.hiring.regime === 'CLT', `status=${r.status} ${JSON.stringify(r.data)}`);
r = await painel('registerHiring', { token: tokSueli, codigo: '9001', regime: 'PJ', unidade: 'Filial', equipe: 'Cobrança', setor: 'Negociador' });
check('TRAVA-CT: Sueli (B) NÃO sobrescreve a contratação de A (409)', r.status === 409, `status=${r.status}`);
check('TRAVA-CT: a recusa nomeia quem registrou (Danilo · Empresa Teste)',
  (r.data.error || '').includes('Danilo') && (r.data.error || '').includes('Empresa Teste'), r.data.error || '');
r = await painel('lookupParticipant', { token: tokSueli, codigo: '9001' });
check('TRAVA-CT: a contratação continua sendo a do Danilo (CLT/Matriz)',
  Boolean(r.data.cross.hiring) && r.data.cross.hiring.regime === 'CLT' && r.data.cross.hiring.unidade === 'Matriz' && r.data.cross.hiring.userId === 'danilo',
  JSON.stringify(r.data.cross.hiring));
r = await painel('removeHiring', { token: tokSueli, codigo: '9001' });
check('TRAVA-CT: Sueli NÃO desfaz a contratação de A (403)', r.status === 403, `status=${r.status}`);
r = await painel('registerHiring', { token: tokDanilo, codigo: '9001', regime: 'PJ', unidade: 'Pinheiros', equipe: 'Vendas', setor: 'Vendedor Sênior' });
check('TRAVA-CT: quem registrou ALTERA a própria contratação', r.status === 200 && r.data.hiring.regime === 'PJ' && r.data.hiring.unidade === 'Pinheiros', `status=${r.status} ${JSON.stringify(r.data)}`);
r = await painel('removeHiring', { token: tokAdmin, codigo: '9001' });
check('TRAVA-CT: o admin (Augusto) desfaz a contratação de outro', r.status === 200, `status=${r.status}`);
r = await painel('registerHiring', { token: tokDanilo, codigo: '9001', regime: 'CLT', unidade: 'Matriz', equipe: 'Vendas', setor: 'Vendedor' });
check('TRAVA-CT: livre de novo, Danilo registra outra vez', r.status === 200, `status=${r.status}`);
r = await painel('registerHiring', { token: tokAdmin, codigo: '9001', regime: 'PJ', unidade: 'Matriz', equipe: 'Gestão', setor: 'Coordenador' });
check('TRAVA-CT: o admin (Augusto) também pode ALTERAR a contratação', r.status === 200 && r.data.hiring.userId === 'augusto', `status=${r.status} ${JSON.stringify(r.data)}`);

// ---------- 4B) renomeação: a pasta de guarda é "Banco de Oportunidades" ----------
// (Pedido do Augusto: nada de "Banco de Talentos" nas pastinhas — esse nome
// é do produto PAGO "Banco de Talentos VIP" do site principal.)
r = await painel('listMyFolders', { token: tokDanilo });
check('a pasta de guarda se chama "Banco de Oportunidades" (não "Banco de Talentos")',
  r.data.labels && r.data.labels.banco === 'Banco de Oportunidades', JSON.stringify(r.data.labels));

// ---------- 5) front-end: código falso nunca vira botão/onclick ----------
{
  let JSDOM;
  try { ({ JSDOM } = require('jsdom')); }
  catch { ({ JSDOM } = require('/home/hatch/workspace/tools/harness/node_modules/jsdom')); }
  const html = readFileSync(new URL('../painel/index.html', import.meta.url), 'utf-8');
  const chamadas = [];
  const dom = new JSDOM(html, {
    url: 'https://desafios.chancenavaga.com.br/painel/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = async (url, opts) => {
        const body = JSON.parse(opts.body || '{}');
        chamadas.push(body.action);
        let data = { ok: true };
        if (body.action === 'listParticipants') {
          data = { ok: true, completos: [
            { codigo: COD_ONCLICK, nome: 'Registro Falso', celular: '11911119002', area: 'Vendas', vaga: 'Vendedor', pontuacao: '1', data_hora: '', completo: true },
            { codigo: '9001', nome: 'Participante Código Teste', celular: '11911119001', area: 'Vendas', vaga: 'Vendedor', pontuacao: '700', data_hora: '', completo: true },
          ], outros: [] };
        }
        return { ok: true, status: 200, json: async () => data };
      };
    },
  });
  const { window } = dom;
  const { document } = window;
  await window.carregarLista();
  const lista = document.getElementById('lista');
  const onclicks = [...lista.querySelectorAll('[onclick]')].map((el) => el.getAttribute('onclick'));
  check('FRONT: todo onclick da lista é consultarCodigo(\'<só dígitos>\')',
    onclicks.length === 1 && onclicks.every((o) => /^consultarCodigo\('\d+'\)$/.test(o)), JSON.stringify(onclicks));
  check('FRONT: o registro de código falso NÃO ganha botão "Ver cartão completo"',
    [...lista.querySelectorAll('.participante')].filter((c) => c.textContent.includes('Registro Falso'))
      .every((c) => !c.querySelector('button')), lista.innerHTML.slice(0, 300));
  check('FRONT: nenhum payload executou na lista', window.__xssCod === undefined);
  document.getElementById('codigo').value = COD_ONCLICK;
  chamadas.length = 0;
  await window.consultar();
  check('FRONT: consultar com código falso NÃO chama o servidor e mostra o erro',
    !chamadas.includes('lookupParticipant') && document.getElementById('consulta-erro').textContent.includes('só por números'),
    JSON.stringify(chamadas));
  check('FRONT: nenhum payload executou na consulta', window.__xssCod === undefined);
  window.close();
}

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
server.close();
process.exit(fail ? 1 : 0);
