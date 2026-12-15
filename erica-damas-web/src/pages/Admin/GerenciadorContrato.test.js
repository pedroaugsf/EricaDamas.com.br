import { fireEvent, render, screen } from "@testing-library/react";
import GerenciadorContratos from "./GerenciadorContrato";
import { api } from "../../services/AuthService";

jest.mock("react-router-dom", () => ({ useNavigate: () => jest.fn() }), {
  virtual: true,
});
jest.mock("../../services/AuthService", () => ({
  api: { get: jest.fn() },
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

  render(<GerenciadorContratos />);
  fireEvent.click(screen.getByRole("button", { name: "Ver Contratos Feitos" }));
  await screen.findByRole("heading", { name: nomeRecente });
  expect(api.get).toHaveBeenLastCalledWith("/contratos");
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
