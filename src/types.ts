/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface UsuarioSistema {
  id: string;
  nome: string;
  email: string;
  nivelAcesso: 'Administrador' | 'Colaborador';
  status: 'Ativo' | 'Inativo';
}

export interface DadosBancarios {
  banco: string;
  agencia: string;
  conta: string;
  pix: string;
  tipoConta?: 'corrente' | 'poupanca' | 'pagamento' | '';
}

export interface Profissional {
  id: string;
  nome: string;
  especialidade: string;
  telefone: string;
  email?: string;
  status: 'Ativo' | 'Inativo';
  createdAt: string;
  dataCadastro?: string;
  dadosBancarios?: DadosBancarios;
  foto?: string;
  temMei?: boolean;
  cnpj?: string;
  meiIrregular?: boolean;
  sexo?: 'Masculino' | 'Feminino' | 'Outro';
  dataNascimento?: string;
  idade?: number | string;
  profissao?: 'Cuidadora(o)' | 'Téc. Enfermagem' | 'Enfermeira(o)' | 'Fisioterapeuta' | 'Médica(o)';
  rg?: string;
  cpf?: string;
  conselho?: string;
  endereco?: Endereco;
  ativo?: boolean;
  documentos?: {
    cracha?: string;
    certificados?: string;
    comprovanteResidencia?: string;
    vacinas?: string;
    outros?: string;
  };
  documentosAnexos?: DocumentoAnexo[];
  isTitularConta?: boolean | string;
  nomeTitularConta?: string;
  cpfTitularConta?: string;
  grauParentescoTitular?: string;
  pacientesBloqueados?: string[];
}

export interface Ocorrencia {
  id?: string;
  data: string;
  pacienteId: string;
  pacienteNome: string;
  descricao: string;
  bloquearEscala: boolean;
  createdAt?: string;
  tipo?: string;
  paciente?: string;
  valor?: number;
  mesAno?: string;
  timestamp?: any;
}

export interface DocumentoAnexo {
  id: string | number;
  tipo: string;
  arquivo: string | null;
  nomeArquivo?: string;
  nome?: string;
  url?: string;
}

export interface AuditLog {
  id: string;
  timestamp: string;
  userId: string;
  action: 'CREATE' | 'UPDATE' | 'DELETE' | 'LOGIN' | 'LOGOUT';
  collection: string;
  documentId: string;
  description: string;
}

export interface Endereco {
  rua: string;
  numero: string;
  apt?: string;
  cep: string;
  bairro: string;
  cidade: string;
  estado: string;
  logisticaChegada?: string; // Amplo texto livre para informações de logística de chegada
}

export interface InformacoesMedicas {
  diagnosticoPrincipal: string;
  comorbidades: string;
  alergias: string;
  grauDependencia: 'Baixo' | 'Médio' | 'Alto' | 'Muito Alto';
  observacoesClinicas: string;
}

export interface EscalacaoPlano {
  id: string; // unique identifier within this patient configurations
  tipoEscala: string;
  horaInicio: string;
  valorPlantao: number | "";
  ajudaCusto: number | "";
  taxaAdm: number | "";
  valorTransporte?: number | "";
  valorAlimentacao?: number | "";
  isPrincipal?: boolean;
}

export interface PlanoAtendimento {
  tipoEscala: string;
  horaInicioPadrao: string;
  valorSugeridoPlantao: number | "";
  ajudaCusto?: number | "";
  taxaAdm?: number | "";
  valorTransporte?: number | "";
  valorAlimentacao?: number | "";
  tiposPlantao?: EscalacaoPlano[];
  convenio?: string;
  matricula?: string;
}

export interface DadosPagamento {
  responsavelPagamento: 'O próprio Paciente' | 'Outro Responsável';
  nomePagador?: string;
  cpfPagador?: string;
  opcaoEnvio: 'WhatsApp' | 'E-mail' | 'Ambos' | 'Somente fatura';
  whatsappFaturamento?: string;
  emailFaturamento?: string;
  dataReajuste?: string;
}

export interface OcorrenciaPaciente {
  id: string;
  data: string;
  profissionalId: string;
  profissionalNome: string;
  descricao: string;
  bloquearProfissional: boolean;
}

export interface ProfissionalRestricao {
  id: string;
  profissionalId: string;
  nomeProfissional: string;
  motivo: string;
  dataRegistro: string;
}

export interface PreferenciasInadequacoes {
  inadequados?: ProfissionalRestricao[];
  preferenciais?: ProfissionalRestricao[];
}

export interface Paciente {
  id: string;
  codigoReferencia?: string;
  nome: string;
  dataNascimento: string;
  cpf: string;
  nomeResponsavel: string;
  telefoneResponsavel: string;
  telefoneResponsavel2?: string;
  parentescoResponsavel?: string;
  responsaveisAdicionais?: Array<{ nome: string; telefone: string; telefone2?: string; parentesco?: string }>;
  email: string;
  telefone?: string;
  altura?: string;
  peso?: string;
  bairro: string;
  status: 'Ativo' | 'Desativado';
  desativadoEm?: string | null;
  desativadoMotivo?: string | null;
  endereco: Endereco;
  informacoesMedicas: InformacoesMedicas;
  planoAtendimento: PlanoAtendimento;
  dadosPagamento?: DadosPagamento;
  createdAt: string;
  profissionaisBloqueados?: string[];
  ocorrencias?: OcorrenciaPaciente[];
  preferenciasInadequacoes?: PreferenciasInadequacoes;
  mesesConcluidos?: string[];
}

export interface Plantao {
  id: string;
  pacienteId: string;
  data: string;
  diaSemana: string;
  profissional: string;
  status: 'Confirmado' | 'Cancelado';
  motivoCancelamento?: string | null;

  // Custom nested structured scale document support properties
  tipoEscala?: number;
  dataInicio?: string;
  horaInicio?: string;
  dataTermino?: string;
  horaTermino?: string;
  observacaoAgendamento?: string;
  valorPlantao?: number;
  valorRepasse?: number;
  feriado?: '20%' | '50%' | null;
  ajudaCusto?: number;
  taxaAdm?: number;
  criadoEm?: string;
  criadoPor?: string;
  escalaCongelada?: boolean;
}

export interface Agendamento {
  id: string;
  idPaciente: string;
  idProfissional: string;
  nomeProfissional: string;
  data: string;
  horario: string;
  valorPlantao: number;
  valorRepasse: number;
  ajudaCusto: number;
  taxaAdm: number;
  status: 'Aberta' | 'Concluido' | 'Cancelado' | 'Confirmado' | 'Faturada';
  observacao?: string;
  escalaCongelada?: boolean;
  tipoDia?: 'Normal' | 'Feriado 20%' | 'Feriado 50%';
  isCuringa?: boolean;
  considerarFalta?: boolean;
  motivoFalta?: string;
  atendimentoRealizado?: string;
  ciclo?: number;
  idAgendamentoPai?: string;
  valorTransporte?: number;
  valorAlimentacao?: number;
}

export type CancelingReason =
  | 'Pediu para sair da escala'
  | 'Família pediu substituição'
  | 'Doente'
  | 'Parente doente'
  | 'Tiro'
  | 'Sem condução'
  | 'Cansaço';

export interface ServicoExtra {
  id: string;
  idPaciente: string;
  descricao: string;
  data: string;
  valor: number;
  mesReferencia?: string;
  createdAt?: string;
}

export interface DebitoProfissional {
  id: string;
  idProfissional: string;
  nomeProfissional: string;
  data: any; // Saved in full format / Timestamp
  valor: number;
  motivo: 'Curinga' | 'Passagem' | 'Outros' | string;
  idPaciente?: string;
  nomePaciente?: string;
  status?: 'pendente' | 'descontado';
  folhaIdVinculada?: string;
  observacao?: string;
  observacoes?: string;
}

export interface FaturaPaciente {
  id: string;
  idPaciente: string;
  pacienteId?: string;
  nomePaciente: string;
  numeroFatura: string;
  dataEmissao: string;
  criadoEm?: any;
  createdAt?: any;
  dataEmissaoTimestamp?: any;
  mesReferencia?: string;
  periodoApurado: { inicio: string; fim: string };
  valorTotal: number;
  status: 'Aberta' | 'Fechada' | 'EMITIDO' | string;
  plantoesCongelados?: any[];
  servicosExtras?: ServicoExtra[];
  cobrancaInter?: {
    nossoNumero?: string;
    codigoSolicitacao?: string;
    linhaDigitavel?: string;
    pixCopiaECola?: string;
    pdfBase64?: string | null;
    dataEmissao?: string;
    valor?: number;
    status?: string;
  };
  nossoNumero?: string;
  codigoSolicitacao?: string;
  linhaDigitavel?: string;
  pixCopiaECola?: string;
  pdfBase64?: string;
  statusPagamento?: string;
  situacaoInter?: string;
}

export interface FolhaPagamento {
  id: string;
  numeroFolha?: string | number;
  numero?: string | number;
  idProfissional: string;
  nomeProfissional: string;
  dataEmissao: string;
  periodoApurado: { inicio: string; fim: string };
  valorTotalPlantoes: number;
  valorTotalDebitos: number;
  valorLiquidoReceber: number;
  status: 'Pendente' | 'Fechada';
  historicoDebitos: any[];
  plantoesCongelados?: any[];
}

import { validarDominioCorporativo, getSanitizedAuthErrorMessage, getFriendlyErrorMessage } from './lib/authUtils';

export { validarDominioCorporativo, getSanitizedAuthErrorMessage, getFriendlyErrorMessage };

export const DOMINIOS_CORPORATIVOS_PERMITIDOS = ['@vallidare.com.br', '@cuidarhome.com.br', '@rhcuidado.com.br'];

export async function isEmailAllowed(email: string): Promise<boolean> {
  return await validarDominioCorporativo(email);
}



