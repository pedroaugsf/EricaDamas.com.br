const { createHash } = require("node:crypto");

const PRIMEIRO_NUMERO = 180;
const SALTO_MAXIMO = 10;
const SEQUENCIA_ID = "contratos";
const CAMPOS_NUMERO = [
  "contrato.numeroContrato",
  "contrato.numero",
  "numeroContrato",
  "numero",
];
const indicesPorColecao = new WeakMap();

function erroContrato(status, message) {
  return Object.assign(new Error(message), { statusContrato: status });
}

function lerNumero(registro) {
  return registro.contrato?.numeroContrato || registro.contrato?.numero ||
    registro.numeroContrato || registro.numero || "";
}

function numeroNormalizado(valor) {
  const numero = Number(String(valor).replace(/\D/g, ""));
  return Number.isSafeInteger(numero) && numero > 0 ? numero : null;
}

function ultimoNumeroDaSequencia(registros) {
  const numeros = [...new Set(registros.map((registro) => numeroNormalizado(lerNumero(registro))))]
    .filter((numero) => numero >= PRIMEIRO_NUMERO)
    .sort((a, b) => a - b);

  let ultimo = PRIMEIRO_NUMERO - 1;
  let anterior = ultimo;
  let faixaConfirmada = true;

  for (const numero of numeros) {
    if (numero - anterior > SALTO_MAXIMO) faixaConfirmada = false;
    // Uma faixa que recomeçou longe da original só avança a sequência
    // quando tem números consecutivos. Valores antigos isolados ficam intactos.
    if (numero - anterior === 1) faixaConfirmada = true;
    if (faixaConfirmada) ultimo = numero;
    anterior = numero;
  }

  return ultimo;
}

function prepararIndices(colecao) {
  if (!indicesPorColecao.has(colecao)) {
    const pronto = Promise.all([
      colecao.createIndex({ numeroReservado: 1 }, {
        unique: true,
        partialFilterExpression: { numeroReservado: { $exists: true } },
      }),
      colecao.createIndex({ chaveCriacao: 1 }, {
        unique: true,
        partialFilterExpression: { chaveCriacao: { $exists: true } },
      }),
    ]).catch((erro) => {
      indicesPorColecao.delete(colecao);
      throw erro;
    });
    indicesPorColecao.set(colecao, pronto);
  }
  return indicesPorColecao.get(colecao);
}

async function reservarProximoNumero(Contrato) {
  const sequencias = Contrato.db.db.collection("sequencias");
  const filtro = { _id: SEQUENCIA_ID };
  const incrementar = () => sequencias.findOneAndUpdate(
    filtro, { $inc: { ultimo: 1 } }, { returnDocument: "after" }
  );

  let sequencia = await incrementar();
  if (!sequencia) {
    const projection = Object.fromEntries(CAMPOS_NUMERO.map((campo) => [campo, 1]));
    const contratos = await Contrato.collection.find({}, { projection }).toArray();
    try {
      await sequencias.updateOne(filtro, {
        $setOnInsert: { ultimo: ultimoNumeroDaSequencia(contratos) },
      }, { upsert: true });
    } catch (erro) {
      if (erro.code !== 11000) throw erro;
    }
    sequencia = await incrementar();
  }
  return sequencia.ultimo;
}

function procurarNumero(Contrato, numero, ignorarId) {
  const digitos = String(numero).split("").join("[^0-9]*");
  const formatoAntigo = new RegExp(`^[^0-9]*(?:0[^0-9]*)*${digitos}[^0-9]*$`);
  return Contrato.collection.findOne({
    ...(ignorarId && { _id: { $ne: ignorarId } }),
    $or: [
      { numeroReservado: numero },
      ...CAMPOS_NUMERO.map((campo) => ({ [campo]: { $in: [numero, formatoAntigo] } })),
    ],
  }, { projection: { _id: 1 } });
}

function dadosDoContrato({ cliente, contrato, clausulas, total }) {
  if (contrato !== undefined && (!contrato || typeof contrato !== "object" || Array.isArray(contrato))) {
    throw erroContrato(400, "Os dados do contrato são inválidos.");
  }
  return Object.fromEntries(
    Object.entries({ cliente, contrato, clausulas, total }).filter(([, valor]) => valor !== undefined)
  );
}

async function criarContrato(Contrato, body) {
  const { chaveCriacao } = body;
  if (chaveCriacao !== undefined && (
    typeof chaveCriacao !== "string" ||
    !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(chaveCriacao)
  )) {
    throw erroContrato(400, "Chave de criação inválida.");
  }
  const dados = dadosDoContrato(body);
  const { numeroContrato, ...campos } = dados.contrato || {};
  dados.contrato = campos;
  const hashCriacao = chaveCriacao
    ? createHash("sha256").update(JSON.stringify(dados)).digest("hex")
    : undefined;

  async function buscarCriacaoAnterior() {
    if (!chaveCriacao) return null;
    const salvo = await Contrato.findOne({ chaveCriacao }).select("+hashCriacao");
    if (!salvo) return null;
    if (salvo.hashCriacao !== hashCriacao) {
      throw erroContrato(409, `Este rascunho já foi salvo como contrato nº ${lerNumero(salvo)}. Abra o contrato salvo para fazer alterações.`);
    }
    return { contrato: salvo, reutilizado: true };
  }

  await prepararIndices(Contrato.collection);
  const anterior = await buscarCriacaoAnterior();
  if (anterior) return anterior;

  const novo = new Contrato({ ...dados, chaveCriacao, hashCriacao });
  await novo.validate();
  while (true) {
    const numero = await reservarProximoNumero(Contrato);
    if (await procurarNumero(Contrato, numero)) continue;
    novo.set("numeroReservado", numero);
    novo.set("contrato.numeroContrato", String(numero));
    try {
      await novo.save();
      return { contrato: novo, reutilizado: false };
    } catch (erro) {
      if (erro.code !== 11000) throw erro;
      const salvo = await buscarCriacaoAnterior();
      if (salvo) return salvo;
      if (!erro.keyPattern?.numeroReservado) throw erro;
    }
  }
}

async function atualizarContrato(Contrato, id, body) {
  const atual = await Contrato.findById(id).lean();
  if (!atual) return null;

  const dados = dadosDoContrato(body);
  const numeroAtual = lerNumero(atual);
  const numeroRecebido = dados.contrato?.numeroContrato;
  if (dados.contrato && numeroRecebido === undefined && numeroAtual) {
    dados.contrato = { ...dados.contrato, numeroContrato: numeroAtual };
  }
  if (numeroRecebido !== undefined && String(numeroRecebido) !== String(numeroAtual)) {
    const texto = String(numeroRecebido).trim();
    const numero = numeroNormalizado(texto);
    if (!/^\d+$/.test(texto) || !numero) {
      throw erroContrato(400, "Informe um número de contrato válido.");
    }
    await prepararIndices(Contrato.collection);
    if (await procurarNumero(Contrato, numero, atual._id)) {
      throw erroContrato(409, "Já existe um contrato com esse número.");
    }
    dados.contrato = { ...dados.contrato, numeroContrato: String(numero) };
    dados.numeroReservado = numero;
  }

  try {
    const contrato = await Contrato.findOneAndUpdate(
      { _id: id, __v: atual.__v ?? { $exists: false } },
      { $set: dados, $inc: { __v: 1 } },
      { new: true, runValidators: true }
    );
    if (!contrato) {
      throw erroContrato(409, "Este contrato mudou enquanto você editava. Abra-o novamente antes de salvar.");
    }
    return contrato;
  } catch (erro) {
    if (erro.code === 11000 && erro.keyPattern?.numeroReservado) {
      throw erroContrato(409, "Já existe um contrato com esse número.");
    }
    throw erro;
  }
}

function contratoPublico(documento) {
  const { numeroReservado, chaveCriacao, hashCriacao, ...contrato } = documento.toObject();
  return contrato;
}

module.exports = { criarContrato, atualizarContrato, contratoPublico, ultimoNumeroDaSequencia };
