export interface ItemFolhaCnab {
  id: string;
  nome: string;
  cpf: string;
  valor: number;
  codigoBanco: string;
  nomeBanco?: string;
  agencia: string;
  conta: string;
  digito: string;
}

export interface ConfigEmpresaCnab {
  nomeEmpresa: string;
  cnpjEmpresa: string;
  convenio?: string;
  agenciaPagadora?: string;
  contaPagadora?: string;
  dvContaPagadora?: string;
  dataPagamentoISO: string;
  nsa?: number;
}

export interface ResultadoCnab240 {
  conteudo: string;
  nomeArquivo: string;
  totalRegistrosValidos: number;
  valorTotal: number;
  loteInterQtd: number;
  loteTedQtd: number;
  pendencias: { nome: string; motivo: string }[];
}

const ascii = (T: string) => (T || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9 .,-/]/g, ' ').toUpperCase();
const padA = (V: string, N: number) => ascii(V).padEnd(N, ' ').slice(0, N);
const padN = (V: string | number, N: number) => String(V ?? '').replace(/\D/g, '').padStart(N, '0').slice(-N);

export function obterProximoDia10(): string {
  const h = new Date();
  let ano = h.getFullYear(), mes = h.getMonth() + (h.getDate() > 10 ? 1 : 0);
  if (mes > 11) { mes = 0; ano += 1; }
  return `${ano}-${String(mes + 1).padStart(2, '0')}-10`;
}

export function verificarFimDeSemana(iso: string): string | null {
  const [a, m, d] = (iso || '').split('-').map(Number);
  if (!a || !m || !d) return null;
  const dow = new Date(a, m - 1, d).getDay();
  if (dow === 0) return 'Domingo (ABBC não liquida TED; antecipe para sexta ou postergue para segunda)';
  if (dow === 6) return 'Sábado (ABBC não liquida TED; antecipe para sexta ou postergue para segunda)';
  return null;
}

export function gerarArquivoCnab240Inter(itens: ItemFolhaCnab[], cfg: ConfigEmpresaCnab): ResultadoCnab240 {
  const pendencias: { nome: string; motivo: string }[] = [];
  const validos: ItemFolhaCnab[] = [];

  for (const it of itens) {
    const cpf = (it.cpf || '').replace(/\D/g, '');
    const bco = (it.codigoBanco || '').replace(/\D/g, '');
    const ag = (it.agencia || '').replace(/\D/g, '');
    const ccRaw = (it.conta || '').replace(/[^a-zA-Z0-9]/g, '');
    if (!it.valor || it.valor <= 0) { pendencias.push({ nome: it.nome, motivo: 'Valor zerado' }); continue; }
    if (cpf.length !== 11 && cpf.length !== 14) { pendencias.push({ nome: it.nome, motivo: 'CPF/CNPJ inválido' }); continue; }
    if (!bco || bco === '000') { pendencias.push({ nome: it.nome, motivo: 'Banco não identificado' }); continue; }
    if (!ag) { pendencias.push({ nome: it.nome, motivo: 'Agência ausente' }); continue; }
    if (ccRaw.length < 2) { pendencias.push({ nome: it.nome, motivo: 'Conta/DV incompletos' }); continue; }
    const dv = (it.digito || ccRaw.slice(-1)).toUpperCase();
    validos.push({ ...it, cpf, codigoBanco: padN(bco, 3), agencia: ag, conta: ccRaw.slice(0, -1), digito: dv });
  }

  const now = new Date();
  const dtGer = `${padN(now.getDate(), 2)}${padN(now.getMonth() + 1, 2)}${now.getFullYear()}`;
  const hrGer = `${padN(now.getHours(), 2)}${padN(now.getMinutes(), 2)}${padN(now.getSeconds(), 2)}`;
  const [pa, pm, pd] = (cfg.dataPagamentoISO || '').split('-');
  const dtPgto = (pa && pm && pd) ? `${padN(pd, 2)}${padN(pm, 2)}${pa}` : dtGer;
  const nsa = cfg.nsa || Number(`${padN(now.getHours(), 2)}${padN(now.getMinutes(), 2)}`) || 1;
  const cnpj = padN(cfg.cnpjEmpresa, 14), conv = padA(cfg.convenio || '', 20);
  const agP = padN(cfg.agenciaPagadora || '0001', 5), ccP = padN(cfg.contaPagadora || '4646369', 12), dvP = padA(cfg.dvContaPagadora || '0', 1);
  const emp = padA(cfg.nomeEmpresa || 'VALLIDARE GESTAO MEDICA E AUDITORIA EIRELI', 30);

  const linhas: string[] = [];
  linhas.push('07700000' + padA('', 9) + '2' + cnpj + conv + agP + ' ' + ccP + dvP + ' ' + emp + padA('BANCO INTER', 30) + padA('', 10) + '1' + dtGer + hrGer + padN(nsa, 6) + '10301600' + padA('', 20) + padA('FOLHA PGTO', 20) + padA('', 29));

  const gInter = validos.filter(v => v.codigoBanco === '077');
  const gTed = validos.filter(v => v.codigoBanco !== '077');
  const grupos = [...(gInter.length ? [{ forma: '01', itens: gInter }] : []), ...(gTed.length ? [{ forma: '41', itens: gTed }] : [])];

  let lote = 0;
  for (const g of grupos) {
    lote += 1;
    const lStr = padN(lote, 4);
    linhas.push('077' + lStr + '1C30' + g.forma + '046 2' + cnpj + conv + agP + ' ' + ccP + dvP + ' ' + emp + padA('FOLHA DE PAGAMENTO', 40) + padA('', 30) + '00000' + padA('', 15) + padA('RIO DE JANEIRO', 20) + '22250040RJ01' + padA('', 16));
    let seq = 0, soma = 0;
    for (const f of g.itens) {
      const cent = Math.round(f.valor * 100);
      soma += cent;
      seq += 1;
      linhas.push('077' + lStr + '3' + padN(seq, 5) + 'A000' + (g.forma === '01' ? '000' : '018') + f.codigoBanco + padN(f.agencia, 5) + ' ' + padN(f.conta, 12) + padA(f.digito, 1) + ' ' + padA(f.nome, 30) + padA(f.id, 20) + dtPgto + 'BRL' + padN(0, 15) + padN(cent, 15) + padA('', 20) + '00000000' + padN(0, 15) + padN(seq, 14) + '00000000' + padA('SALARIO FOLHA PGTO', 18) + '00' + (g.forma === '01' ? '     ' : '00004') + '  ' + padA('', 3) + '0' + padA('', 10));
      seq += 1;
      linhas.push('077' + lStr + '3' + padN(seq, 5) + 'B' + padA('', 3) + (f.cpf.length === 14 ? '2' : '1') + padN(f.cpf, 14) + padA('', 30) + '00000' + padA('', 15) + padA('', 15) + padA('', 20) + '00000000  ' + dtPgto + padN(cent, 15) + padN(0, 60) + padA('', 15) + '0' + padN(0, 6) + padA('', 8));
    }
    linhas.push('077' + lStr + '5' + padA('', 9) + padN(seq + 2, 6) + padN(soma, 18) + padN(0, 24) + padA('', 175));
  }
  linhas.push('07799999' + padA('', 9) + padN(lote, 6) + padN(linhas.length + 1, 6) + padN(0, 6) + padA('', 205));

  const conteudo = linhas.map((l) => l.padEnd(240, ' ').slice(0, 240)).join('\r\n') + '\r\n';
  return { conteudo, nomeArquivo: `CI240_077_${dtGer}_${padN(nsa, 3)}.REM`, totalRegistrosValidos: validos.length, valorTotal: validos.reduce((a, b) => a + b.valor, 0), loteInterQtd: gInter.length, loteTedQtd: gTed.length, pendencias };
}
