import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import express from 'express'
import wifiRoutes from './wifi'
import { prisma } from '../config/prisma'

const usuarioAtual = vi.hoisted(() => ({ value: { nome: 'Ana', nivel: 'TECNICO' } }))

vi.mock('../config/prisma', () => {
  const p: any = {
    visitaWifi: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    apWifi: { deleteMany: vi.fn() },
    salaSemApWifi: { deleteMany: vi.fn() },
  }
  p.$transaction = vi.fn(async (fn: any) => fn(p))
  return { prisma: p }
})

vi.mock('../middleware/auth', () => ({
  authMiddleware: vi.fn((req: any, _res: any, next: any) => {
    req.userRecord = { id: 'u1', email: 'u@test.com', filial: null, status: 'ATIVO', primeiroLogin: false, ...usuarioAtual.value }
    next()
  }),
  requireRole: vi.fn((...roles: string[]) => (req: any, res: any, next: any) => {
    if (!roles.includes(req.userRecord?.nivel)) return res.status(403).json({ error: 'FORBIDDEN' })
    next()
  }),
}))

const app = express()
app.use(express.json())
app.use('/api/wifi', wifiRoutes)

const payload = (tecnico: string) => ({
  visita: { escola: 'E.E. Teste', tecnico, data: '2026-12-10', salasTotal: 10 },
  aps: [{ numero: 'AP1', local: 'Sala 1', status: 'ON' }],
  semAp: [],
})

describe('Wi-Fi: permissões do técnico', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    usuarioAtual.value = { nome: 'Ana', nivel: 'TECNICO' }
  })

  it('técnico lista os levantamentos de todos os técnicos', async () => {
    vi.mocked(prisma.visitaWifi.findMany).mockResolvedValue([] as any)
    const res = await request(app).get('/api/wifi')
    expect(res.status).toBe(200)
    expect(vi.mocked(prisma.visitaWifi.findMany).mock.calls[0][0]?.where).toEqual({})
  })

  it('outros perfis continuam vendo só o que registraram', async () => {
    usuarioAtual.value = { nome: 'Gil', nivel: 'GESTOR' }
    vi.mocked(prisma.visitaWifi.findMany).mockResolvedValue([] as any)
    await request(app).get('/api/wifi')
    expect(vi.mocked(prisma.visitaWifi.findMany).mock.calls[0][0]?.where).toEqual({ tecnico: 'Gil' })
  })

  it('técnico edita o próprio levantamento', async () => {
    vi.mocked(prisma.visitaWifi.findUnique).mockResolvedValue({ id: 'v1', tecnico: 'Ana' } as any)
    const res = await request(app).put('/api/wifi/v1').send(payload('Ana'))
    expect(res.status).toBe(200)
    expect(prisma.visitaWifi.update).toHaveBeenCalled()
  })

  it('técnico não edita levantamento de outro técnico', async () => {
    vi.mocked(prisma.visitaWifi.findUnique).mockResolvedValue({ id: 'v2', tecnico: 'Bruno' } as any)
    const res = await request(app).put('/api/wifi/v2').send(payload('Bruno'))
    expect(res.status).toBe(403)
    expect(prisma.visitaWifi.update).not.toHaveBeenCalled()
  })

  it('técnico não consegue passar o próprio levantamento para outro nome', async () => {
    vi.mocked(prisma.visitaWifi.findUnique).mockResolvedValue({ id: 'v1', tecnico: 'Ana' } as any)
    await request(app).put('/api/wifi/v1').send(payload('Bruno'))
    expect(vi.mocked(prisma.visitaWifi.update).mock.calls[0][0].data.tecnico).toBe('Ana')
  })

  it('técnico registra levantamento sempre no próprio nome', async () => {
    vi.mocked(prisma.visitaWifi.create).mockResolvedValue({ id: 'v3' } as any)
    await request(app).post('/api/wifi').send(payload('Bruno'))
    expect(vi.mocked(prisma.visitaWifi.create).mock.calls[0][0].data.tecnico).toBe('Ana')
  })

  it('admin edita levantamento de qualquer técnico', async () => {
    usuarioAtual.value = { nome: 'Admin', nivel: 'ADMIN' }
    vi.mocked(prisma.visitaWifi.findUnique).mockResolvedValue({ id: 'v2', tecnico: 'Bruno' } as any)
    const res = await request(app).put('/api/wifi/v2').send(payload('Bruno'))
    expect(res.status).toBe(200)
    expect(vi.mocked(prisma.visitaWifi.update).mock.calls[0][0].data.tecnico).toBe('Bruno')
  })

  it('técnico não remove visita', async () => {
    const res = await request(app).delete('/api/wifi/v1')
    expect(res.status).toBe(403)
    expect(prisma.visitaWifi.delete).not.toHaveBeenCalled()
  })
})
