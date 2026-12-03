# Documentação Técnica: Integração Banco Inter API v3 & Módulo Financeiro

Documentação da arquitetura, fluxo de autenticação mTLS, Cloud Functions e componentes de interface do módulo financeiro da **VALLIDARE GESTAO MEDICA E AUDITORIA EIRELI**.

---

## 1. Visão Geral da Arquitetura
- **Frontend (React):** Gerenciamento e faturamento via `SimulatedDashboards.tsx` com download de PDF, cópia de linha digitável, código de barras e Pix.
- **Backend (Cloud Functions v2):** `emitirBoletoInter` e `obterPdfBoletoInter` com autenticação mTLS e OAuth2 na região southamerica-east1.
- **Banco Inter API v3:** Endpoints `/oauth/v2/token`, `/cobranca/v3/cobrancas` e `/cobranca/v3/{id}/pdf`.
- **Firestore:** Coleção `faturas` para rastreamento de status em tempo real.

---

## 2. Credenciais de Segurança (Secret Manager)
- `INTER_CERT`: Certificado público digital (.crt).
- `INTER_KEY`: Chave privada digital (.key).
- `INTER_CLIENT_ID`: Client ID da aplicação no Banco Inter.
- `INTER_CLIENT_SECRET`: Client Secret OAuth2.

---

## 3. Endpoints e Cloud Functions
- **emitirBoletoInter:** Realiza o registro da cobrança via mTLS, aguarda a confirmação bancária e consolida código de barras, linha digitável, Pix e PDF.
- **obterPdfBoletoInter:** Busca sob demanda o binário Base64 do PDF oficial caso o banco ainda esteja renderizando o documento.

---

## 4. Recursos da Interface (Frontend)
- **Download Direto do PDF:** Dispara o download automático do arquivo `.pdf` no navegador.
- **Cópia Rápida:** Botões para Linha Digitável, Código de Barras (44 dígitos) e Pix Copia e Cola.

---

## 5. Regras Operacionais de Exclusão e Baixa
- **Cancelamento Lógico Local:** A exclusão ou desvinculação de um registro de boleto na interface (ex.: lixeira no prontuário do paciente) tem efeito exclusivamente lógico dentro do sistema Vallidare.
- **Baixa Manual no Banco Inter:** A baixa bancária definitiva ou o cancelamento do título registrado emitido junto ao Banco Inter deve ser realizado manualmente pelo operador através do Internet Banking PJ do Banco Inter.


## [03/12/2026] — Faturamento Flexível, Boletos Inter v3 e Telefones Internacionais
- **Edição de Valor no Fechamento de Fatura (`PatientRecord.tsx`):** Adicionados botões **Editar**, **Confirmar e Gerar** e **Voltar** no modal de fechamento mensal para ajuste pontual do valor total antes da gravação no Firestore.
- **Edição de Valor e Isenção de Multa/Juros 30 Dias no Boleto (`PatientRecord.tsx` & `functions/index.js`):**
  - Habilitada edição direta do **Valor Total Nominal** no modal de emissão de boleto.
  - Adicionada opção **Receber sem multa/juros em até 30 dias da emissão**, configurando `numDiasAgenda: 30`, `multa: { codigo: "NAOTEMMULTA" }` e `mora: { codigo: "ISENTO" }` na API v3 do Banco Inter.
  - Exportada a Cloud Function `emitirBoletoInter` (`southamerica-east1`) via mTLS com descarga imediata de código de barras, linha digitável, Pix Copia e Cola e PDF Base64.
- **Reconciliação e Busca de Boletos (`functions/index.js`):** Implementadas `reconciliarBoletosInter`, `buscarBoleto` e `baixarBoleto` para sincronização entre API v3 do Banco Inter, `faturas_pacientes` e Teco Bot.
- **Telefones Internacionais (`src/lib/masks.ts` & `PatientRecord.tsx`):** Atualizada `mascaraTelefone` para preservar `(DD) 99999-9999` no padrão brasileiro e liberar números iniciados com `+` ou `00` (até 22 caracteres) para responsáveis no exterior.
