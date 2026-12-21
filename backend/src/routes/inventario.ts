import { Router, Response } from 'express'
import { prisma } from '../config/prisma'
import { authMiddleware, AuthenticatedRequest, requireRole } from '../middleware/auth'
import { InventarioUpdateSchema } from '@shared/api'
import { isZodError } from '../utils/zodError'
import { syncInventario } from '../services/migration'

const router = Router()

router.post('/sync', authMiddleware, requireRole('ADMIN'), async (_req: AuthenticatedRequest, res) => {
  try {
    const result = await syncInventario()
    if (!result.ok) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: result.motivo || 'Não foi possível sincronizar' })
    }
    return res.json({ success: true })
  } catch (err) {
    throw err
  }
})

router.get('/', authMiddleware, async (_req: AuthenticatedRequest, res) => {
  try {
    const inventarios = await prisma.inventario.findMany({
      include: { escola: true },
      orderBy: { escola: { nome: 'asc' } }
    })

    return res.json(inventarios)
  } catch (err) {
    throw err
  }
})

router.get('/mapa', authMiddleware, async (_req: AuthenticatedRequest, res) => {
  const escolas = await prisma.escola.findMany({
    include: { inventario: true },
    orderBy: { nome: 'asc' }
  })
  return res.json(escolas.map(e => ({
    escolaId: e.id,
    escola: e.nome,
    tecnicoEscola: e.tecnico,
    latitude: e.latitude,
    longitude: e.longitude,
    status: e.inventario?.status ?? 'NAO_INFORMADO',
    tecnico: e.inventario?.tecnico ?? null,
    chamadoProtocolo: e.inventario?.chamadoProtocolo ?? null,
    realizadoEm: e.inventario?.realizadoEm ?? null,
    origem: e.inventario?.origem ?? null,
    atualizadoPor: e.inventario?.atualizadoPor ?? null,
    updatedAt: e.inventario?.updatedAt ?? null
  })))
})

router.get('/:escolaId', authMiddleware, async (req: AuthenticatedRequest, res) => {
  try {
    const inventario = await prisma.inventario.findUnique({
      where: { escolaId: req.params.escolaId },
      include: { escola: true }
    })

    if (!inventario) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Inventário não encontrado para esta escola' })
    }

    return res.json(inventario)
  } catch (err) {
    throw err
  }
})

router.patch('/:escolaId', authMiddleware, requireRole('ADMIN', 'TECNICO'), async (req: AuthenticatedRequest, res) => {
  try {
    const data = InventarioUpdateSchema.parse(req.body)

    const escola = await prisma.escola.findUnique({ where: { id: req.params.escolaId }, select: { id: true } })
    if (!escola) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Escola não encontrada' })
    }

    const campos = {
      status: data.status,
      tecnico: data.tecnico || null,
      chamadoProtocolo: data.chamadoProtocolo || null,
      realizadoEm: data.realizadoEm ? new Date(`${data.realizadoEm}T12:00:00.000Z`) : null,
      origem: 'PORTAL',
      atualizadoPor: req.userRecord?.nome ?? null
    }

    const inventario = await prisma.inventario.upsert({
      where: { escolaId: req.params.escolaId },
      update: campos,
      create: { escolaId: req.params.escolaId, ...campos },
      include: { escola: true }
    })

    return res.json(inventario)
  } catch (err) {
    if (isZodError(err)) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Dados inválidos', details: err.flatten().fieldErrors })
    }
    throw err
  }
})

export default router