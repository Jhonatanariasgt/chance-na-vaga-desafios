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
  às 18 do Space: login com usuário + senha (conferida no servidor, PBKDF2),
  identificação obrigatória com CNPJ validado no servidor, consulta com cruzamento,
  6 pastas, observação privada por usuário, reserva, convite (pasta entrevista),
  contratação CLT/PJ com trava (só quem registrou, ou o admin, altera/desfaz —
  sobrescrever a de outro é recusado com 409), diálogo por usuário, admin
  bloqueia/desbloqueia. Código de participante aceito é SÓ NUMÉRICO em toda
  ação (400 para qualquer outra coisa) e na sincronização.
- Endpoints `seedUsers`, `syncParticipants` e `listTombstones` protegidos pelo
  cabeçalho `x-panel-key` (valor = `PANEL_API_KEY`). A Muse roda o seed uma vez e a
  sincronização da base (Forms + planilha-mestre) sempre que houver novidade —
  participante novo entra no painel pela sincronização, não em tempo real (limite
  assumido e declarado).
- Sessões: token aleatório no KV com validade de 12h. Senhas nunca no código, nunca
  na página, nunca no repo (varredura do pacote: 0 ocorrências).

## Revisão de segurança (19 dez 2026 — pós-revisão do Jonathan)

Os 7 pontos da revisão foram corrigidos NESTA branch, para a segunda revisão:

1. **Login do painel** — não é mais só a senha de 6 dígitos: agora é **usuário +
   senha forte** (senhas novas geradas por pessoa, guardadas fora do repo; no KV,
   só o hash PBKDF2) e **bloqueio temporário após 5 tentativas erradas** (trava de
   15 min por usuário+IP, contadores no KV; erro de login genérico, sem revelar se
   falhou o usuário ou a senha). O seed passou a ATUALIZAR o hash em re-seed
   (preservando identificação e bloqueio), para a troca de senhas valer na ativação.
2. **Área do Participante** — digitar o celular **não mostra mais nada**. Antes de
   consultar, recuperar o código ou excluir, a pessoa **confirma a posse do número**:
   `solicitarConfirmacao` gera um código de 6 dígitos (só o HASH fica no KV,
   validade de 10 min, máx. 3 tentativas, 1 pedido/min por celular) e
   `confirmarCodigo` abre uma **sessão curta de 30 min** amarrada ao celular.
   A recuperação de código passa pela MESMA confirmação. O envio do código sai
   por um **provedor configurável**: webhook em `CONFIRM_WEBHOOK_URL` (com
   `CONFIRM_WEBHOOK_TOKEN` opcional) que recebe `{celular, codigo}` e dispara o
   SMS/WhatsApp. **Sem provedor configurado, o fluxo falha FECHADO** (HTTP 503 com
   a explicação na tela) — o caminho antigo foi removido, não escondido.
3. **XSS** — tudo que vem do Google Forms é tratado como **texto**: as duas páginas
   já escapavam sistematicamente (`esc()` em toda interpolação de dado do
   formulário) e agora há um teste dedicado (`test/teste-xss.mjs`, jsdom) que
   injeta payloads de `<script>`/`<img onerror>` em nome, vaga, área e detalhe e
   confere que nada executa e o conteúdo aparece como texto.
4. **Exclusão definitiva** — `excluirMeusDados` grava **lápides (tombstones)**
   `panel:tomb:<codigo>` e `panel:tombcel:<celular>` ANTES de apagar; a
   sincronização consulta as lápides e **pula** o registro (`skippedExcluidos`),
   e as leituras do painel também filtram. O **histórico (diálogo) do recrutador
   não guarda mais o nome** do participante (só o código), e a exclusão limpa
   qualquer menção ao código no histórico, nas pastas e nas notas de todos.
5. **Código único, não sequencial** — nova função `api/codigo.js`: sorteia de uma
   faixa ampla (padrão 100000–99999999, configurável) e garante a unicidade com
   **SET NX** em `panel:code:<codigo>` (a sincronização registra todo código que
   importa; o registro NUNCA é apagado, nem na exclusão — código de excluído não
   é reutilizado). Limite de 30 emissões/hora por IP. A página
   `desafios/profissoes.html` (incluída nesta branch para revisão) foi corrigida:
   tenta o endpoint, cai para o contador antigo e, **se tudo falhar, pede para
   tentar de novo — o sorteio local 5000–5999 foi REMOVIDO**. A mesma remoção foi
   aplicada no build banco2 em prévia (fora desta branch, na pasta de prévias).
6. **Concorrência** — o estado saiu dos blobs únicos (`panel:participants`,
   `panel:cross`, `panel:users`, `panel:prefs`) para **chaves por registro**
   (`panel:participant:<codigo>`, `panel:cross:<codigo>`, `panel:user:<id>`,
   `panel:pref:<codigo>`) com índices em SET (`panel:participants:index`,
   `panel:users:index`). Mutações no mesmo código passam por uma **trava curta**
   (SET NX com expiração); a exclusão sempre vence porque a lápide é checada na
   escrita (sync) e na leitura. Teste dedicado: `test/teste-concorrencia.mjs`.
7. **Testes no PR** — a pasta `test/` entrou nesta branch com TODAS as baterias
   (ver seção Testes). As baterias foram refeitas autossuficientes: usuários,
   senhas e participantes **fictícios** (as antigas liam a senha real e dados
   reais de fora do repo — não pertencem a um repositório público).

O que NÃO mudou: o passo da Vercel continua sendo do Jonathan (merge + criar o
KV + cadastrar `PANEL_API_KEY`), e a **Política de Privacidade** é atualizada por
ele (combinado na revisão). Novo item opcional do lado dele, quando quiser ligar
a confirmação por SMS/WhatsApp: cadastrar `CONFIRM_WEBHOOK_URL` (e, se o
provedor pedir, `CONFIRM_WEBHOOK_TOKEN`) apontando para o serviço de envio —
sem isso, a Área do Participante fica fechada por segurança (o painel não
depende dela).

## Etapa 3 — Área do Participante (construída em 18 dez 2026, mesmo pacote)
- `api/participante.js` — função irmã, lê o MESMO KV do painel. Ações:
  `solicitarConfirmacao` e `confirmarCodigo` (confirmação de posse do celular,
  ver item 2 da revisão de segurança), `consultar` (só com a sessão da
  confirmação; código + celular da sessão batendo no mesmo registro; erro único
  e neutro), `recuperarCodigo` (só com a sessão da confirmação), `salvarAvisos`
  (só guarda a preferência `avisos_celular`; o envio de AVISOS está DESLIGADO —
  a função não envia aviso nenhum; o único envio possível é o código de
  confirmação, pelo provedor configurado) e `excluirMeusDados` (só com a sessão
  da confirmação; exclusão DEFINITIVA com lápides — ver item 4 da revisão).
- Status suave calculado das pastas de todos os recrutadores + contratação,
  prioridade Contratado > Entrevista > Banco de Oportunidades > Em espera > Em análise.
  A pasta negativa interna é ignorada de propósito: a palavra nunca aparece em
  nenhuma resposta da área. Visualizações mostram 1º nome do recrutador + nome
  fantasia + data/hora (adendo 6.1 da spec). SOMENTE LEITURA: nenhum canal de
  mensagem do candidato para a empresa (adendo 7.1).
- `participante/index.html` — página própria no mesmo visual do painel (clara,
  botões grandes): fluxo em 3 passos (celular → código de confirmação → código
  de participação), recuperação de código após a confirmação, andamento
  completo, opt-in de avisos com o texto honesto da spec e "Excluir meus dados"
  pequenininho com confirmação em duas etapas.
- `participante/bloco-desafio.html` — a linha discreta de entrada para a página
  do desafio (ao lado do campo do celular): "Já participou e tem seu código?
  👉 Acompanhe seu andamento", apontando para `/participante/`.
- Para o histórico de participações (spec 2.5), o `syncParticipants` do
  `panel.js` mantém a chave `panel:participations:<codigo>`
  (lista por código, sem duplicar em re-sincronizações).
- Para entrar no ar falta o MESMO passo externo do painel (KV + `PANEL_API_KEY`
  na Vercel, ver README-JONATHAN.md). Nada foi mergeado: tudo segue nesta branch.

## Testes (local, 19 dez 2026 — baterias completas nesta branch, pasta `test/`)
Todas sobem as funções de verdade (HTTP + KV em memória) com dados FICTÍCIOS:
- `test/teste-local.mjs` — painel: **43 PASS, 0 FAIL** (login usuário+senha,
  CNPJ, cruzamento, pastas por usuário, contratação, admin, trava da reserva).
- `test/teste-participante-local.mjs` — área: **36 PASS, 0 FAIL** (fluxo real de
  confirmação com provedor falso capturando o código; sem confirmação nada abre;
  erro neutro idêntico; prioridade completa de status; palavra proibida ausente;
  avisos sem envio; exclusão apagando tudo sem tocar no outro participante).
- `test/teste-seguranca.mjs` — **13 PASS, 0 FAIL** (login sem usuário recusado,
  erro genérico, trava após tentativas — nem a senha certa entra —, trava por
  usuário, destrava após o prazo; área sem provedor falha FECHADO).
- `test/teste-tombstone-codigo.mjs` — **11 PASS, 0 FAIL** (histórico sem nome;
  sync não ressuscita excluído; lápide listável; endpoint de código emite sem
  repetir, nunca devolve o código do excluído e recusa ao esgotar a faixa).
- `test/teste-concorrencia.mjs` — **6 PASS, 0 FAIL** (syncs simultâneas sem
  perda; reserva simultânea = um 200 e um 409; contratação+convite simultâneos
  gravados; exclusão simultânea à sync vence).
- `test/teste-xss.mjs` — **7 PASS, 0 FAIL** (jsdom: payloads de script/img
  vindos "do Forms" aparecem como texto e nunca executam, nas duas páginas).
- `test/teste-codigo-numerico.mjs` — **33 PASS, 0 FAIL** (2ª revisão do
  Jonathan: código do participante SÓ NUMÉRICO — sync ignora código falso,
  400 em toda ação do painel e da área, front-end nunca transforma código
  falso em botão/onclick; a TRAVA DA CONTRATAÇÃO — outro recrutador não
  sobrescreve (409 nomeando quem registrou) nem desfaz (403), o registrador
  e o admin podem alterar; e o rótulo da pasta de guarda conferido como
  "Banco de Oportunidades").
- **Total: 149 PASS, 0 FAIL.**
O que NÃO foi testado (depende do passo do Jonathan): o deploy real na Vercel, a
leitura/escrita no KV de produção e o envio real do código de confirmação por
um provedor de SMS/WhatsApp.
