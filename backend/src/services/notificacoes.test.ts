import { describe, it, expect, vi, beforeEach } from 'vitest'
import { prisma } from '../config/prisma'
import { notificarPorPush } from './push'
import { notificarAdmins, notificarTecnicoResponsavel, notificarUnidade, notificarUsuario } from './notificacoes'

vi.mock('../config/prisma', () => ({
  prisma: {
    notificacao: {
      create: vi.fn()
    }
  }
}))

vi.mock('./push', () => ({
  notificarPorPush: vi.fn()
}))

describe('services/notificacoes + push', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.notificacao.create).mockResolvedValue({} as never)
    vi.mocked(notificarPorPush).mockResolvedValue(undefined)
  })

  it('notificarUsuario grava o aviso e dispara push para o usuário', async () => {
    await notificarUsuario('u1', 'CHAMADO_NOVO', 'Chamado encaminhado', 'E.E. X', '/chamados/c1')

    expect(prisma.notificacao.create).toHaveBeenCalledWith({
      data: { usuarioId: 'u1', tipo: 'CHAMADO_NOVO', titulo: 'Chamado encaminhado', mensagem: 'E.E. X', link: '/chamados/c1' }
    })
    expect(notificarPorPush).toHaveBeenCalledWith(
      { usuarioId: 'u1' },
      { titulo: 'Chamado encaminhado', mensagem: 'E.E. X', link: '/chamados/c1' }
    )
  })

  it('notificarAdmins dispara push para os admins', async () => {
    await notificarAdmins('CHAMADO_ATIVIDADE', 't', 'm')

    expect(notificarPorPush).toHaveBeenCalledWith({ admins: true }, { titulo: 't', mensagem: 'm', link: undefined })
  })

  it('notificarUnidade dispara push para a filial; filial vazia não grava nem envia', async () => {
    await notificarUnidade('E.E. BELIZE', 'CHAMADO_FINALIZADO', 't', 'm')
    expect(notificarPorPush).toHaveBeenCalledWith({ filial: 'E.E. BELIZE' }, expect.any(Object))

    vi.clearAllMocks()
    await notificarUnidade('', 'CHAMADO_FINALIZADO', 't', 'm')
    expect(prisma.notificacao.create).not.toHaveBeenCalled()
    expect(notificarPorPush).not.toHaveBeenCalled()
  })

  it('o aviso é criado mesmo se o push falhar', async () => {
    // notificarPorPush não lança por contrato; aqui simulamos que lance mesmo assim.
    vi.mocked(notificarPorPush).mockRejectedValue(new Error('Expo fora do ar'))
    const naoTratadas: unknown[] = []
    const capturar = (e: unknown) => naoTratadas.push(e)
    process.on('unhandledRejection', capturar)

    await expect(notificarUsuario('u1', 'CHAMADO_NOVO', 't', 'm')).resolves.toBeUndefined()
    expect(prisma.notificacao.create).toHaveBeenCalledTimes(1)

    await new Promise((r) => setTimeout(r, 0))
    process.off('unhandledRejection', capturar)
    expect(naoTratadas).toHaveLength(0)
  })

  it('não dispara push se a gravação do aviso falhar', async () => {
    vi.mocked(prisma.notificacao.create).mockRejectedValue(new Error('db'))

    await expect(notificarUsuario('u1', 'CHAMADO_NOVO', 't', 'm')).rejects.toThrow('db')
    expect(notificarPorPush).not.toHaveBeenCalled()
  })

  it('notificarTecnicoResponsavel: sem responsavelId cai para os admins', async () => {
    await notificarTecnicoResponsavel({ id: 'c1', responsavelId: null, responsavel: null }, 'CHAMADO_REABERTO', 't', 'm')

    expect(notificarPorPush).toHaveBeenCalledWith({ admins: true }, expect.any(Object))
  })
})
