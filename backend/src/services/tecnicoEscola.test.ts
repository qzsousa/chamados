import { describe, it, expect, vi, beforeEach } from 'vitest'
import { prisma } from '../config/prisma'
import { carregarTecnicosCadastro, tecnicoDaEscolaNoCadastro, type TecnicoCadastro } from './tecnicoEscola'

vi.mock('../config/prisma', () => ({
  prisma: { usuario: { findMany: vi.fn() } },
}))

const t = (nome: string, nivel: string, filial: string): TecnicoCadastro => ({ nome, nivel, filial })

describe('tecnicoDaEscolaNoCadastro', () => {
  it('usa o técnico do cadastro, não a lista fixa', () => {
    const tecnicos = [t('Carol', 'TECNICO', 'E.E. BELIZE'), t('Pablo', 'TECNICO', 'E.E. JORGE LUIS BORGES|E.E. FERNANDO PESSOA')]
    expect(tecnicoDaEscolaNoCadastro('E.E. JORGE LUIS BORGES', tecnicos)).toBe('Pablo')
    expect(tecnicoDaEscolaNoCadastro('e.e. fernando pessoa', tecnicos)).toBe('Pablo')
  })

  it('TECNICO tem prioridade sobre ADMIN com a mesma escola', () => {
    const tecnicos = [t('Fabio', 'ADMIN', 'E.E. COHAB ITAQUERA IV|E.E. FADLO HAIDAR'), t('Pablo', 'TECNICO', 'E.E. COHAB ITAQUERA IV, E.E. FADLO HAIDAR')]
    expect(tecnicoDaEscolaNoCadastro('E.E. COHAB ITAQUERA IV', tecnicos)).toBe('Pablo')
    expect(tecnicoDaEscolaNoCadastro('E.E. FADLO HAIDAR', tecnicos)).toBe('Pablo')
  })

  it('casamento exato vence o aproximado, mesmo de ADMIN', () => {
    const tecnicos = [
      t('Volante', 'TECNICO', 'E.E. CARMELINDA M. PEREIRA'),
      t('Chefe', 'ADMIN', 'E.E. CARMELINDA M. PEREIRA / LIMA BARRETO'),
    ]
    expect(tecnicoDaEscolaNoCadastro('E.E. CARMELINDA M. PEREIRA / LIMA BARRETO', tecnicos)).toBe('Chefe')
  })

  it('cai no casamento aproximado (escola irmã) quando não há exato', () => {
    const tecnicos = [t('Carol', 'TECNICO', 'E.E. BELIZE / BENJAMIN SAMUEL BLOOM')]
    expect(tecnicoDaEscolaNoCadastro('E.E. BENJAMIN SAMUEL BLOOM', tecnicos)).toBe('Carol')
  })

  it('empate no mesmo nível: o cadastro mais antigo (ordem da lista)', () => {
    const tecnicos = [t('Antigo', 'TECNICO', 'E.E. VILA BELA'), t('Novo', 'TECNICO', 'E.E. VILA BELA')]
    expect(tecnicoDaEscolaNoCadastro('E.E. VILA BELA', tecnicos)).toBe('Antigo')
  })

  it('ninguém com a escola: null (quem chama usa o gravado ou a lista fixa)', () => {
    expect(tecnicoDaEscolaNoCadastro('E.E. ALCIDES BOSCOLO', [t('Carol', 'TECNICO', 'E.E. BELIZE')])).toBeNull()
    expect(tecnicoDaEscolaNoCadastro('', [t('Carol', 'TECNICO', 'E.E. BELIZE')])).toBeNull()
    expect(tecnicoDaEscolaNoCadastro('E.E. BELIZE', [])).toBeNull()
  })
})

describe('carregarTecnicosCadastro', () => {
  beforeEach(() => {
    vi.mocked(prisma.usuario.findMany).mockReset()
  })

  it('busca ADMIN/TECNICO ativos e descarta sem filial ou com escopo de tipos', async () => {
    vi.mocked(prisma.usuario.findMany).mockResolvedValue([
      { nome: ' Pablo ', nivel: 'TECNICO', filial: 'E.E. BELIZE', escopoTipos: [] },
      { nome: 'Sem escola', nivel: 'TECNICO', filial: '', escopoTipos: [] },
      { nome: 'Sistemas', nivel: 'TECNICO', filial: 'E.E. BELIZE', escopoTipos: ['Sistemas'] },
    ] as any)

    expect(await carregarTecnicosCadastro()).toEqual([{ nome: 'Pablo', nivel: 'TECNICO', filial: 'E.E. BELIZE' }])
    expect(prisma.usuario.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { nivel: { in: ['ADMIN', 'TECNICO'] }, status: 'ATIVO' } }),
    )
  })

  it('falha na consulta devolve lista vazia', async () => {
    vi.mocked(prisma.usuario.findMany).mockImplementation(async () => { throw new Error('db fora') })
    expect(await carregarTecnicosCadastro()).toEqual([])
  })
})
