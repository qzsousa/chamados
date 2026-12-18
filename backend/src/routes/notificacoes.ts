import { Router } from 'express'
import { z } from 'zod'
import { prisma } from '../config/prisma'
import { authMiddleware, attachUserRecord, requireRole, AuthenticatedRequest } from '../middleware/auth'
import { unidadesDoUsuario, trechosDaUnidade, usuarioAtendeUnidade } from '../services/unidades'
import { temEscopo } from '../services/escopo'

const router = Router()

/**
 * Prisma `where` sobre o campo `filial` da Notificacao (a unidade notificada).
 * Espelha `filtroUnidadesDoUsuario`, que é do model Chamado (`unidade`) —
 * usar o dele aqui quebrava a query com "Unknown argument `unidade`" e o sino
 * de todo usuário com filial (técnicos e escolas) respondia HTTP 500.
 */
function filtroNotificacoesDaFilial(filial: string | null | undefined) {
  const unidades = unidadesDoUsuario(filial)
  if (!unidades.length) return { OR: [{ filial: { equals: '__sem_unidades__' } }] }
  return {
    OR: unidades.flatMap((u) =>
      trechosDaUnidade(u).map((trecho) => ({ filial: { contains: trecho, mode: 'insensitive' as const } })),
    ),
  }
}

/** Filtro: notificações visíveis ao usuário (próprias + broadcast admin + da sua filial). */
function filtroVisiveis(user: AuthenticatedRequest['user'], record: AuthenticatedRequest['userRecord']) {
  const or: Array<Record<string, unknown>> = [
    { usuarioId: user?.sub },
    // Técnico tem VÁRIAS unidades no filial (separadas por vírgula) — casar por
    // igualdade com a string inteira esconderia as notificações das escolas dele.
    //
    // Usuário com ESCOPO DE TIPOS fica de fora desse broadcast: a notificação de
    // filial não carrega o tipo do chamado (a tabela `Notificacao` não tem
    // `categoriaChave`), então não dá para filtrar por categoria aqui. O efeito
    // seria o sino chiar chamado de rede de uma escola que ele não pode nem
    // abrir. Fica só o que é pessoal (`usuarioId = sub`), que só existe quando
    // ele é o responsável — e ser responsável exige estar dentro do escopo.
    ...(record?.filial && !temEscopo(record)
      ? [filtroNotificacoesDaFilial(record.filial)]
      : []),
  ]
  if (record?.nivel === 'ADMIN') or.push({ usuarioId: null })
  return {
    OR: or,
    AND: [{ OR: [{ usuarioId: { not: null } }, { filial: { not: null } }, { usuarioId: null }] }],
  }
}

router.get('/', authMiddleware, attachUserRecord, async (req: AuthenticatedRequest, res) => {
  const filtro = filtroVisiveis(req.user, req.userRecord)
  const [data, naoLidas] = await Promise.all([
    prisma.notificacao.findMany({ where: filtro, orderBy: { criadoEm: 'desc' }, take: 30 }),
    prisma.notificacao.count({ where: { ...filtro, lida: false } }),
  ])
  return res.json({ data, naoLidas })
})

/** Erros internos (ERRO_SISTEMA) — visão de logs para a matriz (ADMIN). */
router.get('/erros', authMiddleware, requireRole('ADMIN'), async (_req: AuthenticatedRequest, res) => {
  const data = await prisma.notificacao.findMany({
    where: { tipo: 'ERRO_SISTEMA' },
    orderBy: { criadoEm: 'desc' },
    take: 100,
  })
  return res.json({ data })
})

router.post('/:id/lida', authMiddleware, attachUserRecord, async (req: AuthenticatedRequest, res) => {
  const notif = await prisma.notificacao.findUnique({ where: { id: req.params.id } })
  if (!notif) return res.status(404).json({ error: 'NOT_FOUND', message: 'Notificação não encontrada' })

  const visivel =
    notif.usuarioId === req.user?.sub ||
    (!!req.userRecord?.filial && !!notif.filial && usuarioAtendeUnidade(req.userRecord.filial, notif.filial)) ||
    (req.userRecord?.nivel === 'ADMIN' && notif.usuarioId === null)

  if (!visivel) return res.status(403).json({ error: 'FORBIDDEN', message: 'Sem acesso a esta notificação' })

  const updated = await prisma.notificacao.update({ where: { id: notif.id }, data: { lida: true } })
  return res.json(updated)
})

/** Formato do token que a Expo entrega ao app: `ExponentPushToken[...]`. */
const RegistrarDispositivoSchema = z.object({
  token: z.string().regex(/^Expo(nent)?PushToken\[[^\]]+\]$/, 'Token Expo inválido').max(200),
  plataforma: z.enum(['ios', 'android']),
})

/**
 * Registra (ou atualiza) o aparelho do app Rondo para receber push. O token é
 * único: se outra pessoa entrar no mesmo celular, o aparelho passa a ser dela.
 */
router.post('/dispositivos', authMiddleware, async (req: AuthenticatedRequest, res) => {
  const parsed = RegistrarDispositivoSchema.safeParse(req.body)
  if (!parsed.success) {
    return res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Dados inválidos', details: parsed.error.flatten().fieldErrors })
  }
  const usuarioId = req.user!.sub
  const { token, plataforma } = parsed.data
  const dispositivo = await prisma.dispositivoPush.upsert({
    where: { token },
    create: { token, plataforma, usuarioId },
    update: { plataforma, usuarioId },
    select: { id: true, plataforma: true, atualizadoEm: true },
  })
  return res.json(dispositivo)
})

router.post('/ler-todas', authMiddleware, attachUserRecord, async (req: AuthenticatedRequest, res) => {
  const filtro = filtroVisiveis(req.user, req.userRecord)
  const { count } = await prisma.notificacao.updateMany({
    where: { ...filtro, lida: false },
    data: { lida: true },
  })
  return res.json({ marcadas: count })
})

export default router
