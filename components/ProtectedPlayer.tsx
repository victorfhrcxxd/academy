'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { toEmbedUrl } from '@/lib/embed'
import Icon from '@/components/Icon'

// Player protegido (YouTube): oculta título/controles nativos, bloqueia cliques no
// vídeo (não dá pra pausar nem abrir no YouTube) e oferece controles próprios
// (iniciar/som/volume/tela cheia) via postMessage da API de iframe do YouTube.
// O embed do YouTube colado na ponta da live chega ao fim do que já foi recebido e cai
// no estado "encerrado" (seta de replay), que o escudo impede de clicar. Por isso, em
// live, o player assiste LIVE_DELAY segundos atrás da ponta e, se ainda assim encerrar,
// recua de novo; só recarrega o iframe se isso não bastar.
const LIVE_DELAY = 30
const STALL_NOTICE_MS = 4000
const HARD_RELOAD_MS = 12000
const MAX_AUTO_RECOVER = 20
const RATES = [1, 1.25, 1.5, 2]

// Gravação: o escudo também esconde a barra do YouTube, então o player oferece a sua
// (posição, ±10s, velocidade) e lembra onde o aluno parou, por vídeo, neste navegador.
const progressKey = (videoId: string) => `academy:replay:${videoId}`

function readProgress(videoId: string): number {
  try {
    return Number(localStorage.getItem(progressKey(videoId))) || 0
  } catch {
    return 0
  }
}

function saveProgress(videoId: string, seconds: number) {
  try {
    localStorage.setItem(progressKey(videoId), String(Math.floor(seconds)))
  } catch {}
}

function fmt(total: number): string {
  const t = Math.max(0, Math.floor(total))
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const sec = String(t % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export default function ProtectedPlayer({
  embedUrl,
  restricted,
  title,
  live = false,
}: {
  embedUrl: string
  restricted: boolean
  title: string
  live?: boolean
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const [started, setStarted] = useState(false)
  const [muted, setMuted] = useState(false)
  const [volume, setVolume] = useState(100)
  const [reloadKey, setReloadKey] = useState(0)
  const [stalled, setStalled] = useState(false)
  const stateRef = useRef({ started: false, muted: false, volume: 100 })
  useEffect(() => {
    stateRef.current = { started, muted, volume }
  }, [started, muted, volume])
  const attemptsRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const noticeRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const needsSyncRef = useRef(false)
  const [pos, setPos] = useState(0)
  const [dur, setDur] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [rate, setRate] = useState(1)
  const seekingRef = useRef(false)
  const readyRef = useRef(false)
  const pendingSeekRef = useRef<number | null>(null)
  const lastSavedRef = useRef(0)

  const base = toEmbedUrl(embedUrl)
  const isYouTube = base.includes('youtube.com/embed/')
  const videoId = base.match(/youtube\.com\/embed\/([\w-]+)/)?.[1] ?? ''

  const post = useCallback((data: unknown) => {
    frameRef.current?.contentWindow?.postMessage(JSON.stringify(data), '*')
  }, [])

  const clearTimers = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    if (noticeRef.current) clearTimeout(noticeRef.current)
    timerRef.current = null
    noticeRef.current = null
  }, [])

  const reload = useCallback(() => {
    clearTimers()
    needsSyncRef.current = true
    setStalled(false)
    setReloadKey((k) => k + 1)
  }, [clearTimers])

  // O iframe só informa o estado depois de receber "listening"; repete até responder.
  useEffect(() => {
    let answered = false
    let tries = 0
    let positioned = false
    let currentTime = 0
    readyRef.current = false
    const handshake = setInterval(() => {
      if (answered || ++tries > 40) return clearInterval(handshake)
      post({ event: 'listening', id: 'academy', channel: 'widget' })
    }, 500)

    // O iframe recarregado volta mudo (autoplay): reaplica som e volume do aluno.
    const sync = () => {
      const { started, muted, volume } = stateRef.current
      if (!started) return
      if (pendingSeekRef.current !== null) {
        post({ event: 'command', func: 'seekTo', args: [pendingSeekRef.current, true] })
        pendingSeekRef.current = null
      }
      post({ event: 'command', func: 'playVideo', args: [] })
      if (!muted) {
        post({ event: 'command', func: 'unMute', args: [] })
        post({ event: 'command', func: 'setVolume', args: [volume] })
      }
    }

    const onMessage = (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return
      if (!/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin)) return
      let msg: { event?: string; info?: unknown }
      try {
        msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data
      } catch {
        return
      }
      if (!answered) {
        answered = true
        readyRef.current = true
        if (needsSyncRef.current) {
          needsSyncRef.current = false
          sync()
        }
      }
      const info = msg.info as
        | { playerState?: number; currentTime?: number; duration?: number }
        | null
      if (typeof info?.currentTime === 'number') {
        currentTime = info.currentTime
        if (!live) {
          if (!seekingRef.current) setPos(currentTime)
          if (videoId && stateRef.current.started && Math.abs(currentTime - lastSavedRef.current) >= 10) {
            lastSavedRef.current = currentTime
            saveProgress(videoId, currentTime)
          }
        }
      }
      if (!live && typeof info?.duration === 'number' && info.duration > 0) setDur(info.duration)
      const state = msg.event === 'onStateChange' ? msg.info : info?.playerState
      if (state === 1) setPlaying(true)
      else if (state === 2 || state === 0) setPlaying(false)
      if (state === 1) {
        clearTimers()
        attemptsRef.current = 0
        setStalled(false)
        if (live && !positioned && currentTime > LIVE_DELAY * 2) {
          positioned = true
          post({ event: 'command', func: 'seekTo', args: [currentTime - LIVE_DELAY, true] })
        }
        if (needsSyncRef.current) {
          needsSyncRef.current = false
          sync()
        }
      } else if (state === 0 && live) {
        post({ event: 'command', func: 'seekTo', args: [Math.max(0, currentTime - LIVE_DELAY), true] })
        post({ event: 'command', func: 'playVideo', args: [] })
        if (!noticeRef.current) {
          noticeRef.current = setTimeout(() => setStalled(true), STALL_NOTICE_MS)
        }
        if (!timerRef.current && attemptsRef.current < MAX_AUTO_RECOVER) {
          attemptsRef.current++
          timerRef.current = setTimeout(reload, HARD_RELOAD_MS)
        }
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      clearInterval(handshake)
      window.removeEventListener('message', onMessage)
    }
  }, [reloadKey, post, reload, clearTimers, live, videoId])

  useEffect(() => clearTimers, [clearTimers])

  const manualReload = () => {
    attemptsRef.current = 0
    reload()
  }

  // Sem proteção (ou plataforma que não é YouTube): player normal
  if (!restricted || !isYouTube) {
    return (
      <div className="rounded-2xl overflow-hidden border border-gray-200 bg-black shadow-sm">
        <div className="relative w-full" style={{ paddingTop: '56.25%' }}>
          <iframe
            src={base}
            className="absolute inset-0 h-full w-full"
            allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
            title={title}
          />
        </div>
      </div>
    )
  }

  const sep = base.includes('?') ? '&' : '?'
  const src = `${base}${sep}enablejsapi=1&controls=0&disablekb=1&rel=0&fs=0&iv_load_policy=3&playsinline=1&autoplay=1&mute=1`

  const cmd = (func: string, args: unknown[] = []) => {
    frameRef.current?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      '*'
    )
  }

  const start = () => {
    const saved = !live && videoId ? readProgress(videoId) : 0
    if (saved > 30) {
      setPos(saved)
      lastSavedRef.current = saved
    }
    setMuted(false)
    setStarted(true)
    stateRef.current = { ...stateRef.current, started: true, muted: false }
    // Clique antes de o YouTube responder: os comandos se perderiam, então ficam
    // pendentes e o sync() os aplica na primeira mensagem do iframe.
    if (!readyRef.current) {
      if (saved > 30) pendingSeekRef.current = saved
      needsSyncRef.current = true
      return
    }
    if (saved > 30) cmd('seekTo', [saved, true])
    cmd('playVideo')
    cmd('unMute')
    cmd('setVolume', [volume])
  }

  const toggleMute = () => {
    if (muted) {
      cmd('unMute')
      cmd('setVolume', [volume])
    } else {
      cmd('mute')
    }
    setMuted(!muted)
  }

  const changeVolume = (v: number) => {
    setVolume(v)
    cmd('setVolume', [v])
    if (v > 0 && muted) {
      cmd('unMute')
      setMuted(false)
    }
  }

  const togglePlay = () => cmd(playing ? 'pauseVideo' : 'playVideo')

  const seekTo = (t: number) => {
    const target = Math.min(Math.max(0, t), dur || t)
    setPos(target)
    cmd('seekTo', [target, true])
    if (videoId) saveProgress(videoId, target)
  }

  const commitSeek = () => {
    seekingRef.current = false
    seekTo(pos)
  }

  const changeRate = (r: number) => {
    setRate(r)
    cmd('setPlaybackRate', [r])
  }

  const goFullscreen = () => {
    const el = wrapRef.current
    if (!el) return
    if (document.fullscreenElement) document.exitFullscreen()
    else el.requestFullscreen().catch(() => null)
  }

  return (
    <div className="rounded-2xl overflow-hidden border border-gray-200 bg-black shadow-sm">
      <div ref={wrapRef} className="relative w-full bg-black group flex flex-col">
        <div className="relative w-full" style={{ paddingTop: '56.25%' }}>
          <iframe
            key={reloadKey}
            ref={frameRef}
            src={src}
            className="absolute inset-0 h-full w-full"
            allow="autoplay; encrypted-media"
            title={title}
          />
          {/* Escudo: bloqueia qualquer clique no player (título, pause, logo) */}
          <div className="absolute inset-0 z-10" />

          {stalled && started && (
            <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-4 bg-black/80 text-white">
              <p className="text-sm font-bold">Reconectando à transmissão…</p>
              <button
                onClick={manualReload}
                className="rounded-full bg-gold-500 hover:bg-gold-600 text-navy-950 font-black px-6 py-3 text-sm shadow-lg transition"
              >
                Recarregar agora
              </button>
            </div>
          )}

          {!started && (
            <button
              onClick={start}
              className="absolute inset-0 z-20 flex items-center justify-center bg-black/60"
            >
              <span className="flex items-center gap-3 rounded-full bg-gold-500 hover:bg-gold-600 text-navy-950 font-black px-8 py-4 text-lg shadow-lg transition">
                <Icon name="play" className="h-5 w-5 fill-current" /> Assistir com som
              </span>
            </button>
          )}
        </div>

        {/* Controles próprios */}
        {!live && (
          <div className="relative z-20 flex items-center gap-3 bg-navy-950 px-4 pt-2.5 text-xs text-white tabular-nums">
            <span>{fmt(pos)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(1, Math.floor(dur))}
              step={1}
              value={Math.min(Math.floor(pos), Math.floor(dur) || 0)}
              onChange={(e) => {
                seekingRef.current = true
                setPos(Number(e.target.value))
              }}
              onPointerUp={commitSeek}
              onKeyUp={commitSeek}
              disabled={!dur}
              className="flex-1 accent-gold-500"
              title="Posição da gravação"
              aria-label="Posição da gravação"
            />
            <span>{fmt(dur)}</span>
          </div>
        )}
        <div className="relative z-20 flex flex-wrap items-center gap-x-4 gap-y-2 bg-navy-950 px-4 py-2.5 text-white">
          {live ? (
            <span className="flex items-center gap-2 text-xs font-bold text-red-500">
              <span className="h-2 w-2 rounded-full bg-red-500 animate-pulse" /> AO VIVO
            </span>
          ) : (
            <>
              <button
                onClick={() => seekTo(pos - 10)}
                className="text-xs font-bold hover:text-gold-400"
                title="Voltar 10 segundos"
              >
                « 10s
              </button>
              <button
                onClick={togglePlay}
                className="flex h-8 w-8 items-center justify-center rounded-full bg-gold-500 text-navy-950 hover:bg-gold-400"
                title={playing ? 'Pausar' : 'Continuar'}
                aria-label={playing ? 'Pausar' : 'Continuar'}
              >
                {playing ? (
                  <svg viewBox="0 0 24 24" className="h-4 w-4 fill-current" aria-hidden="true">
                    <rect x="6" y="5" width="4" height="14" rx="1" />
                    <rect x="14" y="5" width="4" height="14" rx="1" />
                  </svg>
                ) : (
                  <Icon name="play" className="h-4 w-4 fill-current" />
                )}
              </button>
              <button
                onClick={() => seekTo(pos + 10)}
                className="text-xs font-bold hover:text-gold-400"
                title="Avançar 10 segundos"
              >
                10s »
              </button>
              <select
                value={rate}
                onChange={(e) => changeRate(Number(e.target.value))}
                className="rounded bg-navy-900 px-1.5 py-1 text-xs font-bold text-white"
                title="Velocidade"
                aria-label="Velocidade"
              >
                {RATES.map((r) => (
                  <option key={r} value={r}>
                    {String(r).replace('.', ',')}x
                  </option>
                ))}
              </select>
            </>
          )}
          <button onClick={toggleMute} title={muted ? 'Ativar som' : 'Silenciar'}>
            <Icon name={muted ? 'volume-x' : 'volume'} className="h-5 w-5" />
          </button>
          <input
            type="range"
            min={0}
            max={100}
            value={muted ? 0 : volume}
            onChange={(e) => changeVolume(Number(e.target.value))}
            className="w-28 accent-gold-500"
            title="Volume"
          />
          <div className="flex-1" />
          {live && (
            <button
              onClick={manualReload}
              className="text-sm font-bold hover:text-gold-400"
              title="Recarregar a transmissão se ela travar"
            >
              Recarregar transmissão
            </button>
          )}
          <button
            onClick={goFullscreen}
            className="flex items-center gap-2 text-sm font-bold hover:text-gold-400"
            title="Tela cheia"
          >
            <Icon name="maximize" className="h-4 w-4" /> Tela cheia
          </button>
        </div>
      </div>
    </div>
  )
}
