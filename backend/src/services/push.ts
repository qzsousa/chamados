import { prisma } from '../config/prisma'
import { temEscopo } from './escopo'
import { usuarioAtendeUnidade } from './unidades'

/**
 * Push do app Rondo pela Expo Push API.
 *
 * Quem recebe segue a mesma regra do sino (`routes/notificacoes.ts`):
 * - `usuarioId`: os aparelhos daquela pessoa;
 * - `admins`: os aparelhos de todo ADMIN ativo;
 * - `filial`: quem atende a unidade e não tem escopo de tipos (o broadcast de
 *   filial não carrega o tipo do chamado, então o sino também os deixa de fora).
 *
 * O push é um extra do aviso: nada aqui pode derrubar a criação da notificação.
 */

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'

/** A Expo aceita até 100 mensagens por requisição. */
const LOTE = 100

export type DestinoPush = { usuarioId: string } | { admins: true } | { filial: string }

export interface MensagemPush {
  titulo: string
  mensagem: string
  link?: string
}

interface TicketExpo {
  status: 'ok' | 'error'
  message?: string
  details?: { error?: string }
}

export async function tokensDoDestino(destino: DestinoPush): Promise<string[]> {
  if ('usuarioId' in destino) {
    const lista = await prisma.dispositivoPush.findMany({
      where: { usuarioId: destino.usuarioId, usuario: { status: 'ATIVO' } },
      select: { token: true },
    })
    return lista.map((d) => d.token)
  }

  if ('admins' in destino) {
    const lista = await prisma.dispositivoPush.findMany({
      where: { usuario: { nivel: 'ADMIN', status: 'ATIVO' } },
      select: { token: true },
    })
    return lista.map((d) => d.token)
  }

  if (!destino.filial) return []
  const lista = await prisma.dispositivoPush.findMany({
    where: { usuario: { status: 'ATIVO' } },
    select: { token: true, usuario: { select: { filial: true, escopoTipos: true } } },
  })
  return lista
    .filter((d) => usuarioAtendeUnidade(d.usuario.filial, destino.filial) && !temEscopo(d.usuario))
    .map((d) => d.token)
}

/**
 * Envia para a Expo e remove os tokens que ela devolve como
 * `DeviceNotRegistered` (app desinstalado ou permissão revogada).
 * Lança se a Expo responder erro HTTP; quem chama decide o que fazer.
 */
export async function enviarPush(tokens: string[], msg: MensagemPush): Promise<void> {
  const unicos = [...new Set(tokens)]
  for (let i = 0; i < unicos.length; i += LOTE) {
    const lote = unicos.slice(i, i + LOTE)
    const resp = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(process.env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {}),
      },
      body: JSON.stringify(
        lote.map((to) => ({
          to,
          title: msg.titulo,
          body: msg.mensagem,
          data: msg.link ? { link: msg.link } : {},
          sound: 'default',
          priority: 'high',
          channelId: 'chamados',
        }))
      ),
    })

    if (!resp.ok) {
      throw new Error(`Expo Push respondeu ${resp.status}: ${await resp.text().catch(() => '')}`)
    }

    const corpo = (await resp.json()) as { data?: TicketExpo[] }
    // Os tickets voltam na mesma ordem das mensagens enviadas.
    const invalidos = lote.filter((_, idx) => corpo.data?.[idx]?.details?.error === 'DeviceNotRegistered')
    if (invalidos.length) {
      await prisma.dispositivoPush.deleteMany({ where: { token: { in: invalidos } } })
    }
  }
}

/** Busca os aparelhos do destino e envia. Nunca lança. */
export async function notificarPorPush(destino: DestinoPush, msg: MensagemPush): Promise<void> {
  try {
    const tokens = await tokensDoDestino(destino)
    if (tokens.length) await enviarPush(tokens, msg)
  } catch (err) {
    if (process.env.NODE_ENV !== 'test') {
      console.warn('[push] Falha ao enviar push:', err instanceof Error ? err.message : err)
    }
  }
}
