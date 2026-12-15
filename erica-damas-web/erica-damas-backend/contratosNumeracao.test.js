const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { generateKeyPairSync, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const net = require("node:net");
const { setTimeout: esperar } = require("node:timers/promises");
const { test } = require("node:test");
const { MongoClient } = require("mongodb");
const jwt = require("jsonwebtoken");
const { ultimoNumeroDaSequencia } = require("./contratosNumeracao");

test("encontra a sequência histórica mesmo com duplicados, formatos antigos e números isolados", () => {
  assert.equal(ultimoNumeroDaSequencia([]), 179);
  assert.equal(ultimoNumeroDaSequencia([
    { numero: "0180" },
    { contrato: { numeroContrato: "181" } },
    { contrato: { numero: "Nº 0190" } },
    { numeroContrato: "190" },
    { numeroContrato: "360" },
    { numeroContrato: "25700044" },
  ]), 190);
  assert.equal(ultimoNumeroDaSequencia([
    { numeroContrato: "904" },
    { contrato: { numeroContrato: "905" } },
    { contrato: { numeroContrato: "905" } },
    { numeroContrato: "1004" },
  ]), 905);
});

const mongoLocal = process.env.TEST_MONGODB_URI;

async function portaDisponivel() {
  const socket = net.createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  await new Promise((resolve) => socket.close(resolve));
  return port;
}

async function iniciarApi(t, env) {
  const port = await portaDisponivel();
  const servidor = spawn(process.execPath, ["server.js"], {
    cwd: __dirname,
    env: { ...env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  servidor.stdout.on("data", (chunk) => { log += chunk; });
  servidor.stderr.on("data", (chunk) => { log += chunk; });
  t.after(async () => {
    if (servidor.exitCode !== null || servidor.signalCode) return;
    const saiu = once(servidor, "exit");
    servidor.kill("SIGTERM");
    await saiu;
  });
  const url = `http://127.0.0.1:${port}`;
  for (let tentativa = 0; tentativa < 100; tentativa++) {
    if (servidor.exitCode !== null) break;
    try {
      if ((await fetch(`${url}/health`)).ok) return url;
    } catch {
      await esperar(50);
    }
  }
  throw new Error(`API local não iniciou.\n${log}`);
}

test("rotas de contratos com duas instâncias da API e MongoDB local", {
  skip: !mongoLocal && "Defina TEST_MONGODB_URI para rodar a integração",
  timeout: 45_000,
}, async (t) => {
  const uri = new URL(mongoLocal);
  assert.equal(uri.protocol, "mongodb:");
  assert.ok(["localhost", "127.0.0.1"].includes(uri.hostname));
  const banco = `contratos_teste_${randomUUID().replaceAll("-", "")}`;
  uri.pathname = `/${banco}`;
  const client = new MongoClient(uri.href);
  const db = client.db(banco);
  t.after(async () => {
    try {
      await db.dropDatabase();
    } finally {
      await client.close();
    }
  });

  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const segredo = randomUUID();
  const env = {
    PATH: process.env.PATH,
    NODE_ENV: "test",
    MONGODB_URI: uri.href,
    JWT_SECRET: segredo,
    ADMIN_EMAIL: "admin@projeto-teste.example",
    ADMIN_PASSWORD: randomUUID(),
    FIREBASE_PROJECT_ID: "projeto-teste",
    FIREBASE_CLIENT_EMAIL: "firebase@projeto-teste.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKey,
    FIREBASE_STORAGE_BUCKET: "projeto-teste.appspot.com",
  };
  const primeiraApi = await iniciarApi(t, env);
  const segundaApi = await iniciarApi(t, env);
  const token = jwt.sign({ id: "admin-teste" }, segredo);
  const antigos = await db.collection("contratos").insertMany([
    { cliente: { nome: "EDUARDO TESTE" }, contrato: { numeroContrato: "904" } },
    { cliente: { nome: "Cliente A" }, contrato: { numeroContrato: "904" } },
    { cliente: { nome: "Cliente B" }, contrato: { numeroContrato: "905" }, dataCriacao: new Date("2020-03-05") },
    { cliente: { nome: "Cliente C" }, numeroContrato: "Nº 0905" },
    { cliente: { nome: "Cliente D" }, numero: "25700044" },
  ]);

  async function chamar(api, method, path, body) {
    const resposta = await fetch(`${api}/api/contratos${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    return { status: resposta.status, ...(await resposta.json()) };
  }

  const novo = (nome = "EDUARDO TESTE", chaveCriacao = randomUUID()) => ({
    chaveCriacao,
    cliente: { nome, cpf: "00123456789" },
    contrato: {
      numeroContrato: "905",
      itens: [{ especificacao: "Vestido", valor: "100" }],
    },
    total: 100,
  });

  await t.test("dá números exclusivos a 16 criações concorrentes apesar dos números antigos repetidos", async () => {
    const resultados = await Promise.all(Array.from({ length: 16 }, (_, i) =>
      chamar(i % 2 ? primeiraApi : segundaApi, "POST", "", novo(`Cliente ${i}`))
    ));
    assert.deepEqual(resultados.map((r) => r.status), Array(16).fill(201), JSON.stringify(resultados));
    assert.deepEqual(
      resultados.map((r) => Number(r.contrato.contrato.numeroContrato)).sort((a, b) => a - b),
      Array.from({ length: 16 }, (_, i) => 906 + i)
    );
    assert.ok(resultados.every((r) => r.contrato.chaveCriacao === undefined));
    assert.equal(await db.collection("contratos").countDocuments({ "contrato.numeroContrato": "904" }), 2);
  });

  await t.test("duas tentativas do mesmo rascunho devolvem o mesmo contrato", async () => {
    const dados = novo();
    const resultados = await Promise.all([
      chamar(primeiraApi, "POST", "", dados),
      chamar(segundaApi, "POST", "", dados),
    ]);
    assert.deepEqual(resultados.map((r) => r.status).sort(), [200, 201]);
    assert.equal(resultados[0].contrato._id, resultados[1].contrato._id);
    assert.equal(await db.collection("contratos").countDocuments({ chaveCriacao: dados.chaveCriacao }), 1);
    const alterado = await chamar(primeiraApi, "POST", "", { ...dados, total: 200 });
    assert.equal(alterado.status, 409);
    assert.match(alterado.message, /rascunho já foi salvo/);
  });

  await t.test("edição preserva número duplicado e data antigos, e rejeita outro número em uso", async () => {
    const id = antigos.insertedIds[2];
    const alterado = await chamar(primeiraApi, "PUT", `/${id}`, {
      cliente: { nome: "Cliente B atualizado" },
      contrato: { numeroContrato: "905" },
      dataCriacao: new Date(),
    });
    assert.equal(alterado.status, 200);
    assert.equal(alterado.contrato.contrato.numeroContrato, "905");
    assert.equal(alterado.contrato.dataCriacao, "2020-03-05T00:00:00.000Z");
    for (const numero of ["0904", "906", "25700044"]) {
      const conflito = await chamar(segundaApi, "PUT", `/${id}`, {
        contrato: { numeroContrato: numero },
      });
      assert.equal(conflito.status, 409);
    }
  });

  await t.test("dois ajustes manuais concorrentes para o mesmo número não criam duplicata", async () => {
    const respostas = await Promise.all([primeiraApi, segundaApi].map((api, i) =>
      chamar(api, "PUT", `/${antigos.insertedIds[i]}`, {
        contrato: { numeroContrato: "990" },
      })
    ));
    assert.deepEqual(respostas.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await db.collection("contratos").countDocuments({ numeroReservado: 990 }), 1);
  });

  await t.test("excluir um contrato não libera seu número para a próxima criação automática", async () => {
    const primeiro = await chamar(primeiraApi, "POST", "", novo());
    assert.equal(primeiro.status, 201);
    const excluido = await chamar(primeiraApi, "DELETE", `/${primeiro.contrato._id}`);
    assert.equal(excluido.status, 200);
    const seguinte = await chamar(segundaApi, "POST", "", novo());
    assert.equal(seguinte.status, 201);
    assert.equal(Number(seguinte.contrato.contrato.numeroContrato), Number(primeiro.contrato.contrato.numeroContrato) + 1);
  });

  await t.test("pula número já ocupado em formato antigo quando a sequência chega nele", async () => {
    await db.collection("sequencias").updateOne({ _id: "contratos" }, { $set: { ultimo: 999 } });
    await db.collection("contratos").insertOne({ numero: "Nº 01000" });
    const criado = await chamar(segundaApi, "POST", "", novo());
    assert.equal(criado.status, 201);
    assert.equal(criado.contrato.contrato.numeroContrato, "1001");
  });
});
