// Ativação do Painel no domínio — rodar DEPOIS do passo do Jonathan na Vercel
// e DEPOIS de subir painel/ + api/ para o repo. O que faz, nesta ordem:
//   1) seed dos 6 usuários (hashes PBKDF2 gerados na hora; senhas lidas do
//      arquivo oficial, nunca impressas nem salvas em outro lugar);
//   2) sincronização dos participantes: Google Forms (por cima) + planilha-mestre.
//      A função do painel respeita as LÁPIDES de exclusão (tombstones): quem
//      pediu exclusão na Área do Participante NUNCA volta nesta sincronização
//      (a resposta traz skippedExcluidos com a contagem dos pulados).
// Uso: node seed/sincronizar-base.mjs [urlBase]   (padrão: https://desafios.chancenavaga.com.br)
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const handler = require('../api/panel.js');

const URL_BASE = process.argv[2] || 'https://desafios.chancenavaga.com.br';
const FORM_ID = '1I2AsdAeFRGUfPVguOYir9OZWrPW80eyRsAwJM6foO_E';
const GWS = '/opt/hatch/bin/hatch_gws_cli';

const chaveTxt = readFileSync('/home/hatch/workspace/goals/desafio-das-profiss-es-launch/hidden_files/CHAVE-PAINEL-API.txt', 'utf-8');
const API_KEY = chaveTxt.split('\n').map((s) => s.trim()).find((s) => /^[0-9a-f]{64}$/.test(s));
if (!API_KEY) { console.error('PANEL_API_KEY não encontrada no arquivo de chave.'); process.exit(1); }

async function apiPost(action, body) {
  const resp = await fetch(`${URL_BASE}/api/panel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-panel-key': API_KEY },
    body: JSON.stringify({ action, ...body }),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(`${action}: HTTP ${resp.status} ${data.error || ''}`);
  return data;
}

// ---------- 1) seed de usuários ----------
// Formato atual do arquivo (revisão de segurança 19 dez 2026):
//   Rótulo | usuário: <id> | senha: <senha forte>
// (As senhas antigas de 6 dígitos foram substituídas por usuário + senha forte,
// com bloqueio após tentativas erradas no login — ver api/panel.js.)
const senhasTxt = readFileSync('/home/hatch/workspace/your_files/painel-adm-modelo/senhas-acesso.txt', 'utf-8');
const senhas = {};
for (const linha of senhasTxt.split('\n')) {
  const m = linha.trim().match(/^(.+?)\s*\|\s*usuário:\s*(\S+)\s*\|\s*senha:\s*(\S+)$/);
  if (m) senhas[m[1]] = m[3];
}
const DEFS = [
  ['Danilo', 'danilo', 'recruiter'], ['Fernanda', 'fernanda', 'recruiter'],
  ['Sueli', 'sueli', 'recruiter'], ['Aline', 'aline', 'recruiter'],
  ['Gustavo', 'gustavo', 'recruiter'], ['Augusto (admin)', 'augusto', 'admin'],
];
const users = DEFS.map(([rotulo, id, role]) => {
  if (!senhas[rotulo]) throw new Error(`Senha não encontrada para ${rotulo}`);
  return { id, label: rotulo, role, pwHash: handler.hashPassword(senhas[rotulo]) };
});
console.log('seed:', await apiPost('seedUsers', { users }));

// ---------- 2a) participantes do Google Forms ----------
function gws(args) {
  const out = execFileSync(GWS, args, { encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024 });
  return JSON.parse(out);
}
const form = gws(['forms', 'forms', 'get', '--params', JSON.stringify({ formId: FORM_ID })]);
const qidToField = {};
for (const item of form.items || []) {
  const q = item.questionItem && item.questionItem.question;
  if (q && q.questionId) qidToField[q.questionId] = String(item.title || '').trim().toLowerCase();
}
const records = {};
let pageToken = null;
do {
  const params = { formId: FORM_ID, pageSize: 100 };
  if (pageToken) params.pageToken = pageToken;
  const page = gws(['forms', 'forms', 'responses', 'list', '--params', JSON.stringify(params)]);
  for (const resp of page.responses || []) {
    const rec = {};
    for (const [qid, ans] of Object.entries(resp.answers || {})) {
      const field = qidToField[qid];
      if (!field) continue;
      try { rec[field] = ans.textAnswers.answers[0].value; } catch { /* campo vazio */ }
    }
    if (rec.codigo) records[String(rec.codigo).trim()] = rec;
  }
  pageToken = page.nextPageToken || null;
} while (pageToken);
console.log('forms: registros lidos =', Object.keys(records).length);

// ---------- 2b) planilha-mestre por baixo (Forms manda em caso de conflito) ----------
function parseCsv(text) {
  const rows = []; let row = []; let cur = ''; let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false; }
      else cur += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows;
}
const csv = readFileSync('/home/hatch/workspace/your_files/planilha-participantes/planilha-mestre-participantes.csv', 'utf-8');
const rows = parseCsv(csv).slice(1).filter((r) => r.length >= 11 && /^\d+$/.test((r[0] || '').trim()));
let daPlanilha = 0;
for (const r of rows) {
  const codigo = r[0].trim();
  if (records[codigo]) continue;
  records[codigo] = {
    codigo, nome: r[1], celular: (r[2] || '').replace(/\D/g, ''), area: r[3], origem: r[4],
    data_hora: r[5], salvou_pontuacao: (r[6] || '').toLowerCase().startsWith('s') ? 'sim' : '',
    questoes_respondidas: r[7], total_questoes: r[8], pontuacao: r[9], vaga: r[10],
    desafio: 'Desafio das Profissões', nivel: '', detalhe: '', acertos: '',
  };
  daPlanilha++;
}
console.log(`planilha-mestre: +${daPlanilha} registros (total ${Object.keys(records).length})`);

console.log('sync:', await apiPost('syncParticipants', { records: Object.values(records) }));
console.log('health:', await apiPost('health', {}));
console.log('OK — painel ativado em', `${URL_BASE}/painel/`);
