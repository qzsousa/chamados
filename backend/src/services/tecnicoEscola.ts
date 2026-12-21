/**
 * Técnico da escola (coluna "Técnico" / `tecnicoSetor` do chamado).
 *
 * A fonte é o cadastro de usuários: `Usuario.filial` dos ADMIN/TECNICO ativos,
 * a mesma usada para visibilidade e encaminhamento (`services/unidades`). Antes
 * vinha só da lista fixa `LISTA_ESCOLAS_TECNICOS` (services/normalization) e
 * ficava desatualizada a cada troca de técnico (issue #7).
 *
 * Prioridade:
 * 1. casamento EXATO do nome da escola antes do aproximado (escolas irmãs,
 *    honoríficos);
 * 2. dentro do mesmo tipo de casamento, TECNICO antes de ADMIN (ex.: escola no
 *    cadastro do chefe e do volante mostra o volante);
 * 3. empate: cadastro mais antigo.
 *
 * Quem tem `escopoTipos` atende por TIPO de chamado, não por escola, e fica de
 * fora. Sem ninguém no cadastro, quem chama cai no valor gravado no chamado ou
 * na lista fixa.
 */
import { prisma } from '../config/prisma'
import { normalizarUnidade, unidadesDoUsuario, usuarioAtendeUnidade } from './unidades'

export interface TecnicoCadastro {
  nome: string
  nivel: string
  filial: string | null
}

/**
 * Técnicos ativos com escolas no cadastro, do mais antigo para o mais novo.
 * Carregue uma vez por requisição e reaproveite em `tecnicoDaEscolaNoCadastro`.
 *
 * Falha na consulta devolve lista vazia: a coluna é informativa e não pode
 * derrubar a listagem nem a abertura de chamado.
 */
export async function carregarTecnicosCadastro(): Promise<TecnicoCadastro[]> {
  try {
    const usuarios = await prisma.usuario.findMany({
      where: { nivel: { in: ['ADMIN', 'TECNICO'] }, status: 'ATIVO' },
      select: { nome: true, nivel: true, filial: true, escopoTipos: true },
      orderBy: { createdAt: 'asc' },
    })
    if (!Array.isArray(usuarios)) return []
    return usuarios
      .filter((u) => !!u?.nome?.trim() && !!u?.filial?.trim() && !(u.escopoTipos?.length))
      .map((u) => ({ nome: u.nome.trim(), nivel: u.nivel, filial: u.filial }))
  } catch {
    return []
  }
}

/** Nome do técnico que tem a escola no cadastro, ou `null` se ninguém tem. */
export function tecnicoDaEscolaNoCadastro(
  unidade: string | null | undefined,
  tecnicos: TecnicoCadastro[],
): string | null {
  const alvo = normalizarUnidade(unidade)
  if (!alvo || !tecnicos.length) return null

  const exatos = tecnicos.filter((t) =>
    unidadesDoUsuario(t.filial).some((u) => normalizarUnidade(u) === alvo),
  )
  const candidatos = exatos.length ? exatos : tecnicos.filter((t) => usuarioAtendeUnidade(t.filial, unidade))
  if (!candidatos.length) return null

  const peso = (t: TecnicoCadastro) => (t.nivel === 'TECNICO' ? 0 : 1)
  // sort estável: dentro do mesmo nível vale a ordem do cadastro (mais antigo).
  const [escolhido] = [...candidatos].sort((a, b) => peso(a) - peso(b))
  return escolhido.nome
}
