# Desafios do Chance na Vaga

Site estático das páginas de desafios, publicado em **https://desafios.chancenavaga.com.br**.

Este projeto é separado do app principal do Chance na Vaga: não tem banco de dados, variáveis de ambiente, chaves ou APIs. Quem mexe aqui não tem acesso ao app.

## Páginas

| Arquivo | Endereço |
|---|---|
| `desafios/profissoes.html` | https://desafios.chancenavaga.com.br/desafios/profissoes.html |
| `desafios/olho-vivo.html` | https://desafios.chancenavaga.com.br/desafios/olho-vivo.html |
| `desafios/mente-magica.html` | https://desafios.chancenavaga.com.br/desafios/mente-magica.html |

Os links antigos (`www.chancenavaga.com.br/desafios/...`) continuam funcionando: o site principal redireciona para cá, mantendo o `?origem=` do link.

## Como trocar uma página

1. Substitua o arquivo dentro da pasta `desafios/`, mantendo o mesmo nome.
2. Faça o commit na branch `main`. A Vercel publica sozinha em cerca de 1 minuto.

## Regras

- Não colocar chaves, senhas, tokens ou variáveis de ambiente neste repositório.
- O formulário do Desafio das Profissões envia nome e celular por e-mail (FormSubmit). Qualquer novo dado pedido ao visitante precisa ser combinado antes, porque o formulário aparece com o nome Chance na Vaga.
