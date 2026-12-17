import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { prisma } from '../config/prisma'
import { EXPO_PUSH_URL, enviarPush, notificarPorPush, tokensDoDestino } from './push'

vi.mock('../config/prisma', () => ({
  prisma: {
    dispositivoPush: {
      findMany: vi.fn(),
      deleteMany: vi.fn()
    }
  }
}))

const fetchMock = vi.fn()

function respostaExpo(tickets: unknown[], status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ data: tickets }),
    text: async () => 'erro da expo'
  }
}

const tokens = (n: number) => Array.from({ length: n }, (_, i) => `ExponentPushToken[t${i}]`)

describe('services/push', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', fetchMock)
    delete process.env.EXPO_ACCESS_TOKEN
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('tokensDoDestino', () => {
    it('usuário: só os aparelhos dele, e só se estiver ativo', async () => {
      vi.mocked(prisma.dispositivoPush.findMany).mockResolvedValue([{ token: 'A' }, { token: 'B' }] as never)

      expect(await tokensDoDestino({ usuarioId: 'u1' })).toEqual(['A', 'B'])
      expect(prisma.dispositivoPush.findMany).toHaveBeenCalledWith({
        where: { usuarioId: 'u1', usuario: { status: 'ATIVO' } },
        select: { token: true }
      })
    })

    it('admins: aparelhos de ADMIN ativo', async () => {
      vi.mocked(prisma.dispositivoPush.findMany).mockResolvedValue([{ token: 'A' }] as never)

      expect(await tokensDoDestino({ admins: true })).toEqual(['A'])
      expect(prisma.dispositivoPush.findMany).toHaveBeenCalledWith({
        where: { usuario: { nivel: 'ADMIN', status: 'ATIVO' } },
        select: { token: true }
      })
    })

    it('filial: quem atende a unidade, sem escopo de tipos (mesma regra do sino)', async () => {
      vi.mocked(prisma.dispositivoPush.findMany).mockResolvedValue([
        { token: 'atende', usuario: { filial: 'E.E. BELIZE, E.E. JARDIM IGUATEMI', escopoTipos: [] } },
        { token: 'outra-escola', usuario: { filial: 'E.E. OUTRA', escopoTipos: [] } },
        { token: 'com-escopo', usuario: { filial: 'E.E. BELIZE', escopoTipos: ['sistemas::PortalNet'] } }
      ] as never)

      expect(await tokensDoDestino({ filial: 'E.E. BELIZE' })).toEqual(['atende'])
    })

    it('filial vazia não consulta o banco', async () => {
      expect(await tokensDoDestino({ filial: '' })).toEqual([])
      expect(prisma.dispositivoPush.findMany).not.toHaveBeenCalled()
    })
  })

  describe('enviarPush', () => {
    it('monta a mensagem da Expo com o link em data', async () => {
      fetchMock.mockResolvedValue(respostaExpo([{ status: 'ok', id: '1' }]))

      await enviarPush(['ExponentPushToken[a]'], { titulo: 'Novo chamado', mensagem: 'E.E. X', link: '/chamados/c1' })

      expect(fetchMock).toHaveBeenCalledTimes(1)
      const [url, init] = fetchMock.mock.calls[0]
      expect(url).toBe(EXPO_PUSH_URL)
      expect(init.headers.Authorization).toBeUndefined()
      expect(JSON.parse(init.body)).toEqual([
        {
          to: 'ExponentPushToken[a]',
          title: 'Novo chamado',
          body: 'E.E. X',
          data: { link: '/chamados/c1' },
          sound: 'default',
          priority: 'high',
          channelId: 'chamados'
        }
      ])
      expect(prisma.dispositivoPush.deleteMany).not.toHaveBeenCalled()
    })

    it('envia o EXPO_ACCESS_TOKEN quando configurado', async () => {
      process.env.EXPO_ACCESS_TOKEN = 'segredo'
      fetchMock.mockResolvedValue(respostaExpo([{ status: 'ok' }]))

      await enviarPush(['ExponentPushToken[a]'], { titulo: 't', mensagem: 'm' })

      expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer segredo')
    })

    it('divide em lotes de 100 e não repete token', async () => {
      fetchMock.mockImplementation(async (_url: string, init: { body: string }) =>
        respostaExpo(JSON.parse(init.body).map(() => ({ status: 'ok' })))
      )

      await enviarPush([...tokens(150), 'ExponentPushToken[t0]'], { titulo: 't', mensagem: 'm' })

      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toHaveLength(100)
      expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toHaveLength(50)
    })

    it('remove só os tokens que a Expo devolve como DeviceNotRegistered', async () => {
      fetchMock.mockResolvedValue(
        respostaExpo([
          { status: 'ok' },
          { status: 'error', message: 'not registered', details: { error: 'DeviceNotRegistered' } },
          { status: 'error', message: 'rate', details: { error: 'MessageRateExceeded' } }
        ])
      )

      await enviarPush(tokens(3), { titulo: 't', mensagem: 'm' })

      expect(prisma.dispositivoPush.deleteMany).toHaveBeenCalledWith({
        where: { token: { in: ['ExponentPushToken[t1]'] } }
      })
    })

    it('lança quando a Expo responde erro HTTP', async () => {
      fetchMock.mockResolvedValue(respostaExpo([], 500))

      await expect(enviarPush(['ExponentPushToken[a]'], { titulo: 't', mensagem: 'm' })).rejects.toThrow('500')
    })
  })

  describe('notificarPorPush', () => {
    it('busca os aparelhos e envia', async () => {
      vi.mocked(prisma.dispositivoPush.findMany).mockResolvedValue([{ token: 'ExponentPushToken[a]' }] as never)
      fetchMock.mockResolvedValue(respostaExpo([{ status: 'ok' }]))

      await notificarPorPush({ usuarioId: 'u1' }, { titulo: 't', mensagem: 'm' })

      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    it('sem aparelho cadastrado não chama a Expo', async () => {
      vi.mocked(prisma.dispositivoPush.findMany).mockResolvedValue([])

      await notificarPorPush({ usuarioId: 'u1' }, { titulo: 't', mensagem: 'm' })

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('nunca lança: nem com a Expo fora do ar, nem com o banco falhando', async () => {
      vi.mocked(prisma.dispositivoPush.findMany).mockResolvedValue([{ token: 'ExponentPushToken[a]' }] as never)
      fetchMock.mockRejectedValue(new Error('ECONNRESET'))
      await expect(notificarPorPush({ admins: true }, { titulo: 't', mensagem: 'm' })).resolves.toBeUndefined()

      vi.mocked(prisma.dispositivoPush.findMany).mockRejectedValue(new Error('db fora'))
      await expect(notificarPorPush({ admins: true }, { titulo: 't', mensagem: 'm' })).resolves.toBeUndefined()
    })
  })
})
