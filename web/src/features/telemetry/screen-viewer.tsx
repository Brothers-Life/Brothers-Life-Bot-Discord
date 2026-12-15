import { useEffect, useRef, useState } from 'react'
import { Maximize, MonitorPlay, Square, Volume2, VolumeX } from 'lucide-react'
import { api, errorMessage } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'

type Phase = 'asking' | 'waiting' | 'live' | 'ended' | 'error'
type Control = { type: 'asked' | 'live' | 'end' | 'error'; reason?: string; mime?: string }

// How far behind the newest picture the player may drift before it jumps back to it (seconds)
const MAX_LAG = 1.5
const KEEP_BEHIND = 20

/** Plays the pieces of WebM video received on the socket, as they arrive, staying on the newest picture. */
function useScreenStream(cid: string, video: React.RefObject<HTMLVideoElement | null>) {
  const [phase, setPhase] = useState<Phase>('asking')
  const [message, setMessage] = useState('')
  // The game may send a sound track (Opus) with the picture
  const [audio, setAudio] = useState(false)

  useEffect(() => {
    let socket: WebSocket | null = null
    let stopped = false
    let source: MediaSource | null = null
    let buffer: SourceBuffer | null = null
    let objectUrl = ''
    const queue: ArrayBuffer[] = []

    // The first reason is the real one: the socket closing right after must not replace it
    let done = false
    const fail = (text: string, next: Phase = 'error') => {
      if (stopped || done) return
      done = true
      setMessage(text)
      setPhase(next)
    }
    const pump = () => {
      if (!buffer || buffer.updating || !queue.length || source?.readyState !== 'open') return
      try {
        buffer.appendBuffer(queue.shift() as ArrayBuffer)
      } catch {
        fail('Ton navigateur n’arrive pas à lire cette vidéo.')
        socket?.close()
      }
    }
    const follow = () => {
      const el = video.current
      if (!el || !buffer || !buffer.buffered.length) return
      const end = buffer.buffered.end(buffer.buffered.length - 1)
      if (end - el.currentTime > MAX_LAG) el.currentTime = end - 0.2
      // Old video is dropped so a long viewing does not fill the memory
      const start = buffer.buffered.start(0)
      if (!buffer.updating && el.currentTime - start > KEEP_BEHIND * 2) {
        try {
          buffer.remove(start, el.currentTime - KEEP_BEHIND)
        } catch {
          // Not removable right now: tried again on the next piece
        }
      }
    }
    const open = (mime: string) => {
      const el = video.current
      if (!el || source) return
      if (!('MediaSource' in window) || !MediaSource.isTypeSupported(mime)) return fail('Ton navigateur ne lit pas ce format vidéo (essaie Chrome ou Edge).')
      source = new MediaSource()
      objectUrl = URL.createObjectURL(source)
      el.src = objectUrl
      source.addEventListener('sourceopen', () => {
        if (!source || buffer) return
        buffer = source.addSourceBuffer(mime)
        // A piece the browser cannot decode fails here, without any exception
        buffer.addEventListener('error', () => {
          fail('La vidéo reçue du jeu est illisible. Ferme et relance la vue.')
          socket?.close()
        })
        buffer.addEventListener('updateend', () => {
          follow()
          pump()
        })
        pump()
      })
      void el.play().catch(() => undefined)
    }

    void (async () => {
      let id: string
      try {
        id = (await api<{ id: string }>('/telemetry/screen', { method: 'POST', body: { cid } })).id
      } catch (error) {
        return fail(errorMessage(error))
      }
      if (stopped) return
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws'
      socket = new WebSocket(`${protocol}://${window.location.host}/api/telemetry/screen/${id}/watch`)
      socket.binaryType = 'arraybuffer'
      socket.onmessage = (event) => {
        if (typeof event.data !== 'string') {
          queue.push(event.data as ArrayBuffer)
          return pump()
        }
        const control = JSON.parse(event.data) as Control
        if (control.type === 'asked') setPhase('waiting')
        if (control.type === 'live' && control.mime) {
          open(control.mime)
          setAudio(/opus/i.test(control.mime))
          setPhase('live')
          // The game said it films, but no picture came through
          window.setTimeout(() => {
            const el = video.current
            if (stopped || !el || el.readyState >= 2) return
            fail('Le jeu a démarré l’envoi mais aucune image n’arrive. Ferme et relance la vue ; si ça continue, regarde la console F8 du joueur.')
            socket?.close()
          }, 12_000)
        }
        if (control.type === 'end') fail(control.reason || 'La vue est terminée.', 'ended')
        if (control.type === 'error') fail(control.reason || 'La vue a échoué.')
      }
      socket.onclose = event => fail(`La liaison avec le panel s’est coupée sans explication (code ${event.code}). Relance la vue.`, 'ended')
    })()

    return () => {
      stopped = true
      socket?.close()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [cid, video])

  return { phase, message, audio }
}

function Viewer({ cid, name, onClose }: { cid: string; name: string; onClose: () => void }) {
  const video = useRef<HTMLVideoElement | null>(null)
  const { phase, message, audio } = useScreenStream(cid, video)
  const [muted, setMuted] = useState(true)
  const toggleSound = () => {
    const el = video.current
    if (!el) return
    el.muted = !muted
    setMuted(!muted)
    void el.play().catch(() => undefined)
  }
  const waiting = phase === 'asking' || phase === 'waiting'
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className='sm:max-w-5xl'>
        <DialogHeader>
          <DialogTitle className='flex items-center gap-2'>
            {phase === 'live' && <span className='live-dot size-2.5 rounded-full bg-destructive' aria-hidden />}
            Écran de {name}
          </DialogTitle>
          <DialogDescription>{audio ? 'Image et son du jeu en direct, sans les fenêtres par-dessus le jeu.' : 'Image du jeu en direct, sans le son ni les fenêtres par-dessus le jeu.'} Cette vue est notée dans les actions du staff.</DialogDescription>
        </DialogHeader>
        <div className='relative grid aspect-video w-full place-items-center overflow-hidden rounded-lg border bg-black'>
          <video ref={video} muted playsInline autoPlay className='size-full object-contain' />
          {phase !== 'live' && (
            <p className='absolute inset-0 grid place-items-center px-6 text-center text-sm text-white/80'>
              {phase === 'asking' && 'Préparation…'}
              {phase === 'waiting' && 'Demande envoyée au jeu : l’image arrive en quelques secondes…'}
              {(phase === 'ended' || phase === 'error') && message}
            </p>
          )}
        </div>
        <div className='flex flex-wrap justify-end gap-2'>
          {phase === 'live' && audio && <Button variant='outline' onClick={toggleSound}>{muted ? <><VolumeX /> Activer le son</> : <><Volume2 /> Couper le son</>}</Button>}
          {phase === 'live' && <Button variant='outline' onClick={() => void video.current?.requestFullscreen?.()}><Maximize /> Plein écran</Button>}
          <Button variant={waiting || phase === 'live' ? 'destructive' : 'outline'} onClick={onClose}><Square /> {waiting || phase === 'live' ? 'Arrêter' : 'Fermer'}</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Button opening the live view of a connected player's game screen. */
export function ScreenViewButton({ cid, name }: { cid: string; name: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant='outline' onClick={() => setOpen(true)}><MonitorPlay /> Voir l’écran</Button>
      {open && <Viewer cid={cid} name={name} onClose={() => setOpen(false)} />}
    </>
  )
}
