/**
 * fix-tipo-legado-sistema.ts
 *
 * Converte chamados gravados com o nome antigo da categoria
 * ("Sistema - PortalNet", sem `categoriaChave`) para o formato atual
 * ("Sistemas - PortalNet", `categoriaChave = 'sistemas'`). Sem isso eles não
 * casam com o escopo `sistemas::PortalNet` nem com o filtro "Sistemas".
 * O mesmo vale para "Equip. - Wi-Fi" -> "Equipamento - Wi-Fi" (`equipamento`).
 *
 * Uso:
 *   npx tsx fix-tipo-legado-sistema.ts          -> dry-run (só mostra)
 *   npx tsx fix-tipo-legado-sistema.ts --apply  -> aplica no banco
 */
import { writeFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'
import { normalizarTipoLegado } from './src/services/tipoLegado'

const prisma = new PrismaClient()
const aplicar = process.argv.includes('--apply')

async function main() {
  const candidatos = await prisma.chamado.findMany({
    where: {
      OR: [
        { tipo: { startsWith: 'Sistema', mode: 'insensitive' } },
        { tipo: { startsWith: 'Equip.', mode: 'insensitive' } },
      ],
    },
    select: { id: true, protocolo: true, tipo: true, categoriaChave: true, status: true, excluido: true, historico: true },
    orderBy: { timestamp: 'asc' },
  })

  const alvos = candidatos
    .map((c) => ({ c, novo: normalizarTipoLegado(c.tipo) }))
    .filter((x): x is { c: (typeof candidatos)[number]; novo: NonNullable<ReturnType<typeof normalizarTipoLegado>> } => !!x.novo)
    .filter(({ c, novo }) => c.tipo !== novo.tipo || c.categoriaChave !== novo.categoriaChave)

  console.table(alvos.map(({ c, novo }) => ({
    protocolo: c.protocolo,
    status: c.status,
    excluido: c.excluido,
    de: `${c.tipo} [${c.categoriaChave ?? 'null'}]`,
    para: `${novo.tipo} [${novo.categoriaChave}]`,
  })))
  console.log(`${alvos.length} chamado(s) a converter.`)

  if (!aplicar) {
    console.log('Dry-run: nada foi gravado. Rode com --apply para aplicar.')
    return
  }

  const backup = `.backup-tipo-legado-sistema-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
  writeFileSync(backup, JSON.stringify(alvos.map(({ c }) => ({ id: c.id, protocolo: c.protocolo, tipo: c.tipo, categoriaChave: c.categoriaChave })), null, 2))
  console.log(`Backup em ${backup}`)

  const agora = new Date()
  const carimbo = agora.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  for (const { c, novo } of alvos) {
    await prisma.chamado.update({
      where: { id: c.id },
      data: {
        tipo: novo.tipo,
        categoriaChave: novo.categoriaChave,
        historico: `${c.historico || ''}\n[${carimbo}] Tipo legado "${c.tipo}" padronizado para "${novo.tipo}" (script)`.trim(),
      },
    })
  }
  console.log(`${alvos.length} chamado(s) atualizados.`)
}

main()
  .catch((e) => {
    console.error(e)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
