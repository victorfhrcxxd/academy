import Link from 'next/link'
import { getServerSession } from 'next-auth'
import { notFound, redirect } from 'next/navigation'
import { authOptions } from '@/lib/auth'
import { prisma } from '@/lib/db'
import LiveStatusBadge from '@/components/LiveStatusBadge'
import LiveRoom from '@/components/LiveRoom'
import Icon from '@/components/Icon'
import ProtectedPlayer from '@/components/ProtectedPlayer'
import AttendanceTracker from '@/components/AttendanceTracker'
import { splitReplayUrls } from '@/lib/embed'

const dateFormatter = new Intl.DateTimeFormat('pt-BR', {
  weekday: 'long',
  day: '2-digit',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
})

const timeFormatter = new Intl.DateTimeFormat('pt-BR', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'America/Sao_Paulo',
})

export default async function LiveDayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ parte?: string }>
}) {
  const { id } = await params
  const { parte } = await searchParams
  const session = await getServerSession(authOptions)
  if (!session) redirect('/login')

  const live = await prisma.live.findUnique({
    where: { id },
    include: {
      course: true,
      talks: { orderBy: { startsAt: 'asc' } },
      materials: { orderBy: { createdAt: 'asc' } },
    },
  })

  if (!live) notFound()

  // Aluno só entra se estiver matriculado no curso (admin sempre pode);
  // o plano da matrícula (FREE | PREMIUM) libera gravações e materiais
  const isAdmin = session.user.role === 'ADMIN'
  let hasPremium = isAdmin
  if (!isAdmin) {
    const enrollment = await prisma.enrollment.findUnique({
      where: {
        userId_courseId: { userId: session.user.id, courseId: live.courseId },
      },
    })
    if (!enrollment) redirect('/aulas')
    hasPremium = enrollment.plan === 'PREMIUM'
  }

  // Encerrou e tem gravação → replay no lugar da live (benefício Premium).
  // Aluno FREE não recebe player nenhum depois que a gravação existe: vê o
  // convite de upgrade no lugar.
  const showReplay = live.status === 'ENDED' && !!live.replayUrl && hasPremium
  const replayLocked = live.status === 'ENDED' && !!live.replayUrl && !hasPremium
  const replayParts = splitReplayUrls(live.replayUrl)
  const partIndex = Math.min(Math.max(1, Number(parte) || 1), Math.max(1, replayParts.length)) - 1
  const playerUrl = showReplay ? replayParts[partIndex] : replayLocked ? null : live.embedUrl
  const upgradeUrl = live.course.upgradeUrl

  return (
    <div className="mx-auto max-w-[1800px]">
      {/* registra presença do aluno enquanto assiste */}
      {!isAdmin && <AttendanceTracker liveId={live.id} />}
      <Link
        href={isAdmin ? '/admin/lives' : `/aulas/curso/${live.courseId}`}
        className="text-sm text-navy-700 hover:underline"
      >
        ← {isAdmin ? 'Voltar para o painel' : 'Voltar para o curso'}
      </Link>

      <div className="mt-4 mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold text-navy-950">{live.title}</h1>
          <LiveStatusBadge status={live.status} />
          {showReplay && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-navy-900/10 text-navy-900 px-3 py-1 text-xs font-bold">
              <Icon name="film" className="h-3.5 w-3.5" /> Gravação
            </span>
          )}
        </div>
        <p className="text-gray-500 mt-1">
          {live.course.title} · {dateFormatter.format(live.scheduledAt)}
          {live.endsAt && <> às {timeFormatter.format(live.endsAt)}</>}
        </p>
      </div>

      <LiveRoom
        liveId={live.id}
        canModerate={isAdmin}
        main={
        <div>
          {showReplay && replayParts.length > 1 && (
            <div className="mb-3 flex flex-wrap gap-2">
              {replayParts.map((_, i) => (
                <Link
                  key={i}
                  href={`/aulas/live/${live.id}?parte=${i + 1}`}
                  className={`rounded-full px-4 py-1.5 text-sm font-bold transition ${
                    i === partIndex
                      ? 'bg-navy-950 text-white'
                      : 'bg-white border border-gray-200 text-navy-950 hover:border-navy-950'
                  }`}
                >
                  Parte {i + 1}
                </Link>
              ))}
            </div>
          )}
          {playerUrl ? (
            <ProtectedPlayer
              key={playerUrl}
              embedUrl={playerUrl}
              restricted={live.restrictPlayer}
              title={live.title}
              live={live.status === 'LIVE' && !showReplay}
            />
          ) : replayLocked ? (
            <div className="rounded-2xl border border-gold-500/40 bg-navy-950 p-12 text-center flex flex-col items-center justify-center">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-gradient-to-r from-gold-500 to-gold-300 text-navy-950 px-3 py-1 text-xs font-bold uppercase mb-4">
                <Icon name="star-filled" className="h-3.5 w-3.5" /> Acesso Premium
              </span>
              <p className="text-xl font-bold text-white mb-2">
                A gravação deste dia está disponível no Acesso Premium
              </p>
              <p className="text-white/70 max-w-md mx-auto mb-6">
                Faça o upgrade e libere as gravações de todas as transmissões, os materiais
                das aulas e o certificado de participação.
              </p>
              {upgradeUrl && (
                <a
                  href={upgradeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg bg-gold-500 hover:bg-gold-600 px-6 py-3 text-sm font-bold text-navy-950 transition"
                >
                  Quero o Acesso Premium
                </a>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-dashed border-gray-300 bg-white p-16 text-center flex flex-col items-center justify-center">
              <Icon name="video" className="h-12 w-12 text-gray-300 mb-4" />
              <p className="text-lg font-semibold text-navy-950 mb-2">
                Transmissão ainda não liberada
              </p>
              <p className="text-gray-500 max-w-md mx-auto">
                O link da transmissão será disponibilizado aqui{' '}
                {live.status === 'SCHEDULED' ? 'antes do início' : 'em breve'}. Atualize a
                página perto do horário marcado.
              </p>
            </div>
          )}

          {live.talks.length > 0 && (
            <div className="mt-6 bg-white border border-gray-200 rounded-2xl p-6">
              <h2 className="flex items-center gap-2 font-bold text-navy-950 mb-4">
                <Icon name="calendar" className="h-4 w-4 text-gold-600" /> Programação do dia
              </h2>
              <div className="space-y-4">
                {live.talks.map((talk) => (
                  <div key={talk.id} className="flex items-start gap-4">
                    {talk.speakerPhoto ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={talk.speakerPhoto}
                        alt={talk.speakerName || 'Palestrante'}
                        className="h-12 w-12 rounded-full object-cover border-2 border-gold-500 shrink-0"
                      />
                    ) : (
                      <div className="h-12 w-12 rounded-full bg-navy-900/10 flex items-center justify-center text-navy-900 shrink-0">
                        <Icon name="mic" className="h-5 w-5" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="font-semibold text-navy-950">{talk.title}</p>
                      <p className="text-sm text-gray-500">
                        {talk.speakerName && (
                          <span className="font-medium text-navy-900">
                            {talk.speakerName} ·{' '}
                          </span>
                        )}
                        {timeFormatter.format(talk.startsAt)}
                        {talk.endsAt && <> – {timeFormatter.format(talk.endsAt)}</>}
                      </p>
                      {talk.description && (
                        <p className="text-sm text-gray-600 mt-1 whitespace-pre-line">
                          {talk.description}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {live.materials.length > 0 && !hasPremium && (
            <div className="mt-6 bg-white border border-gold-500/40 rounded-2xl p-6">
              <h2 className="flex items-center gap-2 font-bold text-navy-950 mb-2">
                <Icon name="lock" className="h-4 w-4 text-gold-600" /> Materiais do dia
              </h2>
              <p className="text-sm text-gray-600 mb-4">
                {live.materials.length} material{live.materials.length === 1 ? '' : 'is'} de
                apoio deste dia — disponível{live.materials.length === 1 ? '' : 'is'} no{' '}
                <b>Acesso Premium</b>, junto com as gravações e o certificado.
              </p>
              {upgradeUrl && (
                <a
                  href={upgradeUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-navy-950 hover:bg-navy-900 px-5 py-2.5 text-sm font-bold text-gold-400 transition"
                >
                  <Icon name="star-filled" className="h-3.5 w-3.5" /> Fazer upgrade
                </a>
              )}
            </div>
          )}

          {live.materials.length > 0 && hasPremium && (
            <div className="mt-6 bg-white border border-gray-200 rounded-2xl p-6">
              <h2 className="flex items-center gap-2 font-bold text-navy-950 mb-4">
                <Icon name="paperclip" className="h-4 w-4 text-gold-600" /> Materiais do dia
              </h2>
              <div className="space-y-2">
                {live.materials.map((m) => (
                  <a
                    key={m.id}
                    href={m.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-3 rounded-xl border border-gray-200 px-4 py-3 hover:border-navy-600/40 hover:bg-navy-900/5 transition"
                  >
                    <span className="flex items-center gap-2 text-sm font-medium text-navy-950 truncate">
                      <Icon name="file-text" className="h-4 w-4 text-gray-400 shrink-0" />
                      {m.title}
                    </span>
                    <span className="flex items-center gap-1 text-xs font-bold text-navy-700 shrink-0">
                      <Icon name="download" className="h-3.5 w-3.5" /> Baixar
                    </span>
                  </a>
                ))}
              </div>
            </div>
          )}

          {live.description && (
            <div className="mt-6 bg-white border border-gray-200 rounded-2xl p-6">
              <h2 className="font-semibold text-navy-950 mb-2">Sobre este dia</h2>
              <p className="text-gray-600 whitespace-pre-line">{live.description}</p>
            </div>
          )}
        </div>
        }
      />
    </div>
  )
}
