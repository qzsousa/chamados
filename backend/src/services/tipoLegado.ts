/**
 * `tipo` gravado com o nome ANTIGO da categoria.
 *
 * O formulário antigo (`frontend/src/views/FormsView.vue`) montava
 * `"Sistema - PortalNet"` e não mandava `categoriaChave`. A categoria hoje se
 * chama "Sistemas", e tanto o escopo (`clauseDeEscopo`) quanto o filtro por
 * categoria (`clauseDaCategoria`) casam pelo prefixo `"Sistemas - "` ou pela
 * chave — o chamado legado não casava com nenhum dos dois e sumia da listagem
 * de quem tem escopo `sistemas::PortalNet`.
 *
 * Usado na abertura (cliente antigo) e pelo script `fix-tipo-legado-sistema.ts`
 * (histórico): os dois precisam produzir exatamente o mesmo `tipo`.
 */
const PREFIXOS_LEGADOS: Array<{ prefixo: RegExp; chave: string; nome: string }> = [
  { prefixo: /^sistema\s+-\s+/i, chave: 'sistemas', nome: 'Sistemas' },
  { prefixo: /^equip\.\s*-\s+/i, chave: 'equipamento', nome: 'Equipamento' },
]

const LIMITE_TIPO = 100

export function normalizarTipoLegado(
  tipo: string | null | undefined,
): { tipo: string; categoriaChave: string } | null {
  const texto = String(tipo || '').trim()
  for (const legado of PREFIXOS_LEGADOS) {
    const m = texto.match(legado.prefixo)
    if (!m) continue
    const resto = texto.slice(m[0].length).trim()
    if (!resto) continue
    return { tipo: `${legado.nome} - ${resto}`.slice(0, LIMITE_TIPO), categoriaChave: legado.chave }
  }
  return null
}
