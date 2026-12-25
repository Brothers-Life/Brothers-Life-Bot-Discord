import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Database, HardDrive, Loader2, MemoryStick, Settings2, Shrink, TrendingUp } from 'lucide-react'
import { toast } from 'sonner'
import { api, errorMessage } from '@/lib/api'
import { cn } from '@/lib/utils'
import { useMe } from '@/hooks/use-me'
import { Notice, Pill, Section } from '@/components/app/ui'
import { useConfirm } from '@/components/app/confirm'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { bytes, decimal, dt, rel } from '@/features/telemetry/format'

type Level = 'ok' | 'warn' | 'danger'
type Table = { schema: string; name: string; bytes: number; rows: number; free: number | null }
type Compaction = { state: 'running' | 'done' | 'failed'; table: string; before: number; after?: number; startedAt: number; endedAt?: number; error?: string }
export type Storage = {
  at: number
  config: { quotaMb: number | null; warnPct: number; dangerPct: number }
  bytes: number
  quota: number | null
  pct: number | null
  level: Level
  growthPerDay: number | null
  daysLeft: number | null
  fullAt: number | null
  history: { t: number; bytes: number }[]
  tables: Table[]
  compaction: Compaction | null
  redis: { used: number; max: number } | null
  archives: { parts: number; rows: number; rawBytes: number; bytes: number; remoteBytes?: number } | null
}

const TONE: Record<Level, { bar: string; text: string; pill: 'success' | 'warning' | 'danger'; label: string }> = {
  ok: { bar: 'bg-success', text: 'text-success', pill: 'success', label: 'Place suffisante' },
  warn: { bar: 'bg-warning', text: 'text-warning', pill: 'warning', label: 'À surveiller' },
  danger: { bar: 'bg-destructive', text: 'text-destructive', pill: 'danger', label: 'Presque plein' },
}
// Free room worth a compaction: more than 100 Mo and a fifth of the table
const worthCompacting = (t: Table) => t.schema === 'public' && t.free !== null && t.free > 100 * 1048576 && t.free > t.bytes * 0.2

// Size of the database day after day, against the quota when it is known
function History({ points, quota }: { points: Storage['history']; quota: number | null }) {
  if (points.length < 2) return <p className='text-xs text-muted-foreground'>La courbe apparaît après quelques heures de relevés.</p>
  const w = 300
  const h = 64
  const max = Math.max(...points.map((p) => p.bytes)) * 1.05
  const t0 = points[0].t
  const span = Math.max(1, points.at(-1)!.t - t0)
  const xy = points.map((p) => [((p.t - t0) / span) * w, h - (p.bytes / max) * h] as const)
  const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  return (
    <figure className='grid gap-1'>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio='none' className='h-16 w-full text-brand' role='img' aria-label={`Taille de la base sur ${points.length} jours, de ${bytes(points[0].bytes)} à ${bytes(points.at(-1)!.bytes)}`}>
        <path d={`${line} L${w},${h} L0,${h} Z`} className='fill-current opacity-15' />
        <path d={line} className='fill-none stroke-current' strokeWidth={1.5} vectorEffect='non-scaling-stroke' />
      </svg>
      <figcaption className='flex justify-between text-xs text-muted-foreground'>
        <span>{dt(points[0].t).split(' ')[0]}</span>
        <span>{quota ? `quota ${bytes(quota)}` : ''}</span>
        <span>aujourd’hui</span>
      </figcaption>
    </figure>
  )
}

function QuotaForm({ s, onDone }: { s: Storage; onDone: () => void }) {
  const qc = useQueryClient()
  const [quota, setQuota] = useState(s.config.quotaMb ? String(s.config.quotaMb) : '')
  const [warn, setWarn] = useState(String(s.config.warnPct))
  const [danger, setDanger] = useState(String(s.config.dangerPct))
  const save = useMutation({
    mutationFn: () => api('/status/storage', { method: 'PUT', body: { quotaMb: quota.trim() ? Number(quota) : null, warnPct: Number(warn), dangerPct: Number(danger) } }),
    onSuccess: () => {
      toast.success('Surveillance du stockage enregistrée.')
      qc.invalidateQueries({ queryKey: ['status'] })
      onDone()
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
  return (
    <form className='grid gap-3 rounded-lg border bg-muted/30 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end' onSubmit={(e) => { e.preventDefault(); save.mutate() }}>
      <div className='grid gap-1.5'>
        <Label htmlFor='st-quota'>Quota de la base (Mo)</Label>
        <Input id='st-quota' type='number' min={100} inputMode='numeric' placeholder='ex. 10240' value={quota} onChange={(e) => setQuota(e.target.value)} />
      </div>
      <div className='grid gap-1.5'>
        <Label htmlFor='st-warn'>À surveiller dès (%)</Label>
        <Input id='st-warn' type='number' min={10} max={99} value={warn} onChange={(e) => setWarn(e.target.value)} />
      </div>
      <div className='grid gap-1.5'>
        <Label htmlFor='st-danger'>Danger dès (%)</Label>
        <Input id='st-danger' type='number' min={10} max={99} value={danger} onChange={(e) => setDanger(e.target.value)} />
      </div>
      <div className='flex gap-2'>
        <Button type='button' variant='ghost' onClick={onDone}>Annuler</Button>
        <Button type='submit' disabled={save.isPending}>Enregistrer</Button>
      </div>
      <p className='text-xs text-muted-foreground sm:col-span-4'>Le quota est la taille que l’hébergeur donne à la base (webgune : onglet de la base gérée). Une notification et un log « Système » partent quand un seuil est passé, ou quand la base serait pleine dans moins de 14 jours.</p>
    </form>
  )
}

function CompactionNotice({ c, now }: { c: Compaction; now: number }) {
  if (c.state === 'running') return <Notice tone='info' title={`Compaction de ${c.table} en cours`}><Loader2 className='mr-1 inline size-4 animate-spin' aria-hidden />Commencée {rel(c.startedAt)}. Les écritures dans cette table attendent la fin.</Notice>
  if (c.state === 'failed') return <Notice tone='warning' title={`Compaction de ${c.table} échouée`}>{c.error ?? 'Erreur inconnue.'}</Notice>
  if (c.endedAt && now - c.endedAt > 24 * 3600_000) return null
  return <Notice tone='success' title={`${c.table} compactée`}>{bytes(c.before)} → {bytes(c.after ?? 0)}, {bytes(Math.max(0, c.before - (c.after ?? 0)))} rendus au disque.</Notice>
}

export function StorageSection() {
  const { can } = useMe()
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const { confirm, dialog } = useConfirm()
  const q = useQuery({
    queryKey: ['status', 'storage'],
    queryFn: () => api<Storage>('/status/storage'),
    refetchInterval: (query) => (query.state.data?.compaction?.state === 'running' ? 5000 : 60_000),
  })
  const compact = useMutation({
    mutationFn: (table: string) => api('/status/storage/compact', { method: 'POST', body: { table } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['status', 'storage'] }),
    onError: (error) => toast.error(errorMessage(error)),
  })
  const s = q.data
  if (q.isPending) return <Skeleton className='h-64' />
  if (!s) return null
  const tone = TONE[s.level]
  const manage = can('status.manage')
  const biggest = Math.max(1, ...s.tables.map((t) => t.bytes))
  const running = s.compaction?.state === 'running'

  async function askCompact(t: Table) {
    const ok = await confirm({
      title: `Compacter ${t.name} ?`,
      desc: `La table (${bytes(t.bytes)}) est recopiée sans sa place vide, environ ${bytes(t.free ?? 0)} rendus au disque. Il faut autant de place libre qu’elle pendant l’opération, et ses écritures attendent la fin (de quelques secondes à quelques minutes). Rien n’est effacé.`,
      confirmText: 'Compacter',
    })
    if (ok) compact.mutate(t.name)
  }

  return (
    <Section
      title='Stockage de la base'
      description='Place prise par la base de données et ce qui la remplit, relevée toutes les 10 minutes. Le panel prévient avant qu’elle soit pleine.'
      actions={manage && !editing && <Button variant='outline' size='sm' onClick={() => setEditing(true)}><Settings2 /> Quota et seuils</Button>}
    >
      <div className='grid grid-cols-[minmax(0,1fr)] gap-5 p-4'>
        {editing && <QuotaForm s={s} onDone={() => setEditing(false)} />}

        <div className='grid gap-2'>
          <div className='flex flex-wrap items-baseline gap-x-3 gap-y-1'>
            <span className='font-display text-3xl font-semibold tabular-nums'>{bytes(s.bytes)}</span>
            <span className='text-muted-foreground'>{s.quota ? `sur ${bytes(s.quota)}` : 'quota non indiqué'}</span>
            {s.pct !== null && <span className={cn('font-semibold tabular-nums', tone.text)}>{decimal(s.pct, 1)} %</span>}
            <Pill tone={tone.pill} className='ms-auto'>{tone.label}</Pill>
          </div>
          {s.quota ? (
            <div className='relative h-3 overflow-hidden rounded-full bg-muted' role='meter' aria-valuemin={0} aria-valuemax={100} aria-valuenow={s.pct ?? 0} aria-label='Part du quota utilisée'>
              <div className={cn('h-full rounded-full transition-[width]', tone.bar)} style={{ width: `${Math.min(100, s.pct ?? 0)}%` }} />
              <span className='absolute inset-y-0 w-px bg-warning' style={{ left: `${s.config.warnPct}%` }} title={`À surveiller : ${s.config.warnPct} %`} />
              <span className='absolute inset-y-0 w-px bg-destructive' style={{ left: `${s.config.dangerPct}%` }} title={`Danger : ${s.config.dangerPct} %`} />
            </div>
          ) : (
            <Notice tone='warning' title='Quota inconnu'>Sans le quota, le panel ne peut pas dire quand la base sera pleine. {manage ? 'Indique-le avec « Quota et seuils ».' : 'Un administrateur peut l’indiquer.'}</Notice>
          )}
        </div>

        <div className='grid grid-cols-[minmax(0,1fr)] gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4'>
          <Fact icon={TrendingUp} label='Croissance' value={s.growthPerDay === null ? 'mesure en cours' : s.growthPerDay > 0 ? `+${bytes(s.growthPerDay)} / jour` : 'stable'} />
          <Fact icon={HardDrive} label='Pleine vers' value={s.fullAt ? new Date(s.fullAt).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' }) : s.quota ? 'pas à ce rythme' : '–'} hint={s.daysLeft !== null ? `dans ${Math.round(s.daysLeft)} jour(s)` : undefined} tone={s.daysLeft !== null && s.daysLeft < 30 ? 'text-warning' : undefined} />
          <Fact icon={Archive} label='Logs archivés' value={s.archives?.parts ? bytes(s.archives.bytes) : 'aucun'} hint={s.archives?.parts ? `${bytes(s.archives.rawBytes)} sans compression${s.archives.remoteBytes ? `, dont ${bytes(s.archives.remoteBytes)} hors de la base` : ''}` : 'après 6 mois'} link={can('telemetry.logs') ? '/telemetry/archives' : undefined} />
          <Fact icon={MemoryStick} label='Cache Redis' value={s.redis ? bytes(s.redis.used) : 'non relié'} hint={s.redis ? (s.redis.max ? `sur ${bytes(s.redis.max)}` : 'sans limite fixée') : undefined} />
        </div>

        <History points={s.history} quota={s.quota} />

        {s.compaction && <CompactionNotice c={s.compaction} now={s.at} />}

        <div className='grid gap-2'>
          <h3 className='text-sm font-medium'>Ce qui prend la place</h3>
          <ul className='grid gap-2'>
            {s.tables.map((t) => (
              <li key={`${t.schema}.${t.name}`} className='grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1'>
                <div className='flex min-w-0 items-center gap-2'>
                  <Database className='size-3.5 shrink-0 text-muted-foreground' aria-hidden />
                  <span className='truncate font-mono text-xs' title={`${t.schema}.${t.name}`}>{t.schema === 'fivem' ? 'fivem.' : ''}{t.name}</span>
                  {worthCompacting(t) && <Pill tone='warning'>≈ {bytes(t.free!)} vides</Pill>}
                </div>
                <div className='flex items-center gap-2'>
                  <span className='text-sm tabular-nums'>{bytes(t.bytes)}</span>
                  {manage && worthCompacting(t) && (
                    <Button variant='outline' size='sm' disabled={running || compact.isPending} onClick={() => askCompact(t)}><Shrink /> Compacter</Button>
                  )}
                </div>
                <div className='col-span-2 h-1.5 overflow-hidden rounded-full bg-muted'>
                  <div className='h-full rounded-full bg-brand/70' style={{ width: `${(t.bytes / biggest) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
          <p className='text-xs text-muted-foreground'>« vides » : place libérée par le ménage mais encore réservée par la table ; elle sert aux nouvelles lignes. La table qui en a le plus est compactée seule la nuit (entre 3 h et 6 h, une par nuit, chacune au plus une fois par semaine) ; le bouton le fait tout de suite. Estimation.</p>
        </div>
      </div>
      {dialog}
    </Section>
  )
}

function Fact({ icon: Icon, label, value, hint, tone, link }: { icon: typeof Database; label: string; value: string; hint?: string; tone?: string; link?: string }) {
  const body = (
    <>
      <span className='flex items-center gap-1.5 text-xs text-muted-foreground'><Icon className='size-3.5' aria-hidden />{label}</span>
      <span className={cn('font-medium tabular-nums', tone)}>{value}</span>
      {hint && <span className='text-xs text-muted-foreground'>{hint}</span>}
    </>
  )
  return link
    ? <Link to={link} className='grid content-start gap-0.5 rounded-lg border p-3 hover:border-brand/40'>{body}</Link>
    : <div className='grid content-start gap-0.5 rounded-lg border p-3'>{body}</div>
}
