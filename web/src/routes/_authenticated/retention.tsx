import { useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Hand, RefreshCw, UserCheck } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { api, errorMessage } from '@/lib/api'
import { ago } from '@/lib/format'
import { cn } from '@/lib/utils'
import { Page, Section, EmptyState, Notice, UserAvatar } from '@/components/app/ui'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'

export const Route = createFileRoute('/_authenticated/retention')({
  component: RetentionPage,
})

type Score = { eligible: number; active: number }
type Side = { total: number; active: number }
type Step = Score & { key: 'd1' | 'd7' | 'd30'; days: number; readyAt: number | null }
type Week = { start: string; arrivals: number; left: number; d1: Score; d7: Score; d30: Score }
type Report = {
  guilds: { id: string; name: string }[]
  guildId: string
  days: number
  since: number | null
  total: number
  present: number
  steps: Step[]
  departures: { total: number; buckets: { key: string; label: string; count: number }[] }
  survival: { day: number; percent: number }[]
  firsts: { key: string; label: string; count: number; total: number }[]
  compare: { key: string; label: string; yes: Side; no: Side }[]
  weeks: Week[]
  quiet: { userId: string; user: { name: string; avatar: string | null } | null; joinedAt: number }[]
}

const ALL = 'all'
const PERIODS = [{ value: '30', label: '30 derniers jours' }, { value: '90', label: '3 derniers mois' }, { value: '180', label: '6 derniers mois' }, { value: '365', label: '12 derniers mois' }]
const DAY = 86_400_000
// Under this many people, one more or one less changes the figure a lot
const FRAGILE = 20
const SHORT_LIST = 8

const n = (v: number) => v.toLocaleString('fr-FR')
const plural = (v: number, one: string, many = `${one}s`) => `${n(v)} ${v > 1 ? many : one}`
const rate = (part: number, total: number) => (total ? Math.round((part / total) * 100) : 0)
const longDay = (at: number | string) => new Date(at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })

function RetentionPage() {
  const qc = useQueryClient()
  // null: the server chooses (the main one)
  const [guildId, setGuildId] = useState<string | null>(null)
  const [days, setDays] = useState('90')
  const { data, error, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: ['retention', guildId, days],
    queryFn: ({ signal }) => api<Report>(`/retention?${new URLSearchParams({ days, ...(guildId && { guildId }) })}`, { signal }),
    placeholderData: (prev) => prev,
  })
  // After an error the list of servers of an earlier answer still lets you choose another one
  const guilds = data?.guilds ?? qc.getQueriesData<Report>({ queryKey: ['retention'] }).find(([, report]) => report)?.[1]?.guilds ?? []

  return (
    <Page title='Rétention' description='Parmi les gens qui arrivent, combien restent, et à quel moment les autres partent.'>
      <div className='grid grid-cols-[minmax(0,1fr)] gap-3 sm:flex sm:flex-wrap'>
        <div className='grid min-w-0 gap-1.5 sm:w-64'>
          <Label htmlFor='rt-guild'>Serveur</Label>
          <Select value={guildId ?? data?.guildId ?? ''} onValueChange={setGuildId}>
            <SelectTrigger id='rt-guild' className='w-full min-w-0 [&_[data-slot=select-value]]:!block [&_[data-slot=select-value]]:truncate'><SelectValue placeholder='Serveur principal' /></SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Tout le réseau</SelectItem>
              {guilds.map((g) => <SelectItem key={g.id} value={g.id}>{g.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className='grid min-w-0 gap-1.5 sm:w-52'>
          <Label htmlFor='rt-period'>Arrivés pendant les</Label>
          <Select value={days} onValueChange={setDays}>
            <SelectTrigger id='rt-period' className='w-full'><SelectValue /></SelectTrigger>
            <SelectContent>{PERIODS.map((p) => <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
      </div>
      {error && !data && (
        <Notice tone='danger' title='Impossible d’afficher les chiffres'>
          <p>{errorMessage(error)}</p>
          <Button size='sm' variant='outline' className='mt-2 text-foreground' loading={isFetching} onClick={() => void refetch()}><RefreshCw /> Réessayer</Button>
        </Notice>
      )}
      {!data && !error && <Skeleton className='h-96 w-full' />}
      {data && (
        <div aria-busy={isPlaceholderData} className={cn('transition-opacity', isPlaceholderData && 'opacity-50')}>
          {data.total ? <ReportView key={`${data.guildId}-${data.days}`} data={data} /> : (
            <Section title='Combien restent'>
              <EmptyState title='Aucune arrivée sur cette période' icon={UserCheck}>
                {data.since ? 'Choisis une période plus longue ou un autre serveur.' : 'Le bot note chaque arrivée à partir de maintenant. Le premier résultat apparaît quelques jours après la première.'}
              </EmptyState>
            </Section>
          )}
        </div>
      )}
    </Page>
  )
}

function ReportView({ data }: { data: Report }) {
  const [now] = useState(() => Date.now())
  // The period asked for starts before the first recorded arrival
  const partial = data.since !== null && data.since > now - (data.days - 1) * DAY
  const fragile = data.steps.some((s) => s.eligible > 0 && s.eligible < FRAGILE)
  const settled = data.firsts[0]?.total ?? 0
  const smallCompare = data.compare.some((c) => Math.min(c.yes.total, c.no.total) < FRAGILE)
  const compared = data.compare.some((c) => c.yes.total + c.no.total > 0)
  const week = data.survival.find((p) => p.day === 7)
  const last = data.survival.at(-1)

  return (
    <div className='grid grid-cols-[minmax(0,1fr)] gap-6'>
      <Section title='Combien sont encore actifs' description='Actif : toujours sur le serveur, et a écrit, parlé en vocal ou joué en ville autour de ce moment-là.'>
        <dl className='grid grid-cols-[minmax(0,1fr)] divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0'>
          {data.steps.map((step) => <StepFigure key={step.key} step={step} />)}
        </dl>
        <div className='grid gap-1 border-t px-4 py-3 text-sm text-muted-foreground'>
          <p>{plural(data.total, 'personne arrivée', 'personnes arrivées')} pour la première fois, {n(data.present)} toujours sur le serveur aujourd’hui.</p>
          {partial && <p>Les arrivées sont notées depuis le {longDay(data.since!)} : la période n’est pas encore complète.</p>}
          {fragile && <p>Moins de {FRAGILE} arrivées, c’est peu : le pourcentage peut encore beaucoup bouger.</p>}
        </div>
      </Section>

      <div className='grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-2'>
        <Section title='Encore sur le serveur' description='La part des nouveaux qui n’ont pas quitté le serveur, jour après jour.'>
          {data.survival.length < 2 ? <EmptyState title='La courbe commence dès demain' icon={UserCheck} /> : (
            <figure className='p-4'>
              <Curve points={data.survival} />
              <figcaption className='mt-3 text-sm text-muted-foreground'>
                {week && <>Après 7 jours, {n(Math.round(week.percent))} % sont encore là. </>}
                {last && last.day !== 7 && <>Après {last.day} jour{last.day > 1 ? 's' : ''}, {n(Math.round(last.percent))} %.</>}
              </figcaption>
            </figure>
          )}
        </Section>

        <Section title='Quand les autres partent' description={data.departures.total ? `${plural(data.departures.total, 'départ')}, selon le temps passé sur le serveur.` : undefined}>
          {!data.departures.total ? <EmptyState title='Personne n’est parti' icon={UserCheck} /> : <Bars rows={data.departures.buckets.map((b) => ({ ...b, total: data.departures.total }))} />}
        </Section>

        <Section title='Ce que font les nouveaux' description={settled ? `Pendant leurs 7 premiers jours, sur ${plural(settled, 'personne arrivée', 'personnes arrivées')} il y a au moins une semaine.` : 'Pendant leurs 7 premiers jours.'}>
          {settled ? <Bars rows={data.firsts} /> : <EmptyState title='Trop tôt pour le dire' icon={UserCheck}>Il faut attendre qu’une première semaine soit passée.</EmptyState>}
        </Section>

        <Section title='Les premiers jours comptent-ils ?' description='Encore actifs après 7 jours, selon ce qu’ils ont fait pendant leurs 2 premiers jours.'>
          {!compared ? <EmptyState title='Trop tôt pour comparer' icon={UserCheck}>Il faut environ deux semaines après une arrivée.</EmptyState> : (
            <>
              <ul className='divide-y'>
                {data.compare.map((c) => (
                  <li key={c.key} className='grid grid-cols-[minmax(0,1fr)] gap-2 px-4 py-3 text-sm'>
                    <span className='font-medium'>{c.label}</span>
                    <CompareLine label='L’ont fait' side={c.yes} strong />
                    <CompareLine label='Ne l’ont pas fait' side={c.no} />
                  </li>
                ))}
              </ul>
              <p className='border-t px-4 py-3 text-sm text-muted-foreground'>
                C’est un lien, pas une preuve : les plus motivés font aussi plus de choses dès le début.{smallCompare ? ' Certains groupes sont petits, prends ces chiffres avec prudence.' : ''}
              </p>
            </>
          )}
        </Section>
      </div>

      <Welcome people={data.quiet} />
      <Weeks weeks={data.weeks} />
    </div>
  )
}

function StepFigure({ step }: { step: Step }) {
  return (
    <div className='grid content-start gap-1 px-4 py-4'>
      <dt className='text-sm text-muted-foreground'>Après {step.days} jour{step.days > 1 ? 's' : ''}</dt>
      {step.eligible ? (
        <>
          <dd className='font-display text-5xl leading-none font-semibold tabular-nums'>{rate(step.active, step.eligible)} %</dd>
          <dd className='text-sm text-muted-foreground'>{n(step.active)} sur {plural(step.eligible, 'arrivée')}{step.eligible < FRAGILE ? ', chiffre fragile' : ''}</dd>
        </>
      ) : (
        <>
          <dd className='font-display text-2xl leading-tight font-semibold'>Trop tôt</dd>
          <dd className='text-sm text-muted-foreground'>{step.readyAt ? `Premier résultat le ${longDay(step.readyAt)}.` : 'Le résultat viendra avec les prochaines arrivées.'}</dd>
        </>
      )}
    </div>
  )
}

function Curve({ points }: { points: Report['survival'] }) {
  const axis = { stroke: 'var(--muted-foreground)', fontSize: 12, tickLine: false, axisLine: false }
  return (
    <div className='h-60'>
      <ResponsiveContainer>
        <AreaChart data={points} margin={{ left: -8, right: 12, top: 8 }}>
          <CartesianGrid stroke='var(--border)' vertical={false} />
          <XAxis dataKey='day' type='number' domain={[0, 'dataMax']} ticks={points.length > 8 ? [0, 7, 14, 21, 30].filter((d) => d < points.length) : points.map((p) => p.day)} tickFormatter={(d: number) => (d ? `${d} j` : 'Arrivée')} {...axis} minTickGap={4} />
          <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} tickFormatter={(v: number) => `${v} %`} {...axis} />
          <Tooltip
            contentStyle={{ background: 'var(--popover)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--popover-foreground)', fontSize: 12 }}
            itemStyle={{ color: 'var(--popover-foreground)' }}
            labelFormatter={(day: unknown) => (Number(day) ? `${String(day)} jour${Number(day) > 1 ? 's' : ''} après l’arrivée` : 'À l’arrivée')}
            formatter={(value: unknown) => `${n(Number(value))} %`}
          />
          <Area type='monotone' dataKey='percent' name='Encore là' stroke='var(--primary)' fill='var(--primary)' fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

function Bar({ value, muted }: { value: number; muted?: boolean }) {
  return (
    <span aria-hidden className='block h-2 overflow-hidden rounded-sm bg-muted'>
      <span className={cn('block h-full rounded-sm', muted ? 'bg-muted-foreground/60' : 'bg-primary')} style={{ width: `${value}%` }} />
    </span>
  )
}

function Bars({ rows }: { rows: { key: string; label: string; count: number; total: number }[] }) {
  return (
    <ul className='grid grid-cols-[minmax(0,1fr)] gap-3.5 p-4 text-sm'>
      {rows.map((row) => (
        <li key={row.key} className='grid gap-1.5'>
          <span className='flex items-baseline justify-between gap-3'>
            <span className='min-w-0'>{row.label}</span>
            <span className='shrink-0 tabular-nums'><span className='font-semibold'>{rate(row.count, row.total)} %</span> <span className='text-muted-foreground'>({n(row.count)})</span></span>
          </span>
          <Bar value={rate(row.count, row.total)} muted={row.key === 'nothing'} />
        </li>
      ))}
    </ul>
  )
}

function CompareLine({ label, side, strong }: { label: string; side: Side; strong?: boolean }) {
  const value = rate(side.active, side.total)
  return (
    <div className='grid gap-1'>
      <span className='flex items-baseline justify-between gap-3'>
        <span className='text-muted-foreground'>{label}</span>
        {side.total
          ? <span className='tabular-nums'><span className='font-semibold'>{value} %</span> <span className='text-muted-foreground'>({n(side.active)} sur {n(side.total)})</span></span>
          : <span className='text-muted-foreground'>personne</span>}
      </span>
      <Bar value={value} muted={!strong} />
    </div>
  )
}

function Welcome({ people }: { people: Report['quiet'] }) {
  const [all, setAll] = useState(false)
  const shown = all ? people : people.slice(0, SHORT_LIST)
  return (
    <Section title='À accueillir' description='Arrivés ces 10 derniers jours, toujours là, mais ils n’ont encore rien fait. Un bonjour d’une vraie personne aide plus qu’un message du bot.'>
      {!people.length ? <EmptyState title='Personne n’attend un bonjour' icon={Hand}>Tous les nouveaux récents ont déjà écrit, parlé ou joué.</EmptyState> : (
        <>
          <ul className='grid grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-3 p-4 sm:grid-cols-2 lg:grid-cols-4'>
            {shown.map((p) => {
              const name = p.user?.name ?? `Membre ${p.userId.slice(-4)}`
              return (
                <li key={p.userId} className='flex items-center gap-3'>
                  <UserAvatar src={p.user?.avatar} name={name} />
                  <span className='grid min-w-0 text-sm'>
                    <span className='truncate font-medium' title={name}>{name}</span>
                    <span className='text-xs text-muted-foreground'>Arrivé {ago(p.joinedAt)}</span>
                  </span>
                </li>
              )
            })}
          </ul>
          {people.length > SHORT_LIST && <div className='border-t px-4 py-2'><Button size='sm' variant='ghost' aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Réduire la liste' : `Voir les ${people.length}`}</Button></div>}
        </>
      )}
    </Section>
  )
}

function Weeks({ weeks }: { weeks: Week[] }) {
  const [all, setAll] = useState(false)
  if (!weeks.length) return null
  const shown = all ? weeks : weeks.slice(0, SHORT_LIST)
  const cell = (s: Score) => (s.eligible
    ? <><span className='font-medium'>{rate(s.active, s.eligible)} %</span> <span className='text-muted-foreground'>({n(s.active)} sur {n(s.eligible)})</span></>
    : <span className='text-muted-foreground'>trop tôt</span>)
  return (
    <Section title='Semaine par semaine' description='Encore actifs après 1, 7 et 30 jours, selon la semaine d’arrivée. Pratique pour voir si un changement a aidé.'>
      <div className='overflow-x-auto' role='region' aria-label='Tableau par semaine d’arrivée' tabIndex={0}>
        <table className='w-full min-w-[40rem] text-sm tabular-nums'>
          <thead>
            <tr className='border-b text-start text-muted-foreground [&>th]:px-4 [&>th]:py-2 [&>th]:text-start [&>th]:font-medium'>
              <th scope='col'>Semaine du</th><th scope='col'>Arrivées</th><th scope='col'>Partis</th><th scope='col'>1 jour</th><th scope='col'>7 jours</th><th scope='col'>30 jours</th>
            </tr>
          </thead>
          <tbody className='divide-y'>
            {shown.map((w) => (
              <tr key={w.start} className='[&>*]:px-4 [&>*]:py-2 [&>*]:whitespace-nowrap'>
                <th scope='row' className='text-start font-medium'>{longDay(`${w.start}T12:00:00`)}</th>
                <td>{n(w.arrivals)}</td><td>{n(w.left)}</td><td>{cell(w.d1)}</td><td>{cell(w.d7)}</td><td>{cell(w.d30)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {weeks.length > SHORT_LIST && <div className='border-t px-4 py-2'><Button size='sm' variant='ghost' aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Réduire le tableau' : `Voir les ${weeks.length} semaines`}</Button></div>}
    </Section>
  )
}
