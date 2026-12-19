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

Observações:
- Nada de segredo vai para o repositório: senhas dos recrutadores ficam só como hash
  PBKDF2 dentro do KV; a página pública não contém senha nenhuma.
- O `vercel.json` atual não precisa mudar (o redirect é só da raiz `/`).
- Plano gratuito do KV dá e sobra para o volume do painel (5 recrutadores).
