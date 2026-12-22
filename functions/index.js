const axios = require("axios");
const functions = require("firebase-functions");
const admin = require("firebase-admin");
const { getFirestore } = require("firebase-admin/firestore");

const app = !admin.apps.length ? admin.initializeApp() : admin.app();
const db = getFirestore(app, "ai-studio-ec969b01-95ac-467f-b5b7-48efe433d663");
const BEARER_TOKEN = process.env.AGENT_API_TOKEN;

function norm(t) {
  if (!t || typeof t !== "string") return "";
  return t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
}

function formatarCPF(cpf) {
  if (!cpf) return "";
  const limpo = String(cpf).replace(/\D/g, "");
  if (limpo.length === 11) {
    return limpo.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4");
  }
  return cpf;
}

function formatarMoeda(val) {
  const num = Number(val) || 0;
  const partes = num.toFixed(2).split(".");
  partes[0] = partes[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return "R$ " + partes.join(",");
}

function formatarDataBR(dt) {
  if (!dt) return "-";
  if (typeof dt === "string" && dt.includes("-")) {
    const p = dt.split("T")[0].split("-");
    if (p.length === 3) return `${p[2]}/${p[1]}/${p[0]}`;
  }
  return dt;
}

function calcularValorItem(item) {
  if (item.valorTotal !== undefined && item.valorTotal !== null && Number(item.valorTotal) > 0) {
    return Number(item.valorTotal);
  }
  const base = Number(item.valorPlantao || item.valorRepasse || 0);
  const taxa = Number(item.taxaAdm || 0);
  const ajuda = Number(item.ajudaCusto || 0);
  const soma = base + taxa + ajuda;

  if (item.tipoDia && item.tipoDia.toLowerCase().includes("feriado") && !item.valorTotal) {
    return Number((soma * 1.2).toFixed(2));
  }
  return soma;
}

// Extrai, filtra somente dias trabalhados (> 0) e ordena cronologicamente
function extrairListaItensTrabalhados(fat) {
  let lista = [];
  if (Array.isArray(fat.plantoesCongelados) && fat.plantoesCongelados.length > 0) lista = fat.plantoesCongelados;
  else if (Array.isArray(fat.itens) && fat.itens.length > 0) lista = fat.itens;
  else if (Array.isArray(fat.servicos) && fat.servicos.length > 0) lista = fat.servicos;
  else if (Array.isArray(fat.plantoes) && fat.plantoes.length > 0) lista = fat.plantoes;
  else if (Array.isArray(fat.itensFatura) && fat.itensFatura.length > 0) lista = fat.itensFatura;
  else if (Array.isArray(fat.detalhamento) && fat.detalhamento.length > 0) lista = fat.detalhamento;

  return lista
    .filter(item => {
      // Ignora faltas, cancelamentos e valores zerados
      if (item.status && (item.status.toLowerCase().includes("falta") || item.status.toLowerCase().includes("cancelado"))) {
        return false;
      }
      return calcularValorItem(item) > 0;
    })
    .sort((a, b) => {
      const da = String(a.data || "");
      const db = String(b.data || "");
      return da.localeCompare(db);
    });
}

function auth(req, res) {
  const h = req.headers.authorization;
  if (!h || h !== ("Bearer " + BEARER_TOKEN)) {
    res.status(401).json({ status: "erro", mensagem: "Nao autorizado" });
    return false;
  }
  return true;
}

// 1. buscarFuncionario
exports.buscarFuncionario = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const termo = norm(req.query.nome);
  if (!termo) return res.json({ status: "sucesso", resultados: [] });

  try {
    const snap = await db.collection("profissionais").get();
    const resultados = [];
    for (const doc of snap.docs) {
      const d = doc.data();
      if (norm(d.nome).includes(termo)) {
        resultados.push({
          id: doc.id,
          nomeCompleto: d.nome || "Sem Nome",
          funcao: d.profissao || d.especialidade || "Cuidadora",
          pacienteOuSetor: d.pacienteOuSetor || d.setor || "Geral",
          temCracha: Boolean(d.foto && d.foto.trim())
        });
      }
      if (resultados.length >= 20) break;
    }
    return res.json({ status: "sucesso", resultados });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 2. baixarCracha
exports.baixarCracha = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const id = req.query.id;
  if (!id) return res.status(400).json({ status: "erro", mensagem: "id obrigatorio" });

  try {
    const docProf = await db.collection("profissionais").doc(id).get();
    if (!docProf.exists) return res.status(404).json({ status: "erro", mensagem: "Profissional nao encontrado" });

    const prof = docProf.data();
    if (!prof.foto || !prof.foto.trim()) return res.json({ status: "erro", mensagem: "Cracha ainda nao gerado" });

    const { createCanvas, loadImage } = require("@napi-rs/canvas");
    const carregarImagemBuffer = async (origem) => {
        if (!origem || typeof origem !== "string") return null;
        const val = origem.trim();
        if (!val) return null;
        if (/^https?:\/\//i.test(val)) {
          const resp = await axios.get(val, { responseType: "arraybuffer", timeout: 15000 });
          return Buffer.from(resp.data);
        }
        return Buffer.from(val.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, ""), "base64");
      };

      let bLogo = null;
      try {
        const cfg = await db.collection("configuracoes_empresa").doc("empresa").get();
        if (cfg.exists && cfg.data().logoUrl) {
          bLogo = await carregarImagemBuffer(cfg.data().logoUrl);
        }
      } catch (e) {}

      let bFoto = null;
      try {
        bFoto = await carregarImagemBuffer(prof.foto);
      } catch (e) {}

    // Canvas 2x (480x760) para nitidez perfeita em telas
    const canvas = createCanvas(480, 760);
    const ctx = canvas.getContext("2d");

    // Fundo branco
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 480, 760);

    // Borda externa (#0d47a1)
    ctx.strokeStyle = "#0d47a1";
    ctx.lineWidth = 4;
    ctx.strokeRect(10, 10, 460, 740);

    // Logo no topo
    if (bLogo) {
      try {
        const imgLogo = await loadImage(bLogo);
        ctx.drawImage(imgLogo, 40, 30, 400, 90);
      } catch (e) {
        ctx.fillStyle = "#0d47a1";
        ctx.fillRect(10, 10, 460, 100);
      }
    } else {
      ctx.fillStyle = "#0d47a1";
      ctx.fillRect(10, 10, 460, 100);
    }

    // Foto do cuidador (centralizada)
    if (bFoto) {
      try {
        const imgFoto = await loadImage(bFoto);
        ctx.drawImage(imgFoto, 140, 150, 200, 250);
        ctx.strokeStyle = "#cccccc";
        ctx.lineWidth = 2;
        ctx.strokeRect(140, 150, 200, 250);
      } catch (e) {
        ctx.strokeStyle = "#cccccc";
        ctx.strokeRect(140, 150, 200, 250);
      }
    } else {
      ctx.strokeStyle = "#cccccc";
      ctx.strokeRect(140, 150, 200, 250);
    }

    // Textos
    ctx.textAlign = "center";

    // Nome
    ctx.fillStyle = "#1a1a1a";
    ctx.font = "bold 26px sans-serif";
    const nome = prof.nome || "Colaborador";
    ctx.fillText(nome, 240, 450, 440);

    // Função
    const funcao = (prof.profissao || prof.especialidade || "CUIDADORA DE IDOSOS").toUpperCase();
    ctx.fillStyle = "#0d47a1";
    ctx.font = "bold 20px sans-serif";
    ctx.fillText(funcao, 240, 495, 440);

    // Documento / CPF
    const docIdentificacao = (typeof formatarCPF === "function" ? formatarCPF(prof.cpf || prof.documento || "") : (prof.cpf || prof.documento || ""));
    if (docIdentificacao) {
      ctx.fillStyle = "#555555";
      ctx.font = "18px sans-serif";
      ctx.fillText("CPF: " + docIdentificacao, 240, 540, 440);
    }

    const jpegBuffer = canvas.toBuffer("image/jpeg", { quality: 0.9 });
    res.setHeader("Content-Type", "image/jpeg");
    res.setHeader("Content-Disposition", "inline; filename=cracha.jpg");
    return res.status(200).send(jpegBuffer);
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 3. buscarPaciente
exports.buscarPaciente = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const termo = norm(req.query.nome);
  if (!termo) return res.json({ status: "sucesso", resultados: [] });

  try {
    const snap = await db.collection("pacientes").get();
    const resultados = [];
    for (const doc of snap.docs) {
      const d = doc.data();
      if (norm(d.nome).includes(termo)) {
        resultados.push({
          id: doc.id,
          nomeCompleto: d.nome || "Sem Nome",
          dataNascimento: d.dataNascimento || d.nascimento || "Nao informada"
        });
      }
      if (resultados.length >= 20) break;
    }
    return res.json({ status: "sucesso", resultados });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 4. dadosPaciente
exports.dadosPaciente = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const id = req.query.id;
  if (!id) return res.status(400).json({ status: "erro", mensagem: "id obrigatorio" });

  try {
    const doc = await db.collection("pacientes").doc(id).get();
    if (!doc.exists) return res.status(404).json({ status: "erro", mensagem: "Nao encontrado" });

    const p = doc.data();
    const end = p.endereco || {};

    // 1. Campo informacoesChegada (Logística de Chegada)
    const informacoesChegada = String(end.logisticaChegada || p.logisticaChegada || "").trim();

    // 2. Histórico da aba "Inf. Clínica" (ocorrencias)
    const listaOcorrencias = Array.isArray(p.ocorrencias) ? p.ocorrencias : [];

    const informacoesClinicas = listaOcorrencias
      .map(item => {
        // Formatar data para DD/MM/AAAA se vier em YYYY-MM-DD
        let dataFmt = item.data || "";
        if (dataFmt.includes("-")) {
          const partes = dataFmt.split("T")[0].split("-");
          if (partes.length === 3) {
            dataFmt = `${partes[2].padStart(2, "0")}/${partes[1].padStart(2, "0")}/${partes[0]}`;
          }
        }

        const profNome = item.profissionalNome || item.nomeProfissional || "";
        const profissional = profNome.trim() ? profNome.trim() : "Nenhum";
        const descricao = String(item.descricao || item.relato || item.motivo || "").trim();
        const status = item.status || (item.bloquearProfissional ? "Bloqueado" : "Registrado");

        // Timestamp para ordenação decrescente
        let rawDate = item.data || "";
        let timeVal = new Date(rawDate).getTime();
        if (isNaN(timeVal)) timeVal = 0;

        return {
          data: dataFmt,
          profissional,
          descricao,
          status,
          _time: timeVal
        };
      })
      .sort((a, b) => b._time - a._time)
      .map(({ _time, ...resto }) => resto);

    const calcularIdadePaciente = (dn) => {
      if (!dn) return "---";
      const s = String(dn).trim();
      let dt = null;
      if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const [y, m, d] = s.slice(0, 10).split("-").map(Number);
        dt = new Date(y, m - 1, d);
      } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) {
        const [d, m, y] = s.split("/").map(Number);
        dt = new Date(y, m - 1, d);
      }
      if (!dt || isNaN(dt.getTime())) return "---";
      const hoje = new Date();
      let age = hoje.getFullYear() - dt.getFullYear();
      const dm = hoje.getMonth() - dt.getMonth();
      if (dm < 0 || (dm === 0 && hoje.getDate() < dt.getDate())) age--;
      return age >= 0 ? `${age} anos` : "---";
    };

    const anexosResumo = Array.isArray(p.documentosAnexos)
      ? p.documentosAnexos.map(a => ({
          id: a.id || "",
          tipo: a.tipo || "Outros",
          nome: a.nome || a.nomeArquivo || "Anexo",
          data: a.data || "",
          temUrl: Boolean(a.url || a.arquivo)
        }))
      : [];

    return res.json({
      status: "sucesso",
      paciente: {
        id: doc.id,
        codigoReferencia: p.codigoReferencia || "",
        nomeCompleto: p.nome || "Sem Nome",
        cpf: p.cpf || "",
        dataNascimento: p.dataNascimento || p.nascimento || "Nao informada",
        idadeCalculada: calcularIdadePaciente(p.dataNascimento || p.nascimento),
        altura: p.altura || "",
        peso: p.peso || "",
        telefone: p.telefone || "",
        email: p.email || "",
        nomeResponsavel: p.nomeResponsavel || "",
        telefoneResponsavel: p.telefoneResponsavel || "",
        telefoneResponsavel2: p.telefoneResponsavel2 || "",
        parentescoResponsavel: p.parentescoResponsavel || "",
        responsaveisAdicionais: Array.isArray(p.responsaveisAdicionais) ? p.responsaveisAdicionais : [],
        dadosPagamento: p.dadosPagamento || {},
        mesesConcluidos: Array.isArray(p.mesesConcluidos) ? p.mesesConcluidos : [],
        documentosAnexos: anexosResumo,
        status: p.status || "Ativo",
        endereco: {
          logradouro: end.rua || end.logradouro || "",
          numero: end.numero || "",
          complemento: end.complemento || "",
          bairro: end.bairro || p.bairro || "",
          cidade: end.cidade || "Rio de Janeiro",
          uf: end.estado || end.uf || "RJ",
          cep: end.cep || ""
        },
        informacoesChegada,
        informacoesClinicas,
        // Leitura dinamica do array tiposPlantao (Padronizacao 4 Pilares)
        ...(() => {
          const rawTipos = Array.isArray(p.tiposPlantao) && p.tiposPlantao.length > 0
            ? p.tiposPlantao 
            : (Array.isArray(p.planoAtendimento && p.planoAtendimento.tiposPlantao) && p.planoAtendimento.tiposPlantao.length > 0
                ? p.planoAtendimento.tiposPlantao 
                : []);

          let tiposPlantao = [];

          if (rawTipos.length > 0) {
            tiposPlantao = rawTipos.map(t => {
              const valorProfissional = Number(t.valorProfissional != null ? t.valorProfissional : (t.valorPlantao != null ? t.valorPlantao : 0));
              const transporte = Number(t.transporte != null ? t.transporte : (t.valorTransporte != null ? t.valorTransporte : (t.ajudaCusto != null ? t.ajudaCusto : 0)));
              const alimentacao = Number(t.alimentacao != null ? t.alimentacao : (t.valorAlimentacao != null ? t.valorAlimentacao : 0));
              const taxaAdministrativa = Number(t.taxaAdministrativa != null ? t.taxaAdministrativa : (t.taxaAdm != null ? t.taxaAdm : (t.txAdm != null ? t.txAdm : 0)));
              const totalRepasse = valorProfissional + transporte + alimentacao;
              const totalCobrado = totalRepasse + taxaAdministrativa;

              return {
                id: t.id || "",
                tipo: t.tipo || t.tipoEscala || "Plantão",
                tipoEscala: t.tipoEscala || t.tipo || "Plantão",
                horaInicio: t.horaInicio || "08:00",
                isPrincipal: Boolean(t.isPrincipal),
                valorProfissional,
                transporte,
                alimentacao,
                taxaAdministrativa,
                totalRepasseProfissional: Number(t.totalRepasseProfissional != null ? t.totalRepasseProfissional : totalRepasse),
                totalCobradoCliente: Number(t.totalCobradoCliente != null ? t.totalCobradoCliente : totalCobrado),
                valorPlantao: valorProfissional,
                valorTransporte: transporte,
                valorAlimentacao: alimentacao,
                taxaAdm: taxaAdministrativa
              };
            });
          } else {
            const vProf = Number(p.valorPlantao || 0);
            const vTrans = Number(p.valorTransporte || 0);
            const vAlim = Number(p.valorAlimentacao || 0);
            const vAdm = Number(p.txAdm || p.taxaAdm || 0);
            const totalRepasse = vProf + vTrans + vAlim;
            const totalCobrado = totalRepasse + vAdm;

            tiposPlantao = [{
              id: "tp-padrao",
              tipo: p.tipoEscalaPrincipal || "Plantão Principal",
              tipoEscala: p.tipoEscalaPrincipal || "Plantão Principal",
              horaInicio: p.horarioInicio || "08:00",
              isPrincipal: true,
              valorProfissional: vProf,
              transporte: vTrans,
              alimentacao: vAlim,
              taxaAdministrativa: vAdm,
              totalRepasseProfissional: totalRepasse,
              totalCobradoCliente: totalCobrado,
              valorPlantao: vProf,
              valorTransporte: vTrans,
              valorAlimentacao: vAlim,
              taxaAdm: vAdm
            }];
          }

          const principal = tiposPlantao.find(t => t.isPrincipal) || tiposPlantao[0] || {};
          return {
            tipoEscalaPrincipal: principal.tipo || p.tipoEscalaPrincipal || "Plantão Principal",
            horarioInicio: principal.horaInicio || p.horarioInicio || "08:00",
            valorProfissional: principal.valorProfissional,
            transporte: principal.transporte,
            alimentacao: principal.alimentacao,
            taxaAdministrativa: principal.taxaAdministrativa,
            totalRepasseProfissional: principal.totalRepasseProfissional,
            totalCobradoCliente: principal.totalCobradoCliente,
            valorPlantao: principal.valorProfissional,
            valorTransporte: principal.transporte,
            valorAlimentacao: principal.alimentacao,
            txAdm: principal.taxaAdministrativa,
            tiposPlantao: tiposPlantao
          };
        })()
      }
    });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 5. buscarFatura
exports.buscarFatura = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const termoNumero = norm(req.query.numero);
  const termoPaciente = norm(req.query.paciente);
  const termoMes = req.query.mes ? String(req.query.mes).trim() : "";
  const termoValor = req.query.valor ? Number(req.query.valor) : null;

  try {
    const snap = await db.collection("faturas_pacientes").get();
    const resultados = [];

    for (const doc of snap.docs) {
      const d = doc.data();
      const numFat = d.numeroFatura || doc.id;
      const pacNome = d.nomePaciente || d.pacienteNome || "";
      const dtEmissao = d.dataEmissao || "";
      const vlrTotal = Number(d.valorTotal ?? 0);
      const itens = extrairListaItensTrabalhados(d);

      let corresponde = true;
      if (termoNumero && !norm(numFat).includes(termoNumero)) corresponde = false;
      if (termoPaciente && !norm(pacNome).includes(termoPaciente)) corresponde = false;
      if (termoMes) {
        const mesesMap = {
          janeiro: "01", fevereiro: "02", marco: "03", abril: "04",
          maio: "05", junho: "06", julho: "07", agosto: "08",
          setembro: "09", outubro: "10", novembro: "11", dezembro: "12"
        };
        const tNorm = norm(termoMes);
        let mesAlvo = mesesMap[tNorm] || "";
        let anoAlvo = "";
        const yearMatch = tNorm.match(/(20\d{2})/);
        if (yearMatch) anoAlvo = yearMatch[1];
        if (!mesAlvo) {
          for (const [nomeM, numM] of Object.entries(mesesMap)) {
            if (tNorm.includes(nomeM)) { mesAlvo = numM; break; }
          }
        }
        if (!mesAlvo) {
          const cleanM = tNorm.replace(/20\d{2}/g, "").replace(/[^0-9]/g, "");
          if (cleanM.length >= 1 && cleanM.length <= 2) mesAlvo = cleanM.padStart(2, "0");
        }

        const refDoc = String(d.mesReferencia || (d.periodoApurado && d.periodoApurado.inicio ? d.periodoApurado.inicio.slice(0, 7) : "")).trim();
        const fatMatch = String(numFat).match(/FAT-(20\d{2})(\d{2})/i);
        const compStr = refDoc || (fatMatch ? `${fatMatch[1]}-${fatMatch[2]}` : "");

        if (mesAlvo) {
          if (compStr) {
            const compEsperada = anoAlvo ? `${anoAlvo}-${mesAlvo}` : `-${mesAlvo}`;
            if (!compStr.endsWith(compEsperada) && compStr !== mesAlvo) corresponde = false;
          } else {
            const dtStr = String(dtEmissao);
            const isoM = dtStr.match(/^(20\d{2})-(\d{2})/);
            const brM = dtStr.match(/\/(\d{2})\/(20\d{2})/);
            const docAno = isoM ? isoM[1] : (brM ? brM[2] : "");
            const docMes = isoM ? isoM[2] : (brM ? brM[1] : "");
            if (docMes !== mesAlvo || (anoAlvo && docAno && docAno !== anoAlvo)) corresponde = false;
          }
        } else if (!dtEmissao.includes(termoMes) && !compStr.includes(termoMes)) {
          corresponde = false;
        }
      }
      if (termoValor !== null && Math.abs(vlrTotal - termoValor) > 1.0) corresponde = false;

      if (corresponde) {
        const compExibicao = d.mesReferencia || (d.periodoApurado && d.periodoApurado.inicio ? d.periodoApurado.inicio.slice(0, 7) : "");
        resultados.push({
          id: doc.id,
          numeroFatura: numFat,
          mesReferencia: compExibicao,
          paciente: pacNome,
          dataEmissao: formatarDataBR(dtEmissao),
          valorTotal: vlrTotal,
          valorFormatado: formatarMoeda(vlrTotal),
          status: d.statusPagamento || d.status || "Aberta",
          quantidadePlantoes: itens.length
        });
      }
      if (!termoMes && !termoPaciente && !termoNumero && resultados.length >= 100) break;
    }

    return res.json({ status: "sucesso", totalEncontrado: resultados.length, resultados });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 6. dadosFatura
exports.dadosFatura = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const id = req.query.id;
  if (!id) return res.status(400).json({ status: "erro", mensagem: "id obrigatorio" });

  try {
    let docFat = await db.collection("faturas_pacientes").doc(id).get();
    if (!docFat.exists) {
      const snap = await db.collection("faturas_pacientes").where("numeroFatura", "==", id).limit(1).get();
      if (!snap.empty) docFat = snap.docs[0];
    }

    if (!docFat || !docFat.exists) {
      return res.status(404).json({ status: "erro", mensagem: "Fatura nao encontrada" });
    }

    const d = docFat.data();
    const itens = extrairListaItensTrabalhados(d);

    return res.json({
      status: "sucesso",
      fatura: {
        id: docFat.id,
        numeroFatura: d.numeroFatura || docFat.id,
        paciente: d.nomePaciente || d.pacienteNome || "Paciente Geral",
        dataEmissao: formatarDataBR(d.dataEmissao),
        status: d.statusPagamento || d.status || "Aberta",
        valorTotal: Number(d.valorTotal ?? 0),
        valorFormatado: formatarMoeda(d.valorTotal),
        quantidadePlantoes: itens.length,
        itens: itens.map(i => {
          const vlr = calcularValorItem(i);
          const nomeServico = resolverNomeServicoPlantao(i, d);
          return {
            data: formatarDataBR(i.data),
            horario: i.horario || "08:00-08:00",
            profissional: i.nomeProfissional || i.profissional || "-",
            servico: nomeServico,
            valor: vlr,
            valorFormatado: formatarMoeda(vlr)
          };
        })
      }
    });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

function getPlantaoCargaHoraria(s, fallbackPlano) {
  if (!s) {
    if (fallbackPlano && (String(fallbackPlano).includes("24h") || String(fallbackPlano).includes("24"))) return "24h";
    return "12h";
  }
  const explicit = s.tipoEscala || s.tipoPlantao || s.turno || s.tipo || s.planoCuidado || s.cargaHoraria || s.duracao;
  if (explicit && typeof explicit === "string") {
    if (explicit.includes("24h") || explicit.includes("24")) return "24h";
    if (explicit.includes("12h") || explicit.includes("12")) return "12h";
    if (explicit.includes("48h") || explicit.includes("48")) return "48h";
    if (explicit.includes("6h") || explicit.includes("6")) return "6h";
  }
  const horarioStr = String(s.horario || "");
  if (horarioStr.includes("24h") || horarioStr.includes("24")) return "24h";
  if (horarioStr.includes("12h") || horarioStr.includes("12")) return "12h";
  if (horarioStr.includes("48h") || horarioStr.includes("48")) return "48h";
  if (horarioStr.includes("6h")) return "6h";

  const timeMatch = horarioStr.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  if (timeMatch) {
    const startH = parseInt(timeMatch[1], 10);
    const startM = parseInt(timeMatch[2], 10);
    const endH = parseInt(timeMatch[3], 10);
    const endM = parseInt(timeMatch[4], 10);
    let diffMinutes = (endH * 60 + endM) - (startH * 60 + startM);
    if (diffMinutes <= 0) diffMinutes += 24 * 60;
    const hours = Math.round(diffMinutes / 60);
    return `${hours}h`;
  }
  if (s.pacientePlano && (String(s.pacientePlano).includes("24h") || String(s.pacientePlano).includes("24"))) return "24h";
  if (fallbackPlano && (String(fallbackPlano).includes("24h") || String(fallbackPlano).includes("24"))) return "24h";
  return "12h";
}

function resolverNomeServicoPlantao(p, fatura = {}) {
  if (!p) return "Plantão 12h";
  const horarioStr = String(p.horario || "");
  const timeMatch = horarioStr.match(/(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/);
  let cargaCalculada = null;
  if (timeMatch) {
    const startH = parseInt(timeMatch[1], 10);
    const startM = parseInt(timeMatch[2], 10);
    const endH = parseInt(timeMatch[3], 10);
    const endM = parseInt(timeMatch[4], 10);
    let diffMinutes = (endH * 60 + endM) - (startH * 60 + startM);
    if (diffMinutes <= 0) diffMinutes += 24 * 60;
    const hours = Math.round(diffMinutes / 60);
    if (hours > 0 && hours <= 48) cargaCalculada = `${hours}h`;
  }

  const fallbackPlano = fatura.tipoEscalaPrincipal || fatura.tipoPlantao || fatura.pacientePlano || "";
  const carga = cargaCalculada || getPlantaoCargaHoraria(p, fallbackPlano);

  const textoBruto = String(p.descricaoServico || p.servico || p.tipoServico || "").trim();
  if (textoBruto && textoBruto !== "Plantão 24h") {
    return textoBruto;
  }

  const tipoDia = p.tipoDia || "";
  if (tipoDia && tipoDia !== "Normal") {
    return `Plantão ${carga} - ${tipoDia}`;
  }
  return `Plantão ${carga}`;
}

// 7. baixarFatura (Layout corporativo idêntico ao PDF gerado pelo sistema web)
exports.baixarFatura = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const id = req.query.id;
  if (!id) return res.status(400).json({ status: "erro", mensagem: "id obrigatorio" });

  try {
    let docFat = await db.collection("faturas_pacientes").doc(id).get();
    if (!docFat.exists) {
      const snap = await db.collection("faturas_pacientes").where("numeroFatura", "==", id).limit(1).get();
      if (!snap.empty) docFat = snap.docs[0];
    }

    if (!docFat || !docFat.exists) {
      return res.status(404).json({ status: "erro", mensagem: "Fatura nao encontrada" });
    }

    const fat = docFat.data();
    const itens = extrairListaItensTrabalhados(fat);

    // Busca dados do paciente caso precise confirmar a escala principal se algum item não tiver horário
    let pacienteDoc = null;
    if (fat.pacienteId) {
      const pSnap = await db.collection("pacientes").doc(fat.pacienteId).get();
      if (pSnap.exists) pacienteDoc = pSnap.data();
    }
    const fatComPaciente = {
      ...fat,
      tipoEscalaPrincipal: fat.tipoEscalaPrincipal || pacienteDoc?.tipoEscalaPrincipal || ""
    };

    const PDFDocument = require("pdfkit");
    const marginX = 40;
    const pageWidth = 595.28;
    const contentWidth = pageWidth - marginX * 2; // 515.28pt
    const rightX = marginX + contentWidth;

    const docPdf = new PDFDocument({ size: "A4", margin: marginX, bufferPages: true });
    const chunks = [];

    docPdf.on("data", c => chunks.push(c));
    docPdf.on("end", () => {
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", "inline; filename=Fatura_" + (fat.numeroFatura || id) + ".pdf");
      res.status(200).send(Buffer.concat(chunks));
    });

    const rawStatus = String(fat.statusPagamento || fat.status || "Aberta").trim().toLowerCase();
    let statusFormatado = "Aberta";
    if (rawStatus.includes("fechad") || rawStatus.includes("pag") || rawStatus.includes("quitad")) statusFormatado = "Fechada";
    else if (rawStatus.includes("cancel")) statusFormatado = "Cancelada";

    const drawHeader = () => {
      // Cabeçalho Esquerdo
      docPdf.font("Helvetica-Bold").fontSize(12).fillColor("#1e293b")
        .text("VALLIDARE GESTAO MEDICA E AUDITORIA EIRELI", marginX, 42);
      docPdf.font("Helvetica").fontSize(9).fillColor("#475569")
        .text("CNPJ: 27.770.797/0001-62", marginX, 58)
        .text("Endereço: Rua Martins Ferreira, 71 - Botafogo / Rio de Janeiro", marginX, 71);

      // Cabeçalho Direito
      docPdf.font("Helvetica-Bold").fontSize(14).fillColor("#1e293b")
        .text("FATURA", marginX, 42, { align: "right", width: contentWidth });
      docPdf.font("Helvetica").fontSize(10).fillColor("#475569")
        .text("Nº: " + (fat.numeroFatura || docFat.id), marginX, 60, { align: "right", width: contentWidth });

      // Linha divisória
      docPdf.moveTo(marginX, 88).lineTo(rightX, 88).strokeColor("#e2e8f0").lineWidth(1).stroke();

      // Quadro Dados da Fatura e Paciente
      docPdf.font("Helvetica-Bold").fontSize(9.5).fillColor("#1e293b")
        .text("DADOS DA FATURA E PACIENTE", marginX, 102);

      const boxY = 115;
      const boxH = 48;
      docPdf.roundedRect(marginX, boxY, contentWidth, boxH, 4).fillAndStroke("#f8fafc", "#e2e8f0");

      const colLeftX = marginX + 12;
      const colRightX = marginX + contentWidth / 2 + 10;

      docPdf.font("Helvetica-Bold").fontSize(9).fillColor("#475569").text("Emissão: ", colLeftX, boxY + 10, { continued: true });
      docPdf.font("Helvetica").fillColor("#1e293b").text(formatarDataBR(fat.dataEmissao));

      docPdf.font("Helvetica-Bold").fontSize(9).fillColor("#475569").text("Paciente: ", colLeftX, boxY + 27, { continued: true });
      docPdf.font("Helvetica-Bold").fillColor("#0f172a").text(fat.nomePaciente || fat.pacienteNome || "Paciente Geral");

      docPdf.font("Helvetica-Bold").fontSize(9).fillColor("#475569").text("Status: ", colRightX, boxY + 10, { continued: true });
      docPdf.font("Helvetica").fillColor("#1e293b").text(statusFormatado);

      docPdf.font("Helvetica-Bold").fontSize(9).fillColor("#475569").text("Valor Total: ", colRightX, boxY + 27, { continued: true });
      docPdf.font("Helvetica-Bold").fontSize(9.5).fillColor("#0f172a").text(formatarMoeda(fat.valorTotal));

      // Título da Tabela
      docPdf.font("Helvetica-Bold").fontSize(9.5).fillColor("#1e293b")
        .text("DETALHAMENTO DE SERVIÇOS PRESTADOS", marginX, 180);

      // Cabeçalho da Tabela (cinza claro como no sistema)
      const yHead = 194;
      docPdf.rect(marginX, yHead, contentWidth, 22).fillColor("#f1f5f9").fill();
      docPdf.moveTo(marginX, yHead).lineTo(rightX, yHead).strokeColor("#cbd5e1").lineWidth(0.6).stroke();
      docPdf.moveTo(marginX, yHead + 22).lineTo(rightX, yHead + 22).strokeColor("#cbd5e1").lineWidth(0.6).stroke();

      docPdf.font("Helvetica-Bold").fontSize(8.5).fillColor("#1e293b");
      docPdf.text("Data", marginX + 10, yHead + 7);
      docPdf.text("Profissional", marginX + 95, yHead + 7);
      docPdf.text("Serviço", marginX + 305, yHead + 7);
      docPdf.text("Valor", rightX - 85, yHead + 7, { align: "right", width: 75 });
    };

    drawHeader();
    let y = 216;
    const rowH = 19;

    itens.forEach((item, idx) => {
      if (y > 745) {
        docPdf.addPage();
        drawHeader();
        y = 216;
      }

      if (idx % 2 === 1) {
        docPdf.rect(marginX, y, contentWidth, rowH).fillColor("#f8fafc").fill();
      }

      const serv = resolverNomeServicoPlantao(item, fatComPaciente);
      const vlr = calcularValorItem(item);

      docPdf.font("Helvetica").fontSize(8.5).fillColor("#334155");
      docPdf.text(formatarDataBR(item.data), marginX + 10, y + 6);
      docPdf.text(item.nomeProfissional || item.profissional || "-", marginX + 95, y + 6, { width: 200 });
      docPdf.text(serv, marginX + 305, y + 6, { width: 125 });
      docPdf.text(formatarMoeda(vlr), rightX - 85, y + 6, { align: "right", width: 75 });

      y += rowH;
      docPdf.moveTo(marginX, y).lineTo(rightX, y).strokeColor("#e2e8f0").lineWidth(0.5).stroke();
    });

    // Linha de TOTAL (estilo idêntico ao sistema web)
    if (y > 755) {
      docPdf.addPage();
      drawHeader();
      y = 216;
    }
    docPdf.rect(marginX, y, contentWidth, 24).fillColor("#f1f5f9").fill();
    docPdf.moveTo(marginX, y).lineTo(rightX, y).strokeColor("#cbd5e1").lineWidth(0.8).stroke();
    docPdf.moveTo(marginX, y + 24).lineTo(rightX, y + 24).strokeColor("#cbd5e1").lineWidth(0.8).stroke();

    docPdf.font("Helvetica-Bold").fontSize(9).fillColor("#0f172a");
    docPdf.text("TOTAL", marginX + 305, y + 8);
    docPdf.text(formatarMoeda(fat.valorTotal), rightX - 85, y + 8, { align: "right", width: 75 });

    // Rodapé sem quebra de página extra
    const range = docPdf.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      docPdf.switchToPage(i);
      docPdf.font("Helvetica").fontSize(7.5).fillColor("#94a3b8")
        .text(`VALLIDARE GESTAO MEDICA E AUDITORIA EIRELI • Página ${i + 1} de ${range.count}`, marginX, 795, {
          align: "center",
          width: contentWidth,
          lineBreak: false
        });
    }

    docPdf.end();
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 8. solicitarCracha
exports.solicitarCracha = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST" });
  if (!auth(req, res)) return;
  const { nomeFuncionario } = req.body;
  if (!nomeFuncionario) return res.status(400).json({ erro: "Campo obrigatorio" });
  const ref = await db.collection("solicitacoes_cracha").add({
    nomeFuncionario,
    status: "pendente",
    criadoEm: admin.firestore.FieldValue.serverTimestamp()
  });
  return res.status(201).json({ status: "sucesso", idSolicitacao: ref.id });
});



// ==========================================
// FUNÇÕES DE ESCRITA - ASSISTENTE VAL
// ==========================================

// Helper para formatar a resposta no mesmo padrão de dadosPaciente
function formatarRespostaPaciente(id, p) {
  const end = p.endereco || {};
  const informacoesChegada = String(end.logisticaChegada || p.logisticaChegada || "").trim();
  const listaOcorrencias = Array.isArray(p.ocorrencias) ? p.ocorrencias : [];

  const informacoesClinicas = listaOcorrencias
    .map(item => {
      let dataFmt = item.data || "";
      if (dataFmt.includes("-")) {
        const partes = dataFmt.split("T")[0].split("-");
        if (partes.length === 3) {
          dataFmt = `${partes[2].padStart(2, "0")}/${partes[1].padStart(2, "0")}/${partes[0]}`;
        }
      }
      const profNome = item.profissionalNome || item.nomeProfissional || "";
      const profissional = profNome.trim() ? profNome.trim() : "Nenhum";
      const descricao = String(item.descricao || item.relato || item.motivo || "").trim();
      const status = item.status || (item.bloquearProfissional ? "Bloqueado" : "Registrado");
      let rawDate = item.data || "";
      let timeVal = new Date(rawDate).getTime();
      if (isNaN(timeVal)) timeVal = 0;
      return { data: dataFmt, profissional, descricao, status, _time: timeVal };
    })
    .sort((a, b) => b._time - a._time)
    .map(({ _time, ...resto }) => resto);

  return {
    id: id,
    nomeCompleto: p.nome || "Sem Nome",
    dataNascimento: p.dataNascimento || p.nascimento || "Nao informada",
    endereco: {
      logradouro: end.rua || end.logradouro || "",
      numero: end.numero || "",
      complemento: end.complemento || "",
      bairro: end.bairro || p.bairro || "",
      cidade: end.cidade || "Rio de Janeiro",
      uf: end.estado || end.uf || "RJ",
      cep: end.cep || ""
    },
    informacoesChegada,
    informacoesClinicas
  };
}

// 1. POST atualizarEnderecoPaciente
exports.atualizarEnderecoPaciente = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST" });
  if (!auth(req, res)) return;

  const body = req.body || {};
  const id = body.id;
  if (!id || typeof id !== "string" || !id.trim()) {
    return res.status(400).json({ status: "erro", mensagem: "id é obrigatório" });
  }

  try {
    const docRef = db.collection("pacientes").doc(id.trim());
    const doc = await docRef.get();
    if (!doc.exists) {
      return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado" });
    }

    const p = doc.data();
    const endAtual = Object.assign({}, p.endereco || {});
    const alteracoes = [];

    // Tratar campos de endereço
    if (body.endereco && typeof body.endereco === "object") {
      const novosCampos = body.endereco;
      
      const mapaCampos = [
        { chaveCorpo: "logradouro", chaveBanco: "rua", label: "Logradouro" },
        { chaveCorpo: "numero", chaveBanco: "numero", label: "Número" },
        { chaveCorpo: "complemento", chaveBanco: "complemento", label: "Complemento" },
        { chaveCorpo: "bairro", chaveBanco: "bairro", label: "Bairro" },
        { chaveCorpo: "cidade", chaveBanco: "cidade", label: "Cidade" },
        { chaveCorpo: "uf", chaveBanco: "estado", label: "UF" },
        { chaveCorpo: "cep", chaveBanco: "cep", label: "CEP" }
      ];

      mapaCampos.forEach(({ chaveCorpo, chaveBanco, label }) => {
        if (novosCampos[chaveCorpo] !== undefined && novosCampos[chaveCorpo] !== null) {
          const valAntigo = String(endAtual[chaveBanco] || endAtual[chaveCorpo] || "").trim();
          const valNovo = String(novosCampos[chaveCorpo]).trim();
          if (valAntigo !== valNovo) {
            alteracoes.push(`${label}: "${valAntigo}" -> "${valNovo}"`);
            endAtual[chaveBanco] = valNovo;
            if (chaveBanco === "rua") endAtual.logradouro = valNovo;
            if (chaveBanco === "estado") endAtual.uf = valNovo;
          }
        }
      });
    }

    // Tratar informações de chegada / logística
    if (body.informacoesChegada !== undefined && body.informacoesChegada !== null) {
      const textoChegadaNovo = String(body.informacoesChegada).trim();
      const textoChegadaAtual = String(endAtual.logisticaChegada || p.logisticaChegada || "").trim();
      const modo = (body.modoChegada || "acrescentar").toLowerCase().trim();

      let textoFinal = "";
      if (modo === "substituir") {
        textoFinal = textoChegadaNovo;
        alteracoes.push(`Logística de Chegada (substituição): "${textoChegadaAtual}" -> "${textoFinal}"`);
      } else {
        textoFinal = textoChegadaAtual ? `${textoChegadaAtual}\\n${textoChegadaNovo}` : textoChegadaNovo;
        alteracoes.push(`Logística de Chegada (acrescentado): "${textoChegadaNovo}"`);
      }
      endAtual.logisticaChegada = textoFinal;
    }

    if (alteracoes.length === 0) {
      return res.json({
        status: "sucesso",
        mensagem: "Nenhuma alteração necessária",
        paciente: formatarRespostaPaciente(doc.id, p)
      });
    }

    // Atualizar no Firestore
    await docRef.update({
      endereco: endAtual,
      updatedAt: new Date().toISOString()
    });

    // Registrar auditoria
    await db.collection("LogsAuditoria").add({
      documentId: doc.id,
      collection: "pacientes",
      userId: "Val (assistente)",
      action: "UPDATE",
      description: `Atualização de Endereço/Logística: ${alteracoes.join("; ")}`,
      timestamp: new Date().toISOString()
    });

    // Buscar dados atualizados
    const docAtualizado = await docRef.get();
    return res.json({
      status: "sucesso",
      paciente: formatarRespostaPaciente(doc.id, docAtualizado.data())
    });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 2. POST adicionarInformacaoClinica
exports.adicionarInformacaoClinica = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST" });
  if (!auth(req, res)) return;

  const body = req.body || {};
  const id = body.id;
  if (!id || typeof id !== "string" || !id.trim()) {
    return res.status(400).json({ status: "erro", mensagem: "id é obrigatório" });
  }

  const descricao = body.descricao;
  if (!descricao || typeof descricao !== "string" || !descricao.trim()) {
    return res.status(400).json({ status: "erro", mensagem: "descricao é obrigatória e não pode ser vazia" });
  }

  try {
    const docRef = db.collection("pacientes").doc(id.trim());
    const doc = await docRef.get();
    if (!doc.exists) {
      return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado" });
    }

    const p = doc.data();
    const ocorrenciasAtuais = Array.isArray(p.ocorrencias) ? [...p.ocorrencias] : [];

    // Tratar data (padrão hoje no fuso America/Sao_Paulo)
    let dataFormatada = "";
    if (body.data && typeof body.data === "string" && body.data.trim()) {
      dataFormatada = body.data.trim();
    } else {
      const agoraSP = new Intl.DateTimeFormat("pt-BR", {
        timeZone: "America/Sao_Paulo",
        day: "2-digit",
        month: "2-digit",
        year: "numeric"
      }).format(new Date());
      dataFormatada = agoraSP;
    }

    // Converter para formato YYYY-MM-DD para salvar no array de ocorrencias mantendo padrão do banco
    let dataIso = "";
    if (dataFormatada.includes("/")) {
      const [dia, mes, ano] = dataFormatada.split("/");
      dataIso = `${ano}-${mes.padStart(2, "0")}-${dia.padStart(2, "0")}`;
    } else {
      dataIso = dataFormatada;
    }

    const profissional = (body.profissional && String(body.profissional).trim())
      ? String(body.profissional).trim()
      : "Administrativa / Geral";

    const novoIdOcorrencia = `oco-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

    const novoRegistroBanco = {
      id: novoIdOcorrencia,
      data: dataIso,
      profissionalId: "",
      profissionalNome: profissional,
      descricao: descricao.trim(),
      bloquearProfissional: false,
      status: "Registrado"
    };

    ocorrenciasAtuais.push(novoRegistroBanco);

    // Gravar no paciente
    await docRef.update({
      ocorrencias: ocorrenciasAtuais,
      updatedAt: new Date().toISOString()
    });

    // Registrar na coleção LogsAuditoria
    const resumoDescricao = descricao.trim().length > 60 
      ? descricao.trim().substring(0, 60) + "..." 
      : descricao.trim();

    await db.collection("LogsAuditoria").add({
      documentId: doc.id,
      collection: "pacientes",
      userId: "Val (assistente)",
      action: "UPDATE",
      description: `Nova Informação Clínica adicionada (Data: ${dataFormatada}, Profissional: ${profissional}): "${resumoDescricao}"`,
      timestamp: new Date().toISOString()
    });

    return res.json({
      status: "sucesso",
      registro: {
        data: dataFormatada,
        profissional: profissional,
        descricao: descricao.trim(),
        status: "Registrado"
      }
    });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});


// =====================================================================
// FUNÇÕES DE LEITURA ESTRITA DE BOLETOS (AGENTE)
// =====================================================================

// 8. buscarBoleto
exports.buscarBoleto = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const termoPaciente = norm(req.query.paciente);
  const faturaId = req.query.faturaId ? String(req.query.faturaId).trim() : "";

  try {
    let faturasDocs = [];

    if (faturaId) {
      const docDirect = await db.collection("faturas_pacientes").doc(faturaId).get();
      if (docDirect.exists) {
        faturasDocs.push(docDirect);
      }
    } else {
      const snap = await db.collection("faturas_pacientes").get();
      faturasDocs = snap.docs;
    }

    // Cache simples de pacientes para enriquecer com responsavelFinanceiro
    const pacientesSnap = await db.collection("pacientes").get();
    const pacientesMap = new Map();
    pacientesSnap.forEach(pDoc => {
      pacientesMap.set(pDoc.id, pDoc.data());
    });

    const resultados = [];

    for (const doc of faturasDocs) {
      const d = doc.data();
      const pacIdTmp = d.idPaciente || d.pacienteId || "";
      const pacObjTmp = pacientesMap.get(pacIdTmp) || {};
      const pacNome = d.nomePaciente || d.pacienteNome || pacObjTmp.nome || d.clienteNome || "";
      const respNomeTmp = pacObjTmp.nomeResponsavel || d.nomeResponsavel || d.pagadorNome || "";

      // Filtro por paciente (ou responsavel vinculado) se fornecido
      if (termoPaciente && !norm(pacNome).includes(termoPaciente) && !norm(respNomeTmp).includes(termoPaciente)) {
        continue;
      }

      const cobranca = d.cobrancaInter || {};
      const nossoNum = d.nossoNumero || cobranca.nossoNumero || "";
      const codSol = d.codigoSolicitacao || cobranca.codigoSolicitacao || "";
      const linhaDig = d.linhaDigitavel || cobranca.linhaDigitavel || "";

      // Considera boleto se tiver nossoNumero, codigoSolicitacao ou linha digitavel
      if (!nossoNum && !codSol && !linhaDig) {
        continue;
      }

      // Formatacao do vencimento (DD/MM/AAAA)
      const rawVenc = d.dataVencimento || cobranca.dataVencimento || d.vencimento || "";
      let vencimentoFormatado = formatarDataBR(rawVenc);

      // Status
      const statusBoleto = d.situacaoInter || cobranca.status || d.statusPagamento || d.status || "Pendente";

      // Valor
      const valorTotal = Number(d.valorTotalFatura ?? d.valorTotal ?? 0);

      // Dados do Responsavel Financeiro do Paciente (se houver)
      const pacId = d.idPaciente || d.pacienteId || "";
      const pacData = pacientesMap.get(pacId) || Array.from(pacientesMap.values()).find(p => norm(p.nome) === norm(pacNome));

      let responsavelFinanceiro = null;
      if (pacData) {
        const respNome = pacData.nomeResponsavel || pacData.responsavelFinanceiro?.nome;
        const respTel = pacData.telefoneResponsavel || pacData.telefoneResponsavel2 || pacData.responsavelFinanceiro?.whatsapp || pacData.telefone;

        if (respNome || respTel) {
          const telLimpo = respTel ? String(respTel).replace(/\D/g, "") : "";
          responsavelFinanceiro = {
            nome: respNome || "Não informado",
            tratamento: "Sr./Sra.",
            whatsapp: telLimpo || ""
          };
        }
      }

      const itemBoleto = {
        id: doc.id,
        paciente: pacNome,
        faturaId: doc.id,
        numeroFatura: d.numeroFatura || doc.id,
        mesReferencia: d.mesReferencia || (d.dataEmissao ? String(d.dataEmissao).slice(0, 7) : ""),
        valor: valorTotal,
        vencimento: vencimentoFormatado,
        status: statusBoleto,
        linhaDigitavel: linhaDig,
        nossoNumero: nossoNum,
        codigoSolicitacao: codSol
      };

      if (responsavelFinanceiro) {
        itemBoleto.responsavelFinanceiro = responsavelFinanceiro;
      }

      resultados.push(itemBoleto);
    }

    // Ordenar do mais recente para o mais antigo pelo mesReferencia ou id
    resultados.sort((a, b) => {
      const mesA = String(a.mesReferencia || "");
      const mesB = String(b.mesReferencia || "");
      if (mesA !== mesB) return mesB.localeCompare(mesA);
      return String(b.numeroFatura).localeCompare(String(a.numeroFatura));
    });

    return res.json({ status: "sucesso", resultados });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 9. baixarBoleto
exports.baixarBoleto = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ erro: "Use GET" });
  if (!auth(req, res)) return;

  const id = req.query.id ? String(req.query.id).trim() : "";
  if (!id) return res.status(400).json({ status: "erro", mensagem: "id obrigatorio" });

  try {
    let faturaDoc = await db.collection("faturas_pacientes").doc(id).get();

    // Se nao achou por ID direto, tenta por nossoNumero ou codigoSolicitacao (raiz e cobrancaInter)
    if (!faturaDoc.exists) {
      const camposBusca = ["nossoNumero", "cobrancaInter.nossoNumero", "codigoSolicitacao", "cobrancaInter.codigoSolicitacao"];
      for (const campo of camposBusca) {
        const q = await db.collection("faturas_pacientes").where(campo, "==", id).limit(1).get();
        if (!q.empty) {
          faturaDoc = q.docs[0];
          break;
        }
      }
    }

    if (!faturaDoc || !faturaDoc.exists) {
      return res.status(404).json({ status: "erro", mensagem: "Boleto ainda não gerado" });
    }

    const d = faturaDoc.data();
    const pdfBase64 =
      d.pdfBase64 ||
      d.cobrancaInter?.pdfBase64 ||
      d.cobrancaInter?.pdf ||
      d.pdfBoleto ||
      "";

    if (!pdfBase64) {
      return res.status(404).json({ status: "erro", mensagem: "Boleto ainda não gerado" });
    }

    // Resolve nome do paciente para incluir no nome do arquivo
    let nomePacArquivo = d.nomePaciente || d.pacienteNome || "";
    const pacIdRef = d.idPaciente || d.pacienteId || "";
    if (!nomePacArquivo && pacIdRef) {
      try {
        const pSnap = await db.collection("pacientes").doc(pacIdRef).get();
        if (pSnap.exists) nomePacArquivo = pSnap.data().nome || "";
      } catch (e) {}
    }
    const slugPac = nomePacArquivo
      ? "_" + nomePacArquivo.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "")
      : "";
    const numBoleto = d.nossoNumero || d.cobrancaInter?.nossoNumero || d.numeroFatura || id;

    const pdfBuffer = Buffer.from(pdfBase64.replace(/^data:application\/pdf;base64,/, ""), "base64");
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="Boleto${slugPac}_${numBoleto}.pdf"`);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});


// =========================================================================
// SINCRONIZACAO ATIVA DE BOLETO (BANCO INTER V3)


// =========================================================================
// SINCRONIZACAO ATIVA DE BOLETO (BANCO INTER V3) - 2ND GEN
// =========================================================================
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { obterBearerToken, chamadaApiInter } = require("./inter-api");

exports.emitirBoletoInter = onCall({ region: "southamerica-east1", secrets: ["INTER_CERT", "INTER_KEY", "INTER_CLIENT_ID", "INTER_CLIENT_SECRET"] }, async (request) => {
  const d = request.data || {};
  const valorNum = Number(parseFloat(String(d.valorNominal ?? d.valor ?? 0).replace(",", ".")).toFixed(2));
  const dataVenc = String(d.dataVencimento || "").trim();
  const pag = d.pagador || {};
  const docLimpo = String(pag.cpfCnpj || d.clienteDocumento || "").replace(/\D/g, "");
  const nomePag = String(pag.nome || d.clienteNome || "Cliente").trim().substring(0, 100);
  if (!valorNum || valorNum <= 0 || !dataVenc || docLimpo.length < 11) {
    throw new HttpsError("invalid-argument", "Dados obrigatorios invalidos (valor, vencimento ou CPF/CNPJ).");
  }
  const semMulta30 = d.semMulta30Dias !== false;
  const numDias = semMulta30 ? 30 : (Number(d.numDiasAgenda) || 60);
  const seuNum = String(d.seuNumero || d.faturaId || ("FAT" + Date.now())).replace(/[^a-zA-Z0-9-]/g, "").substring(0, 15);
  const cepLimpo = String(pag.cep || "22250040").replace(/\D/g, "").padEnd(8, "0").substring(0, 8);
  const payload = {
    seuNumero: seuNum,
    valorNominal: valorNum,
    dataVencimento: dataVenc,
    numDiasAgenda: numDias,
    pagador: {
      cpfCnpj: docLimpo,
      tipoPessoa: docLimpo.length > 11 ? "JURIDICA" : "FISICA",
      nome: nomePag,
      endereco: String(pag.endereco || "Rua Principal").substring(0, 100),
      bairro: String(pag.bairro || "Centro").substring(0, 60),
      cidade: String(pag.cidade || "Rio de Janeiro").substring(0, 60),
      uf: String(pag.uf || "RJ").substring(0, 2).toUpperCase(),
      cep: cepLimpo
    },
    mensagem: {
      linha1: String(d.mensagem || d.descricao || ("Cobranca Ref. " + seuNum)).substring(0, 78),
      ...(semMulta30 ? { linha2: "Recebimento autorizado sem multa/juros em ate 30 dias." } : {})
    }
  };
  if (semMulta30) {
    payload.multa = { codigo: "NAOTEMMULTA" };
    payload.mora = { codigo: "ISENTO" };
  }
  const token = await obterBearerToken();
  const resp = await chamadaApiInter("POST", "/cobranca/v3/cobrancas", payload, token);
  if (!resp.success) {
    const msg = resp.data?.detail || resp.data?.title || resp.data?.mensagem || JSON.stringify(resp.data);
    throw new HttpsError("internal", "Erro Banco Inter: " + msg);
  }
  const codSol = resp.data?.codigoSolicitacao || "";
  let nossoNumero = resp.data?.nossoNumero || "";
  let linhaDigitavel = resp.data?.linhaDigitavel || "";
  let codigoBarras = resp.data?.codigoBarras || "";
  let pixCopiaECola = resp.data?.pixCopiaECola || "";
  let pdfBase64 = null;
  if (codSol) {
    await new Promise(r => setTimeout(r, 1500));
    const det = await chamadaApiInter("GET", `/cobranca/v3/cobrancas/${codSol}`, null, token);
    if (det.success) {
      const b = det.data?.boleto || det.data?.cobranca || det.data || {};
      const p = det.data?.pix || det.data || {};
      nossoNumero = b.nossoNumero || nossoNumero;
      linhaDigitavel = b.linhaDigitavel || linhaDigitavel;
      codigoBarras = b.codigoBarras || codigoBarras;
      pixCopiaECola = p.pixCopiaECola || pixCopiaECola;
    }
    const pdfResp = await chamadaApiInter("GET", `/cobranca/v3/cobrancas/${codSol}/pdf`, null, token);
    if (pdfResp.success) {
      pdfBase64 = pdfResp.data?.pdf || pdfResp.data?.pdfBase64 || null;
    }
  }
  return {
    sucesso: true,
    codigoSolicitacao: codSol,
    nossoNumero,
    linhaDigitavel,
    codigoBarras,
    pixCopiaECola,
    pdfBase64,
    valorNominal: valorNum,
    dataVencimento: dataVenc,
    semMulta30Dias: semMulta30,
    situacaoInter: "A_RECEBER"
  };
});

exports.consultarStatusBoletoInter = onCall({ region: "southamerica-east1", secrets: ["INTER_CERT", "INTER_KEY", "INTER_CLIENT_ID", "INTER_CLIENT_SECRET"] }, async (request) => {
  const { codigoSolicitacao, nossoNumero, faturaId } = request.data || {};
  let codSol = (codigoSolicitacao || "").trim();
  let fatDocRef = null;

  try {
    // 1. Localizar o documento da fatura se faturaId foi enviado
    if (faturaId) {
      const doc = await db.collection("faturas_pacientes").doc(faturaId).get();
      if (doc.exists) {
        fatDocRef = doc.ref;
        const d = doc.data() || {};
        if (!codSol) {
          codSol = (d.codigoSolicitacao || d.cobrancaInter?.codigoSolicitacao || "").trim();
        }
      }
    }

    // 2. Se ainda nao temos o codigoSolicitacao mas temos o nossoNumero, buscar no Firestore
    if (!codSol && nossoNumero) {
      const q = await db.collection("faturas_pacientes").where("cobrancaInter.nossoNumero", "==", String(nossoNumero)).limit(1).get();
      if (!q.empty) {
        fatDocRef = q.docs[0].ref;
        codSol = (q.docs[0].data().codigoSolicitacao || q.docs[0].data().cobrancaInter?.codigoSolicitacao || "").trim();
      }
    }

    if (!codSol) {
      throw new HttpsError("invalid-argument", "Codigo de solicitacao (UUID) nao localizado para esta cobranca.");
    }

    // 3. Autenticar no Inter via mTLS e consultar cobranca v3
    const token = await obterBearerToken();
    const dadosInter = await chamadaApiInter("GET", `/cobranca/v3/cobrancas/${codSol}`, null, token);

    // 4. Mapear status retornado pelo Inter
    // Normalização aprofundada da API v3 do Inter
    const payloadReal = dadosInter.data || dadosInter;
    const cobranca = payloadReal.cobranca || payloadReal;

    const situacao = (cobranca.situacao || payloadReal.situacao || "").toUpperCase();
    const valorRecebido = Number(cobranca.valorTotalRecebido || payloadReal.valorTotalRecebido || 0);
    const temPagamento = Array.isArray(cobranca.pagamentos || payloadReal.pagamentos) && (cobranca.pagamentos || payloadReal.pagamentos).length > 0;

    let statusNormalizado = "pendente";

    if (["PAGO", "RECEBIDO", "LIQUIDADO", "COMPENSADO", "MARCADO_RECEBIDO"].includes(situacao) || valorRecebido > 0 || temPagamento) {
      statusNormalizado = "pago";
    } else if (["EXPIRADO", "CANCELADO", "BAIXADO"].includes(situacao)) {
      statusNormalizado = "vencido";
    }

    // 5. Atualizar Firestore de forma atomica
    if (fatDocRef && statusNormalizado === "pago") {
      await fatDocRef.update({
        status: "Pago",
        situacaoBoleto: situacao,
        dataPagamento: dadosInter.dataHoraSituacao || new Date().toISOString(),
        valorPago: dadosInter.valorTotalRecebido || dadosInter.cobranca?.valorTotalRecebido || null,
        atualizadoEm: new Date().toISOString()
      });
    } else if (fatDocRef) {
      await fatDocRef.update({
        situacaoBoleto: situacao,
        atualizadoEm: new Date().toISOString()
      });
    }

    return {
      sucesso: true,
      status: statusNormalizado,
      situacaoInter: situacao,
      codigoSolicitacao: codSol,
      dados: dadosInter
    };

  } catch (err) {
    console.error("[consultarStatusBoletoInter] Erro:", err);
    if (err instanceof HttpsError) throw err;
    throw new HttpsError("internal", err.message || "Erro ao consultar Banco Inter.");
  }
});


// =========================================================================
// ENDPOINT HTTP EXCLUSIVO PARA AGENTE VALL CONSULTAR PAGAMENTO
// =========================================================================
const { onRequest } = require("firebase-functions/v2/https");

exports.consultarBoletoVall = onRequest({
  region: "southamerica-east1",
  secrets: ["INTER_CERT", "INTER_KEY", "INTER_CLIENT_ID", "INTER_CLIENT_SECRET"]
}, async (req, res) => {
  if (req.method !== "POST" && req.method !== "GET") {
    return res.status(405).json({ status: "erro", mensagem: "Metodo nao permitido. Use POST ou GET." });
  }

  // Valida o mesmo Bearer Token padrao da Vall
  if (!auth(req, res)) return;

  const params = req.method === "POST" ? req.body : req.query;
  const { codigoSolicitacao, nossoNumero, faturaId } = params || {};

  let codSol = (codigoSolicitacao || "").trim();
  let fatDocRef = null;

  try {
    // 1. Se informou faturaId, recupera direto do Firestore
    if (faturaId) {
      const doc = await db.collection("faturas_pacientes").doc(faturaId).get();
      if (doc.exists) {
        fatDocRef = doc.ref;
        codSol = (doc.data().codigoSolicitacao || doc.data().cobrancaInter?.codigoSolicitacao || "").trim();
      }
    }

    // 2. Busca por nossoNumero se nao tiver codigoSolicitacao
    if (!codSol && nossoNumero) {
      const q = await db.collection("faturas_pacientes").where("nossoNumero", "==", String(nossoNumero).trim()).limit(1).get();
      if (!q.empty) {
        fatDocRef = q.docs[0].ref;
        codSol = (q.docs[0].data().codigoSolicitacao || q.docs[0].data().cobrancaInter?.codigoSolicitacao || "").trim();
      }
    }

    if (!codSol) {
      return res.status(400).json({
        status: "erro",
        mensagem: "Nenhum codigoSolicitacao informado ou encontrado para os parametros fornecidos."
      });
    }

    // 3. Consulta no Banco Inter via mTLS
    const token = await obterBearerToken();
    const dadosInter = await chamadaApiInter("GET", `/cobranca/v3/cobrancas/${codSol}`, null, token);

    const payloadReal = dadosInter.data || dadosInter;
    const cobranca = payloadReal.cobranca || payloadReal;

    const situacao = (cobranca.situacao || payloadReal.situacao || "").toUpperCase();
    const valorRecebido = Number(cobranca.valorTotalRecebido || payloadReal.valorTotalRecebido || 0);
    const temPagamento = Array.isArray(cobranca.pagamentos || payloadReal.pagamentos) && (cobranca.pagamentos || payloadReal.pagamentos).length > 0;

    const isPago = ["PAGO", "RECEBIDO", "LIQUIDADO", "COMPENSADO", "MARCADO_RECEBIDO"].includes(situacao) || valorRecebido > 0 || temPagamento;
    const isVencido = ["EXPIRADO", "CANCELADO", "BAIXADO"].includes(situacao);

    // 4. Se estiver pago e tiver fatura vinculada, ja reconcilia no Firestore
    if (fatDocRef && isPago) {
      await fatDocRef.update({
        status: "pago",
        statusPagamento: "pago",
        dataLiquidacao: cobranca.dataSituacao || new Date().toISOString().split("T")[0],
        valorRecebidoInter: valorRecebido || cobranca.valorNominal || null,
        origemRecebimento: cobranca.origemRecebimento || "BOLETO",
        atualizadoEm: new Date().toISOString()
      });
    }

    return res.status(200).json({
      status: "sucesso",
      pago: isPago,
      vencido: isVencido,
      situacao: situacao,
      valorNominal: cobranca.valorNominal || null,
      valorRecebido: valorRecebido,
      dataPagamento: cobranca.dataSituacao || null,
      origem: cobranca.origemRecebimento || null,
      mensagem: isPago 
        ? "Pagamento liquidado com sucesso no Banco Inter." 
        : isVencido 
          ? "Boleto vencido/cancelado sem confirmacao de pagamento." 
          : "Boleto emitido e aguardando liquidacao/compensacao."
    });

  } catch (error) {
    console.error("[consultarBoletoVall] Erro:", error.message);
    return res.status(500).json({
      status: "erro",
      mensagem: error.message
    });
  }
});


// ============================================================================
// INTEGRAÇÃO TECO: CONSULTA DUPLA POR CPF E CADASTRO/ATUALIZAÇÃO COM ANEXOS
// ============================================================================
const STORAGE_BUCKET_SISTEMA = "gen-lang-client-0242962167.firebasestorage.app";

function calcularIdadeAnos(dataNascBr) {
  if (!dataNascBr || typeof dataNascBr !== "string") return "";
  const p = dataNascBr.split("/");
  if (p.length !== 3) return "";
  const dia = parseInt(p[0], 10);
  const mes = parseInt(p[1], 10) - 1;
  const ano = parseInt(p[2], 10);
  if (isNaN(dia) || isNaN(mes) || isNaN(ano)) return "";
  const hoje = new Date();
  let idade = hoje.getFullYear() - ano;
  const m = hoje.getMonth() - mes;
  if (m < 0 || (m === 0 && hoje.getDate() < dia)) idade--;
  return idade >= 0 && idade < 120 ? idade : "";
}

function dataBrParaIso(dataNascBr) {
  if (!dataNascBr || typeof dataNascBr !== "string") return "";
  const p = dataNascBr.trim().split("/");
  if (p.length === 3 && p[2].length === 4) {
    return `${p[2]}-${p[1].padStart(2, "0")}-${p[0].padStart(2, "0")}`;
  }
  return dataNascBr;
}

function normalizarTipoContaSistema(tipo) {
  const t = norm(tipo);
  if (t.includes("poup")) return "poupanca";
  if (t.includes("pag")) return "pagamento";
  if (t.includes("corr")) return "corrente";
  return "";
}

function normalizarTipoAnexoSistema(tipo) {
  const t = norm(tipo);
  if (t.includes("perfil") || t.includes("retrato") || t.includes("rosto") || t.includes("selfie")) return "Foto de Perfil";
  if (t.includes("identidade") || t.includes("rg") || t.includes("cnh") || t.includes("coren")) return "Identidade";
  if (t.includes("resid") || t.includes("comprovante") || t.includes("endereco")) return "Comprovante de residência";
  if (t.includes("vacina")) return "Vacinas";
  if (t.includes("certif") || t.includes("diploma") || t.includes("curso")) return "Certificado";
  if (t.includes("form") || t.includes("ficha")) return "Formulário";
  return "Outros";
}

async function buscarProfissionaisPorCpf(cpfInput) {
  const digitos = String(cpfInput || "").replace(/\D/g, "");
  if (digitos.length !== 11) return [];
  const formatado = formatarCPF(digitos);
  const encontradosMap = new Map();

  const snapIn = await db.collection("profissionais").where("cpf", "in", [digitos, formatado]).get();
  snapIn.forEach(doc => encontradosMap.set(doc.id, { id: doc.id, ref: doc.ref, data: doc.data() }));

  // Varredura complementar para CPFs salvos com espaços ou máscara irregular
  if (encontradosMap.size === 0) {
    const allSnap = await db.collection("profissionais").get();
    allSnap.forEach(doc => {
      const d = doc.data();
      const dCpf = String(d.cpf || "").replace(/\D/g, "");
      if (dCpf === digitos) {
        encontradosMap.set(doc.id, { id: doc.id, ref: doc.ref, data: d });
      }
    });
  }

  return Array.from(encontradosMap.values());
}

// Consulta obrigatória por CPF (Etapa 1 da Regra de Ouro)
exports.consultarProfissionalPorCpf = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "GET") return res.status(405).json({ status: "erro", mensagem: "Use GET" });
  if (!auth(req, res)) return;

  const cpfDigitos = String(req.query.cpf || "").replace(/\D/g, "");
  if (cpfDigitos.length !== 11) {
    return res.status(400).json({ status: "erro", mensagem: "CPF inválido. Informe 11 dígitos." });
  }

  try {
    const matches = await buscarProfissionaisPorCpf(cpfDigitos);
    return res.status(200).json({
      status: "sucesso",
      cpfConsultado: formatarCPF(cpfDigitos),
      encontrado: matches.length > 0,
      totalEncontrados: matches.length,
      registros: matches.map(m => ({
        id: m.id,
        nome: m.data.nome || "",
        cpf: m.data.cpf || "",
        profissao: m.data.profissao || m.data.especialidade || "",
        conselho: m.data.conselho || "",
        telefone: m.data.telefone || "",
        status: m.data.status || "Ativo",
        totalAnexos: Array.isArray(m.data.documentosAnexos) ? m.data.documentosAnexos.length : 0
      }))
    });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// Gravação com revalidação dupla de CPF + Upload dos anexos no Storage (Etapa 2 da Regra de Ouro)
exports.salvarProfissionalComAnexos = functions.region("southamerica-east1").runWith({ timeoutSeconds: 60, memory: "512MB" }).https.onRequest(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ status: "erro", mensagem: "Use POST" });
  if (!auth(req, res)) return;

  try {
    const { dados, anexos, operacaoSolicitada, profissionalIdExistente } = req.body || {};
    const dp = dados?.dadosPessoais || {};
    const end = dados?.endereco || {};
    const fin = dados?.financeiro || {};

    let cpfDigitos = String(dp.cpfSomenteDigitos || dp.cpf || "").replace(/\D/g, "");
    let matches = [];

    if (profissionalIdExistente) {
      const snapProfId = await db.collection("profissionais").doc(String(profissionalIdExistente)).get();
      if (snapProfId.exists) {
        const pd = snapProfId.data() || {};
        matches = [{ id: snapProfId.id, ref: snapProfId.ref, data: pd }];
        if (cpfDigitos.length !== 11) {
          cpfDigitos = String(pd.cpf || "").replace(/\D/g, "");
        }
      }
    }

    if (matches.length === 0 && cpfDigitos.length !== 11 && operacaoSolicitada === "atualizar" && dp.nomeCompleto) {
      const termoProf = norm(dp.nomeCompleto);
      const allProfs = await db.collection("profissionais").get();
      for (const d of allProfs.docs) {
        const pd = d.data() || {};
        if (norm(pd.nome || pd.nomeCompleto).includes(termoProf)) {
          matches.push({ id: d.id, ref: d.ref, data: pd });
        }
      }
      if (matches.length === 1) {
        cpfDigitos = String(matches[0].data.cpf || "").replace(/\D/g, "");
      } else if (matches.length > 1) {
        return res.status(409).json({
          status: "erro_duplicidade",
          mensagem: `Encontrados ${matches.length} profissionais com nome semelhante a "${dp.nomeCompleto}". Informe o CPF para atualizar com segurança.`
        });
      }
    }

    if (cpfDigitos.length !== 11) {
      return res.status(400).json({ status: "erro", mensagem: "CPF obrigatório com 11 dígitos (ou nome exato de profissional já cadastrado) para gravação segura." });
    }
    const cpfFormatado = formatarCPF(cpfDigitos);

    // TRAVA DUPLA: Reconsulta o CPF no Firestore no instante exato da gravação
    if (matches.length === 0) {
      matches = await buscarProfissionaisPorCpf(cpfDigitos);
    }
    if (matches.length > 1) {
      return res.status(409).json({
        status: "erro_duplicidade",
        mensagem: `Existem ${matches.length} cadastros com o CPF ${cpfFormatado}. Unifique no painel antes de atualizar.`,
        ids: matches.map(m => m.id)
      });
    }

    const existente = matches.length === 1 ? matches[0] : null;
    const profId = existente ? existente.id : `prof-${Date.now()}`;
    const profRef = existente ? existente.ref : db.collection("profissionais").doc(profId);
    const oldData = existente ? (existente.data || {}) : {};

    const limparVal = (v) => {
      if (v === null || v === undefined) return "";
      const s = String(v).trim();
      return /^n[ãa]o informado$/i.test(s) ? "" : s;
    };

    function formatarNomeProprioBR(str) {
  if (!str) return "";
  const minusculas = new Set(["da", "das", "de", "do", "dos", "e"]);
  return String(str)
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((palavra, idx) => {
      if (idx > 0 && minusculas.has(palavra)) return palavra;
      return palavra.charAt(0).toUpperCase() + palavra.slice(1);
    })
    .join(" ");
}

const nomeFinal = formatarNomeProprioBR(limparVal(dp.nomeCompleto)) || oldData.nome || "";
    const dataNascBr = limparVal(dp.dataNascimento);
    const dataNascIso = dataNascBr ? dataBrParaIso(dataNascBr) : (oldData.dataNascimento || "");
    const idadeCalc = dataNascBr ? calcularIdadeAnos(dataNascBr) : (oldData.idade || "");

    const profRaw = limparVal(dp.profissao);
    let profissaoEnum = oldData.profissao || "Cuidadora(o)";
    let especialidadeTexto = oldData.especialidade || "Cuidadora";
    if (/t[ée]c/i.test(profRaw)) {
      profissaoEnum = "Téc. Enfermagem";
      especialidadeTexto = "Técnica de Enfermagem";
    } else if (/cuidad/i.test(profRaw)) {
      profissaoEnum = "Cuidadora(o)";
      especialidadeTexto = "Cuidadora";
    }

    const isTitular = fin.titularDaConta === "Não" ? "Não" : (fin.titularDaConta === "Sim" ? "Sim" : (oldData.isTitularConta || "Sim"));
    const tipoContaNorm = normalizarTipoContaSistema(fin.tipoConta) || oldData.dadosBancarios?.tipoConta || "";

    // Upload da Foto de Perfil (profissional_fotos/) e dos Documentos Anexos (profissionais/{id}/)
    let fotoUrlFinal = "";
    const novosAnexos = [];
    if (Array.isArray(anexos) && anexos.length > 0) {
      const bucket = admin.storage().bucket(STORAGE_BUCKET_SISTEMA);
      for (let i = 0; i < anexos.length; i++) {
        const item = anexos[i];
        if (!item || !item.base64) continue;
        const mimeType = item.mimeType || "image/jpeg";
        const ext = mimeType.includes("pdf") ? "pdf" : (mimeType.includes("png") ? "png" : "jpg");
        const baseName = String(item.nomeArquivo || `documento_${i + 1}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, "_");
        const tipoOficial = normalizarTipoAnexoSistema(item.tipo);
        const ehFotoPerfil = tipoOficial === "Foto de Perfil" && !mimeType.includes("pdf");
        const nomeUnico = `${Date.now()}_${i + 1}_${baseName}`;
        const filePath = ehFotoPerfil ? `profissional_fotos/${nomeUnico}` : `profissionais/${profId}/${nomeUnico}`;
        const downloadToken = require("crypto").randomUUID();

        const buffer = Buffer.from(item.base64, "base64");
        const file = bucket.file(filePath);
        await file.save(buffer, {
          metadata: {
            contentType: mimeType,
            metadata: { firebaseStorageDownloadTokens: downloadToken }
          }
        });

        const downloadUrl = `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(filePath)}?alt=media&token=${downloadToken}`;

        if (ehFotoPerfil) {
          fotoUrlFinal = downloadUrl;
          continue;
        }

        novosAnexos.push({
          id: `doc-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`,
          tipo: tipoOficial,
          url: downloadUrl,
          arquivo: downloadUrl,
          nome: nomeUnico,
          nomeArquivo: nomeUnico,
          data: new Date().toISOString()
        });
      }
    }

    const anexosAtuais = Array.isArray(oldData.documentosAnexos) ? oldData.documentosAnexos : [];
    const documentosAnexosFinais = [...anexosAtuais, ...novosAnexos];

    const payloadFirestore = {
      id: profId,
      nome: nomeFinal,
      cpf: cpfFormatado,
      foto: fotoUrlFinal || oldData.foto || "",
      sexo: "Feminino",
      dataNascimento: dataNascIso,
      idade: idadeCalc,
      profissao: profissaoEnum,
      especialidade: especialidadeTexto,
      conselho: limparVal(dp.coren) || oldData.conselho || "",
      telefone: limparVal(dp.telefone) || oldData.telefone || "",
      status: oldData.status || "Ativo",
      ativo: oldData.ativo !== undefined ? oldData.ativo : true,
      createdAt: oldData.createdAt || new Date().toISOString(),
      atualizadoEm: new Date().toISOString(),
      endereco: {
        rua: limparVal(end.logradouro) || oldData.endereco?.rua || "",
        numero: limparVal(end.complementoNumero) || oldData.endereco?.numero || "",
        cep: limparVal(end.cep) || oldData.endereco?.cep || "",
        bairro: limparVal(end.bairro) || oldData.endereco?.bairro || "",
        cidade: limparVal(end.cidade) || oldData.endereco?.cidade || "",
        estado: limparVal(end.estado) || oldData.endereco?.estado || ""
      },
      isTitularConta: isTitular,
      nomeTitularConta: isTitular === "Não" ? (limparVal(fin.nomeTitularTerceiro) || oldData.nomeTitularConta || "") : "",
      dadosBancarios: {
        banco: limparVal(fin.banco) || oldData.dadosBancarios?.banco || "",
        agencia: limparVal(fin.agencia) || oldData.dadosBancarios?.agencia || "",
        conta: limparVal(fin.contaDigito) || oldData.dadosBancarios?.conta || "",
        pix: limparVal(fin.chavePix) || oldData.dadosBancarios?.pix || "",
        tipoConta: tipoContaNorm
      },
      documentosAnexos: documentosAnexosFinais
    };

    await profRef.set(payloadFirestore, { merge: true });

    return res.status(200).json({
      status: "sucesso",
      operacao: existente ? "atualizado" : "criado",
      id: profId,
      nome: nomeFinal,
      cpf: cpfFormatado,
      anexosAdicionados: novosAnexos.length,
      totalAnexos: documentosAnexosFinais.length
    });
  } catch (err) {
    console.error("[salvarProfissionalComAnexos] Erro:", err);
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 9. salvarPacienteComAnexos (Suporta novo cadastro e atualização com múltiplos responsáveis/telefones)
exports.salvarPacienteComAnexos = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ erro: "Use POST" });
  if (!auth(req, res)) return;

  try {
    const { dados, anexos, operacaoSolicitada, pacienteIdExistente } = req.body || {};
    if (!dados || !dados.paciente || !dados.paciente.nomeCompleto) {
      return res.status(400).json({ status: "erro", mensagem: "Nome completo do paciente é obrigatório." });
    }

    const pac = dados.paciente || {};
    const resp = dados.responsavel || {};
    const esc = dados.escala || {};
    const end = dados.endereco || {};
    const listaAnexos = Array.isArray(anexos) ? anexos : [];

    const formatarNome = (str) => {
      if (!str || /^n[ãa]o informado$/i.test(String(str).trim())) return "";
      const min = new Set(["da", "das", "de", "do", "dos", "e"]);
      return String(str).trim().toLowerCase().split(/\s+/)
        .map((p, i) => (i > 0 && min.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
        .join(" ");
    };

    const limpar = (val) => (!val || /^n[ãa]o informado$/i.test(String(val).trim()) ? "" : String(val).trim());

    const normalizarData = (dt) => {
      const s = limpar(dt);
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
      const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
      return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
    };

    const nomeFormatado = formatarNome(pac.nomeCompleto);
    let docRef = null;
    let docAtual = null;
    let isAtualizacao = false;

    if (pacienteIdExistente) {
      const snapId = await db.collection("pacientes").doc(String(pacienteIdExistente)).get();
      if (snapId.exists) {
        docRef = snapId.ref;
        docAtual = snapId.data();
        isAtualizacao = true;
      }
    }

    if (!docRef && operacaoSolicitada === "atualizar") {
      const termoBusca = norm(nomeFormatado);
      const allSnap = await db.collection("pacientes").get();
      for (const d of allSnap.docs) {
        const pd = d.data();
        if (norm(pd.nome || pd.nomeCompleto) === termoBusca || norm(pd.nome || pd.nomeCompleto).includes(termoBusca)) {
          docRef = d.ref;
          docAtual = pd;
          isAtualizacao = true;
          break;
        }
      }
      if (!docRef) {
        return res.status(404).json({ status: "erro", mensagem: `Paciente "${nomeFormatado}" não encontrado para atualização.` });
      }
    }

    const pacienteId = isAtualizacao ? docRef.id : `pac-${Date.now()}`;
    if (!docRef) docRef = db.collection("pacientes").doc(pacienteId);

    const bucket = admin.storage().bucket();
    const anexosSalvos = [];

    for (let i = 0; i < listaAnexos.length; i++) {
      const a = listaAnexos[i];
      if (!a || !a.base64) continue;
      const b64 = String(a.base64).replace(/^data:[^;]+;base64,/, "");
      const buf = Buffer.from(b64, "base64");
      const nomeLimpo = String(a.nomeArquivo || `anexo_${i + 1}.pdf`).replace(/[^a-zA-Z0-9._-]/g, "_");
      const storagePath = `pacientes/${pacienteId}/documentos/${Date.now()}_${i}_${nomeLimpo}`;
      const file = bucket.file(storagePath);

      await file.save(buf, {
        metadata: { contentType: a.mimeType || "application/pdf" },
        public: true
      });

      const urlPublica = `https://storage.googleapis.com/${bucket.name}/${storagePath}`;
      const agoraDoc = new Date().toISOString();
      anexosSalvos.push({
        id: `doc-${Date.now()}-${i}`,
        nome: a.nomeArquivo || nomeLimpo,
        nomeArquivo: a.nomeArquivo || nomeLimpo,
        tipo: a.tipo || "Documento",
        categoria: a.tipo || "Documento",
        descricao: a.descricaoCurta || a.nomeArquivo || nomeLimpo,
        url: urlPublica,
        arquivo: urlPublica,
        storagePath,
        data: agoraDoc,
        adicionadoEm: agoraDoc
      });
    }

    const novosAdicionais = (Array.isArray(resp.responsaveisAdicionais) ? resp.responsaveisAdicionais : [])
      .filter(r => r && (limpar(r.nome) || limpar(r.telefone)))
      .map(r => ({
        nome: formatarNome(r.nome),
        telefone: limpar(r.telefone),
        telefone2: limpar(r.telefone2),
        parentesco: limpar(r.parentesco)
      }));

    const agoraIso = new Date().toISOString();

    if (isAtualizacao && docAtual) {
      const adicionaisAtuais = Array.isArray(docAtual.responsaveisAdicionais) ? docAtual.responsaveisAdicionais : [];
      const adicionaisMesclados = [...adicionaisAtuais];
      for (const novo of novosAdicionais) {
        const idxExist = adicionaisMesclados.findIndex(
          e => norm(e.nome) === norm(novo.nome) && (norm(e.nome) !== "" || e.telefone === novo.telefone)
        );
        if (idxExist >= 0) {
          adicionaisMesclados[idxExist] = {
            nome: novo.nome || adicionaisMesclados[idxExist].nome,
            telefone: novo.telefone || adicionaisMesclados[idxExist].telefone,
            telefone2: novo.telefone2 || adicionaisMesclados[idxExist].telefone2 || "",
            parentesco: novo.parentesco || adicionaisMesclados[idxExist].parentesco || ""
          };
        } else {
          adicionaisMesclados.push(novo);
        }
      }

      const docsMesclados = [...(Array.isArray(docAtual.documentos) ? docAtual.documentos : []), ...anexosSalvos];
      const updatePayload = {
        updatedAt: agoraIso,
        responsaveisAdicionais: adicionaisMesclados,
        documentos: docsMesclados,
        anexos: docsMesclados
      };

      if (limpar(resp.nome)) updatePayload.nomeResponsavel = formatarNome(resp.nome);
      if (limpar(resp.telefone1)) updatePayload.telefoneResponsavel = limpar(resp.telefone1);
      if (limpar(resp.telefone2)) updatePayload.telefoneResponsavel2 = limpar(resp.telefone2);
      if (limpar(resp.parentesco)) updatePayload.parentescoResponsavel = limpar(resp.parentesco);

      await docRef.set(updatePayload, { merge: true });

      return res.status(200).json({
        status: "sucesso",
        operacao: "atualizado",
        id: pacienteId,
        nome: docAtual.nome || nomeFormatado,
        totalResponsaveisAdicionais: adicionaisMesclados.length,
        anexosAdicionados: anexosSalvos.length
      });
    }

    const bairroLimpo = limpar(end.bairro);
    const docPaciente = {
      id: pacienteId,
      nome: nomeFormatado,
      nomeCompleto: nomeFormatado,
      cpf: limpar(pac.cpf),
      dataNascimento: normalizarData(pac.dataNascimento) || limpar(pac.dataNascimento),
      telefone: limpar(pac.telefone),
      email: limpar(resp.emailFaturamento) || limpar(pac.email),
      altura: limpar(pac.altura),
      peso: limpar(pac.peso),
      bairro: bairroLimpo,
      status: "Ativo",
      desativadoEm: null,
      desativadoMotivo: null,
      nomeResponsavel: formatarNome(resp.nome),
      telefoneResponsavel: limpar(resp.telefone1),
      telefoneResponsavel2: limpar(resp.telefone2),
      parentescoResponsavel: limpar(resp.parentesco),
      responsaveisAdicionais: novosAdicionais,
      endereco: {
        rua: limpar(end.logradouro),
        logradouro: limpar(end.logradouro),
        numero: limpar(end.numero),
        complemento: limpar(end.complemento),
        bairro: bairroLimpo,
        cidade: limpar(end.cidade) || "Rio de Janeiro",
        estado: (limpar(end.uf) || "RJ").toUpperCase(),
        uf: (limpar(end.uf) || "RJ").toUpperCase(),
        cep: limpar(end.cep)
      },
      informacoesMedicas: {
        diagnostico: limpar(esc.observacoesClinicas),
        alergias: "",
        medicacoes: "",
        observacoes: limpar(esc.observacoesClinicas),
        historico: limpar(esc.observacoesClinicas)
          ? [{
              data: new Date().toLocaleDateString("pt-BR"),
              profissional: "Admissão / Triagem",
              descricao: limpar(esc.observacoesClinicas),
              status: "Registrado"
            }]
          : []
      },
      planoAtendimento: {
        tipoEscala: limpar(esc.tipoEscalaPrincipal) || "Plantão 24h",
        horarioInicio: limpar(esc.horarioInicio) || "07:00",
        escalasAdicionais: Array.isArray(esc.escalasAdicionais) ? esc.escalasAdicionais : []
      },
      dadosPagamento: {
        responsavelPagamento: limpar(resp.responsavelPagamento),
        cpfCnpjPagador: limpar(resp.cpfCnpjPagador),
        envioFatura: limpar(resp.envioFatura),
        whatsappFaturamento: limpar(resp.whatsappFaturamento),
        emailFaturamento: limpar(resp.emailFaturamento)
      },
      documentos: anexosSalvos,
      anexos: anexosSalvos,
      createdAt: agoraIso,
      criadoEm: agoraIso,
      origemCadastro: "Teco Bot"
    };

    await docRef.set(docPaciente);

    return res.status(200).json({
      status: "sucesso",
      operacao: "cadastrado",
      id: pacienteId,
      nome: docPaciente.nome,
      totalResponsaveisAdicionais: novosAdicionais.length,
      anexosAdicionados: anexosSalvos.length
    });
  } catch (err) {
    console.error("Erro em salvarPacienteComAnexos:", err);
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// 10. migrarPacienteExistente (Corrige documento pac-1796233485015 e limpa duplicidade em profissionais)
exports.migrarPacienteExistente = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (!auth(req, res)) return;
  try {
    const pacRef = db.collection("pacientes").doc("pac-1796233485015");
    const snap = await pacRef.get();
    let atualizado = false;
    if (snap.exists) {
      const d = snap.data();
      const nomeCerto = d.nome || d.nomeCompleto || "Maria da Gloria Reis de Figueiredo";
      await pacRef.set({
        ...d,
        nome: nomeCerto,
        nomeCompleto: nomeCerto,
        bairro: d.bairro || d.endereco?.bairro || "",
        email: d.email || d.faturamento?.emailFaturamento || "",
        nomeResponsavel: d.nomeResponsavel || d.responsavelPrincipal?.nome || "",
        telefoneResponsavel: d.telefoneResponsavel || d.responsavelPrincipal?.telefone1 || "",
        telefoneResponsavel2: d.telefoneResponsavel2 || d.responsavelPrincipal?.telefone2 || "",
        parentescoResponsavel: d.parentescoResponsavel || d.responsavelPrincipal?.parentesco || "",
        informacoesMedicas: d.informacoesMedicas || { diagnostico: "", observacoes: "" },
        planoAtendimento: d.planoAtendimento || { tipoEscala: d.tipoEscalaPrincipal || "Plantão 24h", horarioInicio: d.horarioInicio || "09:00" },
        dadosPagamento: d.dadosPagamento || d.faturamento || {},
        createdAt: d.createdAt || d.criadoEm || new Date().toISOString()
      }, { merge: true });
      atualizado = true;
    }

    const profSnap = await db.collection("profissionais").get();
    const removidos = [];
    for (const pDoc of profSnap.docs) {
      const pd = pDoc.data();
      const n = String(pd.nome || pd.nomeCompleto || "").toLowerCase();
      if (n.includes("maria da gloria reis de figueiredo")) {
        await pDoc.ref.delete();
        removidos.push(pDoc.id);
      }
    }

    return res.status(200).json({ status: "sucesso", pacienteAtualizado: atualizado, profissionaisRemovidos: removidos });
  } catch (err) {
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});


// =========================================================================
// RECONCILIACAO COMPLETA: BANCO INTER V3 + COLECAO FATURAS -> FATURAS_PACIENTES
// =========================================================================
exports.reconciliarBoletosInter = onRequest({
  region: "southamerica-east1",
  timeoutSeconds: 300,
  memory: "512MiB",
  secrets: ["INTER_CERT", "INTER_KEY", "INTER_CLIENT_ID", "INTER_CLIENT_SECRET"]
}, async (req, res) => {
  if (!auth(req, res)) return;

  try {
    const pacSnap = await db.collection("pacientes").get();
    const pacById = new Map();
    const pacList = [];
    pacSnap.forEach(p => {
      const d = { id: p.id, ...p.data() };
      pacById.set(p.id, d);
      pacList.push(d);
    });

    const fatPacSnap = await db.collection("faturas_pacientes").get();
    const faturasPac = fatPacSnap.docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));

    const faturasLegadoSnap = await db.collection("faturas").get();
    const faturasLegado = faturasLegadoSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    // 1. Consulta cobrancas recentes na API v3 do Banco Inter (ultimos 90 dias)
    const token = await obterBearerToken();
    const hoje = new Date();
    const inicio = new Date(hoje.getTime() - 90 * 24 * 60 * 60 * 1000);
    const fmt = (dt) => dt.toISOString().split("T")[0];

    let cobrancasInter = [];
    try {
      const respInter = await chamadaApiInter(
        "GET",
        `/cobranca/v3/cobrancas?dataInicial=${fmt(inicio)}&dataFinal=${fmt(hoje)}&itensPorPagina=100`,
        null,
        token
      );
      const body = respInter.data || respInter;
      cobrancasInter = body.cobrancas || body.content || (Array.isArray(body) ? body : []);
    } catch (eInter) {
      console.warn("[reconciliarBoletosInter] Aviso ao listar cobrancas Inter:", eInter.message);
    }

    const logVinculos = [];
    const naoVinculados = [];

    // Helper para baixar PDF da cobranca no Inter
    const baixarPdfInter = async (codSol) => {
      if (!codSol) return null;
      try {
        const pdfResp = await chamadaApiInter("GET", `/cobranca/v3/cobrancas/${codSol}/pdf`, null, token);
        const pData = pdfResp.data || pdfResp;
        return pData.pdf || pData.pdfBase64 || (typeof pData === "string" ? pData : null);
      } catch (e) {
        return null;
      }
    };

    // Consolida todas as fontes de cobranca (colecao 'faturas' + API v3 Inter)
    const fontes = [];

    for (const fl of faturasLegado) {
      const c = fl.cobrancaInter || {};
      const codSol = (fl.codigoSolicitacao || c.codigoSolicitacao || "").trim();
      const nosso = (fl.nossoNumero || c.nossoNumero || "").trim();
      if (codSol || nosso || fl.linhaDigitavel || c.linhaDigitavel) {
        fontes.push({
          origem: "colecao_faturas",
          codSol,
          nosso,
          linhaDigitavel: fl.linhaDigitavel || c.linhaDigitavel || "",
          pixCopiaECola: fl.pixCopiaECola || c.pixCopiaECola || "",
          pdfBase64: fl.pdfBase64 || c.pdfBase64 || c.pdf || null,
          valor: Number(fl.valor ?? c.valor ?? 0),
          pagadorNome: fl.clienteNome || "",
          pagadorDoc: (fl.clienteDocumento || "").replace(/\D/g, ""),
          vencimento: fl.dataVencimento || c.dataVencimento || "",
          situacao: fl.status || c.status || "EMITIDO"
        });
      }
    }

    for (const item of cobrancasInter) {
      const cob = item.cobranca || item;
      const bol = item.boleto || cob.boleto || {};
      const pix = item.pix || cob.pix || {};
      const pag = cob.pagador || item.pagador || {};
      const codSol = (cob.codigoSolicitacao || item.codigoSolicitacao || "").trim();
      const nosso = (bol.nossoNumero || cob.nossoNumero || "").trim();
      if (!codSol && !nosso) continue;

      fontes.push({
        origem: "api_inter_v3",
        codSol,
        nosso,
        linhaDigitavel: bol.linhaDigitavel || cob.linhaDigitavel || "",
        pixCopiaECola: pix.pixCopiaECola || cob.pixCopiaECola || "",
        pdfBase64: null,
        valor: Number(cob.valorNominal ?? cob.valor ?? 0),
        pagadorNome: pag.nome || "",
        pagadorDoc: (pag.cpfCnpj || "").replace(/\D/g, ""),
        vencimento: cob.dataVencimento || "",
        situacao: cob.situacao || "A_RECEBER"
      });
    }

    for (const src of fontes) {
      // 1. Tenta achar fatura_paciente pelo codigoSolicitacao ou nossoNumero
      let alvo = faturasPac.find(fp => {
        const c = fp.cobrancaInter || {};
        return (src.codSol && (fp.codigoSolicitacao === src.codSol || c.codigoSolicitacao === src.codSol)) ||
               (src.nosso && (fp.nossoNumero === src.nosso || c.nossoNumero === src.nosso));
      });

      // 2. Se nao achou, cruza por nome do paciente, nome do responsavel ou CPF + valor aproximado
      if (!alvo) {
        const nomeNorm = norm(src.pagadorNome);
        const candidatos = faturasPac.filter(fp => {
          const pObj = pacById.get(fp.idPaciente || fp.pacienteId || "") ||
                       pacList.find(p => norm(p.nome) === norm(fp.nomePaciente || fp.pacienteNome || "")) || {};
          const nomePac = norm(fp.nomePaciente || fp.pacienteNome || pObj.nome || "");
          const nomeResp = norm(pObj.nomeResponsavel || pObj.responsavelFinanceiro?.nome || fp.nomeResponsavel || "");
          const cpfPac = String(pObj.cpf || "").replace(/\D/g, "");
          const cpfResp = String(pObj.cpfResponsavel || pObj.responsavelFinanceiro?.cpf || "").replace(/\D/g, "");

          const batePessoa =
            (nomeNorm && (nomePac.includes(nomeNorm) || nomeNorm.includes(nomePac) || (nomeResp && (nomeResp.includes(nomeNorm) || nomeNorm.includes(nomeResp))))) ||
            (src.pagadorDoc && (src.pagadorDoc === cpfPac || src.pagadorDoc === cpfResp));

          if (!batePessoa) return false;
          const vFat = Number(fp.valorTotalFatura ?? fp.valorTotal ?? 0);
          return src.valor > 0 ? Math.abs(vFat - src.valor) <= 2.0 : true;
        });

        if (candidatos.length > 0) {
          // Prioriza faturas que ainda estao sem boleto
          alvo = candidatos.find(c => !c.nossoNumero && !c.cobrancaInter?.nossoNumero) || candidatos[0];
        }
      }

      if (!alvo) {
        naoVinculados.push({
          origem: src.origem,
          pagador: src.pagadorNome,
          valor: src.valor,
          nossoNumero: src.nosso,
          codigoSolicitacao: src.codSol,
          vencimento: src.vencimento
        });
        continue;
      }

      const cAtual = alvo.cobrancaInter || {};
      let pdfFinal = alvo.pdfBase64 || cAtual.pdfBase64 || cAtual.pdf || src.pdfBase64 || null;
      if (!pdfFinal && src.codSol) {
        pdfFinal = await baixarPdfInter(src.codSol);
      }

      const pObj = pacById.get(alvo.idPaciente || alvo.pacienteId || "") ||
                   pacList.find(p => norm(p.nome) === norm(alvo.nomePaciente || alvo.pacienteNome || "")) || {};
      const nomePacienteFinal = alvo.nomePaciente || alvo.pacienteNome || pObj.nome || src.pagadorNome || "";

      const cobrancaAtualizada = {
        ...cAtual,
        nossoNumero: src.nosso || cAtual.nossoNumero || alvo.nossoNumero || "",
        codigoSolicitacao: src.codSol || cAtual.codigoSolicitacao || alvo.codigoSolicitacao || "",
        linhaDigitavel: src.linhaDigitavel || cAtual.linhaDigitavel || alvo.linhaDigitavel || "",
        pixCopiaECola: src.pixCopiaECola || cAtual.pixCopiaECola || alvo.pixCopiaECola || "",
        pdfBase64: pdfFinal || null,
        dataVencimento: src.vencimento || cAtual.dataVencimento || alvo.dataVencimento || "",
        valor: src.valor || cAtual.valor || Number(alvo.valorTotal ?? 0),
        status: src.situacao || cAtual.status || "EMITIDO"
      };

      const updatePayload = {
        cobrancaInter: cobrancaAtualizada,
        nossoNumero: cobrancaAtualizada.nossoNumero,
        codigoSolicitacao: cobrancaAtualizada.codigoSolicitacao,
        linhaDigitavel: cobrancaAtualizada.linhaDigitavel,
        pixCopiaECola: cobrancaAtualizada.pixCopiaECola,
        situacaoInter: cobrancaAtualizada.status
      };
      if (pdfFinal) updatePayload.pdfBase64 = pdfFinal;
      if (nomePacienteFinal && !alvo.nomePaciente) updatePayload.nomePaciente = nomePacienteFinal;

      await alvo.ref.update(updatePayload);
      Object.assign(alvo, updatePayload);

      logVinculos.push({
        faturaId: alvo.id,
        paciente: nomePacienteFinal,
        pagadorInter: src.pagadorNome,
        nossoNumero: cobrancaAtualizada.nossoNumero,
        temPdf: Boolean(pdfFinal),
        origem: src.origem
      });
    }

    return res.json({
      status: "sucesso",
      totalCobrancasInterApi: cobrancasInter.length,
      totalFaturasLegado: faturasLegado.length,
      totalReconciliados: logVinculos.length,
      reconciliados: logVinculos,
      naoVinculados
    });
  } catch (err) {
    console.error("[reconciliarBoletosInter] Erro:", err);
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});

// ============================================================================
// API REST DE EDIÇÃO PARCIAL DE PACIENTES (Endereço e Plano de Atendimento)
// Rotas suportadas sob /pacientesApi:
//   PATCH  /pacientes/:id/endereco
//   PATCH  /pacientes/:id/plano-escala
//   POST   /pacientes/:id/plantoes-adicionais
//   DELETE /pacientes/:id/plantoes-adicionais/:modoId
// ============================================================================
function parseNumeroSeguroApi(val, fallback = 0) {
  if (val === undefined || val === null || val === "") return fallback;
  if (typeof val === "number") return Number.isFinite(val) ? val : fallback;
  const limpo = String(val)
    .replace(/R\$/gi, "")
    .replace(/\s+/g, "")
    .replace(/\.(?=\d{3}(?:\D|$))/g, "")
    .replace(",", ".");
  const num = Number(limpo);
  return Number.isFinite(num) ? num : fallback;
}

function normalizarTiposPlantaoPaciente(p) {
  const plano = (p && p.planoAtendimento) || {};
  const raw = Array.isArray(plano.tiposPlantao) ? plano.tiposPlantao : [];
  if (raw.length > 0) {
    const lista = raw.map((t, idx) => {
      const vt = parseNumeroSeguroApi(t.valorTransporte ?? t.transporte ?? t.ajudaCusto, 0);
      const va = parseNumeroSeguroApi(t.valorAlimentacao ?? t.alimentacao, 0);
      const vp = parseNumeroSeguroApi(t.valorPlantao ?? t.valorProfissional, 0);
      const ta = parseNumeroSeguroApi(t.taxaAdm ?? t.taxaAdministrativa ?? t.txAdm, 0);
      return {
        ...t,
        id: String(t.id || `tp-${idx + 1}`),
        tipoEscala: String(t.tipoEscala || t.tipo || plano.tipoEscala || "Plantão 24h").trim(),
        horaInicio: String(t.horaInicio || plano.horaInicioPadrao || "07:00").trim(),
        valorPlantao: vp,
        valorTransporte: vt,
        valorAlimentacao: va,
        ajudaCusto: vt + va,
        taxaAdm: ta,
        isPrincipal: Boolean(t.isPrincipal)
      };
    });
    if (!lista.some(t => t.isPrincipal)) {
      lista[0].isPrincipal = true;
    }
    return lista;
  }

  const vt = parseNumeroSeguroApi(plano.valorTransporte ?? plano.ajudaCusto, 0);
  const va = parseNumeroSeguroApi(plano.valorAlimentacao, 0);
  const vp = parseNumeroSeguroApi(plano.valorSugeridoPlantao ?? p.valorPlantao, 0);
  const ta = parseNumeroSeguroApi(plano.taxaAdm ?? p.taxaAdm, 0);
  return [{
    id: "tp-principal",
    tipoEscala: String(plano.tipoEscala || p.tipoEscalaPrincipal || "Plantão 24h").trim(),
    horaInicio: String(plano.horaInicioPadrao || p.horarioInicio || "07:00").trim(),
    valorPlantao: vp,
    valorTransporte: vt,
    valorAlimentacao: va,
    ajudaCusto: vt + va,
    taxaAdm: ta,
    isPrincipal: true
  }];
}

function sincronizarPlanoComPrincipal(planoAtual, tiposAtualizados) {
  const lista = tiposAtualizados.map(t => ({ ...t }));
  if (lista.length > 0 && !lista.some(t => t.isPrincipal)) {
    lista[0].isPrincipal = true;
  }
  const principal = lista.find(t => t.isPrincipal) || lista[0];
  const vt = parseNumeroSeguroApi(principal ? principal.valorTransporte : planoAtual.valorTransporte, 0);
  const va = parseNumeroSeguroApi(principal ? principal.valorAlimentacao : planoAtual.valorAlimentacao, 0);
  const vp = parseNumeroSeguroApi(principal ? principal.valorPlantao : planoAtual.valorSugeridoPlantao, 0);
  const ta = parseNumeroSeguroApi(principal ? principal.taxaAdm : planoAtual.taxaAdm, 0);

  return {
    ...(planoAtual || {}),
    tipoEscala: principal ? principal.tipoEscala : (planoAtual.tipoEscala || "Plantão 24h"),
    horaInicioPadrao: principal ? principal.horaInicio : (planoAtual.horaInicioPadrao || "07:00"),
    valorSugeridoPlantao: vp,
    valorTransporte: vt,
    valorAlimentacao: va,
    ajudaCusto: vt + va,
    taxaAdm: ta,
    tiposPlantao: lista
  };
}

function validarCpfApi(cpfRaw) {
  const digits = String(cpfRaw || "").replace(/\D/g, "");
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  let soma = 0;
  for (let i = 0; i < 9; i++) soma += Number(digits[i]) * (10 - i);
  let resto = (soma * 10) % 11;
  if (resto === 10 || resto === 11) resto = 0;
  if (resto !== Number(digits[9])) return false;
  soma = 0;
  for (let i = 0; i < 10; i++) soma += Number(digits[i]) * (11 - i);
  resto = (soma * 10) % 11;
  if (resto === 10 || resto === 11) resto = 0;
  return resto === Number(digits[10]);
}

function normalizarDataYmdApi(val) {
  if (!val) return "";
  try {
    if (typeof val === "string") {
      const t = val.trim();
      if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;
      const br = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (br) return `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
      if (/^\d{4}-\d{2}-\d{2}T/.test(t)) return t.slice(0, 10);
      const d = new Date(t);
      if (!isNaN(d.getTime())) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      }
      return "";
    }
    let dt = null;
    if (typeof val.toDate === "function") dt = val.toDate();
    else if (val instanceof Date) dt = val;
    else if (typeof val.seconds === "number") dt = new Date(val.seconds * 1000);
    if (dt && !isNaN(dt.getTime())) {
      return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
    }
  } catch (e) {}
  return "";
}

function calcularIdadeApi(dn) {
  const ymd = normalizarDataYmdApi(dn);
  if (!ymd) return "---";
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  if (isNaN(dt.getTime())) return "---";
  const hoje = new Date();
  let age = hoje.getFullYear() - dt.getFullYear();
  const dm = hoje.getMonth() - dt.getMonth();
  if (dm < 0 || (dm === 0 && hoje.getDate() < dt.getDate())) age--;
  return age >= 0 ? `${age} anos` : "---";
}

function extrairDuracaoHorasApi(tipoEscalaStr) {
  const s = String(tipoEscalaStr || "");
  const m = s.match(/(\d+)\s*h/i);
  if (m) return parseInt(m[1], 10);
  if (s.includes("24")) return 24;
  if (s.includes("6")) return 6;
  return 12;
}

function calcularHoraTerminoApi(horaInicio, duracaoHoras) {
  try {
    const [h, m] = String(horaInicio || "07:00").split(":").map(Number);
    const endH = ((Number.isFinite(h) ? h : 7) + (Number.isFinite(duracaoHoras) ? duracaoHoras : 12)) % 24;
    return `${String(endH).padStart(2, "0")}:${String(Number.isFinite(m) ? m : 0).padStart(2, "0")}`;
  } catch (e) {
    return "19:00";
  }
}

function multiplicadorTipoDiaApi(tipoDia) {
  if (tipoDia === "Feriado 20%") return 1.2;
  if (tipoDia === "Feriado 50%") return 1.5;
  return 1.0;
}

function extrairMetaConfirmacaoApi(body, nowIso) {
  return {
    confirmadoPorHumano: body.confirmadoPorHumano !== undefined ? Boolean(body.confirmadoPorHumano) : true,
    comandoConfirmacao: String(body.comandoConfirmacao || "Ok").trim(),
    previaExibidaEm: body.previaExibidaEm || null,
    confirmadoEm: body.confirmadoEm || nowIso
  };
}

function mesEstaConcluidoApi(pacienteObj, dataYmd) {
  const meses = Array.isArray(pacienteObj && pacienteObj.mesesConcluidos) ? pacienteObj.mesesConcluidos : [];
  if (!dataYmd || meses.length === 0) return false;
  const partes = String(dataYmd).split("-");
  if (partes.length < 2) return false;
  const yr = partes[0];
  const mo = partes[1].padStart(2, "0");
  return meses.includes(`${mo}/${yr}`) || meses.includes(`${mo}-${yr}`) || meses.includes(`${yr}-${mo}`);
}

async function verificarDuplicidadeCpfApi(cpfDigits, pacienteIdIgnorar) {
  const cpfFmt = formatarCPF(cpfDigits);
  const opcoes = new Set([cpfDigits, cpfFmt]);
  const [snapPac, snapProf] = await Promise.all([
    db.collection("pacientes").get(),
    db.collection("profissionais").get()
  ]);
  for (const d of snapPac.docs) {
    if (d.id === pacienteIdIgnorar) continue;
    const raw = String((d.data() || {}).cpf || "").trim();
    const clean = raw.replace(/\D/g, "");
    if (clean && (opcoes.has(raw) || opcoes.has(clean))) {
      return { duplicado: true, colecao: "pacientes", id: d.id, nome: (d.data() || {}).nome || d.id };
    }
  }
  for (const d of snapProf.docs) {
    const raw = String((d.data() || {}).cpf || "").trim();
    const clean = raw.replace(/\D/g, "");
    if (clean && (opcoes.has(raw) || opcoes.has(clean))) {
      return { duplicado: true, colecao: "profissionais", id: d.id, nome: (d.data() || {}).nome || d.id };
    }
  }
  return { duplicado: false };
}

exports.pacientesApi = functions.region("southamerica-east1").https.onRequest(async (req, res) => {
  if (!auth(req, res)) return;

  const metodo = String(req.method || "").toUpperCase();
  const rawPath = String(req.path || "").replace(/\/+$/, "");
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const actor = String(body.auditUserId || body.confirmadoPor || "Teco Agent (API)").trim();
  const origem = String(body.origem || "teco-bot").trim();

  const matchEndereco = rawPath.match(/\/pacientes\/([^/]+)\/endereco$/);
  const matchPlanoEscala = rawPath.match(/\/pacientes\/([^/]+)\/plano-escala$/);
  const matchPlantaoPost = rawPath.match(/\/pacientes\/([^/]+)\/plantoes-adicionais$/);
  const matchPlantaoDel = rawPath.match(/\/pacientes\/([^/]+)\/plantoes-adicionais\/([^/]+)$/);
  const matchGeralContato = rawPath.match(/\/pacientes\/([^/]+)\/geral-contato$/);
  const matchAgendamentos = rawPath.match(/\/pacientes\/([^/]+)\/agendamentos$/);
  const matchAgendamentosConcluir = rawPath.match(/\/pacientes\/([^/]+)\/agendamentos\/concluir$/);
  const matchAgendamentosReabrir = rawPath.match(/\/pacientes\/([^/]+)\/agendamentos\/reabrir$/);
  const matchAgendamentoCancelar = rawPath.match(/\/pacientes\/([^/]+)\/agendamentos\/([^/]+)\/cancelar$/);
  const matchAgendamentoPagarCuringa = rawPath.match(/\/pacientes\/([^/]+)\/agendamentos\/([^/]+)\/pagar-curinga$/);
  const matchAgendamentoId = rawPath.match(/\/pacientes\/([^/]+)\/agendamentos\/([^/]+)$/);
  const matchProfAgenda = rawPath.match(/\/profissionais\/([^/]+)\/agenda$/);
  const matchProfHistorico = rawPath.match(/\/profissionais\/([^/]+)\/historico$/);
  const matchProfOcorrencias = rawPath.match(/\/profissionais\/([^/]+)\/ocorrencias$/);

  try {
    // 1) PATCH /pacientes/:id/endereco
    if (metodo === "PATCH" && matchEndereco) {
      const pacienteId = decodeURIComponent(matchEndereco[1]).trim();
      const docRef = db.collection("pacientes").doc(pacienteId);
      const snap = await docRef.get();
      if (!snap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }

      const p = snap.data();
      if (body.expectedUpdatedAt && String(p.updatedAt || "") !== String(body.expectedUpdatedAt)) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "O prontuário deste paciente foi alterado no sistema após a geração da prévia. Gere uma nova prévia antes de confirmar."
        });
      }

      const endAntes = Object.assign({}, p.endereco || {});
      const endDepois = Object.assign({}, endAntes);
      const alteracoes = [];

      const mapaEndereco = [
        { fontes: ["cep"], chaveDb: "cep", label: "CEP" },
        { fontes: ["logradouro", "rua"], chaveDb: "rua", label: "Logradouro" },
        { fontes: ["numero"], chaveDb: "numero", label: "Número" },
        { fontes: ["complemento"], chaveDb: "complemento", label: "Complemento" },
        { fontes: ["bairro"], chaveDb: "bairro", label: "Bairro" },
        { fontes: ["cidade"], chaveDb: "cidade", label: "Cidade" },
        { fontes: ["uf", "estado"], chaveDb: "estado", label: "UF", upper: true }
      ];

      for (const cfg of mapaEndereco) {
        let valorRecebido;
        for (const f of cfg.fontes) {
          if (body[f] !== undefined && body[f] !== null) {
            valorRecebido = body[f];
            break;
          }
        }
        if (valorRecebido === undefined) continue;
        const valNovo = cfg.upper ? String(valorRecebido).trim().toUpperCase() : String(valorRecebido).trim();
        const valAntigo = String(endAntes[cfg.chaveDb] || (cfg.chaveDb === "rua" ? endAntes.logradouro : cfg.chaveDb === "estado" ? endAntes.uf : "") || "").trim();
        if (valAntigo !== valNovo) {
          alteracoes.push(`${cfg.label}: "${valAntigo || "vazio"}" → "${valNovo || "vazio"}"`);
          endDepois[cfg.chaveDb] = valNovo;
          if (cfg.chaveDb === "rua") endDepois.logradouro = valNovo;
          if (cfg.chaveDb === "estado") endDepois.uf = valNovo;
        }
      }

      const rawLogistica = body.logistica_chegada !== undefined ? body.logistica_chegada : body.logisticaChegada;
      if (rawLogistica !== undefined && rawLogistica !== null) {
        const modoChegada = String(body.modo_chegada || body.modoChegada || "substituir").toLowerCase().trim();
        const atualLog = String(endAntes.logisticaChegada || p.logisticaChegada || "").trim();
        const novoTrecho = String(rawLogistica).trim();
        const finalLog = modoChegada === "acrescentar" && atualLog ? `${atualLog}\n${novoTrecho}` : novoTrecho;
        if (atualLog !== finalLog) {
          alteracoes.push(`Logística de Chegada: "${atualLog || "vazio"}" → "${finalLog || "vazio"}"`);
          endDepois.logisticaChegada = finalLog;
        }
      }

      if (alteracoes.length === 0) {
        return res.json({ status: "sucesso", mensagem: "Nenhuma alteração necessária.", alteracoes: [], pacienteId });
      }

      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const updateDocPayload = {
        endereco: endDepois,
        updatedAt: nowIso
      };
      if (endDepois.bairro !== undefined && String(endDepois.bairro).trim() !== "") {
        updateDocPayload.bairro = String(endDepois.bairro).trim();
      }

      const batch = db.batch();
      batch.update(docRef, updateDocPayload);
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "pacientes",
        documentId: pacienteId,
        description: `[${origem}] Endereço atualizado (${p.nome || pacienteId}): ${alteracoes.join("; ")}`,
        origem,
        operacao: "PATCH_ENDERECO",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { endereco: endAntes, bairro: p.bairro || "" },
        depois: { endereco: endDepois, bairro: updateDocPayload.bairro || p.bairro || "" }
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        pacienteId,
        nomePaciente: p.nome || "",
        alteracoes,
        auditLogId: logId,
        endereco: endDepois
      });
    }

    // 2) PATCH /pacientes/:id/plano-escala
    if (metodo === "PATCH" && matchPlanoEscala) {
      const pacienteId = decodeURIComponent(matchPlanoEscala[1]).trim();
      const docRef = db.collection("pacientes").doc(pacienteId);
      const snap = await docRef.get();
      if (!snap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }

      const p = snap.data();
      if (body.expectedUpdatedAt && String(p.updatedAt || "") !== String(body.expectedUpdatedAt)) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "O prontuário deste paciente foi alterado no sistema após a geração da prévia. Gere uma nova prévia antes de confirmar."
        });
      }

      const planoAntes = Object.assign({}, p.planoAtendimento || {});
      const tiposAntes = normalizarTiposPlantaoPaciente(p);
      const idxPrincipal = Math.max(0, tiposAntes.findIndex(t => t.isPrincipal));
      const principalAntes = Object.assign({}, tiposAntes[idxPrincipal]);

      const novoTipoEscala = (body.tipo_escala ?? body.tipoEscala) !== undefined
        ? String(body.tipo_escala ?? body.tipoEscala).trim()
        : principalAntes.tipoEscala;
      const novoHorario = (body.horario_inicio ?? body.horaInicioPadrao ?? body.horaInicio) !== undefined
        ? String(body.horario_inicio ?? body.horaInicioPadrao ?? body.horaInicio).trim()
        : principalAntes.horaInicio;
      const novoValorPlantao = (body.valor_plantao ?? body.valorSugeridoPlantao ?? body.valorPlantao) !== undefined
        ? parseNumeroSeguroApi(body.valor_plantao ?? body.valorSugeridoPlantao ?? body.valorPlantao, principalAntes.valorPlantao)
        : principalAntes.valorPlantao;
      const novoValorTransporte = (body.valor_transporte ?? body.valorTransporte) !== undefined
        ? parseNumeroSeguroApi(body.valor_transporte ?? body.valorTransporte, principalAntes.valorTransporte)
        : principalAntes.valorTransporte;
      const novoValorAlimentacao = (body.valor_alimentacao ?? body.valorAlimentacao) !== undefined
        ? parseNumeroSeguroApi(body.valor_alimentacao ?? body.valorAlimentacao, principalAntes.valorAlimentacao)
        : principalAntes.valorAlimentacao;
      const novaTaxaAdm = (body.taxa_adm ?? body.taxaAdm) !== undefined
        ? parseNumeroSeguroApi(body.taxa_adm ?? body.taxaAdm, principalAntes.taxaAdm)
        : principalAntes.taxaAdm;
      const novaAjudaCusto = novoValorTransporte + novoValorAlimentacao;

      if (novoValorPlantao < 0 || novoValorTransporte < 0 || novoValorAlimentacao < 0 || novaTaxaAdm < 0) {
        return res.status(400).json({ status: "erro", mensagem: "Valores financeiros não podem ser negativos." });
      }

      const alteracoes = [];
      if (principalAntes.tipoEscala !== novoTipoEscala) alteracoes.push(`Tipo de Escala: "${principalAntes.tipoEscala}" → "${novoTipoEscala}"`);
      if (principalAntes.horaInicio !== novoHorario) alteracoes.push(`Horário Início: "${principalAntes.horaInicio}" → "${novoHorario}"`);
      if (principalAntes.valorPlantao !== novoValorPlantao) alteracoes.push(`Valor Plantão: ${formatarMoeda(principalAntes.valorPlantao)} → ${formatarMoeda(novoValorPlantao)}`);
      if (principalAntes.valorTransporte !== novoValorTransporte) alteracoes.push(`Transporte: ${formatarMoeda(principalAntes.valorTransporte)} → ${formatarMoeda(novoValorTransporte)}`);
      if (principalAntes.valorAlimentacao !== novoValorAlimentacao) alteracoes.push(`Alimentação: ${formatarMoeda(principalAntes.valorAlimentacao)} → ${formatarMoeda(novoValorAlimentacao)}`);
      if (principalAntes.ajudaCusto !== novaAjudaCusto) alteracoes.push(`Ajuda de Custo: ${formatarMoeda(principalAntes.ajudaCusto)} → ${formatarMoeda(novaAjudaCusto)}`);
      if (principalAntes.taxaAdm !== novaTaxaAdm) alteracoes.push(`Taxa Adm: ${formatarMoeda(principalAntes.taxaAdm)} → ${formatarMoeda(novaTaxaAdm)}`);

      if (alteracoes.length === 0) {
        return res.json({ status: "sucesso", mensagem: "Nenhuma alteração necessária.", alteracoes: [], pacienteId });
      }

      const tiposDepois = tiposAntes.map((t, i) => {
        if (i !== idxPrincipal) return { ...t, isPrincipal: false };
        return {
          ...t,
          tipoEscala: novoTipoEscala,
          horaInicio: novoHorario,
          valorPlantao: novoValorPlantao,
          valorTransporte: novoValorTransporte,
          valorAlimentacao: novoValorAlimentacao,
          ajudaCusto: novaAjudaCusto,
          taxaAdm: novaTaxaAdm,
          isPrincipal: true
        };
      });

      const planoDepois = sincronizarPlanoComPrincipal(planoAntes, tiposDepois);
      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const batch = db.batch();
      batch.update(docRef, {
        planoAtendimento: planoDepois,
        updatedAt: nowIso
      });
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "pacientes",
        documentId: pacienteId,
        description: `[${origem}] Plano de Atendimento (Escala Principal) atualizado (${p.nome || pacienteId}): ${alteracoes.join("; ")}`,
        origem,
        operacao: "PATCH_PLANO_ESCALA",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { principal: principalAntes },
        depois: { principal: tiposDepois[idxPrincipal] }
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        pacienteId,
        nomePaciente: p.nome || "",
        alteracoes,
        auditLogId: logId,
        planoAtendimento: planoDepois
      });
    }

    // 3) POST /pacientes/:id/plantoes-adicionais
    if (metodo === "POST" && matchPlantaoPost) {
      const pacienteId = decodeURIComponent(matchPlantaoPost[1]).trim();
      const docRef = db.collection("pacientes").doc(pacienteId);
      const snap = await docRef.get();
      if (!snap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }

      const p = snap.data();
      if (body.expectedUpdatedAt && String(p.updatedAt || "") !== String(body.expectedUpdatedAt)) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "O prontuário deste paciente foi alterado no sistema após a geração da prévia. Gere uma nova prévia antes de confirmar."
        });
      }

      const tipoEscala = String(body.tipo_escala ?? body.tipoEscala ?? "").trim();
      const horaInicio = String(body.horario_inicio ?? body.horaInicio ?? "07:00").trim();
      const valorPlantao = parseNumeroSeguroApi(body.valor_plantao ?? body.valorPlantao, NaN);
      const valorTransporte = parseNumeroSeguroApi(body.valor_transporte ?? body.valorTransporte, 0);
      const valorAlimentacao = parseNumeroSeguroApi(body.valor_alimentacao ?? body.valorAlimentacao, 0);
      const taxaAdm = parseNumeroSeguroApi(body.taxa_adm ?? body.taxaAdm, 0);
      const isPrincipal = Boolean(body.principal ?? body.isPrincipal ?? false);

      if (!tipoEscala) {
        return res.status(400).json({ status: "erro", mensagem: "tipo_escala é obrigatório." });
      }
      if (!Number.isFinite(valorPlantao) || valorPlantao < 0 || valorTransporte < 0 || valorAlimentacao < 0 || taxaAdm < 0) {
        return res.status(400).json({ status: "erro", mensagem: "Valores financeiros inválidos." });
      }

      const planoAntes = Object.assign({}, p.planoAtendimento || {});
      const tiposAntes = normalizarTiposPlantaoPaciente(p);
      const novoModoId = `tp-${Date.now()}`;
      const ajudaCusto = valorTransporte + valorAlimentacao;

      const novoItem = {
        id: novoModoId,
        tipoEscala,
        horaInicio,
        valorPlantao,
        valorTransporte,
        valorAlimentacao,
        ajudaCusto,
        taxaAdm,
        isPrincipal
      };

      const tiposDepois = isPrincipal
        ? [...tiposAntes.map(t => ({ ...t, isPrincipal: false })), novoItem]
        : [...tiposAntes, novoItem];

      const planoDepois = sincronizarPlanoComPrincipal(planoAntes, tiposDepois);
      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const batch = db.batch();
      batch.update(docRef, {
        planoAtendimento: planoDepois,
        updatedAt: nowIso
      });
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "pacientes",
        documentId: pacienteId,
        description: `[${origem}] Plantão adicional inserido (${p.nome || pacienteId}): ${tipoEscala} (${horaInicio}) | Plantão ${formatarMoeda(valorPlantao)} | Transporte ${formatarMoeda(valorTransporte)} | Alimentação ${formatarMoeda(valorAlimentacao)} | Taxa Adm ${formatarMoeda(taxaAdm)} | Principal: ${isPrincipal ? "Sim" : "Não"}`,
        origem,
        operacao: "POST_PLANTAO_ADICIONAL",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { totalPlantoes: tiposAntes.length },
        depois: { novoPlantao: novoItem, totalPlantoes: tiposDepois.length }
      });
      await batch.commit();

      return res.status(201).json({
        status: "sucesso",
        pacienteId,
        nomePaciente: p.nome || "",
        modoId: novoModoId,
        plantaoAdicionado: novoItem,
        auditLogId: logId,
        planoAtendimento: planoDepois
      });
    }

    // 4) DELETE /pacientes/:id/plantoes-adicionais/:modoId
    if (metodo === "DELETE" && matchPlantaoDel) {
      const pacienteId = decodeURIComponent(matchPlantaoDel[1]).trim();
      const modoId = decodeURIComponent(matchPlantaoDel[2]).trim();
      const docRef = db.collection("pacientes").doc(pacienteId);
      const snap = await docRef.get();
      if (!snap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }

      const p = snap.data();
      if (body.expectedUpdatedAt && String(p.updatedAt || "") !== String(body.expectedUpdatedAt)) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "O prontuário deste paciente foi alterado no sistema após a geração da prévia. Gere uma nova prévia antes de confirmar."
        });
      }

      const planoAntes = Object.assign({}, p.planoAtendimento || {});
      const tiposAntes = normalizarTiposPlantaoPaciente(p);
      const idxRemover = tiposAntes.findIndex(t => String(t.id) === modoId);
      if (idxRemover === -1) {
        return res.status(404).json({ status: "erro", mensagem: `Modalidade de plantão "${modoId}" não encontrada.` });
      }
      if (tiposAntes.length <= 1) {
        return res.status(400).json({
          status: "erro",
          mensagem: "Bloqueado: não é possível excluir o único plantão configurado no Plano de Atendimento."
        });
      }

      const removido = tiposAntes[idxRemover];
      const tiposDepois = tiposAntes.filter((_, i) => i !== idxRemover).map(t => ({ ...t }));
      if (removido.isPrincipal && tiposDepois.length > 0) {
        tiposDepois[0].isPrincipal = true;
      }

      const planoDepois = sincronizarPlanoComPrincipal(planoAntes, tiposDepois);
      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const batch = db.batch();
      batch.update(docRef, {
        planoAtendimento: planoDepois,
        updatedAt: nowIso
      });
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "pacientes",
        documentId: pacienteId,
        description: `[${origem}] Plantão adicional removido (${p.nome || pacienteId}): ${removido.tipoEscala} (${removido.horaInicio}) [${removido.id}]${removido.isPrincipal ? ` | Novo principal: ${tiposDepois[0].tipoEscala} [${tiposDepois[0].id}]` : ""}`,
        origem,
        operacao: "DELETE_PLANTAO_ADICIONAL",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { plantaoRemovido: removido, totalPlantoes: tiposAntes.length },
        depois: { novoPrincipalId: (tiposDepois.find(t => t.isPrincipal) || tiposDepois[0]).id, totalPlantoes: tiposDepois.length }
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        pacienteId,
        nomePaciente: p.nome || "",
        modoIdRemovido: modoId,
        plantaoRemovido: removido,
        auditLogId: logId,
        planoAtendimento: planoDepois
      });
    }

    // 5) GET /pacientes/:id/geral-contato
    if (metodo === "GET" && matchGeralContato) {
      const pacienteId = decodeURIComponent(matchGeralContato[1]).trim();
      const snap = await db.collection("pacientes").doc(pacienteId).get();
      if (!snap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }
      const p = snap.data() || {};
      const dp = p.dadosPagamento || {};
      const anexos = Array.isArray(p.documentosAnexos)
        ? p.documentosAnexos.map(a => ({
            id: a.id || "",
            tipo: a.tipo || "Outros",
            nome: a.nome || a.nomeArquivo || "Anexo",
            data: a.data || ""
          }))
        : [];
      return res.json({
        status: "sucesso",
        pacienteId,
        updatedAt: p.updatedAt || "",
        geralContato: {
          nome: p.nome || "",
          codigoReferencia: p.codigoReferencia || "",
          cpf: p.cpf || "",
          dataNascimento: p.dataNascimento || "",
          idadeCalculada: calcularIdadeApi(p.dataNascimento),
          altura: p.altura || "",
          peso: p.peso || "",
          telefone: p.telefone || "",
          email: p.email || "",
          nomeResponsavel: p.nomeResponsavel || "",
          telefoneResponsavel: p.telefoneResponsavel || "",
          telefoneResponsavel2: p.telefoneResponsavel2 || "",
          parentescoResponsavel: p.parentescoResponsavel || "",
          responsaveisAdicionais: Array.isArray(p.responsaveisAdicionais) ? p.responsaveisAdicionais : [],
          dadosPagamento: {
            responsavelPagamento: dp.responsavelPagamento || "O próprio Paciente",
            nomePagador: dp.nomePagador || "",
            cpfPagador: dp.cpfPagador || "",
            opcaoEnvio: dp.opcaoEnvio || "WhatsApp",
            whatsappFaturamento: dp.whatsappFaturamento || "",
            emailFaturamento: dp.emailFaturamento || "",
            dataReajuste: dp.dataReajuste || ""
          },
          documentosAnexos: anexos
        }
      });
    }

    // 6) PATCH /pacientes/:id/geral-contato
    if (metodo === "PATCH" && matchGeralContato) {
      const pacienteId = decodeURIComponent(matchGeralContato[1]).trim();
      const docRef = db.collection("pacientes").doc(pacienteId);
      const snap = await docRef.get();
      if (!snap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }
      const p = snap.data() || {};
      if (body.expectedUpdatedAt && String(p.updatedAt || "") !== String(body.expectedUpdatedAt)) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "O prontuário deste paciente foi alterado no sistema após a geração da prévia. Gere uma nova prévia antes de confirmar."
        });
      }

      const dpAntes = Object.assign({
        responsavelPagamento: "O próprio Paciente",
        nomePagador: "",
        cpfPagador: "",
        opcaoEnvio: "WhatsApp",
        whatsappFaturamento: "",
        emailFaturamento: "",
        dataReajuste: ""
      }, p.dadosPagamento || {});

      const updateDocPayload = {};
      const alteracoes = [];
      const antesAudit = {};
      const depoisAudit = {};

      const camposTopo = [
        { apiKeys: ["nome", "nomeCompleto"], dbKey: "nome", label: "Nome Completo" },
        { apiKeys: ["codigo_referencia", "codigoReferencia"], dbKey: "codigoReferencia", label: "Código de Referência" },
        { apiKeys: ["data_nascimento", "dataNascimento"], dbKey: "dataNascimento", label: "Data de Nascimento", isDate: true },
        { apiKeys: ["altura"], dbKey: "altura", label: "Altura" },
        { apiKeys: ["peso"], dbKey: "peso", label: "Peso" },
        { apiKeys: ["telefone", "telefone_paciente", "telefonePaciente"], dbKey: "telefone", label: "Telefone do Paciente" },
        { apiKeys: ["email"], dbKey: "email", label: "E-mail" },
        { apiKeys: ["nome_responsavel", "nomeResponsavel", "representante_responsavel"], dbKey: "nomeResponsavel", label: "Representante Responsável" },
        { apiKeys: ["telefone_responsavel", "telefoneResponsavel"], dbKey: "telefoneResponsavel", label: "Telefone do Responsável" },
        { apiKeys: ["telefone_responsavel_2", "telefoneResponsavel2"], dbKey: "telefoneResponsavel2", label: "2º Telefone do Responsável" },
        { apiKeys: ["parentesco_responsavel", "parentescoResponsavel", "parentesco"], dbKey: "parentescoResponsavel", label: "Parentesco" }
      ];

      for (const cfg of camposTopo) {
        let valRec;
        for (const k of cfg.apiKeys) {
          if (body[k] !== undefined && body[k] !== null) {
            valRec = body[k];
            break;
          }
        }
        if (valRec === undefined) continue;
        let valNovo = String(valRec).trim();
        if (cfg.isDate && valNovo) {
          const ymd = normalizarDataYmdApi(valNovo);
          if (!ymd) {
            return res.status(400).json({ status: "erro", mensagem: "Data de nascimento inválida. Use DD/MM/AAAA ou YYYY-MM-DD." });
          }
          valNovo = ymd;
        }
        const valAtual = String(p[cfg.dbKey] || "").trim();
        if (valAtual !== valNovo) {
          updateDocPayload[cfg.dbKey] = valNovo;
          antesAudit[cfg.dbKey] = valAtual;
          depoisAudit[cfg.dbKey] = valNovo;
          alteracoes.push(`${cfg.label}: "${valAtual || "vazio"}" → "${valNovo || "vazio"}"`);
        }
      }

      if (body.cpf !== undefined && body.cpf !== null) {
        const cpfDigits = String(body.cpf).replace(/\D/g, "");
        if (!validarCpfApi(cpfDigits)) {
          return res.status(400).json({ status: "erro", mensagem: "CPF do paciente inválido (dígito verificador incorreto)." });
        }
        const cpfFmt = formatarCPF(cpfDigits);
        const cpfAtual = String(p.cpf || "").trim();
        if (cpfAtual.replace(/\D/g, "") !== cpfDigits) {
          const dup = await verificarDuplicidadeCpfApi(cpfDigits, pacienteId);
          if (dup.duplicado) {
            return res.status(409).json({
              status: "conflito",
              mensagem: `CPF já registrado em ${dup.colecao} (${dup.nome} / ${dup.id}).`
            });
          }
          updateDocPayload.cpf = cpfFmt;
          antesAudit.cpf = cpfAtual;
          depoisAudit.cpf = cpfFmt;
          alteracoes.push(`CPF: "${cpfAtual || "vazio"}" → "${cpfFmt}"`);
        }
      }

      if (Array.isArray(body.responsaveis_adicionais || body.responsaveisAdicionais)) {
        const novaLista = (body.responsaveis_adicionais || body.responsaveisAdicionais)
          .map(r => ({
            nome: String((r && r.nome) || "").trim(),
            telefone: String((r && r.telefone) || "").trim(),
            telefone2: String((r && r.telefone2) || "").trim(),
            parentesco: String((r && r.parentesco) || "").trim()
          }))
          .filter(r => r.nome || r.telefone);
        const atualLista = Array.isArray(p.responsaveisAdicionais) ? p.responsaveisAdicionais : [];
        if (JSON.stringify(atualLista) !== JSON.stringify(novaLista)) {
          updateDocPayload.responsaveisAdicionais = novaLista;
          antesAudit.responsaveisAdicionais = atualLista;
          depoisAudit.responsaveisAdicionais = novaLista;
          alteracoes.push(`Responsáveis Adicionais: ${atualLista.length} → ${novaLista.length}`);
        }
      }

      const dpDepois = Object.assign({}, dpAntes);
      let dpMudou = false;

      const respPagRaw = body.responsavel_pagamento ?? body.responsavelPagamento;
      if (respPagRaw !== undefined && respPagRaw !== null) {
        const rp = /outro/i.test(String(respPagRaw)) ? "Outro Responsável" : "O próprio Paciente";
        if (dpDepois.responsavelPagamento !== rp) {
          alteracoes.push(`Responsável pelo Pagamento: "${dpDepois.responsavelPagamento}" → "${rp}"`);
          dpDepois.responsavelPagamento = rp;
          dpMudou = true;
        }
      }

      const nomePagRaw = body.nome_pagador ?? body.nomePagador;
      if (nomePagRaw !== undefined && nomePagRaw !== null) {
        const np = String(nomePagRaw).trim();
        if (dpDepois.nomePagador !== np) {
          alteracoes.push(`Nome do Pagador: "${dpDepois.nomePagador || "vazio"}" → "${np || "vazio"}"`);
          dpDepois.nomePagador = np;
          dpMudou = true;
        }
      }

      const cpfPagRaw = body.cpf_pagador ?? body.cpfPagador;
      if (cpfPagRaw !== undefined && cpfPagRaw !== null) {
        const rawStr = String(cpfPagRaw).trim();
        const digitsPag = rawStr.replace(/\D/g, "");
        const fmtPag = rawStr ? formatarCPF(digitsPag) : "";
        if (rawStr && !validarCpfApi(digitsPag)) {
          return res.status(400).json({ status: "erro", mensagem: "CPF do pagador inválido (dígito verificador incorreto)." });
        }
        if (dpDepois.cpfPagador !== fmtPag) {
          alteracoes.push(`CPF do Pagador: "${dpDepois.cpfPagador || "vazio"}" → "${fmtPag || "vazio"}"`);
          dpDepois.cpfPagador = fmtPag;
          dpMudou = true;
        }
      }

      const opcaoEnvioRaw = body.opcao_envio ?? body.opcaoEnvio ?? body.envio_fatura;
      if (opcaoEnvioRaw !== undefined && opcaoEnvioRaw !== null) {
        const normOpt = norm(String(opcaoEnvioRaw));
        let oe = "WhatsApp";
        if (normOpt.includes("ambos")) oe = "Ambos";
        else if (normOpt.includes("mail")) oe = "E-mail";
        else if (normOpt.includes("somente")) oe = "Somente fatura";
        if (dpDepois.opcaoEnvio !== oe) {
          alteracoes.push(`Envio da Fatura/Boleto: "${dpDepois.opcaoEnvio}" → "${oe}"`);
          dpDepois.opcaoEnvio = oe;
          dpMudou = true;
        }
      }

      const waFatRaw = body.whatsapp_faturamento ?? body.whatsappFaturamento;
      if (waFatRaw !== undefined && waFatRaw !== null) {
        const wf = String(waFatRaw).trim();
        if (dpDepois.whatsappFaturamento !== wf) {
          alteracoes.push(`WhatsApp Faturamento: "${dpDepois.whatsappFaturamento || "vazio"}" → "${wf || "vazio"}"`);
          dpDepois.whatsappFaturamento = wf;
          dpMudou = true;
        }
      }

      const reajRaw = body.data_reajuste ?? body.dataReajuste;
      if (reajRaw !== undefined && reajRaw !== null) {
        const rj = String(reajRaw).trim();
        if (rj && !/^(0[1-9]|1[0-2])\/\d{2}$/.test(rj)) {
          return res.status(400).json({ status: "erro", mensagem: "Data do reajuste inválida. Use o formato MM/AA (ex.: 05/27)." });
        }
        if (dpDepois.dataReajuste !== rj) {
          alteracoes.push(`Data do Reajuste: "${dpDepois.dataReajuste || "vazio"}" → "${rj || "vazio"}"`);
          dpDepois.dataReajuste = rj;
          dpMudou = true;
        }
      }

      // Regras condicionais do frontend (PatientRecord.tsx L2573-2641)
      if (dpDepois.responsavelPagamento === "Outro Responsável") {
        if (!String(dpDepois.nomePagador || "").trim() || !validarCpfApi(dpDepois.cpfPagador)) {
          return res.status(400).json({
            status: "erro",
            mensagem: "Quando Responsável pelo Pagamento é 'Outro Responsável', Nome do Pagador e CPF válido do Pagador são obrigatórios."
          });
        }
      } else {
        if (dpDepois.nomePagador || dpDepois.cpfPagador) {
          dpDepois.nomePagador = "";
          dpDepois.cpfPagador = "";
          dpMudou = true;
        }
      }

      const emailEfetivo = updateDocPayload.email !== undefined ? updateDocPayload.email : (p.email || "");
      if (dpDepois.opcaoEnvio === "WhatsApp" || dpDepois.opcaoEnvio === "Ambos") {
        if (!String(dpDepois.whatsappFaturamento || "").trim()) {
          return res.status(400).json({
            status: "erro",
            mensagem: "WhatsApp para Faturamento é obrigatório quando o envio é 'WhatsApp' ou 'Ambos'."
          });
        }
      } else if (dpDepois.whatsappFaturamento) {
        dpDepois.whatsappFaturamento = "";
        dpMudou = true;
      }

      const emailFatFinal = (dpDepois.opcaoEnvio === "E-mail" || dpDepois.opcaoEnvio === "Ambos") ? emailEfetivo : "";
      if (dpDepois.emailFaturamento !== emailFatFinal) {
        dpDepois.emailFaturamento = emailFatFinal;
        dpMudou = true;
      }

      if (dpMudou) {
        updateDocPayload.dadosPagamento = dpDepois;
        antesAudit.dadosPagamento = dpAntes;
        depoisAudit.dadosPagamento = dpDepois;
      }

      if (alteracoes.length === 0) {
        return res.json({ status: "sucesso", mensagem: "Nenhuma alteração necessária.", alteracoes: [], pacienteId });
      }

      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      updateDocPayload.updatedAt = nowIso;

      const batch = db.batch();
      batch.update(docRef, updateDocPayload);
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "pacientes",
        documentId: pacienteId,
        description: `[${origem}] Geral & Contato atualizado (${p.nome || pacienteId}): ${alteracoes.join("; ")}`,
        origem,
        operacao: "PATCH_GERAL_CONTATO",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: antesAudit,
        depois: depoisAudit
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        pacienteId,
        nomePaciente: updateDocPayload.nome || p.nome || "",
        alteracoes,
        auditLogId: logId
      });
    }

    // 7) GET /pacientes/:id/agendamentos?mes=YYYY-MM
    if (metodo === "GET" && matchAgendamentos) {
      const pacienteId = decodeURIComponent(matchAgendamentos[1]).trim();
      const pacSnap = await db.collection("pacientes").doc(pacienteId).get();
      if (!pacSnap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }
      const p = pacSnap.data() || {};
      const hoje = new Date();
      const mesParam = String(req.query.mes || `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}`).trim();
      const agSnap = await db.collection("agendamentos").where("idPaciente", "==", pacienteId).get();

      const lista = [];
      let totalRepasse = 0;
      let totalAjuda = 0;
      let totalTaxaAdm = 0;
      let totalAtivos = 0;

      for (const docAg of agSnap.docs) {
        const a = docAg.data() || {};
        if (mesParam && (!a.data || !String(a.data).startsWith(mesParam))) continue;
        const mult = multiplicadorTipoDiaApi(a.tipoDia);
        const falta = Boolean(a.considerarFalta);
        const cancelado = a.status === "Cancelado";
        const baseRepasse = falta ? 0 : (parseNumeroSeguroApi(a.valorRepasse ?? a.valorPlantao, 0));
        const baseTaxa = falta ? 0 : parseNumeroSeguroApi(a.taxaAdm, 0);
        const baseAjuda = falta ? 0 : parseNumeroSeguroApi(a.ajudaCusto, 0);
        const repasseEfetivo = Number((baseRepasse * mult).toFixed(2));
        const taxaEfetiva = Number((baseTaxa * mult).toFixed(2));
        const faturamentoTotal = Number((repasseEfetivo + taxaEfetiva + baseAjuda).toFixed(2));

        if (!cancelado && !falta) {
          totalAtivos++;
          totalRepasse += repasseEfetivo;
          totalAjuda += baseAjuda;
          totalTaxaAdm += taxaEfetiva;
        }

        lista.push({
          id: docAg.id,
          data: a.data || "",
          horario: a.horario || "",
          idProfissional: a.idProfissional || "",
          nomeProfissional: a.nomeProfissional || "",
          status: a.status || "Confirmado",
          tipoEscala: a.tipoEscala || a.tipoPlantao || "",
          tipoDia: a.tipoDia || "Normal",
          isCuringa: Boolean(a.isCuringa),
          considerarFalta: falta,
          motivoFalta: a.motivoFalta || "",
          escalaCongelada: Boolean(a.escalaCongelada),
          observacao: a.observacao || "",
          valorRepasseBase: baseRepasse,
          valorRepasseEfetivo: repasseEfetivo,
          ajudaCusto: baseAjuda,
          taxaAdmEfetiva: taxaEfetiva,
          faturamentoTotal
        });
      }

      lista.sort((x, y) => String(x.data).localeCompare(String(y.data)) || String(x.horario).localeCompare(String(y.horario)));

      return res.json({
        status: "sucesso",
        pacienteId,
        nomePaciente: p.nome || "",
        mes: mesParam,
        mesConcluido: mesEstaConcluidoApi(p, `${mesParam}-01`),
        totalPlantoes: lista.length,
        totalAtivos,
        resumoFinanceiro: {
          repasseTotal: Number(totalRepasse.toFixed(2)),
          ajudaCustoTotal: Number(totalAjuda.toFixed(2)),
          taxaAdmTotal: Number(totalTaxaAdm.toFixed(2)),
          faturamentoTotal: Number((totalRepasse + totalAjuda + totalTaxaAdm).toFixed(2))
        },
        agendamentos: lista
      });
    }

    // 8) POST /pacientes/:id/agendamentos (agendamento unitário ou em lote)
    if (metodo === "POST" && matchAgendamentos) {
      const pacienteId = decodeURIComponent(matchAgendamentos[1]).trim();
      const pacSnap = await db.collection("pacientes").doc(pacienteId).get();
      if (!pacSnap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      }
      const p = pacSnap.data() || {};

      const datasRaw = Array.isArray(body.datas) ? body.datas : (body.data ? [body.data] : []);
      const datasYmd = datasRaw.map(d => normalizarDataYmdApi(d)).filter(Boolean);
      if (datasYmd.length === 0) {
        return res.status(400).json({ status: "erro", mensagem: "Informe ao menos uma data válida (YYYY-MM-DD ou DD/MM/AAAA)." });
      }

      for (const dt of datasYmd) {
        if (mesEstaConcluidoApi(p, dt)) {
          const [yr, mo] = dt.split("-");
          return res.status(409).json({
            status: "conflito",
            mensagem: `A escala de ${mo}/${yr} já está concluída (congelada) para este paciente. Reabra a escala primeiro.`
          });
        }
      }

      const idProfissional = String(body.idProfissional || body.profissionalId || "").trim();
      const nomeProfissional = String(body.nomeProfissional || body.profissionalNome || "").trim();
      if (!nomeProfissional) {
        return res.status(400).json({ status: "erro", mensagem: "Profissional obrigatório para o agendamento." });
      }

      const tiposPlano = normalizarTiposPlantaoPaciente(p);
      const modoIdReq = String(body.modoId || body.modo_id || "").trim();
      const tipoReq = String(body.tipo_escala || body.tipoEscala || "").trim();
      let chosen = tiposPlano.find(t => t.isPrincipal) || tiposPlano[0];
      if (modoIdReq) {
        const byId = tiposPlano.find(t => String(t.id) === modoIdReq);
        if (byId) chosen = byId;
      } else if (tipoReq) {
        const byTipo = tiposPlano.find(t => norm(t.tipoEscala).includes(norm(tipoReq)));
        if (byTipo) chosen = byTipo;
      }

      const horaInicio = String(body.horario_inicio || body.horaInicio || chosen.horaInicio || "07:00").trim();
      const tipoEscalaStr = String(body.tipo_escala || body.tipoEscala || chosen.tipoEscala || "Plantão 24h").trim();
      const duracaoHrs = extrairDuracaoHorasApi(tipoEscalaStr);
      const horarioStr = body.horario || `${horaInicio}-${calcularHoraTerminoApi(horaInicio, duracaoHrs)}`;

      const baseRepasse = body.valor_plantao !== undefined ? parseNumeroSeguroApi(body.valor_plantao, chosen.valorPlantao) : chosen.valorPlantao;
      const baseTransporte = body.valor_transporte !== undefined ? parseNumeroSeguroApi(body.valor_transporte, chosen.valorTransporte) : chosen.valorTransporte;
      const baseAlimentacao = body.valor_alimentacao !== undefined ? parseNumeroSeguroApi(body.valor_alimentacao, chosen.valorAlimentacao) : chosen.valorAlimentacao;
      const baseTaxa = body.taxa_adm !== undefined ? parseNumeroSeguroApi(body.taxa_adm, chosen.taxaAdm) : chosen.taxaAdm;
      const baseAjuda = baseTransporte + baseAlimentacao;

      const tipoDia = ["Normal", "Feriado 20%", "Feriado 50%"].includes(body.tipoDia || body.tipo_dia)
        ? (body.tipoDia || body.tipo_dia)
        : "Normal";
      const isCuringa = Boolean(body.isCuringa ?? body.curinga ?? false);
      const obsBase = String(body.observacao || "").trim() || (isCuringa ? "CURINGA" : "");
      const is48h = tipoEscalaStr.toLowerCase().includes("48h") || String(body.padraoEscala || "").toLowerCase() === "48x48";
      const pagarTransporteDia2 = Boolean(body.pagarTransporte48hDia2 ?? false);

      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const batch = db.batch();
      const criados = [];
      let parentId = "";

      datasYmd.forEach((dt, idx) => {
        const ciclo = is48h ? ((idx % 2) + 1) : 1;
        if (is48h && ciclo === 1) {
          parentId = `pai-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        }
        const dayTransporte = (is48h && ciclo === 2 && !pagarTransporteDia2) ? 0 : baseTransporte;
        const dayAjuda = dayTransporte + baseAlimentacao;
        const refAg = db.collection("agendamentos").doc();
        const payloadAg = {
          idPaciente: pacienteId,
          idProfissional: idProfissional || "n/a",
          nomeProfissional,
          data: dt,
          horario: horarioStr,
          valorPlantao: baseRepasse,
          valorRepasse: baseRepasse,
          ajudaCusto: dayAjuda,
          valorTransporte: dayTransporte,
          valorAlimentacao: baseAlimentacao,
          taxaAdm: baseTaxa,
          status: "Confirmado",
          observacao: obsBase,
          tipoDia,
          isCuringa,
          ciclo,
          idAgendamentoPai: is48h ? parentId : null,
          tipoEscala: tipoEscalaStr,
          tipoPlantao: tipoEscalaStr,
          duracao: `${duracaoHrs}h`,
          cargaHoraria: `${duracaoHrs}h`,
          createdAt: nowIso
        };
        batch.set(refAg, payloadAg);
        criados.push({ id: refAg.id, ...payloadAg });
      });

      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "CREATE",
        collection: "agendamentos",
        documentId: criados.length === 1 ? criados[0].id : pacienteId,
        description: `[${origem}] ${criados.length} plantão(ões) agendado(s) para ${p.nome || pacienteId} com ${nomeProfissional} em ${datasYmd.join(", ")} (${tipoEscalaStr} / ${tipoDia}${isCuringa ? " / CURINGA" : ""})`,
        origem,
        operacao: "POST_AGENDAMENTOS",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        depois: { ids: criados.map(c => c.id), total: criados.length, datas: datasYmd }
      });
      await batch.commit();

      return res.status(201).json({
        status: "sucesso",
        pacienteId,
        nomePaciente: p.nome || "",
        totalCriados: criados.length,
        agendamentos: criados,
        auditLogId: logId
      });
    }

    // 9) POST /pacientes/:id/agendamentos/concluir
    if (metodo === "POST" && matchAgendamentosConcluir) {
      const pacienteId = decodeURIComponent(matchAgendamentosConcluir[1]).trim();
      const pacRef = db.collection("pacientes").doc(pacienteId);
      const pacSnap = await pacRef.get();
      if (!pacSnap.exists) return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      const p = pacSnap.data() || {};

      const inicio = normalizarDataYmdApi(body.dataInicio || body.data_inicio);
      const fim = normalizarDataYmdApi(body.dataFim || body.data_fim);
      if (!inicio || !fim) {
        return res.status(400).json({ status: "erro", mensagem: "Informe data_inicio e data_fim (YYYY-MM-DD)." });
      }
      const [yr, mo] = inicio.split("-");
      const mesAnoKey = `${mo.padStart(2, "0")}/${yr}`;

      const agSnap = await db.collection("agendamentos").where("idPaciente", "==", pacienteId).get();
      const matches = agSnap.docs.filter(d => {
        const a = d.data() || {};
        return a.data >= inicio && a.data <= fim && a.status !== "Concluido" && a.status !== "Cancelado" && a.status !== "Faturada";
      });

      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const currentMeses = Array.isArray(p.mesesConcluidos) ? p.mesesConcluidos : [];
      const updatedMeses = currentMeses.includes(mesAnoKey) ? currentMeses : [...currentMeses, mesAnoKey];

      const batch = db.batch();
      matches.forEach(d => {
        batch.update(d.ref, { status: "Concluido", escalaCongelada: true, updatedAt: nowIso });
      });
      batch.update(pacRef, { mesesConcluidos: updatedMeses, updatedAt: nowIso });
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "agendamentos",
        documentId: pacienteId,
        description: `[${origem}] Escala de ${mesAnoKey} concluída para ${p.nome || pacienteId} (${matches.length} plantão(ões) congelados entre ${inicio} e ${fim})`,
        origem,
        operacao: "CONCLUIR_ESCALA",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { mesesConcluidos: currentMeses },
        depois: { mesesConcluidos: updatedMeses, plantoesConcluidos: matches.length }
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        pacienteId,
        mesAno: mesAnoKey,
        plantoesConcluidos: matches.length,
        auditLogId: logId
      });
    }

    // 10) POST /pacientes/:id/agendamentos/reabrir
    if (metodo === "POST" && matchAgendamentosReabrir) {
      const pacienteId = decodeURIComponent(matchAgendamentosReabrir[1]).trim();
      const pacRef = db.collection("pacientes").doc(pacienteId);
      const pacSnap = await pacRef.get();
      if (!pacSnap.exists) return res.status(404).json({ status: "erro", mensagem: "Paciente não encontrado." });
      const p = pacSnap.data() || {};

      const inicio = normalizarDataYmdApi(body.dataInicio || body.data_inicio);
      const fim = normalizarDataYmdApi(body.dataFim || body.data_fim);
      if (!inicio || !fim) {
        return res.status(400).json({ status: "erro", mensagem: "Informe data_inicio e data_fim (YYYY-MM-DD)." });
      }
      const [yr, mo] = inicio.split("-");
      const formattedMo = mo.padStart(2, "0");
      const keysRemover = new Set([`${formattedMo}/${yr}`, `${formattedMo}-${yr}`, `${yr}-${formattedMo}`]);

      const agSnap = await db.collection("agendamentos").where("idPaciente", "==", pacienteId).get();
      const matches = agSnap.docs.filter(d => {
        const a = d.data() || {};
        return a.data >= inicio && a.data <= fim && (a.status === "Concluido" || a.escalaCongelada) && a.status !== "Faturada";
      });

      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const currentMeses = Array.isArray(p.mesesConcluidos) ? p.mesesConcluidos : [];
      const updatedMeses = currentMeses.filter(m => !keysRemover.has(m));

      const batch = db.batch();
      matches.forEach(d => {
        batch.update(d.ref, { status: "Aberta", escalaCongelada: false, updatedAt: nowIso });
      });
      batch.update(pacRef, { mesesConcluidos: updatedMeses, updatedAt: nowIso });
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "agendamentos",
        documentId: pacienteId,
        description: `[${origem}] Escala de ${formattedMo}/${yr} reaberta para ${p.nome || pacienteId} (${matches.length} plantão(ões) descongelados)`,
        origem,
        operacao: "REABRIR_ESCALA",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { mesesConcluidos: currentMeses },
        depois: { mesesConcluidos: updatedMeses, plantoesReabertos: matches.length }
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        pacienteId,
        mesAno: `${formattedMo}/${yr}`,
        plantoesReabertos: matches.length,
        auditLogId: logId
      });
    }

    // 11) POST /pacientes/:id/agendamentos/:agId/cancelar
    if (metodo === "POST" && matchAgendamentoCancelar) {
      const pacienteId = decodeURIComponent(matchAgendamentoCancelar[1]).trim();
      const agId = decodeURIComponent(matchAgendamentoCancelar[2]).trim();
      const agRef = db.collection("agendamentos").doc(agId);
      const agSnap = await agRef.get();
      if (!agSnap.exists) return res.status(404).json({ status: "erro", mensagem: "Agendamento não encontrado." });
      const ag = agSnap.data() || {};
      if (ag.idPaciente && ag.idPaciente !== pacienteId) {
        return res.status(400).json({ status: "erro", mensagem: "Este agendamento não pertence ao paciente informado." });
      }
      if (ag.status === "Concluido" || ag.escalaCongelada || ag.status === "Faturada" || ag.faturado) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "Plantão bloqueado (Concluído/Congelado ou Faturado). Reabra a escala antes de cancelar."
        });
      }

      const motivo = String(body.motivo || "Cancelamento solicitado pelo gestor").trim();
      const obsNova = (ag.observacao ? `${ag.observacao}\n` : "") + `Motivo: ${motivo}`;
      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const batch = db.batch();
      batch.update(agRef, { status: "Cancelado", observacao: obsNova, updatedAt: nowIso });
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "agendamentos",
        documentId: agId,
        description: `[${origem}] Plantão cancelado (${ag.data} / ${ag.nomeProfissional}): Motivo: ${motivo}`,
        origem,
        operacao: "CANCELAR_AGENDAMENTO",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { status: ag.status, observacao: ag.observacao || "" },
        depois: { status: "Cancelado", observacao: obsNova }
      });
      await batch.commit();

      return res.json({ status: "sucesso", agendamentoId: agId, auditLogId: logId });
    }

    // 12) POST /pacientes/:id/agendamentos/:agId/pagar-curinga
    if (metodo === "POST" && matchAgendamentoPagarCuringa) {
      const pacienteId = decodeURIComponent(matchAgendamentoPagarCuringa[1]).trim();
      const agId = decodeURIComponent(matchAgendamentoPagarCuringa[2]).trim();
      const [pacSnap, agSnap] = await Promise.all([
        db.collection("pacientes").doc(pacienteId).get(),
        db.collection("agendamentos").doc(agId).get()
      ]);
      if (!agSnap.exists) return res.status(404).json({ status: "erro", mensagem: "Agendamento não encontrado." });
      const ag = agSnap.data() || {};
      const p = pacSnap.exists ? (pacSnap.data() || {}) : {};
      const ehCuringa = Boolean(ag.isCuringa) || String(ag.observacao || "").toLowerCase().includes("curinga");
      if (!ehCuringa) {
        return res.status(400).json({ status: "erro", mensagem: "Este plantão não está marcado como CURINGA." });
      }

      const targetYmd = normalizarDataYmdApi(ag.data);
      const profId = String(ag.idProfissional || "").trim();
      const profNome = String(ag.nomeProfissional || "").trim();
      const profNomeNorm = norm(profNome);

      // Trava anti-duplicidade em debitos_profissionais
      const debSnap = await db.collection("debitos_profissionais").get();
      for (const dDoc of debSnap.docs) {
        const d = dDoc.data() || {};
        if (!norm(d.motivo).includes("curinga")) continue;
        if (normalizarDataYmdApi(d.data) !== targetYmd) continue;
        const dProfId = String(d.idProfissional || d.profissionalId || "").trim();
        const idBate = Boolean(profId && dProfId && dProfId === profId);
        const nomeBate = Boolean(profNomeNorm && norm(d.nomeProfissional) === profNomeNorm);
        if (idBate || nomeBate) {
          const dataBr = targetYmd ? targetYmd.split("-").reverse().join("/") : ag.data;
          return res.status(409).json({
            status: "duplicidade",
            mensagem: `Atenção: já existe um lançamento de CURINGA registrado em Gestão de Débitos para ${profNome || "esta profissional"} na data ${dataBr}.`
          });
        }
      }

      const mult = multiplicadorTipoDiaApi(ag.tipoDia);
      const repasseBase = parseNumeroSeguroApi(ag.valorRepasse ?? ag.valorPlantao, 0);
      const ajudaBase = parseNumeroSeguroApi(ag.ajudaCusto, 0);
      const valorCalculado = Number(((repasseBase * mult) + ajudaBase).toFixed(2));
      const valorFinal = body.valor !== undefined ? parseNumeroSeguroApi(body.valor, valorCalculado) : valorCalculado;
      const obsDebito = String(body.observacao || `Pagamento Curinga - Plantão ${targetYmd} (${p.nome || pacienteId})`).trim();

      const nowIso = new Date().toISOString();
      const debId = `deb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const debitoPayload = {
        id: debId,
        idProfissional: profId || "n/a",
        nomeProfissional: profNome,
        idPaciente: pacienteId,
        nomePaciente: p.nome || "",
        data: targetYmd,
        valor: valorFinal,
        motivo: "Curinga",
        status: "pendente",
        observacao: obsDebito,
        agendamentoIdOrigem: agId,
        createdAt: nowIso
      };

      const batch = db.batch();
      batch.set(db.collection("debitos_profissionais").doc(debId), debitoPayload);
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "CREATE",
        collection: "debitos_profissionais",
        documentId: debId,
        description: `[${origem}] Pagamento Curinga registrado em Gestão de Débitos: ${profNome} | Paciente ${p.nome || pacienteId} | Data ${targetYmd} | Valor ${formatarMoeda(valorFinal)}`,
        origem,
        operacao: "PAGAR_CURINGA_PLANTAO",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        depois: debitoPayload
      });
      await batch.commit();

      return res.status(201).json({
        status: "sucesso",
        debitoId: debId,
        valor: valorFinal,
        auditLogId: logId
      });
    }

    // 13) PATCH /pacientes/:id/agendamentos/:agId (editar plantão + falta)
    if (metodo === "PATCH" && matchAgendamentoId) {
      const pacienteId = decodeURIComponent(matchAgendamentoId[1]).trim();
      const agId = decodeURIComponent(matchAgendamentoId[2]).trim();
      const [pacSnap, agSnap] = await Promise.all([
        db.collection("pacientes").doc(pacienteId).get(),
        db.collection("agendamentos").doc(agId).get()
      ]);
      if (!agSnap.exists) return res.status(404).json({ status: "erro", mensagem: "Agendamento não encontrado." });
      const ag = agSnap.data() || {};
      const p = pacSnap.exists ? (pacSnap.data() || {}) : {};
      if (ag.status === "Faturada" || ag.faturado || ag.status === "Concluido" || ag.escalaCongelada) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "Plantão bloqueado (Faturado ou Concluído/Congelado). Edição não permitida."
        });
      }

      const tiposPlano = normalizarTiposPlantaoPaciente(p);
      const novaData = body.data ? normalizarDataYmdApi(body.data) : ag.data;
      const novoProfId = body.idProfissional !== undefined ? String(body.idProfissional).trim() : ag.idProfissional;
      const novoProfNome = body.nomeProfissional !== undefined ? String(body.nomeProfissional).trim() : ag.nomeProfissional;
      const novoTipoDia = ["Normal", "Feriado 20%", "Feriado 50%"].includes(body.tipoDia || body.tipo_dia)
        ? (body.tipoDia || body.tipo_dia)
        : (ag.tipoDia || "Normal");
      const novoCuringa = (body.isCuringa ?? body.curinga) !== undefined ? Boolean(body.isCuringa ?? body.curinga) : Boolean(ag.isCuringa);
      const novaFalta = body.considerarFalta !== undefined ? Boolean(body.considerarFalta) : Boolean(ag.considerarFalta);
      const novoMotivoFalta = novaFalta ? String(body.motivoFalta || ag.motivoFalta || "Não Informado").trim() : "";

      let novoHorario = ag.horario || "07:00-19:00";
      let novoTipoEscala = ag.tipoEscala || ag.tipoPlantao || "Plantão 24h";
      let baseRepasse = parseNumeroSeguroApi(ag.valorRepasse ?? ag.valorPlantao, 0);
      let baseAjuda = parseNumeroSeguroApi(ag.ajudaCusto, 0);
      let baseTaxa = parseNumeroSeguroApi(ag.taxaAdm, 0);

      if (body.modoId || body.tipo_escala || body.tipoEscala) {
        const chosen =
          (body.modoId && tiposPlano.find(t => String(t.id) === String(body.modoId))) ||
          tiposPlano.find(t => norm(t.tipoEscala).includes(norm(body.tipo_escala || body.tipoEscala))) ||
          tiposPlano[0];
        if (chosen) {
          novoTipoEscala = chosen.tipoEscala;
          const dur = extrairDuracaoHorasApi(chosen.tipoEscala);
          novoHorario = `${chosen.horaInicio}-${calcularHoraTerminoApi(chosen.horaInicio, dur)}`;
          baseRepasse = chosen.valorPlantao;
          baseAjuda = chosen.ajudaCusto;
          baseTaxa = chosen.taxaAdm;
        }
      }
      if (body.horario) novoHorario = String(body.horario).trim();
      if (body.valor_plantao !== undefined) baseRepasse = parseNumeroSeguroApi(body.valor_plantao, baseRepasse);
      if (body.ajuda_custo !== undefined) baseAjuda = parseNumeroSeguroApi(body.ajuda_custo, baseAjuda);
      if (body.taxa_adm !== undefined) baseTaxa = parseNumeroSeguroApi(body.taxa_adm, baseTaxa);

      let obsLimpa = body.observacao !== undefined ? String(body.observacao).trim() : String(ag.observacao || "").trim();
      if (!novoCuringa) {
        if (obsLimpa.toUpperCase() === "CURINGA") obsLimpa = "";
        else if (obsLimpa.toUpperCase().includes("CURINGA")) obsLimpa = obsLimpa.replace(/curinga/gi, "").trim();
      } else if (!obsLimpa) {
        obsLimpa = "CURINGA";
      }

      const durHrs = extrairDuracaoHorasApi(novoTipoEscala);
      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const updateAgPayload = {
        idProfissional: novoProfId || "n/a",
        nomeProfissional: novoProfNome,
        data: novaData,
        horario: novoHorario,
        valorPlantao: novaFalta ? 0 : baseRepasse,
        valorRepasse: novaFalta ? 0 : baseRepasse,
        ajudaCusto: novaFalta ? 0 : baseAjuda,
        taxaAdm: novaFalta ? 0 : baseTaxa,
        tipoDia: novoTipoDia,
        isCuringa: novoCuringa,
        observacao: obsLimpa,
        considerarFalta: novaFalta,
        motivoFalta: novoMotivoFalta,
        atendimentoRealizado: body.atendimentoRealizado || ag.atendimentoRealizado || (novaFalta ? "Não" : "Sim"),
        tipoEscala: novoTipoEscala,
        tipoPlantao: novoTipoEscala,
        duracao: `${durHrs}h`,
        cargaHoraria: `${durHrs}h`,
        updatedAt: nowIso
      };

      const batch = db.batch();
      batch.update(db.collection("agendamentos").doc(agId), updateAgPayload);
      if (novaFalta && !ag.considerarFalta && novoProfId && novoProfId !== "n/a") {
        const ocRef = db.collection("profissionais").doc(novoProfId).collection("ocorrencias").doc();
        batch.set(ocRef, {
          data: novaData,
          paciente: p.nome || "Não Informado",
          pacienteNome: p.nome || "Não Informado",
          pacienteId,
          descricao: `Falta registrada via Agenda. Motivo: ${novoMotivoFalta || "Não Informado"}`,
          tipo: "automatica",
          bloquearEscala: false,
          mesAno: String(novaData).substring(0, 7),
          timestamp: admin.firestore.FieldValue.serverTimestamp()
        });
      }
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "UPDATE",
        collection: "agendamentos",
        documentId: agId,
        description: `[${origem}] Plantão editado (${novaData} / ${novoProfNome} / ${novoTipoDia}${novaFalta ? " / FALTA" : ""})`,
        origem,
        operacao: "PATCH_AGENDAMENTO",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: { data: ag.data, nomeProfissional: ag.nomeProfissional, horario: ag.horario, tipoDia: ag.tipoDia, isCuringa: ag.isCuringa, considerarFalta: ag.considerarFalta },
        depois: updateAgPayload
      });
      await batch.commit();

      return res.json({ status: "sucesso", agendamentoId: agId, auditLogId: logId, agendamento: updateAgPayload });
    }

    // 14) DELETE /pacientes/:id/agendamentos/:agId (exclusão definitiva explícita)
    if (metodo === "DELETE" && matchAgendamentoId) {
      const pacienteId = decodeURIComponent(matchAgendamentoId[1]).trim();
      const agId = decodeURIComponent(matchAgendamentoId[2]).trim();
      const agRef = db.collection("agendamentos").doc(agId);
      const agSnap = await agRef.get();
      if (!agSnap.exists) return res.status(404).json({ status: "erro", mensagem: "Agendamento não encontrado." });
      const ag = agSnap.data() || {};
      if (ag.idPaciente && ag.idPaciente !== pacienteId) {
        return res.status(400).json({ status: "erro", mensagem: "Este agendamento não pertence ao paciente informado." });
      }
      if (ag.status === "Concluido" || ag.escalaCongelada || ag.status === "Faturada" || ag.faturado) {
        return res.status(409).json({
          status: "conflito",
          mensagem: "Escala fechada/faturada. Não é possível excluir permanentemente este plantão."
        });
      }

      const nowIso = new Date().toISOString();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const batch = db.batch();
      batch.delete(agRef);
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "DELETE",
        collection: "agendamentos",
        documentId: agId,
        description: `[${origem}] Plantão EXCLUÍDO permanentemente (${ag.data} / ${ag.nomeProfissional} / Paciente ${pacienteId})`,
        origem,
        operacao: "DELETE_AGENDAMENTO",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: ag,
        depois: null
      });
      await batch.commit();

      return res.json({ status: "sucesso", agendamentoIdExcluido: agId, auditLogId: logId });
    }

    // 15) GET /profissionais/:id/agenda (padrão: mês atual)
    if (metodo === "GET" && matchProfAgenda) {
      const profId = decodeURIComponent(matchProfAgenda[1]).trim();
      const profSnap = await db.collection("profissionais").doc(profId).get();
      if (!profSnap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Profissional não encontrado." });
      }
      const prof = profSnap.data() || {};
      const profNome = String(prof.nome || prof.nomeCompleto || "").trim();

      const normTxt = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      const normYmd = (v) => {
        const s = String(v || "").trim();
        if (!s) return "";
        if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.substring(0, 10);
        const m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
        return m ? `${m[3]}-${m[2]}-${m[1]}` : "";
      };

      const mesAtual = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).substring(0, 7);
      const qTodos = String(req.query.todosPeriodos || "").toLowerCase() === "true" || String(req.query.mes || "").toLowerCase() === "todos";
      const qDataIni = normYmd(req.query.dataInicio || "");
      const qDataFim = normYmd(req.query.dataFim || "");
      const qMes = (!qTodos && !qDataIni && !qDataFim)
        ? (String(req.query.mes || "").trim() || mesAtual)
        : "";
      const qPac = normTxt(req.query.paciente || "");

      const agColl = db.collection("agendamentos");
      const consultas = [
        agColl.where("idProfissional", "==", profId).get().catch(() => null),
        agColl.where("profissionalId", "==", profId).get().catch(() => null),
      ];
      if (profNome) {
        consultas.push(agColl.where("nomeProfissional", "==", profNome).get().catch(() => null));
      }
      const snaps = await Promise.all(consultas);

      const mapaAg = new Map();
      for (const s of snaps) {
        if (!s || !s.docs) continue;
        for (const d of s.docs) {
          if (!mapaAg.has(d.id)) mapaAg.set(d.id, { id: d.id, ...(d.data() || {}) });
        }
      }

      const todos = Array.from(mapaAg.values());

      // Resolve nomes de pacientes faltantes em lote
      const pacIdsFaltantes = new Set();
      for (const a of todos) {
        const pid = String(a.idPaciente || a.pacienteId || "").trim();
        if (pid && !a.nomePaciente && !a.pacienteNome) pacIdsFaltantes.add(pid);
      }
      const mapaPacientes = new Map();
      if (pacIdsFaltantes.size > 0) {
        const refs = Array.from(pacIdsFaltantes).map((id) => db.collection("pacientes").doc(id));
        const pSnaps = await db.getAll(...refs).catch(() => []);
        for (const ps of pSnaps) {
          if (ps && ps.exists) {
            const pd = ps.data() || {};
            mapaPacientes.set(ps.id, String(pd.nome || pd.nomeCompleto || "").trim());
          }
        }
      }

      const mesesSet = new Set();
      const formatados = todos.map((a) => {
        const ymd = normYmd(a.data);
        if (ymd) mesesSet.add(ymd.substring(0, 7));
        const pid = String(a.idPaciente || a.pacienteId || "").trim();
        const nomePac = String(a.nomePaciente || a.pacienteNome || mapaPacientes.get(pid) || a.paciente || "Paciente não identificado").trim();
        return {
          id: a.id,
          data: ymd || String(a.data || ""),
          horario: String(a.horario || ""),
          idPaciente: pid,
          nomePaciente: nomePac,
          status: String(a.status || ""),
          tipoDia: String(a.tipoDia || ""),
          tipoEscala: String(a.tipoEscala || a.tipoPlantao || ""),
          isCuringa: Boolean(a.isCuringa),
          considerarFalta: Boolean(a.considerarFalta),
          escalaCongelada: Boolean(a.escalaCongelada),
          valorRepasse: Number(a.valorRepasse || 0),
          observacao: String(a.observacao || ""),
        };
      });

      formatados.sort((a, b) => String(b.data).localeCompare(String(a.data)) || String(b.horario).localeCompare(String(a.horario)));

      const filtrados = formatados.filter((a) => {
        if (qMes && !String(a.data).startsWith(qMes)) return false;
        if (qDataIni && (!a.data || a.data < qDataIni)) return false;
        if (qDataFim && (!a.data || a.data > qDataFim)) return false;
        if (qPac && !normTxt(a.nomePaciente).includes(qPac)) return false;
        return true;
      });

      return res.json({
        status: "sucesso",
        profissional: {
          id: profId,
          nome: profNome,
          status: String(prof.status || (prof.ativo === false ? "Inativo" : "Ativo")),
          ativo: prof.ativo !== false && String(prof.status || "").toLowerCase() !== "inativo",
        },
        filtroAplicado: {
          mes: qMes || (qTodos ? "todos" : ""),
          todosPeriodos: qTodos,
          dataInicio: qDataIni || "",
          dataFim: qDataFim || "",
          paciente: String(req.query.paciente || "").trim(),
        },
        totalGeral: formatados.length,
        totalFiltrado: filtrados.length,
        mesesDisponiveis: Array.from(mesesSet).sort((a, b) => b.localeCompare(a)),
        agendamentos: filtrados.slice(0, 100),
      });
    }

    // 16) GET /profissionais/:id/historico (padrão: mês atual)
    if (metodo === "GET" && matchProfHistorico) {
      const profId = decodeURIComponent(matchProfHistorico[1]).trim();
      const profRef = db.collection("profissionais").doc(profId);
      const [profSnap, occSnap] = await Promise.all([
        profRef.get(),
        profRef.collection("ocorrencias").get(),
      ]);
      if (!profSnap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Profissional não encontrado." });
      }
      const prof = profSnap.data() || {};
      const profNome = String(prof.nome || prof.nomeCompleto || "").trim();
      const mesAtual = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" }).substring(0, 7);

      const qMesRaw = String(req.query.mes || "").trim();
      const qTodos = qMesRaw.toLowerCase() === "todos" || String(req.query.todosPeriodos || "").toLowerCase() === "true";
      const qMes = qTodos ? "" : (qMesRaw || mesAtual);
      const normTxt = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      const qBusca = normTxt(req.query.busca || "");

      const todas = [];
      const mesesSet = new Set();
      let faltasMesAtual = 0;
      let debitosMesAtual = 0;

      for (const docSnap of occSnap.docs) {
        const oc = docSnap.data() || {};
        const dataStr = String(oc.data || "").trim();
        const ocMes = String(oc.mesAno || (dataStr ? dataStr.substring(0, 7) : "")).trim();
        if (ocMes) mesesSet.add(ocMes);

        const tipo = String(oc.tipo || "manual");
        const valor = Number(oc.valor || 0);
        if (ocMes === mesAtual) {
          if (tipo === "automatica") faltasMesAtual += 1;
          if (tipo === "automatica_debito") debitosMesAtual += valor;
        }

        const badgeTipo = tipo === "automatica"
          ? "SISTEMA / FALTA"
          : (tipo === "automatica_debito" ? "SISTEMA / DÉBITO" : "MANUAL");
        const badgeBloqueio = oc.bloquearEscala ? "BLOQUEIO DE ESCALA" : "SEM BLOQUEIO";

        todas.push({
          id: docSnap.id,
          data: dataStr,
          mesAno: ocMes,
          pacienteId: String(oc.pacienteId || ""),
          pacienteNome: String(oc.pacienteNome || oc.paciente || "Administrativa / Geral"),
          descricao: String(oc.descricao || ""),
          tipo,
          badgeTipo,
          bloquearEscala: Boolean(oc.bloquearEscala),
          badgeBloqueio,
          valor,
          createdAt: String(oc.createdAt || ""),
        });
      }

      todas.sort((a, b) => String(b.data).localeCompare(String(a.data)) || String(b.createdAt).localeCompare(String(a.createdAt)));

      const filtradas = todas.filter((oc) => {
        if (qMes && oc.mesAno !== qMes) return false;
        if (qBusca) {
          const alvo = normTxt(`${oc.pacienteNome} ${oc.descricao} ${oc.tipo} ${oc.badgeTipo}`);
          if (!alvo.includes(qBusca)) return false;
        }
        return true;
      });

      return res.json({
        status: "sucesso",
        profissional: {
          id: profId,
          nome: profNome,
          status: String(prof.status || (prof.ativo === false ? "Inativo" : "Ativo")),
          ativo: prof.ativo !== false && String(prof.status || "").toLowerCase() !== "inativo",
          pacientesBloqueados: Array.isArray(prof.pacientesBloqueados) ? prof.pacientesBloqueados : [],
        },
        resumoMesAtual: {
          mes: mesAtual,
          faltas: faltasMesAtual,
          debitos: Number(debitosMesAtual.toFixed(2)),
        },
        filtroAplicado: {
          mes: qMes || "todos",
          busca: String(req.query.busca || "").trim(),
        },
        totalGeral: todas.length,
        totalFiltrado: filtradas.length,
        mesesDisponiveis: Array.from(mesesSet).sort((a, b) => b.localeCompare(a)),
        ocorrencias: filtradas.slice(0, 100),
      });
    }

    // 17) POST /profissionais/:id/ocorrencias
    if (metodo === "POST" && matchProfOcorrencias) {
      const profId = decodeURIComponent(matchProfOcorrencias[1]).trim();
      const profRef = db.collection("profissionais").doc(profId);
      const profSnap = await profRef.get();
      if (!profSnap.exists) {
        return res.status(404).json({ status: "erro", mensagem: "Profissional não encontrado." });
      }
      const prof = profSnap.data() || {};
      const profNome = String(prof.nome || prof.nomeCompleto || profId).trim();

      const descricao = String(body.descricao || body.descricaoMotivo || "").trim();
      if (!descricao) {
        return res.status(400).json({ status: "erro", mensagem: "Descrição do motivo da ocorrência é obrigatória." });
      }

      const hojeYmd = new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
      const rawData = String(body.data || "").trim();
      let dataYmd = hojeYmd;
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawData)) {
        dataYmd = rawData;
      } else if (/^\d{2}\/\d{2}\/\d{4}$/.test(rawData)) {
        const [dd, mm, yyyy] = rawData.split("/");
        dataYmd = `${yyyy}-${mm}-${dd}`;
      }

      let pacienteId = String(body.pacienteId || "").trim();
      let pacienteNome = "Administrativa / Geral";
      if (pacienteId) {
        const pacSnap = await db.collection("pacientes").doc(pacienteId).get();
        if (!pacSnap.exists) {
          return res.status(404).json({ status: "erro", mensagem: "Paciente informado não encontrado." });
        }
        const pd = pacSnap.data() || {};
        pacienteNome = String(pd.nome || pd.nomeCompleto || body.pacienteNome || pacienteId).trim();
      } else if (body.pacienteNome && String(body.pacienteNome).trim() && !/^(nenhum|administrativa)/i.test(String(body.pacienteNome).trim())) {
        pacienteNome = String(body.pacienteNome).trim();
      }

      const bloquearEscala = Boolean(pacienteId && body.bloquearEscala === true);
      const nowIso = new Date().toISOString();
      const ocRef = profRef.collection("ocorrencias").doc();
      const logId = `log-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const ocPayload = {
        data: dataYmd,
        mesAno: dataYmd.substring(0, 7),
        pacienteId: pacienteId || "",
        paciente: pacienteNome,
        pacienteNome,
        descricao,
        bloquearEscala,
        createdAt: nowIso,
        tipo: "manual",
        timestamp: admin.firestore.FieldValue.serverTimestamp(),
      };

      const batch = db.batch();
      batch.set(ocRef, ocPayload);
      if (bloquearEscala && pacienteId) {
        batch.update(profRef, {
          pacientesBloqueados: admin.firestore.FieldValue.arrayUnion(pacienteId),
        });
      }
      batch.set(db.collection("LogsAuditoria").doc(logId), {
        id: logId,
        timestamp: nowIso,
        userId: actor,
        action: "CREATE",
        collection: `profissionais/${profId}/ocorrencias`,
        documentId: ocRef.id,
        description: `[${origem}] Ocorrência registrada para ${profNome} (${dataYmd} | ${pacienteNome}${bloquearEscala ? " | BLOQUEIO DE ESCALA" : ""})`,
        origem,
        operacao: "POST_OCORRENCIA_PROFISSIONAL",
        ...extrairMetaConfirmacaoApi(body, nowIso),
        antes: null,
        depois: { ...ocPayload, timestamp: nowIso },
      });
      await batch.commit();

      return res.json({
        status: "sucesso",
        ocorrenciaId: ocRef.id,
        auditLogId: logId,
        ocorrencia: { id: ocRef.id, ...ocPayload, timestamp: nowIso },
      });
    }

    return res.status(404).json({
      status: "erro",
      mensagem: `Rota não encontrada: ${metodo} ${rawPath}`
    });
  } catch (err) {
    console.error("[pacientesApi] Erro:", err);
    return res.status(500).json({ status: "erro", mensagem: err.message });
  }
});
