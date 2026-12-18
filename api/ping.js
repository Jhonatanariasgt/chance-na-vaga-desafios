// Sonda temporária de ativação do Painel do Recrutador.
// Só informa se as variáveis do KV e a chave do painel JÁ EXISTEM no ambiente
// (verdadeiro/falso). Não devolve nenhum valor. Remover após a ativação.
export default function handler(req, res) {
  res.status(200).json({
    kv: Boolean(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN),
    panelKey: Boolean(process.env.PANEL_API_KEY),
  });
}
