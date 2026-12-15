import { fireEvent, render, screen } from "@testing-library/react";
import GerenciadorContratos from "./GerenciadorContrato";
import { api } from "../../services/AuthService";

jest.mock("react-router-dom", () => ({ useNavigate: () => jest.fn() }), {
  virtual: true,
});
jest.mock("../../services/AuthService", () => ({
  api: { get: jest.fn(), post: jest.fn(), put: jest.fn() },
}));

const nomeAntigo = "João da Conceição";
const nomeRecente = "Mariana Souza";
const nomeParecido = "Marcela Souza";
const nomeSemCpf = "Ana Ribeiro";
const mensagemSemResultados =
  "Nenhum contrato encontrado para os filtros selecionados.";

function criarContrato(id, nome, cpf, dataCriacao, especificacao = "Vestido") {
  return {
    _id: id,
    cliente: { nome, cpf },
    contrato: { itens: [{ especificacao }] },
    dataCriacao,
    total: 100,
  };
}

async function abrirLista(extras = []) {
  localStorage.clear();
  const dataRecente = new Date(Date.now() + 60_000).toISOString();
  api.get.mockResolvedValueOnce({
    data: {
      success: true,
      contratos: [
        criarContrato("antigo", "João  da Conceição", "001.234.567-89", "2020-01-03T12:00:00Z"),
        criarContrato("recente", nomeRecente, "11122233399", dataRecente, "Véu longo"),
        criarContrato("parecido", nomeParecido, "11122233398", dataRecente),
        criarContrato("sem-cpf", nomeSemCpf, null, dataRecente),
        ...extras,
      ],
    },
  });

  const tela = render(<GerenciadorContratos />);
  fireEvent.click(screen.getByRole("button", { name: "Ver Contratos Feitos" }));
  await screen.findByRole("heading", { name: nomeRecente });
  expect(api.get).toHaveBeenLastCalledWith("/contratos");
  return tela;
}

function pesquisar(termo) {
  fireEvent.change(screen.getByPlaceholderText("Pesquisar por nome, CPF ou item..."), {
    target: { value: termo },
  });
}

function esperarSomente(nome) {
  expect(screen.getAllByRole("heading", { level: 3 })).toHaveLength(1);
  expect(screen.getByRole("heading", { name: nome })).toBeVisible();
}

test.each([
  ["  JOAO   DA  CONCEICAO  ", nomeAntigo],
  ["Conceição", nomeAntigo],
  ["mariana", nomeRecente],
  ["máriana", nomeRecente],
  ["ana ribeiro", nomeSemCpf],
])("encontra por nome usando %s", async (termo, nome) => {
  await abrirLista();
  pesquisar(termo);
  esperarSomente(nome);
});

test.each([
  ["00123456789", nomeAntigo],
  [" 001.234.567-89 ", nomeAntigo],
  ["234567", nomeAntigo],
  ["111.222.333-99", nomeRecente],
])("encontra o CPF %s com ou sem pontuação", async (termo, nome) => {
  await abrirLista();
  pesquisar(termo);
  esperarSomente(nome);
});

test("encontra contratos antigos com CPF armazenado como número", async () => {
  const legado = criarContrato(
    "legado", "Cliente Legado", 99988877766, "2020-01-04T12:00:00Z"
  );
  await abrirLista([legado]);
  pesquisar("999.888.777-66");
  esperarSomente("Cliente Legado");
});

test("continua pesquisando pela especificação do item", async () => {
  await abrirLista();
  pesquisar("veu longo");
  esperarSomente(nomeRecente);
});

test.each(["Nome inexistente", "11122233397", "111x22233399", "...-"])(
  "mostra o estado vazio para %s",
  async (termo) => {
    await abrirLista();
    pesquisar(termo);
    expect(screen.getByText(mensagemSemResultados)).toBeVisible();
    expect(screen.queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
  }
);

test("pesquisa em todo o histórico por padrão e restaura a semana ao limpar", async () => {
  await abrirLista();
  expect(screen.queryByRole("heading", { name: nomeAntigo })).not.toBeInTheDocument();

  pesquisar("Conceição");
  esperarSomente(nomeAntigo);
  expect(screen.getByDisplayValue("Todos")).toBeVisible();

  pesquisar("   ");
  expect(screen.getByDisplayValue("Esta semana")).toBeVisible();
  expect(screen.queryByRole("heading", { name: nomeAntigo })).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: nomeRecente })).toBeVisible();
});

test("respeita um período escolhido manualmente durante a busca", async () => {
  await abrirLista();
  pesquisar("Conceição");
  fireEvent.change(screen.getByDisplayValue("Todos"), { target: { value: "semana" } });
  expect(screen.getByText(mensagemSemResultados)).toBeVisible();

  pesquisar("Mariana");
  esperarSomente(nomeRecente);
  expect(screen.getByDisplayValue("Esta semana")).toBeVisible();
});

test("retorna à primeira página ao buscar a partir da segunda", async () => {
  const extras = Array.from({ length: 9 }, (_, index) =>
    criarContrato(
      `extra-${index}`, `Cliente Extra ${index}`, null,
      new Date(Date.now() + 120_000).toISOString()
    )
  );
  await abrirLista(extras);
  fireEvent.click(screen.getByRole("button", { name: ">" }));
  expect(screen.getByText("Página 2 de 2")).toBeVisible();

  pesquisar("mariana");
  esperarSomente(nomeRecente);
});

test("encontra EDUARDO com qualquer caixa e CPF numérico legado com zeros iniciais", async () => {
  await abrirLista([{
    _id: "eduardo",
    cliente: { nome: "EDUARDO TESTE", cpf: 123456788 },
    numeroContrato: "904",
    itens: [],
    dataCriacao: "2020-01-04T12:00:00Z",
    total: 100,
  }]);

  for (const termo of ["EDUARDO", "Eduardo", "eduardo", "00123456788", "001.234.567-88"]) {
    pesquisar(termo);
    esperarSomente("EDUARDO TESTE");
    expect(screen.getByText("904")).toBeVisible();
  }
});

test("preenche só o cabeçalho e salva um novo contrato com o número da API", async () => {
  const scroll = jest.spyOn(window, "scrollTo").mockImplementation(() => {});
  const uuid = "ec7bf7b9-d19e-4c8f-be5b-61e6d61b0abc";
  Object.defineProperty(window, "crypto", {
    configurable: true,
    value: { randomUUID: jest.fn(() => uuid) },
  });
  const registro = criarContrato("eduardo", "EDUARDO TESTE", "001.234.567-89", "2020-01-04T12:00:00Z");
  registro.cliente.endereco = "Rua do Teste";
  registro.cliente.celular = "31900000000";
  registro.contrato.numeroContrato = "905";
  registro.contrato.dataVenda = "2020-01-02";
  registro.contrato.formaPagamento = "avista";
  registro.clausulas = { clausula1: { titulo: "Cláusula personalizada do contrato anterior" } };
  await abrirLista([registro]);

  pesquisar("Eduardo");
  fireEvent.click(screen.getByRole("button", { name: "Criar novo contrato com os dados deste cliente" }));
  expect(screen.getByRole("heading", { name: "Novo Contrato" })).toBeVisible();
  expect(screen.getByText("Dados do cliente preenchidos. Complete o novo contrato e salve.")).toBeVisible();
  expect(screen.getByPlaceholderText("Nome completo")).toHaveValue("EDUARDO TESTE");
  expect(screen.getByPlaceholderText("CPF")).toHaveValue("001.234.567-89");
  expect(screen.getByPlaceholderText("Endereço")).toHaveValue("Rua do Teste");
  expect(screen.getByPlaceholderText("Celular")).toHaveValue("31900000000");
  expect(screen.getByPlaceholderText("Número gerado ao salvar")).toHaveValue("");
  expect(screen.getByRole("textbox", { name: "Número do contrato" })).toHaveAttribute("readonly");
  expect(screen.getByPlaceholderText("Especificação")).toHaveValue("");

  fireEvent.change(screen.getByPlaceholderText("Especificação"), { target: { value: "Novo vestido" } });
  fireEvent.change(screen.getByPlaceholderText("Valor"), { target: { value: "250" } });
  api.post.mockResolvedValueOnce({ data: { success: true, contrato: { contrato: { numeroContrato: "906" } } } });
  api.get.mockResolvedValueOnce({ data: { success: true, contratos: [registro] } });
  fireEvent.click(screen.getByRole("button", { name: "Salvar Contrato" }));
  expect(await screen.findByText("Contrato nº 906 salvo com sucesso.")).toBeVisible();
  const [rota, dados] = api.post.mock.calls.at(-1);
  expect(rota).toBe("/contratos");
  expect(dados).toMatchObject({
    chaveCriacao: uuid,
    cliente: registro.cliente,
    contrato: {
      numeroContrato: "",
      dataVenda: "",
      formaPagamento: "",
      itens: [{ especificacao: "Novo vestido" }],
      parcelas: [],
    },
  });
  expect(dados.clausulas).not.toEqual(registro.clausulas);
  expect(dados).not.toHaveProperty("_id");
  expect(api.put).not.toHaveBeenCalled();
  expect(localStorage.getItem("contrato_rascunho")).toBeNull();
  scroll.mockRestore();
});

test("repete a mesma chave após falha de rede e recuperação do rascunho", async () => {
  const scroll = jest.spyOn(window, "scrollTo").mockImplementation(() => {});
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const randomUUID = jest.fn(() => "d1fb38f7-8deb-4391-bfb7-c840bfea9b9f");
  Object.defineProperty(window, "crypto", { configurable: true, value: { randomUUID } });
  const tela = await abrirLista();
  fireEvent.click(screen.getByRole("button", { name: "+ Novo Contrato" }));
  fireEvent.change(screen.getByPlaceholderText("Nome completo"), { target: { value: "Eduardo Teste" } });
  fireEvent.change(screen.getByPlaceholderText("CPF"), { target: { value: "00123456789" } });
  fireEvent.change(screen.getByPlaceholderText("Valor"), { target: { value: "100" } });
  api.post.mockRejectedValueOnce(new Error("Conexão interrompida"));
  fireEvent.click(screen.getByRole("button", { name: "Salvar Contrato" }));
  expect(await screen.findByText(/Conexão interrompida/)).toBeVisible();
  tela.unmount();

  api.get.mockResolvedValue({ data: { success: true, contratos: [] } });
  api.post.mockResolvedValueOnce({ data: { success: true, contrato: { contrato: { numeroContrato: "907" } } } });
  render(<GerenciadorContratos />);
  expect(screen.getByPlaceholderText("Nome completo")).toHaveValue("Eduardo Teste");
  fireEvent.click(screen.getByRole("button", { name: "Salvar Contrato" }));
  expect(await screen.findByText("Contrato nº 907 salvo com sucesso.")).toBeVisible();
  expect(randomUUID).toHaveBeenCalledTimes(1);
  expect(api.post.mock.calls.slice(-2).map(([, dados]) => dados.chaveCriacao)).toEqual([
    randomUUID.mock.results[0].value,
    randomUUID.mock.results[0].value,
  ]);
  api.get.mockReset();
  log.mockRestore();
  scroll.mockRestore();
});
