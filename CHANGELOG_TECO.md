
## 02/12/2026 — Alinhamento de Faturas (Cloud Functions) e Integração Teco
- Atualizadas `dadosFatura` e `baixarFatura` em `functions/index.js` com `getPlantaoCargaHoraria` e `resolverNomeServicoPlantao` (espelhando `src/utils/faturaPdfGenerator.ts`).
- Padronizado o PDF gerado por `baixarFatura` ao layout corporativo do frontend web e corrigida a quebra de página no rodapé (`lineBreak: false`).
- Integrado o fluxo de admissão de pacientes (`cadastro_paciente.js`) no `teco-bot` via pacotes `.ZIP` da ficha web e extração multimodal.

## [03/12/2026] — Faturamento Flexível, Boletos Inter v3 e Telefones Internacionais
- **Edição de Valor no Fechamento de Fatura (`PatientRecord.tsx`):** Adicionados botões **Editar**, **Confirmar e Gerar** e **Voltar** no modal de fechamento mensal para ajuste pontual do valor total antes da gravação no Firestore.
- **Edição de Valor e Isenção de Multa/Juros 30 Dias no Boleto (`PatientRecord.tsx` & `functions/index.js`):**
  - Habilitada edição direta do **Valor Total Nominal** no modal de emissão de boleto.
  - Adicionada opção **Receber sem multa/juros em até 30 dias da emissão**, configurando `numDiasAgenda: 30`, `multa: { codigo: "NAOTEMMULTA" }` e `mora: { codigo: "ISENTO" }` na API v3 do Banco Inter.
  - Exportada a Cloud Function `emitirBoletoInter` (`southamerica-east1`) via mTLS com descarga imediata de código de barras, linha digitável, Pix Copia e Cola e PDF Base64.
- **Reconciliação e Busca de Boletos (`functions/index.js`):** Implementadas `reconciliarBoletosInter`, `buscarBoleto` e `baixarBoleto` para sincronização entre API v3 do Banco Inter, `faturas_pacientes` e Teco Bot.
- **Telefones Internacionais (`src/lib/masks.ts` & `PatientRecord.tsx`):** Atualizada `mascaraTelefone` para preservar `(DD) 99999-9999` no padrão brasileiro e liberar números iniciados com `+` ou `00` (até 22 caracteres) para responsáveis no exterior.
