// Teste LOCAL de XSS (revisão de segurança de 19 dez 2026): tudo que vem do
// Google Forms é tratado como TEXTO nas páginas. A bateria carrega as páginas
// de verdade (jsdom), injeta um participante cujo nome/vaga/área/detalhe são
// payloads de script e confere que NADA executa e que o conteúdo aparece como
// texto puro.
// Precisa do jsdom (neste ambiente: ~/workspace/tools/harness/node_modules).
// Rode: node test/teste-xss.mjs
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let JSDOM;
try {
  ({ JSDOM } = require('jsdom'));
} catch {
  ({ JSDOM } = require('/home/hatch/workspace/tools/harness/node_modules/jsdom'));
}

let pass = 0, fail = 0;
function check(nome, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS  ${nome}`); }
  else { fail++; console.log(`FAIL  ${nome} ${extra}`); }
}

const PAYLOAD = '<script>window.__xssScript=1</' + 'script><img src="x" onerror="window.__xssImg=1">';
const participanteMalicioso = {
  codigo: '7009', nome: PAYLOAD, celular: '11999990009', area: PAYLOAD, vaga: PAYLOAD,
  pontuacao: '100', data_hora: '18/12/2026 10:00:00', origem: 'whatsapp', completo: true,
  detalhe: PAYLOAD, nivel: PAYLOAD, questoes_respondidas: '5', total_questoes: '5', acertos: '5',
};

// ---------------- painel ----------------
{
  const html = readFileSync(new URL('../painel/index.html', import.meta.url), 'utf-8');
  const dom = new JSDOM(html, {
    url: 'https://desafios.chancenavaga.com.br/painel/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.fetch = async (url, opts) => {
        const body = JSON.parse(opts.body || '{}');
        let data = { ok: true };
        if (body.action === 'listParticipants') data = { ok: true, completos: [participanteMalicioso], outros: [] };
        if (body.action === 'lookupParticipant') {
          data = {
            ok: true, participant: participanteMalicioso, myNote: '', myFolders: [],
            cross: {
              consultedByOthers: [{ nome: PAYLOAD, nomeFantasia: PAYLOAD, ts: '2026-12-18T10:00:00Z' }],
              invites: [], reservation: null, hiring: null, invitedByMe: false,
            },
          };
        }
        return { ok: true, status: 200, json: async () => data };
      };
    },
  });
  const { window } = dom;
  const { document } = window;
  await window.carregarLista();
  const lista = document.getElementById('lista');
  check('PAINEL lista: payload do Forms NÃO vira <script> nem <img>',
    lista.querySelectorAll('script').length === 0 && lista.querySelectorAll('img').length === 0,
    lista.innerHTML.slice(0, 200));
  check('PAINEL lista: payload aparece como TEXTO visível', lista.textContent.includes('<script>'), lista.textContent.slice(0, 120));
  document.getElementById('codigo').value = '7009';
  await window.consultar();
  const resultado = document.getElementById('resultado');
  check('PAINEL consulta: payload NÃO vira <script> nem <img> no cartão completo',
    resultado.querySelectorAll('script').length === 0 && resultado.querySelectorAll('img').length === 0,
    resultado.innerHTML.slice(0, 200));
  check('PAINEL: nenhum payload executou', window.__xssScript === undefined && window.__xssImg === undefined);
  window.close();
}

// ---------------- área do participante ----------------
{
  const html = readFileSync(new URL('../participante/index.html', import.meta.url), 'utf-8');
  const dom = new JSDOM(html, {
    url: 'https://desafios.chancenavaga.com.br/participante/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const { document } = window;
  window.mostrar({
    primeiroNome: 'Teste',
    status: { chave: 'analise', rotulo: 'Em análise' },
    mensagem: { recebida: false, quantidade: 0 },
    visualizacoes: [{ nome: PAYLOAD, nomeFantasia: PAYLOAD, quando: '2026-12-18T10:00:00Z' }],
    participacoes: [{ desafio: 'Desafio das Profissões', area: PAYLOAD, data_hora: '18/12/2026', pontuacao: '100', acertos: '5', vaga: PAYLOAD }],
    avisosCelular: false,
  });
  const resultado = document.getElementById('tela-resultado');
  check('ÁREA: payload NÃO vira <script> nem <img>',
    resultado.querySelectorAll('script').length === 0 && resultado.querySelectorAll('img').length === 0,
    resultado.innerHTML.slice(0, 200));
  check('ÁREA: payload aparece como TEXTO visível', resultado.textContent.includes('<script>'), resultado.textContent.slice(0, 120));
  check('ÁREA: nenhum payload executou', window.__xssScript === undefined && window.__xssImg === undefined);
  window.close();
}

console.log(`\nRESULTADO: ${pass} PASS · ${fail} FAIL`);
process.exit(fail ? 1 : 0);
