# Painel do Recrutador no domínio — decisão de arquitetura (18 dez 2026)

## O que foi pedido
Levar o Painel do Recrutador (hoje no Space `painel-do-recrutador-2`, com servidor,
mas **sem link público compartilhável**) para o projeto separado
`Jhonatanariasgt/chance-na-vaga-desafios` (Vercel), com link normal para os
recrutadores e estado persistente entre aparelhos.

## Fatos verificados em 18 dez 2026
- O repo é público e hoje é **só estático**: `README.md`, ícones, `desafios/`, `vercel.json`
  (redirect da raiz + headers). Sem `/api`, sem `package.json`. Deploy automático a cada push.
- A escrita no repo funciona pelo conector `custom.github` (push do Augusto como colaborador).
- **Não temos acesso à conta Vercel do projeto** (é do Jonathan): o conector Vercel da
  Muse está `not_connected`, e mesmo conectado seria a conta de quem logar — o projeto
  não está nela. Sem isso, ninguém aqui cria Storage nem cadastra variável de ambiente.
- A planilha de respostas da base central **não é pública**: o endpoint gviz retorna 401.
  Logo, nem a leitura da base em tempo real dispensa credencial.
- A base central (Google Forms) tinha só 2 respostas em 18 dez (os testes 9999 e 5113):
  os participantes reais anteriores (ex.: 5056, Erica) estão na **planilha-mestre**.
  A sincronização do painel precisa juntar as duas fontes (Forms por cima, por código).

## Opções avaliadas
1. **Vercel KV (Upstash) + funções serverless `/api` no mesmo repo** — ESCOLHIDA.
   Estado (usuários, pastas, cruzamento, contratações, sessões) no KV via REST;
   senhas só como hash PBKDF2 dentro do KV; página estática sem nenhum segredo.
   Falta 1 passo externo: Jonathan criar o KV Store no projeto (as variáveis
   `KV_REST_API_URL/TOKEN` nascem sozinhas) e cadastrar `PANEL_API_KEY` (valor gerado
   pela Muse, guardado fora do repo). ~5 minutos, uma única vez.
2. **Google Sheets como banco via API** — exige credencial de serviço dentro de uma
   variável de ambiente da Vercel. Mesmo bloqueio da opção 1, com mais peças. Rejeitada.
3. **Planilha pública (gviz) + formulário como log de eventos** — leitura pública de
   planilha com nome e celular de candidatos é exposição de dado pessoal; e os hashes
   das senhas de 6 dígitos ficariam públicos/brute-forçáveis (o mesmo achado HIGH que
   barrou a republicação do painel estático). Rejeitada por segurança/privacidade.
4. **Banco gratuito sem conta (buckets públicos de KV)** — a URL do bucket viraria
   segredo dentro de um repo público: banco de candidatos aberto na prática. Rejeitada.
5. **GitHub como banco (API com token na função)** — token dentro de repo público.
   Rejeitada.
6. **Manter o Space com servidor** — funciona, mas não tem link público (limite da
   plataforma, já confirmado). Segue como reserva até a virada.

## Desenho escolhido (opção 1)
- `painel/index.html` — página única, sem segredos, mesma cara e regras do painel atual.
- `api/panel.js` — função serverless única (Node, zero dependências), ações equivalentes
  às 18 do Space: login só com a senha (conferida no servidor, PBKDF2), identificação
  obrigatória com CNPJ validado no servidor, consulta com cruzamento, 6 pastas,
  observação privada por usuário, reserva, convite (pasta entrevista), contratação
  CLT/PJ com desfazer só de quem registrou, diálogo por usuário, admin bloqueia/desbloqueia.
- Endpoints `seedUsers` e `syncParticipants` protegidos pelo cabeçalho `x-panel-key`
  (valor = `PANEL_API_KEY`). A Muse roda o seed uma vez e a sincronização da base
  (Forms + planilha-mestre) sempre que houver novidade — participante novo entra no
  painel pela sincronização, não em tempo real (limite assumido e declarado).
- Sessões: token aleatório no KV com validade de 12h. Senhas nunca no código, nunca
  na página, nunca no repo (varredura do pacote: 0 ocorrências).

## Etapa 3 — Área do Participante (construída em 18 dez 2026, mesmo pacote)
- `api/participante.js` — função irmã, lê o MESMO KV do painel. Ações:
  `consultar` (código + celular batendo no mesmo registro; erro único e neutro),
  `recuperarCodigo` (pelo celular cadastrado), `salvarAvisos` (só guarda a
  preferência `avisos_celular`; o envio está DESLIGADO — a função não envia nada)
  e `excluirMeusDados` (exige confirmação; apaga participações, histórico,
  preferências e todos os rastros do código no cruzamento e nas pastas/notas
  de todos os recrutadores).
- Status suave calculado das pastas de todos os recrutadores + contratação,
  prioridade Contratado > Entrevista > Banco de talentos > Em espera > Em análise.
  A pasta negativa interna é ignorada de propósito: a palavra nunca aparece em
  nenhuma resposta da área. Visualizações mostram 1º nome do recrutador + nome
  fantasia + data/hora (adendo 6.1 da spec). SOMENTE LEITURA: nenhum canal de
  mensagem do candidato para a empresa (adendo 7.1).
- `participante/index.html` — página própria no mesmo visual do painel (clara,
  botões grandes): consulta, recuperação de código, andamento completo, opt-in
  de avisos com o texto honesto da spec e "Excluir meus dados" pequenininho com
  confirmação em duas etapas.
- `participante/bloco-desafio.html` — a linha discreta de entrada para a página
  do desafio (ao lado do campo do celular): "Já participou e tem seu código?
  👉 Acompanhe seu andamento", apontando para `/participante/`.
- Para o histórico de participações (spec 2.5), o `syncParticipants` do
  `panel.js` passou a manter também a chave `panel:participations`
  (lista por código, sem duplicar em re-sincronizações).
- **Testes:** `test/teste-participante-local.mjs` roda painel + área no mesmo
  servidor/KV em memória com os dados reais 5113 e 5056: **31 PASS, 0 FAIL**
  (acesso certo/errado com erro neutro idêntico, prioridade completa de status,
  palavra proibida ausente, visualizado-por completo, avisos sem envio,
  exclusão apagando tudo sem tocar no outro participante). A bateria do painel
  foi re-executada após as mudanças no `panel.js`: **30 PASS, 0 FAIL**.
- Para entrar no ar falta o MESMO passo externo do painel (KV + `PANEL_API_KEY`
  na Vercel, ver README-JONATHAN.md) e a subida de `api/participante.js` +
  `participante/` junto com o restante do pacote. Nada foi subido ao repo.

## Testes (local, 18 dez 2026)
`test/teste-local.mjs` sobe a função de verdade (HTTP + KV em memória) e roda 30
verificações com os dados reais 5113 (Forms) e 5056 (planilha-mestre): **30 PASS, 0 FAIL**
— inclui senha errada recusada, CNPJ inválido recusado, cruzamento entre sessões
diferentes, observação privada invisível para outro recrutador, contratação com
campo faltando recusada e desfazer só de quem registrou, bloqueio/desbloqueio pelo admin.
O que NÃO foi testado (depende do passo do Jonathan): o deploy real na Vercel e a
leitura/escrita no KV de produção.
