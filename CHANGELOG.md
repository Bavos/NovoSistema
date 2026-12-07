# Changelog

## [2026-11-27] - Documentos Anexos em Pacientes
- **Módulo de Pacientes (`Geral & Contato`):** Adicionado bloco de upload, listagem, visualização em modal e exclusão de documentos anexos em `src/components/PatientRecord.tsx`, espelhando o padrão do cadastro de Profissionais.
- **Categorias suportadas:** `Identidade`, `Comprovante de residência`, `Proposta`, `Receita Médica` e `Outros`.
- **Armazenamento:** Upload direto para o Firebase Storage (`pacientes/{id}/{arquivo}`) com fallback automático em Base64 e persistência no array `documentosAnexos` no Firestore.

Todas as alterações notáveis neste projeto serão documentadas neste arquivo.

O formato é baseado em [Keep a Changelog](https://keepachangelog.com/pt-BR/1.0.0/),
e este projeto adere ao [Semantic Versioning](https://semver.org/lang/pt-BR/).

---

## [07/10/2026] - Ajustes no Módulo Financeiro e Emissão de Boletos (Banco Inter)
- **Correção da Resolução do Pagador:** Ajustado `src/components/PatientRecord.tsx` (e dashboards correlatos) para priorizar estritamente o Nome e CPF/CNPJ informados na seção "DADOS DE FATURAMENTO E PAGAMENTO" (`dadosPagamento.nomePagador`, `dadosPagamento.cpfPagador` ou responsáveis financeiros). O sistema não utiliza mais o CPF do paciente quando há pagador/responsável configurado.
- **Modal de Conferência de Boleto:** 
  * Campo de Data de Vencimento convertido para input interativo (`type="date"`), permitindo ajuste antes do disparo.
  * Adicionado campo editável de Descrição / Mensagem da cobrança.
  * Adicionado campo opcional de E-mail para envio, pré-preenchido com o e-mail de faturamento.
- **Exclusão de Registro de Boleto:** Adicionado botão com ícone de lixeira na barra de status mensal do prontuário para remover o vínculo local do boleto, acompanhado de modal de confirmação alertando que a baixa bancária oficial deve ser feita manualmente via Internet Banking do Banco Inter.

---

## [2.4.0] - 2026-09-22

### Adicionado
- **Assistente de Inteligência Operacional (Gemini 3.6 Flash)**:
  - Módulo interativo para análise executiva e suporte a tomada de decisão em gestão de home care.
  - Atualização do modelo analítico para o `gemini-3.6-flash` via Cloud Functions Callable (`analisarMetricasHomeCare`).
  - Suporte ao cruzamento avançado de escalas mensais com lançamentos financeiros de débito e crédito.
  - Reconhecimento automático e contagem de plantões marcados com a caixinha **Curinga** (coberturas e reservas operacionais).
  - Análise estatística de dias da semana em ordem crescente de demandas de plantões e percentuais relativos ao mês.

### Segurança & Privacidade (LGPD)
- **Pseudonimização Reversível no Cliente (Privacy by Design)**:
  - Mapeamento temporário e volátil em memória no navegador antes do envio de métricas operacionais.
  - Substituição de dados pessoais de profissionais e pacientes por códigos opacos (`[P-XX]` e `[PAC-XXX]`).
  - Reversão local ("de-para") realizada estritamente na máquina do administrador antes da renderização na interface.
  - Algoritmo de substituição com ordenação decrescente de chaves por comprimento (`b.length - a.length`), prevenindo substituições parciais ou truncamentos de códigos compostos (ex.: `[PAC-016]` e `[PAC-01]`).
  - Varredura exaustiva de identificadores de escalas (`idProfissional`, `cuidadorId`, `funcionarioId`) e resolução a partir da base completa de colaboradores.
- **Efemeridade Estrita**:
  - Eliminação de qualquer gravação ou persistência de conversas, perguntas, métricas ou respostas geradas pela IA no Firestore.
  - Supressão de logs com dados operacionais sensíveis no Cloud Logging e console do Firebase.
- **Google Cloud Secret Manager**:
  - Centralização segura da chave de acesso da API Gemini (`GEMINI_API_KEY`) sem exposição em variáveis públicas de ambiente.

---

## [2.3.0] - 2026-08-15

### Adicionado
- **Módulo Financeiro com Integração ao Banco Inter**:
  - Emissão automatizada de boletos de cobrança via API v2 oficial do Banco Inter.
  - Conexão segura utilizando autenticação mTLS com certificados digitais (`INTER_CERT` e `INTER_KEY`) gerenciados via Secret Manager.
  - Conciliação bancária automática com consulta de status de liquidação e registro de créditos.
  - Sistema discriminado de lançamento de débitos operacionais e repasses vinculados a escalas e profissionais.

### Modificado
- Otimização das consultas de faturas e consolidação de métricas financeiras mensais.

---

## [2.2.0] - 2026-07-20

### Adicionado
- **Prontuário Eletrônico Domiciliar**:
  - Registro detalhado de evolução clínica de pacientes, planos de cuidado e diagnósticos.
  - Classificação de pacientes por grau de complexidade assistencial (Baixa, Média, Alta).
  - Exportação e arquivamento seguro de prontuários clínicos em formato PDF.

### Corrigido
- **Clean Forms & Integridade de Cadastro**:
  - Remoção total de dados fictícios ou estáticos da inicialização dos cadastros de profissionais e pacientes.
  - Substituição de placeholders ambíguos por textos informativos e instrucionais.
  - Trava de integridade no cadastro de documentação técnica: bloqueio do campo de tipo de documento após realização de upload de arquivo.

---

## [2.1.0] - 2026-06-10

### Adicionado
- Módulo de Escalas e Alocação de Plantões com visualização em calendário semanal e mensal.
- Painel de Gestão de Acessos com controle granular de perfis (Administrador, Coordenador, Financeiro, Operador).
- Auditoria de alterações em prontuários e agendamentos.

---

## [2.0.0] - 2026-05-01

### Adicionado
- Lançamento da arquitetura moderna do Sistema de Gestão Vallidare com React 18, Vite, TypeScript e Tailwind CSS.
- Migração de backend para Firebase Firestore e Cloud Functions 2nd Gen na região `southamerica-east1`.

## [03/12/2026] — Faturamento Flexível, Boletos Inter v3 e Telefones Internacionais
- **Edição de Valor no Fechamento de Fatura (`PatientRecord.tsx`):** Adicionados botões **Editar**, **Confirmar e Gerar** e **Voltar** no modal de fechamento mensal para ajuste pontual do valor total antes da gravação no Firestore.
- **Edição de Valor e Isenção de Multa/Juros 30 Dias no Boleto (`PatientRecord.tsx` & `functions/index.js`):**
  - Habilitada edição direta do **Valor Total Nominal** no modal de emissão de boleto.
  - Adicionada opção **Receber sem multa/juros em até 30 dias da emissão**, configurando `numDiasAgenda: 30`, `multa: { codigo: "NAOTEMMULTA" }` e `mora: { codigo: "ISENTO" }` na API v3 do Banco Inter.
  - Exportada a Cloud Function `emitirBoletoInter` (`southamerica-east1`) via mTLS com descarga imediata de código de barras, linha digitável, Pix Copia e Cola e PDF Base64.
- **Reconciliação e Busca de Boletos (`functions/index.js`):** Implementadas `reconciliarBoletosInter`, `buscarBoleto` e `baixarBoleto` para sincronização entre API v3 do Banco Inter, `faturas_pacientes` e Teco Bot.
- **Telefones Internacionais (`src/lib/masks.ts` & `PatientRecord.tsx`):** Atualizada `mascaraTelefone` para preservar `(DD) 99999-9999` no padrão brasileiro e liberar números iniciados com `+` ou `00` (até 22 caracteres) para responsáveis no exterior.

## [07/12/2026] — Remessa CNAB 240 Folha de Pagamento (Banco Inter 077 / ABBC)
- **Gerador Posicional CNAB 240 (`src/utils/cnab240InterGenerator.ts`):** Implementação de layout 240 posições (Serviço `30` - Pagamento de Salários) com sanitização ASCII estrita e quebra `CRLF`.
- **Dados da Fonte Pagadora Configurados:** Vallidare Gestão Médica e Auditoria EIRELI (CNPJ `27.770.797/0001-62`), Banco `077`, Agência `0001`, Conta Corrente `4646369-0`.
- **Separação Automática de Lotes e Agendamento:** Lote `0001` para correntistas Banco Inter (`01`) e Lote `0002` TED Outros Bancos (`41`, finalidade `00004`), com seleção livre de data na hora (sugestão automática dia 10 e alerta para fins de semana).
