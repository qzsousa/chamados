import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import express from 'express'
import notificacaoRoutes from './notificacoes'
import { errorHandler } from '../middleware/errorHandler'
import { pino } from 'pino'
import { prisma } from '../config/prisma'

vi.mock('../config/prisma', () => ({
  prisma: {
    notificacao: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn()
    },
    dispositivoPush: {
      upsert: vi.fn()
    }
  }
}))

/** Usuário do request — os testes trocam nível e filial. */
const usuario = { id: 'user-1', email: 'tec@test.com', nome: 'Tec Teste', nivel: 'TECNICO', filial: 'E.E. BELIZE, E.E. JARDIM IGUATEMI', status: 'ATIVO', primeiroLogin: false }

vi.mock('../middleware/auth', () => {
  const authMiddleware = (req: any, _res: any, next: any) => {
    req.user = { sub: usuario.id, email: usuario.email, nome: usuario.nome, nivel: usuario.nivel, filial: usuario.filial, type: 'access' }
    req.userRecord = { ...usuario }
    next()
  }
  const attachUserRecord = (req: any, _res: any, next: any) => {
    req.userRecord = { ...usuario }
    next()
  }
  const requireRole = (...roles: string[]) => (_req: any, res: any, next: any) => {
    if (!roles.includes(usuario.nivel)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Sem permissão' })
    }
    next()
  }
  return { authMiddleware, attachUserRecord, requireRole }
})

const createApp = () => {
  const app = express()
  app.use(express.json())
  app.use('/api/notificacoes', notificacaoRoutes)
  app.use(errorHandler(pino({ level: 'silent' })))
  return app
}

describe('Notificações Routes', () => {
  let app: express.Express

  beforeEach(() => {
    app = createApp()
    vi.clearAllMocks()
    Object.assign(usuario, { nivel: 'TECNICO', filial: 'E.E. BELIZE, E.E. JARDIM IGUATEMI' })
  })

  describe('GET /', () => {
    it('técnico com várias unidades na filial recebe 200 (não 500)', async () => {
      vi.mocked(prisma.notificacao.findMany).mockResolvedValue([])
      vi.mocked(prisma.notificacao.count).mockResolvedValue(0)

      const res = await request(app).get('/api/notificacoes')

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ data: [], naoLidas: 0 })
    })

    it('filtra as notificações pelo campo `filial` (o model Notificacao não tem `unidade`)', async () => {
      vi.mocked(prisma.notificacao.findMany).mockResolvedValue([])
      vi.mocked(prisma.notificacao.count).mockResolvedValue(0)

      await request(app).get('/api/notificacoes')

      const where = vi.mocked(prisma.notificacao.findMany).mock.calls[0][0]?.where as any
      const clausulas = JSON.stringify(where)
      expect(clausulas).toContain('filial')
      expect(clausulas).not.toContain('"unidade"')
      // TODAS as unidades do técnico entram no filtro (normalizadas, sem "E.E.")
      expect(clausulas).toContain('BELIZE')
      expect(clausulas).toContain('JARDIM IGUATEMI')
    })

    it('ADMIN sem filial recebe 200 e enxerga o broadcast (usuarioId null)', async () => {
      Object.assign(usuario, { nivel: 'ADMIN', filial: '' })
      vi.mocked(prisma.notificacao.findMany).mockResolvedValue([])
      vi.mocked(prisma.notificacao.count).mockResolvedValue(0)

      const res = await request(app).get('/api/notificacoes')

      expect(res.status).toBe(200)
      const where = vi.mocked(prisma.notificacao.findMany).mock.calls[0][0]?.where as any
      expect(JSON.stringify(where)).toContain('"usuarioId":null')
    })
  })
  describe('POST /dispositivos', () => {
    const tokenValido = 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]'

    it('registra o aparelho do usuário logado (upsert pelo token)', async () => {
      vi.mocked(prisma.dispositivoPush.upsert).mockResolvedValue({ id: 'd1', plataforma: 'android', atualizadoEm: new Date() } as never)

      const res = await request(app)
        .post('/api/notificacoes/dispositivos')
        .send({ token: tokenValido, plataforma: 'android' })

      expect(res.status).toBe(200)
      expect(res.body.id).toBe('d1')
      expect(prisma.dispositivoPush.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { token: tokenValido },
          create: { token: tokenValido, plataforma: 'android', usuarioId: 'user-1' },
          // Mesmo token com outra pessoa logada: o aparelho passa a ser dela.
          update: { plataforma: 'android', usuarioId: 'user-1' },
        })
      )
    })

    it('aceita o formato novo ExpoPushToken[...]', async () => {
      vi.mocked(prisma.dispositivoPush.upsert).mockResolvedValue({ id: 'd2' } as never)

      const res = await request(app)
        .post('/api/notificacoes/dispositivos')
        .send({ token: 'ExpoPushToken[abc]', plataforma: 'ios' })

      expect(res.status).toBe(200)
    })

    it('não devolve o token nem o usuário na resposta', async () => {
      vi.mocked(prisma.dispositivoPush.upsert).mockResolvedValue({ id: 'd1' } as never)

      await request(app).post('/api/notificacoes/dispositivos').send({ token: tokenValido, plataforma: 'ios' })

      const args = vi.mocked(prisma.dispositivoPush.upsert).mock.calls[0][0]
      expect(args.select).toEqual({ id: true, plataforma: true, atualizadoEm: true })
    })

    it.each([
      ['token fora do formato Expo', { token: 'fcm-token-qualquer', plataforma: 'android' }],
      ['token vazio', { token: '', plataforma: 'android' }],
      ['plataforma desconhecida', { token: 'ExponentPushToken[abc]', plataforma: 'web' }],
      ['corpo vazio', {}],
    ])('400 para %s', async (_caso, corpo) => {
      const res = await request(app).post('/api/notificacoes/dispositivos').send(corpo)

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('VALIDATION_ERROR')
      expect(prisma.dispositivoPush.upsert).not.toHaveBeenCalled()
    })
  })
})
