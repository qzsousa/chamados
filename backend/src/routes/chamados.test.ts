import { describe, it, expect, vi, beforeEach } from 'vitest'
import request from 'supertest'
import express from 'express'
import chamadoRoutes, { criarChamadoPublic } from './chamados'
import { errorHandler } from '../middleware/errorHandler'
import { pino } from 'pino'
import { prisma } from '../config/prisma'

vi.mock('../config/prisma', () => ({
  prisma: {
    chamado: {
      findMany: vi.fn(),
      count: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn()
    },
    usuario: {
      findMany: vi.fn()
    },
    formularioCategoria: {
      findMany: vi.fn()
    }
  }
}))

vi.mock('../services/normalization', () => ({
  normalizarNomeEscola: vi.fn((nome: string) => nome.toUpperCase().replace(/[^A-Z0-9]/g, '')),
  getMapaTecnicos: vi.fn(() => ({ TESTE: 'TECNICO1' }))
}))

vi.mock('../services/migration', () => ({
  getMapaInventario: vi.fn(() => Promise.resolve({ TESTE: 'CONCLUIDO' }))
}))

// Notificação e e-mail são efeitos colaterais: o teste é do status da resposta.
vi.mock('../services/notificacoes', () => ({
  notificarAdmins: vi.fn(() => Promise.resolve()),
  notificarUnidade: vi.fn(() => Promise.resolve()),
  notificarUsuario: vi.fn(() => Promise.resolve())
}))

vi.mock('../services/email', () => ({
  notificarChamadoStatusAlterado: vi.fn(() => Promise.resolve()),
  notificarChamadoCriado: vi.fn(() => Promise.resolve()),
  notificarChamadoConcluido: vi.fn(() => Promise.resolve())
}))

// Só os efeitos colaterais são mockados; `destinoWhere` e companhia continuam
// vindo do módulo real. `vi.importActual` é ASSÍNCRONO — espalhar o Promise
// direto (`...vi.importActual()`) daria `{}` e sumiria com todo export real.
vi.mock('../services/encaminhamento', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/encaminhamento')>()),
  encaminharPorRegras: vi.fn(() => Promise.resolve(false)),
  encaminharChamado: vi.fn(),
  tecnicosDaUnidade: vi.fn(() => Promise.resolve([])),
  encaminharPendentes: vi.fn(),
}))

/** Usuário do request — os testes trocam o nível (o DELETE em lote é só ADMIN). */
const usuario = { id: 'user-1', email: 'user@test.com', nome: 'Test User', nivel: 'TECNICO', filial: 'E.E. TESTE', status: 'ATIVO', primeiroLogin: false, escopoTipos: [] as string[] }

vi.mock('../middleware/auth', () => {
  const authMiddleware = (req: any, _res: any, next: any) => {
    req.user = { sub: usuario.id, email: usuario.email, nome: usuario.nome, nivel: usuario.nivel, filial: usuario.filial, type: 'access', iat: Date.now(), exp: Date.now() + 15 * 60 * 1000 }
    // No index.ts quem popula isto é o `attachUserRecord`, montado logo depois do
    // `authMiddleware`. Sem preencher aqui, a listagem nunca veria o nível do
    // usuário e o filtro de escopo (o `OR` do técnico) não existiria.
    req.userRecord = { ...usuario }
    next()
  }
  const requireRole = (...roles: string[]) => (req: any, res: any, next: any) => {
    req.userRecord = { ...usuario }
    if (!roles.includes(req.userRecord.nivel)) {
      return res.status(403).json({ error: 'FORBIDDEN', message: 'Sem permissão' })
    }
    next()
  }
  const attachUserRecord = (req: any, _res: any, next: any) => {
    req.userRecord = { ...usuario }
    next()
  }
  return { authMiddleware, requireRole, attachUserRecord }
})

/** Ids no formato cuid: o schema valida, e o fake 'chamado-1' vira 400. */
const CUID_1 = 'clh3k4j5k0000abcd1234efgh'
const CUID_2 = 'clh3k4j5k0000abcd1234efgi'

const createApp = () => {
  const app = express()
  app.use(express.json())
  // A criação é rota PÚBLICA, montada no index.ts antes do router autenticado.
  app.post('/api/chamados', criarChamadoPublic)
  app.use('/api/chamados', chamadoRoutes)
  app.use(errorHandler(pino({ level: 'silent' })))
  return app
}

describe('Chamados Routes', () => {
  let app: express.Express

  beforeEach(() => {
    app = createApp()
    vi.clearAllMocks()
    // `escopoTipos` precisa voltar a vazio: o objeto `usuario` é mutável e
    // compartilhado, e um describe que testa escopo deixaria o resto do
    // arquivo com o usuário restrito (virando 403 onde esperava 200).
    Object.assign(usuario, { nivel: 'TECNICO', filial: 'E.E. TESTE', nome: 'Test User', escopoTipos: [] })
  })

  describe('POST / (público)', () => {
    it('should return 400 for invalid data', async () => {
      const res = await request(app)
        .post('/api/chamados')
        .send({ unidade: '', solicitante: '', tipo: '', descricao: '', urgencia: '' })

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('VALIDATION_ERROR')
    })

    it('should create chamado with protocolo', async () => {
      vi.mocked(prisma.chamado.findFirst).mockResolvedValue(null)
      vi.mocked(prisma.chamado.create).mockResolvedValue({
        id: 'chamado-1',
        protocolo: 'CH-20240101-0001',
        timestamp: new Date(),
        unidade: 'E.E. TESTE',
        solicitante: 'João',
        funcao: null,
        tipo: 'Hardware',
        descricao: 'Problema no computador',
        urgencia: 'Alta',
        anexoUrl: null,
        status: 'ABERTO',
        responsavel: null,
        ultimaAtualizacao: new Date(),
        historico: 'Chamado criado em 01/01/2024',
        tecnicoResolucao: null,
        tecnicoSetor: 'TECNICO1',
        inventarioStatus: 'CONCLUIDO'
      })

      const res = await request(app)
        .post('/api/chamados')
        .send({
          unidade: 'E.E. TESTE',
          solicitante: 'João',
          tipo: 'Hardware',
          descricao: 'Problema no computador',
          urgencia: 'Alta',
          email: 'solicitante@test.com'
        })

      expect(res.status).toBe(201)
      expect(res.body.protocolo).toMatch(/^CH-\d{8}-\d{4}$/)
      expect(res.body.unidade).toBe('E.E. TESTE')
      expect(res.body.tecnicoSetor).toBe('TECNICO1')
    })

    it('normaliza o tipo legado "Sistema - X" para a categoria atual', async () => {
      vi.mocked(prisma.chamado.findFirst).mockResolvedValue(null)
      vi.mocked(prisma.chamado.create).mockImplementation((async (args: any) => ({
        id: 'chamado-1',
        protocolo: 'CH-20240101-0001',
        ...args.data,
      })) as any)

      const res = await request(app)
        .post('/api/chamados')
        .send({
          unidade: 'E.E. TESTE',
          solicitante: 'João',
          tipo: 'Sistema - PortalNet',
          descricao: 'Sistema: PortalNet | RG: 123',
          urgencia: 'Alta',
          email: 'solicitante@test.com'
        })

      expect(res.status).toBe(201)
      const data = vi.mocked(prisma.chamado.create).mock.calls[0][0].data as any
      expect(data.tipo).toBe('Sistemas - PortalNet')
      expect(data.categoriaChave).toBe('sistemas')
    })

    it('não mexe em tipo que não é legado', async () => {
      vi.mocked(prisma.chamado.findFirst).mockResolvedValue(null)
      vi.mocked(prisma.chamado.create).mockImplementation((async (args: any) => ({
        id: 'chamado-1',
        protocolo: 'CH-20240101-0001',
        ...args.data,
      })) as any)

      await request(app)
        .post('/api/chamados')
        .send({
          unidade: 'E.E. TESTE',
          solicitante: 'João',
          tipo: 'Sistema (escolar, login, etc.)',
          descricao: 'x',
          urgencia: 'Alta',
          email: 'solicitante@test.com'
        })

      const data = vi.mocked(prisma.chamado.create).mock.calls[0][0].data as any
      expect(data.tipo).toBe('Sistema (escolar, login, etc.)')
      expect(data.categoriaChave).toBeNull()
    })
  })

  describe('GET /', () => {
    it('should return paginated chamados', async () => {
      vi.mocked(prisma.chamado.count).mockResolvedValue(1)
      vi.mocked(prisma.chamado.findMany).mockResolvedValue([
        { id: 'chamado-1', protocolo: 'CH-20240101-0001', timestamp: new Date(), unidade: 'E.E. TESTE', solicitante: 'João', funcao: null, tipo: 'Hardware', descricao: 'Problema', urgencia: 'Alta', anexoUrl: null, status: 'ABERTO', responsavel: null, ultimaAtualizacao: new Date(), historico: null, tecnicoResolucao: null, tecnicoSetor: 'TECNICO1', inventarioStatus: 'CONCLUIDO' }
      ])

      const res = await request(app).get('/api/chamados')

      expect(res.status).toBe(200)
      expect(res.body.data).toHaveLength(1)
      expect(res.body.meta).toEqual({ total: 1, page: 1, limit: 20, totalPages: 1 })
    })
  })

  /* ---- Filtros de categoria e técnico (selects da listagem) ---- */
  describe('GET / — filtros', () => {
    beforeEach(() => {
      vi.mocked(prisma.chamado.count).mockResolvedValue(0)
      vi.mocked(prisma.chamado.findMany).mockResolvedValue([])
      vi.mocked(prisma.formularioCategoria.findMany).mockResolvedValue([
        { chave: 'equipamento', nome: 'Equipamento' },
        { chave: 'rede', nome: 'Rede' },
      ] as any)
    })

    /** O `where` que a rota monta para o Prisma — é o que interessa no filtro. */
    async function whereDaListagem(query: string) {
      await request(app).get(`/api/chamados?${query}`)
      return vi.mocked(prisma.chamado.findMany).mock.calls[0][0]?.where
    }

    /**
     * A chave sozinha não acha os chamados antigos (364 dos 365 no banco):
     * o filtro tem de cair no texto do `tipo` também.
     */
    it('categoriaChave traz a chave OU o texto do tipo dos chamados antigos', async () => {
      const where = await whereDaListagem('categoriaChave=equipamento')

      expect(where.AND).toEqual([
        {
          OR: [
            { categoriaChave: { equals: 'equipamento', mode: 'insensitive' } },
            { tipo: { startsWith: 'Equipamento', mode: 'insensitive' } },
          ],
        },
      ])
    })

    it('categoriaChave só considera categorias ativas ao casar pelo texto', async () => {
      await whereDaListagem('categoriaChave=equipamento')

      expect(prisma.formularioCategoria.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { ativa: true } })
      )
    })

    /**
     * O `where.OR` do nível TECNICO (unidades que ele atende OU chamados
     * dele) já está em uso: o filtro de categoria precisa ir em `AND`, senão
     * um sobrescreve o outro e o técnico passa a ver chamado de outra unidade.
     */
    it('não sobrescreve o OR de escopo do técnico', async () => {
      const where = await whereDaListagem('categoriaChave=equipamento')

      expect(where.OR).toBeDefined()
      expect(where.AND).toHaveLength(1)
    })

    /**
     * `__sem__` precisa ser o COMPLEMENTO das categorias, não só `chave IS
     * NULL`: senão um chamado antigo cujo `tipo` começa com "Rede" aparece
     * tanto em "Rede" quanto em "Sem categoria", e a pessoa não sabe em qual
     * dos dois filtros achá-lo.
     *
     * A forma exata importa e não é a óbvia — ver as armadilhas comentadas em
     * `clausesForaDeTodas`. Contra o banco real, só esta conta 338 (e as
     * categorias 28, fechando as 366); `NOT { OR: [...] }` devolve 0.
     */
    it('categoriaChave=__sem__ é o que não bate com NENHUMA categoria', async () => {
      const where = await whereDaListagem('categoriaChave=__sem__')

      expect(where.AND).toEqual([
        // "não é Equipamento": a chave pode ser NULA, então o `not` da chave
        // precisa do `IS NULL` ao lado, senão a linha é descartada.
        { OR: [{ categoriaChave: null }, { categoriaChave: { not: 'equipamento' } }] },
        { NOT: { tipo: { startsWith: 'Equipamento', mode: 'insensitive' } } },
        { OR: [{ categoriaChave: null }, { categoriaChave: { not: 'rede' } }] },
        { NOT: { tipo: { startsWith: 'Rede', mode: 'insensitive' } } },
      ])
    })

    /**
     * `tipo` é NOT NULL, então o `NOT` sobre ele é um booleano de verdade —
     * é o que garante que as duas metades (categoria / sem categoria) somem
     * exatamente o total, sem chamado contado duas vezes.
     */
    it('o NOT do tipo fica no objeto, não dentro do campo', async () => {
      const where = await whereDaListagem('categoriaChave=__sem__')

      // `{ tipo: { not: /…/ } }` é aceito pelo Prisma e NÃO filtra nada nesta
      // versão; `notStartsWith` nem existe. A negation precisa vir do NOT.
      for (const termo of where.AND) {
        if (termo.tipo) throw new Error('filtro por tipo deve vir dentro de um NOT')
      }
    })

    it('responsavel traz as escolas do técnico, não os chamados que ele é responsável', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([
        { filial: 'E.E. HUMBERTO BAPTISTELLI, E.E. JARDIM LIMOEIRO III' } as any,
      ])

      const where = await whereDaListagem('responsavel=João')

      expect(where.AND).toEqual([
        {
          OR: [
            { unidade: { contains: 'HUMBERTO BAPTISTELLI', mode: 'insensitive' } },
            { unidade: { contains: 'JARDIM LIMOEIRO III', mode: 'insensitive' } },
          ],
        },
      ])
      expect(where).not.toHaveProperty('responsavel')
    })

    /**
     * O select manda o nome como está no cadastro, e o histórico gravou
     * "JOÃO". Sem `insensitive` aqui, o filtro da tela esbarra no próprio nome
     * do técnico escolhido.
     */
    it('responsavel acha o técnico sem diferenciar maiúsculas', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([{ filial: 'E.E. TESTE' } as any])

      await whereDaListagem('responsavel=João')

      expect(prisma.usuario.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { nome: { equals: 'João', mode: 'insensitive' } },
        })
      )
    })

    /** Duas contas com o mesmo nome não podem ficar de fora metade da fila. */
    it('responsavel soma as escolas de todos os usuários do mesmo nome', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([
        { filial: 'E.E. ALCIDES BOSCOLO' } as any,
        { filial: 'E.E. JARDIM LIMOEIRO III' } as any,
      ])

      const where = await whereDaListagem('responsavel=João')

      expect(where.AND[0].OR).toHaveLength(2)
    })

    it('responsavel de técnico sem escola cadastrada não traz chamado nenhum', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([{ filial: '' } as any])

      const where = await whereDaListagem('responsavel=João')

      expect(where.AND).toEqual([{ OR: [{ unidade: { equals: '__sem_unidades__' } }] }])
    })

    /** O `where.OR` do nível TECNICO precisa sobreviver ao filtro do técnico. */
    it('responsavel não sobrescreve o OR do técnico', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([{ filial: 'E.E. TESTE' } as any])

      const where = await whereDaListagem('responsavel=João')

      expect(where.OR).toBeDefined()
      expect(where.AND).toHaveLength(1)
    })

    it('categoria (texto do tipo) e categoriaChave convivem como filtros distintos', async () => {
      const where = await whereDaListagem('categoria=PortalNet&categoriaChave=sistemas')

      expect(where.tipo).toEqual({ contains: 'PortalNet', mode: 'insensitive' })
      expect(where.AND).toHaveLength(1)
    })

    it('sem os filtros, nada é restringido', async () => {
      const where = await whereDaListagem('')

      expect(where).not.toHaveProperty('categoriaChave')
      expect(where).not.toHaveProperty('AND')
      // A única consulta a usuários é a do técnico da escola (issue #7), não a
      // do filtro por responsável.
      for (const [args] of vi.mocked(prisma.usuario.findMany).mock.calls) {
        expect((args as any)?.where).not.toHaveProperty('nome')
      }
    })
  })

  /* ---- Escopo de tipos (conta criada só para certos tipos de chamado) ---- */
  describe('escopo de tipos', () => {
    beforeEach(() => {
      vi.mocked(prisma.chamado.count).mockResolvedValue(0)
      vi.mocked(prisma.chamado.findMany).mockResolvedValue([])
      // `nomesDasCategorias` pede só as chaves do escopo — o mock precisa
      // respeitar o `in`, senão devolveria a lista inteira e o 'sistemas' do
      // escopo não seria resolvido.
      vi.mocked(prisma.formularioCategoria.findMany).mockImplementation(async (args: any) => {
        const chaves = args?.where?.chave?.in as string[] | undefined
        const todas = [
          { chave: 'sistemas', nome: 'Sistemas' },
          { chave: 'rede', nome: 'Rede' },
        ]
        return (chaves ? todas.filter((c) => chaves.includes(c.chave)) : todas) as any
      })
      Object.assign(usuario, { nivel: 'TECNICO', filial: 'E.E. TESTE', nome: 'Test User', escopoTipos: [] })
    })

    /** Usuário de fora do setor: atende tipos, não escolas. */
    function comEscopo(...tipos: string[]) {
      Object.assign(usuario, { escopoTipos: tipos })
    }

    async function whereDaListagem(query = '') {
      await request(app).get(`/api/chamados${query ? `?${query}` : ''}`)
      return vi.mocked(prisma.chamado.findMany).mock.calls[0][0]?.where
    }

    it('escopo restringe pelo tipo e ignora as unidades do filial', async () => {
      comEscopo('sistemas::PortalNet', 'sistemas::SEI')

      const where = await whereDaListagem()

      // Sem `OR` de unidade: a trava de escola não vale para quem tem escopo.
      // O responsável gravado entra como alternativa ao escopo (issue #5).
      expect(where.OR).toBeUndefined()
      expect(where.AND).toEqual([
        { OR: [
          { OR: [
            { OR: [{ tipo: { equals: 'Sistemas - PortalNet', mode: 'insensitive' } }, { tipo: { startsWith: 'Sistemas - PortalNet - ', mode: 'insensitive' } }] },
            { OR: [{ tipo: { equals: 'Sistemas - SEI', mode: 'insensitive' } }, { tipo: { startsWith: 'Sistemas - SEI - ', mode: 'insensitive' } }] },
          ] },
          { responsavelId: 'user-1' },
          { responsavel: 'Test User' },
        ] },
      ])
    })

    describe('chamado encaminhado ao técnico fora do escopo (issue #5)', () => {
      function chamadoForaDoEscopo(extra: Record<string, unknown>) {
        return {
          id: CUID_1,
          protocolo: 'CH-20240101-0003',
          unidade: 'E.E. DE OUTRA CIDADE',
          solicitante: 'João',
          tipo: 'Sistemas - PortalNet',
          categoriaChave: 'sistemas',
          descricao: 'x',
          urgencia: 'Alta',
          status: 'ENCAMINHADO',
          responsavel: null,
          responsavelId: null,
          ultimaAtualizacao: new Date(),
          historico: null,
          excluido: false,
          ...extra,
        } as any
      }

      it('detalhe abre quando o técnico é o responsável pelo id', async () => {
        comEscopo('rede::Lentidão')
        vi.mocked(prisma.chamado.findUnique).mockResolvedValue(
          chamadoForaDoEscopo({ responsavel: 'Test User', responsavelId: 'user-1' }),
        )

        const res = await request(app).get(`/api/chamados/${CUID_1}`)

        expect(res.status).toBe(200)
      })

      it('detalhe continua 403 quando o responsável é outro técnico', async () => {
        comEscopo('rede::Lentidão')
        vi.mocked(prisma.chamado.findUnique).mockResolvedValue(
          chamadoForaDoEscopo({ responsavel: 'Outro', responsavelId: 'user-2' }),
        )

        const res = await request(app).get(`/api/chamados/${CUID_1}`)

        expect(res.status).toBe(403)
      })

      it('responder é permitido ao responsável, inclusive pelo nome em chamado antigo', async () => {
        comEscopo('rede::Lentidão')
        vi.mocked(prisma.chamado.findUnique).mockResolvedValue(
          chamadoForaDoEscopo({ responsavel: 'Test User', responsavelId: null }),
        )
        vi.mocked(prisma.chamado.update).mockResolvedValue({ id: CUID_1 } as any)

        const res = await request(app).post(`/api/chamados/${CUID_1}/resposta`).send({ texto: 'oi' })

        expect(res.status, JSON.stringify(res.body)).toBe(200)
      })

      it('ADMIN com escopo não ganha a alternativa do responsável na listagem', async () => {
        Object.assign(usuario, { nivel: 'ADMIN' })
        comEscopo('sistemas::SEI')

        const where = await whereDaListagem()

        expect(JSON.stringify(where.AND)).not.toContain('responsavel')
      })
    })

    it('escopo convive com o filtro de categoria (os dois vão em AND)', async () => {
      comEscopo('sistemas::SEI')

      const where = await whereDaListagem('categoriaChave=sistemas')

      // Sobrescrever o AND aqui apagaria a restrição e o usuário veria a
      // categoria inteira — inclusive os tipos que não marcou.
      expect(where.AND).toHaveLength(2)
    })

    it('escopo vazio mantém o comportamento por unidade', async () => {
      const where = await whereDaListagem()

      expect(where.AND).toBeUndefined()
      expect(where.OR).toBeDefined()
    })

    it('ADMIN com escopo é filtrado — a configuração precisa valer', async () => {
      Object.assign(usuario, { nivel: 'ADMIN' })
      comEscopo('sistemas::SEI')

      const where = await whereDaListagem()

      expect(where.OR).toBeUndefined()
      expect(where.AND).toEqual([
        { OR: [ { OR: [{ tipo: { equals: 'Sistemas - SEI', mode: 'insensitive' } }, { tipo: { startsWith: 'Sistemas - SEI - ', mode: 'insensitive' } }] } ] },
      ])
    })

    it('detalhe: chamado dentro do escopo abre, fora do escopo é 403', async () => {
      comEscopo('sistemas::SEI')
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0001',
        unidade: 'E.E. DE OUTRA CIDADE',
        solicitante: 'João',
        tipo: 'Sistemas - SEI',
        categoriaChave: 'sistemas',
        descricao: 'x',
        urgencia: 'Alta',
        status: 'ABERTO',
        responsavel: null,
        ultimaAtualizacao: new Date(),
        excluido: false,
      } as any)

      const dentro = await request(app).get(`/api/chamados/${CUID_1}`)
      expect(dentro.status).toBe(200)

      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0002',
        unidade: 'E.E. DE OUTRA CIDADE',
        solicitante: 'João',
        tipo: 'Rede - Lentidão',
        categoriaChave: 'rede',
        descricao: 'x',
        urgencia: 'Alta',
        status: 'ABERTO',
        responsavel: null,
        ultimaAtualizacao: new Date(),
        excluido: false,
      } as any)

      const fora = await request(app).get(`/api/chamados/${CUID_1}`)
      expect(fora.status).toBe(403)
    })

    it('aceite: aceita chamado do escopo mesmo de outra cidade', async () => {
      comEscopo('sistemas::PortalNet')
      vi.mocked(prisma.chamado.findUnique)
        .mockResolvedValueOnce({
          id: CUID_1,
          protocolo: 'CH-20240101-0001',
          unidade: 'E.E. DE OUTRA CIDADE',
          solicitante: 'João',
          tipo: 'Sistemas - PortalNet',
          categoriaChave: 'sistemas',
          status: 'ABERTO',
          aceitoEm: null,
          responsavel: null,
          responsavelId: null,
          ultimaAtualizacao: new Date(),
          historico: null,
          reaberturas: 0,
          excluido: false,
        } as any)
        .mockResolvedValue({ id: CUID_1 } as any)
      vi.mocked(prisma.chamado.update).mockResolvedValue({ id: CUID_1 } as any)

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(200)
    })

    it('aceite: chamado fora do escopo é 403 mesmo sendo de outra cidade', async () => {
      comEscopo('sistemas::PortalNet')
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0002',
        unidade: 'E.E. DE OUTRA CIDADE',
        solicitante: 'João',
        tipo: 'Equipamento - Formatação',
        categoriaChave: 'equipamento',
        status: 'ABERTO',
        aceitoEm: null,
        responsavel: null,
        responsavelId: null,
        ultimaAtualizacao: new Date(),
        historico: null,
        excluido: false,
      } as any)

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(403)
    })

    it('responder: bloqueia chamado fora do escopo', async () => {
      comEscopo('sistemas::SEI')
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0002',
        unidade: 'E.E. DE OUTRA CIDADE',
        solicitante: 'João',
        tipo: 'Rede - Queda total de internet',
        categoriaChave: 'rede',
        status: 'ABERTO',
        responsavel: null,
        ultimaAtualizacao: new Date(),
        historico: null,
        excluido: false,
      } as any)

      const res = await request(app).post(`/api/chamados/${CUID_1}/resposta`).send({ texto: 'oi' })

      expect(res.status).toBe(403)
    })
  })

  describe('GET /filtros/tecnicos', () => {
    it('lista só quem pode atender, sem repetir', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([
        { nome: 'Fernanda' },
        { nome: 'Pablo' },
      ] as any)

      const res = await request(app).get('/api/chamados/filtros/tecnicos')

      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toEqual(['Fernanda', 'Pablo'])
    })

    /**
     * A rota NÃO pode mais varrer `chamado.responsavel`. Era o que encheu o
     * select de duplicata ("Hebert"/"HERBERT"), de nome órfão de conta removida
     * ("SEINTEC") e das contas de teste dos cenários. Além disso, como o filtro
     * casa por `contains` sem diferenciar acento, nenhuma dessas opções
     * extras alcançava chamado que o cadastro já não trouxesse.
     */
    it('NÃO consulta os responsáveis gravados nos chamados', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([{ nome: 'Pablo' }] as any)

      const res = await request(app).get('/api/chamados/filtros/tecnicos')

      expect(res.body.data).toEqual(['Pablo'])
      expect(vi.mocked(prisma.chamado.findMany)).not.toHaveBeenCalled()
    })

    it('agrupa o mesmo técnico escrito de jeitos diferentes', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([
        { nome: 'JESSICA' },
        { nome: 'Jessica' },
        { nome: 'jessica' },
      ] as any)

      const res = await request(app).get('/api/chamados/filtros/tecnicos')

      expect(res.body.data).toEqual(['JESSICA'])
    })

    it('nomes realmente diferentes continuam separados ("HERBERTO" não é "HERBERT")', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([
        { nome: 'HERBERTO' },
        { nome: 'HERBERT' },
      ] as any)

      const res = await request(app).get('/api/chamados/filtros/tecnicos')

      expect(res.body.data).toEqual(['HERBERT', 'HERBERTO'])
    })

    it('descarta nome em branco e ordena em pt-BR', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([
        { nome: '  ' },
        { nome: 'Valdeir' },
        { nome: 'Ávila' },
        { nome: 'pablo' },
      ] as any)

      const res = await request(app).get('/api/chamados/filtros/tecnicos')

      expect(res.body.data).toEqual(['Ávila', 'pablo', 'Valdeir'])
    })

    it('GESTOR também consegue chamar (a tela /chamados é aberta por ele)', async () => {
      Object.assign(usuario, { nivel: 'GESTOR' })
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([])

      const res = await request(app).get('/api/chamados/filtros/tecnicos')

      expect(res.status).toBe(200)
      expect(res.body.data).toEqual([])
    })

    it('usa a mesma regra de quem pode receber encaminhamento (destinoWhere)', async () => {
      vi.mocked(prisma.usuario.findMany).mockResolvedValue([])

      await request(app).get('/api/chamados/filtros/tecnicos')

      expect(vi.mocked(prisma.usuario.findMany).mock.calls[0][0]?.where).toEqual(
        expect.objectContaining({ status: 'ATIVO', nivel: expect.objectContaining({ in: expect.any(Array) }) })
      )
    })
  })

  describe('GET /:id', () => {
    it('should return 404 for non-existent chamado', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue(null)

      const res = await request(app).get('/api/chamados/non-existent')

      expect(res.status).toBe(404)
      expect(res.body.error).toBe('NOT_FOUND')
    })

    it('should return chamado data', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: 'chamado-1',
        protocolo: 'CH-20240101-0001',
        timestamp: new Date(),
        unidade: 'E.E. TESTE',
        solicitante: 'João',
        funcao: null,
        tipo: 'Hardware',
        descricao: 'Problema',
        urgencia: 'Alta',
        anexoUrl: null,
        status: 'ABERTO',
        responsavel: null,
        ultimaAtualizacao: new Date(),
        historico: null,
        tecnicoResolucao: null,
        tecnicoSetor: 'TECNICO1',
        inventarioStatus: 'CONCLUIDO'
      })

      const res = await request(app).get('/api/chamados/chamado-1')

      expect(res.status).toBe(200)
      expect(res.body.id).toBe('chamado-1')
    })
  })

  describe('PATCH /:id/status', () => {
    it('should return 400 for invalid status', async () => {
      const res = await request(app)
        .patch('/api/chamados/chamado-1/status')
        .send({ status: 'INVALID' })

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('VALIDATION_ERROR')
    })

    it('should return 404 for non-existent chamado', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue(null)

      const res = await request(app)
        .patch('/api/chamados/non-existent/status')
        .send({ status: 'ANDAMENTO' })

      expect(res.status).toBe(404)
      expect(res.body.error).toBe('NOT_FOUND')
    })

    it('should update status and add to historico', async () => {
      // A rota relê o chamado no fim (devolve a versão já salva): o mock
      // responde o original na primeira busca e o atualizado na segunda.
      vi.mocked(prisma.chamado.findUnique)
        .mockResolvedValueOnce({
          id: CUID_1,
          protocolo: 'CH-20240101-0001',
          unidade: 'E.E. TESTE',
          status: 'ABERTO',
          tecnicoSetor: 'TECNICO1',
          responsavel: 'Test User',
          historico: 'Histórico anterior',
          tecnicoResolucao: null
        })
        .mockResolvedValue({
          id: CUID_1,
          status: 'ANDAMENTO',
          responsavel: 'Test User',
          ultimaAtualizacao: new Date(),
          tecnicoResolucao: 'Técnico Resolução',
          historico: 'Histórico anterior\n[01/01/2024] Status alterado para "ANDAMENTO" por Test User (técnico: Técnico Resolução)'
        })
      vi.mocked(prisma.chamado.update).mockResolvedValue({
        id: CUID_1,
        status: 'ANDAMENTO',
        responsavel: 'Test User',
        ultimaAtualizacao: new Date(),
        tecnicoResolucao: 'Técnico Resolução',
        historico: 'Histórico anterior\n[01/01/2024] Status alterado para "ANDAMENTO" por Test User (técnico: Técnico Resolução)'
      })

      const res = await request(app)
        .patch(`/api/chamados/${CUID_1}/status`)
        .send({ status: 'ANDAMENTO', tecnicoResolucao: 'Técnico Resolução' })

      expect(res.status).toBe(200)
      expect(res.body.status).toBe('ANDAMENTO')
      expect(res.body.tecnicoResolucao).toBe('Técnico Resolução')
      expect(res.body.historico).toContain('Status alterado para "ANDAMENTO"')
    })

    // Regra de dono: o técnico só mexe no chamado dele ou da unidade dele.
    it('403 para técnico que não é o responsável e não atende a unidade', async () => {
      Object.assign(usuario, { filial: 'E.E. OUTRA' })
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0001',
        unidade: 'E.E. TESTE',
        status: 'ABERTO',
        responsavel: 'Outro Técnico',
        historico: ''
      })

      const res = await request(app)
        .patch(`/api/chamados/${CUID_1}/status`)
        .send({ status: 'ANDAMENTO' })

      expect(res.status).toBe(403)
      expect(res.body.error).toBe('FORBIDDEN')
    })

    it('ADMIN mexe em qualquer chamado, de qualquer unidade', async () => {
      Object.assign(usuario, { nivel: 'ADMIN', filial: '' })
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0001',
        unidade: 'E.E. TESTE',
        status: 'ABERTO',
        responsavel: 'Outro Técnico',
        historico: ''
      })
      vi.mocked(prisma.chamado.update).mockResolvedValue({ id: CUID_1, status: 'RESOLVIDO', historico: 'x' })

      const res = await request(app)
        .patch(`/api/chamados/${CUID_1}/status`)
        .send({ status: 'RESOLVIDO', descricaoResolucao: 'Resolvido' })

      expect(res.status).toBe(200)
    })

    it('carimba concluidoEm na primeira ida para RESOLVIDO', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0001',
        unidade: 'E.E. TESTE',
        status: 'ANDAMENTO',
        responsavel: 'Test User',
        historico: '',
        concluidoEm: null
      })
      vi.mocked(prisma.chamado.update).mockResolvedValue({ id: CUID_1, status: 'RESOLVIDO', historico: 'x' })

      const res = await request(app)
        .patch(`/api/chamados/${CUID_1}/status`)
        .send({ status: 'RESOLVIDO' })

      expect(res.status).toBe(200)
      const data = vi.mocked(prisma.chamado.update).mock.calls[0][0].data
      expect(data.concluidoEm).toBeInstanceOf(Date)
    })

    it('preserva o primeiro concluidoEm quando o chamado já estava concluído', async () => {
      const primeiro = new Date('2024-01-01T12:00:00Z')
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0001',
        unidade: 'E.E. TESTE',
        status: 'RESOLVIDO',
        responsavel: 'Test User',
        historico: '',
        concluidoEm: primeiro
      })
      vi.mocked(prisma.chamado.update).mockResolvedValue({ id: CUID_1, status: 'RESOLVIDO', historico: 'x' })

      const res = await request(app)
        .patch(`/api/chamados/${CUID_1}/status`)
        .send({ status: 'RESOLVIDO' })

      expect(res.status).toBe(200)
      const data = vi.mocked(prisma.chamado.update).mock.calls[0][0].data
      expect(data.concluidoEm).toBe(primeiro)
    })

    it('zera concluidoEm quando o chamado é reaberto', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        id: CUID_1,
        protocolo: 'CH-20240101-0001',
        unidade: 'E.E. TESTE',
        status: 'RESOLVIDO',
        responsavel: 'Test User',
        historico: '',
        concluidoEm: new Date('2024-01-01T12:00:00Z')
      })
      vi.mocked(prisma.chamado.update).mockResolvedValue({ id: CUID_1, status: 'ANDAMENTO', historico: 'x' })

      const res = await request(app)
        .patch(`/api/chamados/${CUID_1}/status`)
        .send({ status: 'ANDAMENTO' })

      expect(res.status).toBe(200)
      const data = vi.mocked(prisma.chamado.update).mock.calls[0][0].data
      expect(data.concluidoEm).toBeNull()
    })
  })

  describe('POST /:id/aceitar', () => {
    const chamadoEncaminhado = {
      id: CUID_1,
      protocolo: 'CH-20240101-0001',
      unidade: 'E.E. TESTE',
      status: 'ABERTO',
      responsavel: 'Test User',
      historico: '',
      aceitoEm: null,
      excluido: false
    }

    it('carimba aceitoEm, move ABERTO para ANDAMENTO e registra no histórico', async () => {
      vi.mocked(prisma.chamado.findUnique)
        .mockResolvedValueOnce(chamadoEncaminhado)
        .mockResolvedValue({ ...chamadoEncaminhado, status: 'ANDAMENTO', aceitoEm: new Date() })
      vi.mocked(prisma.chamado.update).mockResolvedValue({ ...chamadoEncaminhado, status: 'ANDAMENTO', aceitoEm: new Date() })

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(200)
      const data = vi.mocked(prisma.chamado.update).mock.calls[0][0].data
      expect(data.aceitoEm).toBeInstanceOf(Date)
      expect(data.status).toBe('ANDAMENTO')
      expect(data.historico).toContain('Chamado aceito por Test User')
    })

    it('é idempotente: chamado já aceito não é regravado', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        ...chamadoEncaminhado,
        status: 'ANDAMENTO',
        aceitoEm: new Date('2024-01-01T12:00:00Z')
      })

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(200)
      expect(vi.mocked(prisma.chamado.update)).not.toHaveBeenCalled()
    })

    it('não altera o status de quem está COMUNICADO (aguardando a escola)', async () => {
      vi.mocked(prisma.chamado.findUnique)
        .mockResolvedValueOnce({ ...chamadoEncaminhado, status: 'COMUNICADO' })
        .mockResolvedValue({ ...chamadoEncaminhado, status: 'COMUNICADO', aceitoEm: new Date() })
      vi.mocked(prisma.chamado.update).mockResolvedValue({ ...chamadoEncaminhado, status: 'COMUNICADO', aceitoEm: new Date() })

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(200)
      const data = vi.mocked(prisma.chamado.update).mock.calls[0][0].data
      expect(data.aceitoEm).toBeInstanceOf(Date)
      expect(data.status).toBe('COMUNICADO')
    })

    it('devolve 422 para chamado já concluído', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({ ...chamadoEncaminhado, status: 'RESOLVIDO' })

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(422)
      expect(vi.mocked(prisma.chamado.update)).not.toHaveBeenCalled()
    })

    it('devolve 404 para chamado inexistente', async () => {
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue(null)

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(404)
    })

    it('403 para técnico que não é o responsável e não atende a unidade', async () => {
      Object.assign(usuario, { filial: 'E.E. OUTRA' })
      vi.mocked(prisma.chamado.findUnique).mockResolvedValue({
        ...chamadoEncaminhado,
        responsavel: 'Outro Técnico'
      })

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(403)
      expect(vi.mocked(prisma.chamado.update)).not.toHaveBeenCalled()
    })

    it('403 para perfil de escola (GESTOR não aceita chamado)', async () => {
      Object.assign(usuario, { nivel: 'GESTOR' })

      const res = await request(app).post(`/api/chamados/${CUID_1}/aceitar`)

      expect(res.status).toBe(403)
    })
  })

  describe('POST /:id/resposta', () => {
    it('should add resposta to historico', async () => {
      vi.mocked(prisma.chamado.findUnique)
        .mockResolvedValueOnce({
          id: CUID_1,
          protocolo: 'CH-20240101-0001',
          unidade: 'E.E. TESTE',
          status: 'ABERTO',
          responsavel: 'Test User',
          historico: 'Histórico anterior'
        })
        .mockResolvedValue({
          id: CUID_1,
          historico: 'Histórico anterior\n[01/01/2024] Test User: Nova resposta'
        })
      vi.mocked(prisma.chamado.update).mockResolvedValue({
        id: CUID_1,
        historico: 'Histórico anterior\n[01/01/2024] Test User: Nova resposta'
      })

      const res = await request(app)
        .post(`/api/chamados/${CUID_1}/resposta`)
        .send({ texto: 'Nova resposta' })

      expect(res.status).toBe(200)
      expect(res.body.historico).toContain('Nova resposta')
    })
  })

  describe('PATCH /batch', () => {
    it('should return 400 for empty ids', async () => {
      const res = await request(app)
        .patch('/api/chamados/batch')
        .send({ ids: [], status: 'RESOLVIDO' })

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('VALIDATION_ERROR')
    })

    it('should batch update chamados', async () => {
      vi.mocked(prisma.chamado.findMany).mockResolvedValue([
        { id: CUID_1, unidade: 'E.E. TESTE', responsavel: 'Test User', historico: '', tecnicoResolucao: null },
        { id: CUID_2, unidade: 'E.E. TESTE', responsavel: 'Test User', historico: '', tecnicoResolucao: null }
      ])
      vi.mocked(prisma.chamado.update).mockResolvedValue({})

      const res = await request(app)
        .patch('/api/chamados/batch')
        .send({ ids: [CUID_1, CUID_2], status: 'RESOLVIDO', resposta: 'Resolvido em lote' })

      expect(res.status).toBe(200)
      expect(res.body.atualizados).toBe(2)
      expect(prisma.chamado.update).toHaveBeenCalledTimes(2)
    })
  })

  describe('DELETE /batch', () => {
    it('should delete chamados (ADMIN only)', async () => {
      Object.assign(usuario, { nivel: 'ADMIN' })
      // Exclusão lógica: a rota marca `excluido: true` (updateMany), não apaga a linha.
      vi.mocked(prisma.chamado.updateMany).mockResolvedValue({ count: 2 })

      const res = await request(app)
        .delete('/api/chamados/batch')
        .send({ ids: [CUID_1, CUID_2] })

      expect(res.status).toBe(200)
      expect(res.body.removidos).toBe(2)
      expect(prisma.chamado.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({ data: { excluido: true } }),
      )
    })

    it('403 para quem não é ADMIN', async () => {
      const res = await request(app)
        .delete('/api/chamados/batch')
        .send({ ids: [CUID_1, CUID_2] })

      expect(res.status).toBe(403)
    })
  })
})
