import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'react-hot-toast';
import {
  gerarArquivoCnab240Inter,
  ItemFolhaCnab,
  obterProximoDia10,
  verificarFimDeSemana,
} from '../utils/cnab240InterGenerator';

interface ModalCnab240InterProps {
  isOpen: boolean;
  onClose: () => void;
  itensIniciais: ItemFolhaCnab[];
}

export const ModalCnab240Inter: React.FC<ModalCnab240InterProps> = ({
  isOpen,
  onClose,
  itensIniciais,
}) => {
  const [selecionados, setSelecionados] = useState<Record<string, boolean>>({});
  const [dataPagamento, setDataPagamento] = useState<string>(() => obterProximoDia10());
  const [contaPagadora, setContaPagadora] = useState<string>('4646369-0');
  const [convenio, setConvenio] = useState<string>('');

  const validarItem = (it: ItemFolhaCnab): string | null => {
    const cpf = (it.cpf || '').replace(/\D/g, '');
    const bco = (it.codigoBanco || '').replace(/\D/g, '');
    const ag = (it.agencia || '').replace(/\D/g, '');
    const cc = (it.conta || '').replace(/[^a-zA-Z0-9]/g, '');
    if (!it.valor || it.valor <= 0) return 'Valor zerado';
    if (cpf.length !== 11 && cpf.length !== 14) return 'CPF/CNPJ inválido';
    if (!bco || bco === '000') return 'Banco não identificado';
    if (!ag) return 'Agência ausente';
    if (cc.length < 2) return 'Conta/DV incompletos';
    return null;
  };

  useEffect(() => {
    if (!isOpen) return;
    const init: Record<string, boolean> = {};
    itensIniciais.forEach((it) => {
      init[it.id] = validarItem(it) === null;
    });
    setSelecionados(init);
  }, [isOpen, itensIniciais]);

  const itensEscolhidos = useMemo(
    () => itensIniciais.filter((it) => selecionados[it.id] && validarItem(it) === null),
    [itensIniciais, selecionados]
  );

  const valorTotalSelecionado = useMemo(
    () => itensEscolhidos.reduce((acc, it) => acc + Number(it.valor || 0), 0),
    [itensEscolhidos]
  );

  if (!isOpen) return null;

  const avisoFds = verificarFimDeSemana(dataPagamento);

  const handleConfirmarDownload = () => {
    if (itensEscolhidos.length === 0) {
      toast.error('Selecione ao menos um profissional com dados bancários válidos.');
      return;
    }
    const cp = contaPagadora.replace(/[^a-zA-Z0-9]/g, '');
    const res = gerarArquivoCnab240Inter(itensEscolhidos, {
      nomeEmpresa: 'VALLIDARE GESTAO MEDICA E AUDITORIA EIRELI',
      cnpjEmpresa: '27770797000162',
      convenio,
      agenciaPagadora: '0001',
      contaPagadora: cp.length > 1 ? cp.slice(0, -1) : '4646369',
      dvContaPagadora: cp.length > 1 ? cp.slice(-1) : '0',
      dataPagamentoISO: dataPagamento,
    });

    const blob = new Blob([res.conteudo], { type: 'text/plain;charset=iso-8859-1' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = res.nomeArquivo;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    toast.success(
      `Remessa ${res.nomeArquivo} baixada! ${res.totalRegistrosValidos} pagamentos agendados para ${dataPagamento.split('-').reverse().join('/')}.`
    );
    onClose();
  };

  return createPortal(
    <div style={{ position: 'fixed', inset: 0, zIndex: 999999, backgroundColor: 'rgba(15, 23, 42, 0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 bg-emerald-900 text-white flex items-center justify-between">
          <div>
            <h3 className="font-bold text-base">Conferência de Remessa CNAB 240 — Banco Inter (077)</h3>
            <p className="text-xs text-emerald-200">
              Vallidare Gestão Médica e Auditoria EIRELI • CNPJ 27.770.797/0001-62 • Ag 0001 / CC {contaPagadora}
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-emerald-200 hover:text-white text-lg font-bold px-2 cursor-pointer">✕</button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Data de Pagamento (Agendamento)</label>
              <input type="date" value={dataPagamento} onChange={(e) => setDataPagamento(e.target.value)} className="w-full px-3 py-2 text-xs font-bold text-slate-900 bg-white border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Conta Inter Pagadora</label>
              <input type="text" value={contaPagadora} onChange={(e) => setContaPagadora(e.target.value)} className="w-full px-3 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">Convênio CNAB (Opcional)</label>
              <input type="text" placeholder="Ex: 123456" value={convenio} onChange={(e) => setConvenio(e.target.value)} className="w-full px-3 py-2 text-xs text-slate-800 bg-white border border-slate-300 rounded-lg" />
            </div>
          </div>

          {avisoFds && (
            <div className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-300 px-4 py-2.5 rounded-xl">
              ⚠️ Atenção: {avisoFds}.
            </div>
          )}

          <div className="border border-slate-200 rounded-xl overflow-hidden">
            <div className="bg-slate-100 px-4 py-2.5 flex items-center justify-between text-xs font-bold text-slate-700">
              <span>Conferência dos Profissionais ({itensEscolhidos.length} de {itensIniciais.length} selecionados)</span>
              <div className="space-x-3">
                <button type="button" onClick={() => {
                  const all: Record<string, boolean> = {};
                  itensIniciais.forEach((it) => { if (!validarItem(it)) all[it.id] = true; });
                  setSelecionados(all);
                }} className="text-emerald-700 hover:underline cursor-pointer">Marcar válidos</button>
                <button type="button" onClick={() => setSelecionados({})} className="text-slate-500 hover:underline cursor-pointer">Desmarcar todos</button>
              </div>
            </div>

            <div className="overflow-x-auto max-h-72">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="p-3 w-10">Inc.</th>
                    <th className="p-3">Profissional</th>
                    <th className="p-3">Modalidade</th>
                    <th className="p-3">Banco / Ag / Conta</th>
                    <th className="p-3 text-right">Valor Líquido</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {itensIniciais.length === 0 ? (
                    <tr><td colSpan={5} className="p-6 text-center text-slate-400">Nenhuma folha calculada encontrada para o filtro atual.</td></tr>
                  ) : itensIniciais.map((it) => {
                    const erro = validarItem(it);
                    const isInter = (it.codigoBanco || '').replace(/\D/g, '').padStart(3, '0') === '077';
                    return (
                      <tr key={it.id} className={erro ? 'bg-rose-50/50' : 'hover:bg-slate-50'}>
                        <td className="p-3">
                          <input type="checkbox" disabled={!!erro} checked={!!selecionados[it.id]} onChange={(e) => setSelecionados((prev) => ({ ...prev, [it.id]: e.target.checked }))} />
                        </td>
                        <td className="p-3">
                          <div className="font-bold text-slate-800">{it.nome}</div>
                          <div className="text-[10px] text-slate-500 font-mono">CPF: {it.cpf || 'Não informado'}</div>
                        </td>
                        <td className="p-3">
                          {erro ? (
                            <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-700 font-bold text-[10px]">❌ {erro}</span>
                          ) : isInter ? (
                            <span className="px-2 py-0.5 rounded bg-orange-100 text-orange-800 font-bold text-[10px]">Lote 01 • Inter (077)</span>
                          ) : (
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-800 font-bold text-[10px]">Lote 02 • TED Salário</span>
                          )}
                        </td>
                        <td className="p-3 font-mono text-[11px] text-slate-700">
                          Bco {it.codigoBanco || '---'} • Ag {it.agencia || '---'} • CC {it.conta || '---'}
                        </td>
                        <td className="p-3 text-right font-extrabold text-slate-900">
                          R$ {Number(it.valor || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-xs text-slate-700">
            Total da Remessa ({itensEscolhidos.length} pagtos):{' '}
            <strong className="text-base text-emerald-800">
              R$ {valorTotalSelecionado.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </strong>
          </div>
          <div className="flex items-center gap-2 justify-end">
            <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 cursor-pointer">Cancelar</button>
            <button type="button" onClick={handleConfirmarDownload} className="px-4 py-2 text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg shadow cursor-pointer">
              📥 Confirmar e Baixar .REM
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
