import { Router, Response } from 'express'
import { prisma } from '../config/prisma'
import { authMiddleware, attachUserRecord, AuthenticatedRequest } from '../middleware/auth'
import { DashboardKPIsSchema, DashboardMatrizResponseSchema, DashboardFiltradoResponseSchema } from '@shared/api'
import { normalizarNomeEscola, normalizarTexto, getMapaTecnicos, getEmailsContato } from '../services/normalization'
import { getMapaInventario } from '../services/migration'
import { resumoAvaliacoes } from '../services/avaliacoes'
import { filtroUnidadesDoUsuario } from '../services/unidades'
import { carregarTecnicosCadastro, tecnicoDaEscolaNoCadastro } from '../services/tecnicoEscola'
import { clauseDeEscopo, temEscopo } from '../services/escopo'

/**
 * Teto de chamados devolvidos pela matriz.
 *
 * A matriz serve para o técnico ver o que tem na mesa agora, não para gerar
 * relatório. Sem teto, uma unidade com muitos chamados carrega a tabela
 * inteira em memória e manda tudo para o navegador. O total continuum exato,
 * vem do count() separado — limitar a lista não falseia o número do backlog.
 */
export const LIMITE_MATRIZ = 100

/** Match tolerante de unidade (geminadas, honoríficos). Espelha o helper de chamados.ts. */
function normUnidadeDash(s: string): string {
  let n = String(s || '')
    .toUpperCase()
    .replace(/^E\.?E\.?\s*/i, '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  n = n.replace(/(\s+(PROF(A)?|DR(A)?|DEPUTAD[OA]|PRESIDENTE|MAESTRO))+\s*$/, '').trim()
  return n
}

function filtroUnidadeToleranteDash(filial: string) {
  const partes = [filial, ...filial.split('/')]
    .map((p: string) => normUnidadeDash(p))
    .filter(Boolean)
  return partes.map((p) => ({ unidade: { contains: p, mode: 'insensitive' as const } }))
}

const router = Router()

/**
 * Recorte de visibilidade de um usuário autenticado — o MESMO dos cartões de
 * KPI (`/stats`) e da listagem (`/chamados`).
 *
 * Fica aqui em vez de repetido nas duas rotas porque a tela de chamados mostra
 * os KPIs no topo e a lista logo abaixo: se os dois recortassem diferente, o
 * usuário leria "total: 400" em cima de uma lista com 12 chamados.
 *
 * `null` = sem recorte (ADMIN vê tudo).
 *
 * Ordem de decisão:
 *  1. escopo de tipos → limita pelo TIPO, de qualquer escola
 *  2. técnico → pelas unidades do `filial` (lista separada por vírgula)
 *  3. escola → pela unidade, com casamento tolerante
 */
export async function filtroVisibilidade(
  user: { filial?: string; nivel?: string; escopoTipos?: string[] | null } | undefined,
): Promise<Record<string, unknown> | null> {
  if (!user) return null

  if (temEscopo({ filial: user.filial, escopoTipos: user.escopoTipos })) {
    return await clauseDeEscopo(user.escopoTipos || [])
  }

  if (!user.filial || user.nivel === 'ADMIN') return null

  if (user.nivel === 'TECNICO') {
    // Técnico atende VÁRIAS unidades (filial separada por vírgula): um
    // `contains` da string inteira nunca casaria com nenhuma escola.
    return filtroUnidadesDoUsuario(user.filial)
  }

  // Casamento tolerante: unidades geminadas ("E.E. A / E.E. B") e honoríficos.
  return { OR: filtroUnidadeToleranteDash(user.filial) }
}

async function getDashboardData(filtroFilial?: string, filtroNivel?: string, escopoTipos?: string[]) {
  const where: any = { excluido: false }

  const visibilidade = await filtroVisibilidade({
    filial: filtroFilial,
    nivel: filtroNivel,
    escopoTipos,
  })
  if (visibilidade) Object.assign(where, visibilidade)

  const [
    chamados,
    total,
    abertos,
    andamento,
    comunicado,
    aguardandoConferencia,
    resolvidos,
    altaPrioridade,
  ] = await Promise.all([
    prisma.chamado.findMany({
      where,
      orderBy: { timestamp: 'desc' },
      take: LIMITE_MATRIZ,
    }),
    prisma.chamado.count({ where }),
    prisma.chamado.count({ where: { ...where, status: { in: ['ABERTO', 'ENCAMINHADO'] } } }),
    prisma.chamado.count({ where: { ...where, status: 'ANDAMENTO' } }),
    prisma.chamado.count({ where: { ...where, status: 'COMUNICADO' } }),
    prisma.chamado.count({ where: { ...where, status: 'AGUARDANDO_CONFERENCIA' } }),
    prisma.chamado.count({ where: { ...where, status: 'RESOLVIDO' } }),
    prisma.chamado.count({ where: { ...where, urgencia: { startsWith: 'Alta' }, status: { not: 'RESOLVIDO' } } }),
  ])

  const mapaTecnicos = getMapaTecnicos()
  const mapaInventario = await getMapaInventario()
  // Técnico da escola: cadastro de usuários primeiro (issue #7).
  const tecnicosCadastro = await carregarTecnicosCadastro()

  const enriched = chamados.map(c => {
    const escolaNorm = normalizarNomeEscola(c.unidade)
    return {
      ...c,
      tecnicoSetor: tecnicoDaEscolaNoCadastro(c.unidade, tecnicosCadastro) || c.tecnicoSetor || mapaTecnicos[escolaNorm] || '',
      inventarioStatus: c.inventarioStatus || mapaInventario[escolaNorm] || null,
      emailsContato: getEmailsContato(c.unidade)
    }
  })

  const kpis = {
    // total: count real, não depende da lista limitada a LIMITE_MATRIZ.
    total,
    abertos,
    andamento,
    comunicado,
    aguardandoConferencia,
    resolvidos,
    altaPrioridade,
  }

  return { chamados: enriched, kpis, mapaInventario }
}

router.get('/matriz', async (_req, res) => {
  try {
    // `avaliacoes` entra no resumo público: o painel do dirigente mostra a nota
    // média do atendimento (só agregado, nenhum dado de quem avaliou).
    const [{ chamados, kpis }, avaliacoes] = await Promise.all([
      getDashboardData(),
      resumoAvaliacoes()
    ])

    const wherePublico: any = { excluido: false }

    const [porStatusRaw, porUrgenciaRaw, resolvidosRaw] = await Promise.all([
      prisma.chamado.groupBy({
        by: ['status'],
        where: wherePublico,
        _count: { _all: true },
      }),
      prisma.chamado.groupBy({
        by: ['urgencia'],
        where: wherePublico,
        _count: { _all: true },
      }),
      prisma.chamado.groupBy({
        by: ['responsavel'],
        where: { ...wherePublico, status: 'RESOLVIDO' },
        _count: { _all: true },
      }),
    ])

    const porStatus: Record<string, number> = {}
    porStatusRaw.forEach((r) => {
      porStatus[r.status] = (porStatus[r.status] || 0) + r._count._all
    })

    const porUrgencia: Record<string, number> = {}
    porUrgenciaRaw.forEach((r) => {
      const urg = String(r.urgencia || '').split(' ')[0]
      porUrgencia[urg] = (porUrgencia[urg] || 0) + r._count._all
    })

    const resolvidosPorTecnico: Record<string, number> = {}
    resolvidosRaw.forEach((r) => {
      const tecnico = String(r.responsavel || '').trim()
      if (!tecnico) return
      resolvidosPorTecnico[tecnico] = (resolvidosPorTecnico[tecnico] || 0) + r._count._all
    })

    return res.json({
      kpis,
      chamados,
      avaliacoes,
      graficos: { porStatus, porUrgencia, resolvidosPorTecnico }
    })
  } catch (err) {
    throw err
  }
})

router.get('/filtrado', authMiddleware, attachUserRecord, async (req: AuthenticatedRequest, res) => {
  try {
    const { chamados, kpis, mapaInventario } = await getDashboardData(
      req.userRecord?.filial,
      req.userRecord?.nivel,
      req.userRecord?.escopoTipos,
    )

    const avisos: any[] = []
    const agora = Date.now()
    const janelaMs = 24 * 60 * 60 * 1000

    chamados.forEach(c => {
      const ultAtualizacao = c.ultimaAtualizacao ? new Date(c.ultimaAtualizacao).getTime() : null
      if (!ultAtualizacao || (agora - ultAtualizacao) > janelaMs) return

      const historico = c.historico || ''
      const linhas = historico.split('\n')
      let ultimaMudanca: { status: string; responsavel: string; tecnico?: string } | null = null
      let anterior = 'ABERTO'

      for (const linha of linhas) {
        const match = linha.match(/Status alterado para\s*"([^"]+)"\s*por\s*([^\(]+?)(?:\s*\(técnico:\s*([^)]+)\))?\s*$/)
        if (match) {
          anterior = ultimaMudanca ? ultimaMudanca.status : 'ABERTO'
          ultimaMudanca = { status: match[1].trim(), responsavel: match[2]?.trim() || '', tecnico: match[3]?.trim() }
        }
      }

      if (ultimaMudanca && ultimaMudanca.status !== anterior) {
        avisos.push({
          id: c.id,
          tipo: c.tipo,
          anterior,
          atual: ultimaMudanca.status,
          responsavel: ultimaMudanca.responsavel,
          quando: c.ultimaAtualizacao
        })
      }
    })

    avisos.sort((a, b) => new Date(b.quando).getTime() - new Date(a.quando).getTime())

    const inventarioEscola = req.userRecord
      ? mapaInventario[normalizarNomeEscola(req.userRecord.filial)] || null
      : null

    return res.json({
      kpis,
      chamados,
      avisos: avisos.slice(0, 10),
      inventario: req.userRecord ? {
        unidade: req.userRecord.filial,
        tecnicoSetor: req.userRecord.filial,
        status: inventarioEscola
      } : null
    })
  } catch (err) {
    throw err
  }
})

router.get('/stats', authMiddleware, attachUserRecord, async (req: AuthenticatedRequest, res) => {
  try {
    // `excluido: false` é obrigatório aqui: chamado excluído é SOFT DELETE (some
    // da lista, do painel do dirigente e dos gráficos, mas continuava sendo
    // contado por estas contas). Era a diferença entre o KPI do painel
    // autenticado e o do painel público — 9 chamados, todos já excluídos.
    const where: any = { excluido: false }
    const visibilidade = await filtroVisibilidade(req.userRecord)
    if (visibilidade) Object.assign(where, visibilidade)

    const [total, abertos, andamento, comunicado, aguardandoConferencia, resolvidos, altaPrioridade] = await Promise.all([
      prisma.chamado.count({ where }),
      prisma.chamado.count({ where: { ...where, status: { in: ['ABERTO', 'ENCAMINHADO'] } } }),
      prisma.chamado.count({ where: { ...where, status: 'ANDAMENTO' } }),
      prisma.chamado.count({ where: { ...where, status: 'COMUNICADO' } }),
      prisma.chamado.count({ where: { ...where, status: 'AGUARDANDO_CONFERENCIA' } }),
      prisma.chamado.count({ where: { ...where, status: 'RESOLVIDO' } }),
      prisma.chamado.count({ where: { ...where, urgencia: { startsWith: 'Alta' }, status: { not: 'RESOLVIDO' } } })
    ])

    return res.json({ total, abertos, andamento, comunicado, aguardandoConferencia, resolvidos, altaPrioridade })
  } catch (err) {
    throw err
  }
})

export default router