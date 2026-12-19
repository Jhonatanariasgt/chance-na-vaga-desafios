# Painel do Recrutador — o único passo que falta é na Vercel (projeto chance-na-vaga-desafios)

Oi, Jonathan! O código do painel está pronto e testado (página em `painel/`, função em
`api/panel.js`). Ele guarda o estado (pastas, consultas, contratações, logins) num
**KV Store** da própria Vercel. Só falta você ligar isso no projeto — é uma vez só,
uns 5 minutos, e não precisa digitar nenhuma senha de usuário:

## Passo 1 — Criar o KV Store (2 cliques)
1. Abra o projeto **chance-na-vaga-desafios** na Vercel → aba **Storage**.
2. **Create Database** → escolha **KV** (Upstash) → **Continue/Create** e **conecte ao
   projeto** chance-na-vaga-desafios (ambiente Production).
   → Isso cria sozinho as variáveis `KV_REST_API_URL` e `KV_REST_API_TOKEN`.

## Passo 2 — Uma variável de ambiente (1 minuto)
1. **Settings → Environment Variables → Add**.
2. Nome: `PANEL_API_KEY`
   Valor: **(o Augusto te passa o valor na mensagem — é uma chave longa gerada pela Muse)**
   Ambiente: **Production**.
   → Essa chave só serve para a Muse semear os usuários e sincronizar a base de
   participantes com a função. Ela não é senha de ninguém e não fica no GitHub.

## Passo 3 — Redeploy
- Deployments → no último deploy, **Redeploy** (ou só esperar o próximo push, que a
  Muse faz em seguida subindo `painel/` e `api/`).

Pronto. Depois disso a Muse ativa (seed + sincronização), testa de ponta a ponta e o
painel fica no ar em **https://desafios.chancenavaga.com.br/painel/**.

## Rodada de correções da sua revisão (19 dez 2026)

Os 7 pontos que você levantou foram corrigidos **nesta mesma branch/PR**, para a sua
segunda revisão (detalhe item a item na descrição do PR e em `ARQUITETURA.md`):

1. Login agora é **usuário + senha forte**, com **bloqueio de 15 min após 5
   tentativas erradas**. As senhas antigas de 6 dígitos foram substituídas — o
   Augusto passa os usuários/senhas novos direto aos recrutadores; **nada disso
   está no repositório** (no KV, só hash PBKDF2).
2. A Área do Participante agora **confirma a posse do celular** (código de 6
   dígitos enviado ao número, hash no KV, 10 min, 3 tentativas, sessão de
   30 min) antes de mostrar, recuperar código ou excluir qualquer coisa.
   O envio sai por um provedor configurável — **variável nova, opcional**:
   `CONFIRM_WEBHOOK_URL` (e `CONFIRM_WEBHOOK_TOKEN`, se o provedor pedir),
   apontando para o serviço de SMS/WhatsApp que for escolhido. **Sem essa
   variável, a área fica fechada por segurança** (a tela explica que a
   confirmação está sendo ativada). O painel não depende dela.
3. XSS: tudo que vem do Forms é renderizado como texto, com teste de injeção
   em `test/teste-xss.mjs`.
4. Exclusão virou **definitiva**: lápides (tombstones) que a sincronização
   respeita para sempre; o histórico do recrutador não guarda mais nome.
5. Código de participação **não sequencial e único garantido**: novo endpoint
   `api/codigo.js` (SET NX no KV; código de excluído nunca é reutilizado).
   A página `desafios/profissoes.html` corrigida entrou nesta branch: ela usa o
   endpoint, cai para o contador antigo e **nunca mais sorteia código** no
   navegador.
6. Concorrência: estado em chaves por registro + trava curta por código;
   exclusão sempre vence (teste em `test/teste-concorrencia.mjs`).
7. **Testes no PR**: a pasta `test/` está na branch com todas as baterias —
   **149 verificações, 0 falhas** — agora autossuficientes, com dados fictícios
   (é só `node test/teste-*.mjs`; o de XSS usa o jsdom, se estiver disponível).
8. **2ª revisão (19 dez, a última correção)**: o código do participante
   passou a ser **só números** — o servidor recusa com 400 qualquer código
   com letra/espaço/HTML em todas as ações do painel e da área, a
   sincronização ignora registro com código falso, e o front-end nunca
   transforma código falso em botão ("Ver cartão completo"). E a
   **contratação ganhou a mesma trava da reserva**: outro recrutador não
   sobrescreve (409 nomeando quem registrou) nem desfaz (403) — só quem
   registrou, ou você/Augusto como admin, pode alterar. Bateria nova:
   `test/teste-codigo-numerico.mjs` (33 verificações). Na mesma leva, a
   pasta de guarda do painel foi renomeada de "Banco de Talentos" para
   **"Banco de Oportunidades"** (pedido do Augusto, para não confundir com
   o Banco de Talentos VIP, produto pago do site principal — esse mantém o
   nome dele; a chave interna da pasta não mudou).

Do seu lado, continua valendo: **merge deste PR + os passos 1–3 acima**. A
atualização da **Política de Privacidade** fica com você, como combinado — não
mexemos nela.

Observações:
- Nada de segredo vai para o repositório: senhas dos recrutadores ficam só como hash
  PBKDF2 dentro do KV; a página pública não contém senha nenhuma.
- O `vercel.json` atual não precisa mudar (o redirect é só da raiz `/`).
- Plano gratuito do KV dá e sobra para o volume do painel (5 recrutadores).
